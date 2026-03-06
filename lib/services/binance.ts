/**
 * Binance Futures Market — Triple EMA (7 / 25 / 99) Strategy
 * ─────────────────────────────────────────────────────────────
 * BUY  : EMA7 > EMA25 > EMA99
 * SELL : EMA99 > EMA25 > EMA7
 *
 * Data source : Binance Futures public API only (fapi.binance.com)
 * No CoinGecko dependency for price / kline data.
 * CoinGecko is used only for coin name / image enrichment (best-effort).
 */

import {
  MASignal,
  calculateEMAArray,
  calculateVolatilityScore,
  fetchBinanceKlines,
  BINANCE_TO_COINGECKO,
  findCoinMetadata,
  fetchTopCoins,
} from "./coingecko";

// ─── Binance Futures API base ─────────────────────────────────────────────────
const BINANCE_FAPI_BASE = "https://fapi.binance.com/fapi/v1";

// ─── Types ────────────────────────────────────────────────────────────────────
interface BinanceTicker {
  symbol: string;
  lastPrice: string;
  priceChange: string;
  priceChangePercent: string;
  weightedAvgPrice: string;
  prevClosePrice: string;
  highPrice: string;
  lowPrice: string;
  volume: string;
  quoteVolume: string;
  openTime: number;
  closeTime: number;
  firstId: number;
  lastId: number;
  count: number;
}

// Binance kline tuple: [openTime, open, high, low, close, volume, ...]
type BinanceKline = [
  number,   // 0 open time
  string,   // 1 open
  string,   // 2 high
  string,   // 3 low
  string,   // 4 close
  string,   // 5 volume
  number,   // 6 close time
  string,   // 7 quote asset volume
  number,   // 8 number of trades
  string,   // 9 taker buy base
  string,   // 10 taker buy quote
  string,   // 11 ignore
];

// ─── Cache ────────────────────────────────────────────────────────────────────
const binanceSignalsCache = new Map<
  string,
  { data: MASignal[]; timestamp: number }
>();
const BINANCE_CACHE_DURATION = 60_000; // 60 s — matches 1-minute scan cycle

// ─── Triple EMA alignment detector ───────────────────────────────────────────
/**
 * Checks whether EMA arrays are in the required 7-25-99 or 99-25-7 alignment
 * at the most recent bar, and finds when the alignment first appeared.
 */
function detectTripleEMAAlignment(
  ema7: number[],
  ema25: number[],
  ema99: number[],
  maxLookback: number,
): { type: "BUY" | "SELL" | null; candlesAgo: number; index: number; isPerfect: boolean } {
  const len = Math.min(ema7.length, ema25.length, ema99.length);
  if (len < 100) return { type: null, candlesAgo: -1, index: -1, isPerfect: false };

  const e7 = ema7[len - 1];
  const e25 = ema25[len - 1];
  const e99 = ema99[len - 1];

  if (!e7 || !e25 || !e99) return { type: null, candlesAgo: -1, index: -1, isPerfect: false };

  // Current state must be fully aligned
  const isBull = e7 > e25 && e25 > e99;
  const isBear = e99 > e25 && e25 > e7;

  if (!isBull && !isBear) return { type: null, candlesAgo: -1, index: -1, isPerfect: false };

  const type: "BUY" | "SELL" = isBull ? "BUY" : "SELL";
  const startFloor = Math.max(len - maxLookback - 1, 99);

  let firstIdx = -1;
  let isPerfect = false;

  // We look backwards to find EXACTLY when the signal triggered.
  // The trigger we want is EMA7 crossing EMA25 (the Pinch Breakout).
  for (let i = len - 1; i >= startFloor; i--) {
    const a7 = ema7[i];
    const a25 = ema25[i];
    const a99 = ema99[i];

    const prev7 = ema7[i - 1];
    const prev25 = ema25[i - 1];
    const prev99 = ema99[i - 1];

    if (!a7 || !a25 || !a99 || !prev7 || !prev25 || !prev99) break;

    if (type === "BUY") {
      // Look for the exact candle where 7 crossed ABOVE 25, while 25 is securely ABOVE 99
      if (a7 > a25 && prev7 <= prev25 && a25 > a99 && prev25 > prev99) {
        firstIdx = i;
        isPerfect = true;
        break;
      }
    } else {
      // Look for the exact candle where 7 crossed BELOW 25, while 25 is securely BELOW 99
      if (a7 < a25 && prev7 >= prev25 && a25 < a99 && prev25 < prev99) {
        firstIdx = i;
        isPerfect = true;
        break;
      }
    }
  }

  // If we didn't find the exact 7/25 crossover within lookback, it's not a fresh perfect breakout
  if (firstIdx === -1) {
    return { type: null, candlesAgo: -1, index: -1, isPerfect: false };
  }

  const candlesAgo = len - 1 - firstIdx;
  return { type, candlesAgo, index: firstIdx, isPerfect };
}

