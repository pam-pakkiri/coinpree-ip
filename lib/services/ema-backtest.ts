/**
 * Triple EMA (7/25/99) Crossover Strategy Backtester
 *
 * Runs the exact same formula as the live Binance/CoinGecko scanner
 * across historical candle data for the top N coins.
 *
 * Trade logic:
 *   LONG: enter at NEXT bar open after BUY crossover, exit at NEXT bar open after opposing signal
 *   SHORT: enter at NEXT bar open after SELL crossover, exit at NEXT bar open after opposing signal
 */

const BINANCE_FAPI_BASE = "https://fapi.binance.com/fapi/v1";

const STABLECOINS = new Set([
  "USDC","BUSD","TUSD","USDP","FDUSD","DAI","UST","USDD","GUSD","PAXG","EUR", "USDT"
]);

// ─── Types ─────────────────────────────────────────────────────────────────

interface RawKline {
  0: number; // openTime
  4: string; // close
  1: string; // open
}

export interface EMABacktestTrade {
  symbol: string;
  direction: "LONG" | "SHORT";
  entryTimestamp: number;
  exitTimestamp: number | null;
  entryPrice: number;
  exitPrice: number | null;
  pnlPct: number | null;
  durationCandles: number | null;
  result: "WIN" | "LOSS" | "OPEN";
}

export interface EMABacktestCoinResult {
  symbol: string;
  trades: number;
  wins: number;
  losses: number;
  winRate: number;
  totalPnlPct: number;
  avgPnlPct: number;
  bestTrade: number;
  worstTrade: number;
}

export interface EMABacktestResult {
  timeframe: string;
  candleCount: number;
  coinsScanned: number;
  totalTrades: number;
  wins: number;
  losses: number;
  open: number;
  winRate: number;
  avgPnlPct: number;
  totalPnlPct: number;
  trades: EMABacktestTrade[];
  coinResults: EMABacktestCoinResult[];
}

// ─── EMA calculation ───────────────────────────────────────────────────────

function calcEMA(prices: number[], period: number): number[] {
  const k = 2 / (period + 1);
  const emas: number[] = new Array(prices.length).fill(NaN);
  if (prices.length < period) return emas;
  // Bootstrap with SMA
  let prev = prices.slice(0, period).reduce((a, b) => a + b, 0) / period;
  emas[period - 1] = prev;
  for (let i = period; i < prices.length; i++) {
    prev = prices[i] * k + prev * (1 - k);
    emas[i] = prev;
  }
  return emas;
}

// ─── Crossover detection — exact same logic as live scanner ───────────────

function detectCrossovers(
  closes: number[],
  openTimes: number[],
  opens: number[],
): Array<{ type: "BUY" | "SELL"; idx: number; price: number; timestamp: number }> {
  const ema7 = calcEMA(closes, 7);
  const ema25 = calcEMA(closes, 25);
  const ema99 = calcEMA(closes, 99);

  const signals = [];
  // Need at least 100 bars for EMA99 to stabilize
  for (let i = 100; i < closes.length - 1; i++) {
    const [a7, a25, a99, p7, p25] = [ema7[i], ema25[i], ema99[i], ema7[i-1], ema25[i-1]];
    if (isNaN(a7) || isNaN(a25) || isNaN(a99) || isNaN(p7) || isNaN(p25)) continue;

    // BUY: EMA7 crosses above EMA25 AND EMA25 > EMA99
    if (a7 > a25 && p7 <= p25 && a25 > a99) {
      // Entry at next bar's OPEN for realistic filling
      signals.push({ type: "BUY" as const, idx: i + 1, price: opens[i+1], timestamp: openTimes[i + 1] });
    }
    // SELL: EMA7 crosses below EMA25 AND EMA25 < EMA99
    if (a7 < a25 && p7 >= p25 && a25 < a99) {
      signals.push({ type: "SELL" as const, idx: i + 1, price: opens[i+1], timestamp: openTimes[i + 1] });
    }
  }
  return signals;
}

// ─── Simulate trades for one coin ─────────────────────────────────────────

function simulateCoin(
  symbol: string,
  closes: number[],
  openTimes: number[],
  opens: number[],
): EMABacktestTrade[] {
  const signals = detectCrossovers(closes, openTimes, opens);
  if (signals.length === 0) return [];

  const trades: EMABacktestTrade[] = [];

  for (let i = 0; i < signals.length; i++) {
    const entry = signals[i];
    // Look for the next opposing signal as exit
    const exit = signals.slice(i + 1).find(s =>
      (entry.type === "BUY" && s.type === "SELL") ||
      (entry.type === "SELL" && s.type === "BUY"),
    );

    const direction = entry.type === "BUY" ? "LONG" : "SHORT";
    const entryPrice = entry.price;
    const exitPrice = exit?.price ?? null;
    const durationCandles = exit ? exit.idx - entry.idx : null;

    let pnlPct: number | null = null;
    let result: "WIN" | "LOSS" | "OPEN" = "OPEN";

    if (exitPrice !== null && entryPrice > 0) {
      pnlPct = direction === "LONG"
        ? ((exitPrice - entryPrice) / entryPrice) * 100
        : ((entryPrice - exitPrice) / entryPrice) * 100;
      result = pnlPct >= 0 ? "WIN" : "LOSS";
      pnlPct = Math.round(pnlPct * 100) / 100;
    }

    trades.push({
      symbol,
      direction,
      entryTimestamp: entry.timestamp,
      exitTimestamp: exit?.timestamp ?? null,
      entryPrice,
      exitPrice,
      pnlPct,
      durationCandles,
      result,
    });
  }

  return trades;
}

// ─── Main backtest ─────────────────────────────────────────────────────────

export async function runEMABacktest(
  timeframe: string,
  coinCount: number,
  candleLimit: number,
): Promise<EMABacktestResult> {
  const interval = ["5m","15m","30m","1h","4h","1d"].includes(timeframe) ? timeframe : "1h";

  // Fetch top pairs by volume
  const tickerRes = await fetch(`${BINANCE_FAPI_BASE}/ticker/24hr`, { cache: "no-store" });
  if (!tickerRes.ok) throw new Error(`Ticker fetch failed: ${tickerRes.status}`);

  const allTickers = await tickerRes.json() as { symbol: string; quoteVolume: string }[];
  const pairs = allTickers
    .filter(t => {
      if (!t.symbol.endsWith("USDT")) return false;
      const base = t.symbol.replace("USDT", "");
      if (STABLECOINS.has(base)) return false;
      return parseFloat(t.quoteVolume) > 10_000_000;
    })
    .sort((a, b) => parseFloat(b.quoteVolume) - parseFloat(a.quoteVolume))
    .slice(0, Math.min(coinCount, 200)) // Cap at 200 to prevent timeout
    .map(t => t.symbol);

  // Fetch klines in batches of 10
  const BATCH = 10;
  const allTrades: EMABacktestTrade[] = [];

  for (let b = 0; b < pairs.length; b += BATCH) {
    const batch = pairs.slice(b, b + BATCH);

    const batchTrades = await Promise.all(
      batch.map(async symbol => {
        try {
          const res = await fetch(
            `${BINANCE_FAPI_BASE}/klines?symbol=${symbol}&interval=${interval}&limit=${candleLimit}`,
            { cache: "no-store" },
          );
          if (!res.ok) return [];
          const rawAll: any[][] = await res.json();
          // Strip the last (open/in-progress) candle so crossovers only fire on confirmed closes
          const raw = rawAll.slice(0, -1);
          if (raw.length < 110) return [];

          const closes = raw.map(k => parseFloat(k[4]));
          const opens = raw.map(k => parseFloat(k[1]));
          const openTimes = raw.map(k => k[0]);
          return simulateCoin(symbol, closes, openTimes, opens);
        } catch (err) {
          console.warn(`[EMA Backtest] Failed for ${symbol}:`, err);
          return [];
        }
      }),
    );

    for (const trades of batchTrades) allTrades.push(...trades);
    if (b + BATCH < pairs.length) {
       await new Promise(r => setTimeout(r, 400)); // Rate limit protection
    }
  }

  // Deduplicate and Sort all trades by entry time
  allTrades.sort((a, b) => a.entryTimestamp - b.entryTimestamp);

  // Build per-coin summary
  const coinMap = new Map<string, EMABacktestTrade[]>();
  for (const t of allTrades) {
    if (!coinMap.has(t.symbol)) coinMap.set(t.symbol, []);
    coinMap.get(t.symbol)!.push(t);
  }

  const coinResults: EMABacktestCoinResult[] = [];
  for (const [symbol, trades] of coinMap) {
    const completed = trades.filter(t => t.result !== "OPEN");
    const wins = completed.filter(t => t.result === "WIN");
    const pnls = completed.map(t => t.pnlPct ?? 0);
    const totalPnl = pnls.reduce((s, v) => s + v, 0);
    coinResults.push({
      symbol,
      trades: trades.length,
      wins: wins.length,
      losses: completed.length - wins.length,
      winRate: completed.length > 0 ? Math.round((wins.length / completed.length) * 1000) / 10 : 0,
      totalPnlPct: Math.round(totalPnl * 100) / 100,
      avgPnlPct: completed.length > 0 ? Math.round((totalPnl / completed.length) * 100) / 100 : 0,
      bestTrade: pnls.length > 0 ? Math.round(Math.max(...pnls) * 100) / 100 : 0,
      worstTrade: pnls.length > 0 ? Math.round(Math.min(...pnls) * 100) / 100 : 0,
    });
  }
  coinResults.sort((a, b) => b.totalPnlPct - a.totalPnlPct);

  // Aggregate stats
  const completed = allTrades.filter(t => t.result !== "OPEN");
  const wins = allTrades.filter(t => t.result === "WIN");
  const losses = allTrades.filter(t => t.result === "LOSS");
  const open = allTrades.filter(t => t.result === "OPEN");
  const allPnls = completed.map(t => t.pnlPct ?? 0);
  const totalPnlPct = allPnls.reduce((s, v) => s + v, 0);

  return {
    timeframe: interval,
    candleCount: candleLimit,
    coinsScanned: pairs.length,
    totalTrades: allTrades.length,
    wins: wins.length,
    losses: losses.length,
    open: open.length,
    winRate: completed.length > 0 ? Math.round((wins.length / completed.length) * 1000) / 10 : 0,
    avgPnlPct: completed.length > 0 ? Math.round((totalPnlPct / completed.length) * 100) / 100 : 0,
    totalPnlPct: Math.round(totalPnlPct * 100) / 100,
    trades: allTrades,
    coinResults,
  };
}