// ─── Main function ────────────────────────────────────────────────────────────
export async function getBinanceFuturesSignals(
  timeframe: string = "1h",
): Promise<MASignal[]> {
  try {
    // ── Cache check ────────────────────────────────────────────────────────
    const now = Date.now();
    const cached = binanceSignalsCache.get(timeframe);
    if (cached && now - cached.timestamp < BINANCE_CACHE_DURATION) {
      console.log(`⚡ [BF] Using cached signals for ${timeframe}`);
      return cached.data;
    }

    // ── Enrich coin metadata from CoinGecko (name/image only, best-effort) ─
    try {
      await fetchTopCoins();
    } catch {
      console.warn("⚠️ [BF] CoinGecko metadata fetch failed — using fallback names");
    }

    // ── Map timeframe → Binance interval ──────────────────────────────────
    const intervalMap: Record<string, string> = {
      "5m": "5m", "15m": "15m", "30m": "30m",
      "1h": "1h", "4h": "4h", "1d": "1d",
    };
    const interval = intervalMap[timeframe] ?? "1h";

    // ── Lookback window (candles ≈ 24 h) ──────────────────────────────────
    let lookback = 288; // 5m × 288 = 24 h
    if (timeframe === "15m") lookback = 96;
    if (timeframe === "30m") lookback = 48;
    if (timeframe === "1h") lookback = 24;
    if (timeframe === "4h") lookback = 6;
    if (timeframe === "1d") lookback = 2;

    // ── 1. Fetch 24h ticker — all USDT perps ──────────────────────────────
    const tickerRes = await fetch(`${BINANCE_FAPI_BASE}/ticker/24hr`, { cache: 'no-store' });
    if (!tickerRes.ok) throw new Error("Binance ticker fetch failed");
    const tickers: BinanceTicker[] = await tickerRes.json();

    // Filter USDT pairs with > $10M 24h quote volume, take top 100 by volume
    const topPairs = tickers
      .filter(
        t => t.symbol.endsWith("USDT") && parseFloat(t.quoteVolume) > 10_000_000,
      )
      .sort((a, b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
      .slice(0, 100);

    console.log(
      `🚀 [BF] Scanning ${topPairs.length} Binance Futures pairs (7/25/99) on ${timeframe}...`,
    );

    // ── 2. Process in batches ──────────────────────────────────────────────
    const BATCH = 20;
    const results: (MASignal | null)[] = [];

    for (let i = 0; i < topPairs.length; i += BATCH) {
      const batch = topPairs.slice(i, i + BATCH);

      const batchResults = await Promise.all(
        batch.map(async pair => {
          try {
            // Fetch 500 candles from Binance Futures public API
            const klineRes = await fetch(
              `${BINANCE_FAPI_BASE}/klines?symbol=${pair.symbol}&interval=${interval}&limit=500`,
              { cache: 'no-store' }
            );
            if (!klineRes.ok) return null;

            const klines: BinanceKline[] = await klineRes.json();
            if (klines.length < 200) return null;

            // Extract close prices
            const closes = klines.map(k => parseFloat(k[4]));
            const currentPrice = closes[closes.length - 1];

            // ── Calculate EMA 7, 25, 99 ──────────────────────────────────
            const ema7Arr = calculateEMAArray(closes, 7);
            const ema25Arr = calculateEMAArray(closes, 25);
            const ema99Arr = calculateEMAArray(closes, 99);

            if (ema99Arr.length < 100) return null;

            // ── Detect triple alignment ───────────────────────────────────
            const alignment = detectTripleEMAAlignment(
              ema7Arr, ema25Arr, ema99Arr, lookback,
            );
            if (!alignment.type) return null;

            // Final EMA values
            const ema7Val = ema7Arr[ema7Arr.length - 1];
            const ema25Val = ema25Arr[ema25Arr.length - 1];
            const ema99Val = ema99Arr[ema99Arr.length - 1];

            const isPerfectCrossover = alignment.isPerfect;

            // USER REQUIREMENT: Filter out any signal that is NOT a perfect crossover
            if (!isPerfectCrossover) return null;

            // ── Signal name ───────────────────────────────────────────────
            let signalName = "";
            const freshText = alignment.candlesAgo === 0 ? "(FRESH!)" : `(${alignment.candlesAgo} bar${alignment.candlesAgo > 1 ? "s" : ""} ago)`;

            if (alignment.type === "BUY") {
              signalName = isPerfectCrossover
                ? `🔥 PERFECT Bull Align 7-25-99 ${freshText}`
                : `🟢 Bull Align 7-25-99 ${freshText}`;
            } else {
              signalName = isPerfectCrossover
                ? `🔥 PERFECT Bear Align 99-25-7 ${freshText}`
                : `🔴 Bear Align 99-25-7 ${freshText}`;
            }

            // ── Score ─────────────────────────────────────────────────────
            let score = 50;
            if (isPerfectCrossover) score += 50; // Massively boost perfect crossovers to 100

            if (alignment.candlesAgo === 0) score += 30;
            else if (alignment.candlesAgo === 1) score += 20;
            else if (alignment.candlesAgo <= 3) score += 10;

            const change24h = parseFloat(pair.priceChangePercent);
            if (
              (alignment.type === "BUY" && change24h > 0) ||
              (alignment.type === "SELL" && change24h < 0)
            ) score += 10;

            const crossoverStrength = Math.abs(ema7Val - ema99Val) / ema99Val * 100;
            if (crossoverStrength > 0.5) score += 3;
            if (crossoverStrength > 1.5) score += 3;
            if (crossoverStrength > 3.0) score += 4;

            const quoteVol = parseFloat(pair.quoteVolume);
            if (quoteVol > 100_000_000) score += 3;
            if (quoteVol > 500_000_000) score += 3;
            if (quoteVol > 1_000_000_000) score += 4;

            score = Math.min(Math.max(Math.round(score), 0), 100);

            // ── Trade levels ──────────────────────────────────────────────
            const entryPrice = currentPrice;
            const stopLoss = alignment.type === "BUY"
              ? currentPrice * 0.95
              : currentPrice * 1.05;
            const takeProfit = alignment.type === "BUY"
              ? currentPrice * 1.10
              : currentPrice * 0.90;

            // ── 1h change ─────────────────────────────────────────────────
            let change1h = 0;
            if (timeframe === "5m" && closes.length > 12) {
              change1h = ((currentPrice - closes[closes.length - 13]) / closes[closes.length - 13]) * 100;
            } else if (timeframe === "15m" && closes.length > 4) {
              change1h = ((currentPrice - closes[closes.length - 5]) / closes[closes.length - 5]) * 100;
            } else if (timeframe === "30m" && closes.length > 2) {
              change1h = ((currentPrice - closes[closes.length - 3]) / closes[closes.length - 3]) * 100;
            } else if (timeframe === "1h" && closes.length > 1) {
              change1h = ((currentPrice - closes[closes.length - 2]) / closes[closes.length - 2]) * 100;
            }

            // ── Volatility score (using Binance daily klines) ─────────────
            const dailyData = await fetchBinanceKlines(pair.symbol, "1d");
            const volMetric = calculateVolatilityScore(
              dailyData, currentPrice, quoteVol, change24h,
            );

            // ── Crossover timestamp ───────────────────────────────────────
            const crossoverTimestamp = klines[alignment.index]?.[0] ?? now;

            // ── Coin metadata (CoinGecko enrichment, best-effort) ─────────
            const rawSymbol = pair.symbol.replace("USDT", "");
            const hardcoded = BINANCE_TO_COINGECKO[pair.symbol];
            const dynamic = findCoinMetadata(rawSymbol);

            const finalName =
              dynamic?.name ??
              (hardcoded?.id
                ? hardcoded.id
                  .split("-")
                  .map(w => w.charAt(0).toUpperCase() + w.slice(1))
                  .join(" ")
                : rawSymbol);
            const finalImage = dynamic?.image ?? hardcoded?.image ?? "";

            // ── Build signal ──────────────────────────────────────────────
            return {
              coinId: pair.symbol,
              symbol: rawSymbol,
              name: finalName,
              image: finalImage,
              signalType: alignment.type,
              signalName,
              timeframe,
              score,
              price: currentPrice,
              currentPrice,
              change1h,
              change24h,
              change7d: 0,
              volume24h: quoteVol,
              marketCap: 0,
              timestamp: now,
              crossoverTimestamp,
              candlesAgo: alignment.candlesAgo,
              entryPrice,
              stopLoss,
              takeProfit,
              volatility: volMetric.score,
              volatilityTooltip: volMetric.tooltip,
              formula: `EMA7=${ema7Val.toFixed(4)} | EMA25=${ema25Val.toFixed(4)} | EMA99=${ema99Val.toFixed(4)} | Strategy: 7-25-99 | Binance Futures`,
              ema7: ema7Val,
              ema25: ema25Val,
              ema99: ema99Val,
              ema7Prev: ema7Arr[ema7Arr.length - 2] ?? 0,
              ema99Prev: ema99Arr[ema99Arr.length - 2] ?? 0,
              crossoverStrength,
            } as MASignal;
          } catch {
            return null;
          }
        }),
      );

      results.push(...batchResults);

      // Small delay between batches to stay within Binance rate limits
      if (i + BATCH < topPairs.length) {
        await new Promise(r => setTimeout(r, 100));
      }
    }

    // ── Filter & sort ──────────────────────────────────────────────────────
    const validSignals = results.filter(
      (s): s is MASignal => s !== null && s.score >= 70,
    );

    // Newest alignment first
    validSignals.sort((a, b) => b.crossoverTimestamp - a.crossoverTimestamp);

    console.log(
      `✅ [BF] ${validSignals.length} Binance Futures signals — BUY: ${validSignals.filter(s => s.signalType === "BUY").length} | SELL: ${validSignals.filter(s => s.signalType === "SELL").length}`,
    );

    // ── Cache ──────────────────────────────────────────────────────────────
    binanceSignalsCache.set(timeframe, { data: validSignals, timestamp: now });

    return validSignals;
  } catch (error) {
    console.error("❌ [BF] Error fetching Binance Futures signals:", error);
    return [];
  }
}
