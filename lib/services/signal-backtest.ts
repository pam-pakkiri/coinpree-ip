/**
 * Signal-based backtester — Real Binance OHLCV · ATR or DB-based SL/TP · Bar-by-bar walk
 *
 * For each DB signal:
 *   1. Enter at the OPEN of the next candle after the signal timestamp
 *   2. Compute ATR(14) from the 14 candles before entry
 *   3. SL/TP: Use DB values if available (non-zero), else fall back to ATR multipliers
 *   4. Walk forward bar-by-bar (up to maxForwardBars)
 *      SL checked before TP (worst-case). First touch exits the trade.
 */

import type { DbSignal } from "@/lib/db";
import type { EMABacktestTrade } from "./ema-backtest";

const BINANCE_FAPI = "https://fapi.binance.com/fapi/v1";
const ATR_PERIOD = 14;

interface Candle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
}

// ─── ATR (simple average of True Range) ──────────────────────────────────────

function calcATR(candles: Candle[]): number {
  if (candles.length < 2) return 0;
  let sum = 0;
  for (let i = 1; i < candles.length; i++) {
    const c = candles[i];
    const p = candles[i - 1];
    sum += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
  }
  return sum / (candles.length - 1);
}

// ─── Fetch klines for one symbol ─────────────────────────────────────────────

async function fetchCandles(symbol: string, interval: string): Promise<Candle[]> {
  try {
    // Robust symbol formatting for Binance Futures (must have USDT subset)
    const bSymbol = symbol.endsWith("USDT") ? symbol : `${symbol}USDT`;
    
    const res = await fetch(
      `${BINANCE_FAPI}/klines?symbol=${bSymbol}&interval=${interval}&limit=1500`,
      { cache: "no-store" },
    );
    if (!res.ok) {
      if (res.status === 400) {
        // Try without modification if it failed (some symbols might be different)
        const res2 = await fetch(
          `${BINANCE_FAPI}/klines?symbol=${symbol}&interval=${interval}&limit=1500`,
          { cache: "no-store" },
        );
        if (!res2.ok) return [];
        const raw: [number, string, string, string, string, ...unknown[]][] = await res2.json();
        return raw.map(k => ({
          openTime: k[0],
          open: parseFloat(k[1]),
          high: parseFloat(k[2]),
          low: parseFloat(k[3]),
          close: parseFloat(k[4]),
        }));
      }
      return [];
    }
    const raw: [number, string, string, string, string, ...unknown[]][] = await res.json();
    return raw.map(k => ({
      openTime: k[0],
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
    }));
  } catch (err) {
    console.error(`[Backtest] Fetch failed for ${symbol}:`, err);
    return [];
  }
}

// ─── Simulate one signal against a candle array ───────────────────────────────

function simulateSignal(
  sig: DbSignal,
  candles: Candle[],
  opts: { slMult: number; tpMult: number; maxForwardBars: number },
): EMABacktestTrade | null {
  const { slMult, tpMult, maxForwardBars } = opts;

  const dir: "LONG" | "SHORT" =
    sig.signal_type === "BUY" || sig.signal_type === "LONG" ? "LONG" : "SHORT";

  // Find the candle at or after signal timestamp
  let sigIdx = candles.findIndex(c => c.openTime >= sig.crossover_timestamp);

  // If signal is slightly older than history but within reach, fallback to using the first candle as entry
  if (sigIdx < 0) {
    // If crossover is very old, findIndex is -1. Check if the gap is reasonably small.
    const gapMs = sig.crossover_timestamp - candles[0].openTime;
    if (Math.abs(gapMs) < 60_000 * 60 * 24) { // within 24h
       sigIdx = 0;
    } else {
       return null;
    }
  }

  // If sigIdx is at the very end of history, we can't entry next candle
  if (sigIdx >= candles.length - 1) return null;

  // Entry at OPEN of the next bar after signal detection
  const entryIdx = sigIdx + 1;
  const entryPrice = candles[entryIdx].open;
  const entryTime = candles[entryIdx].openTime;

  // ATR from the 14 candles before entry (up to the signal candle)
  const atrCandles = candles.slice(Math.max(0, sigIdx - ATR_PERIOD), sigIdx + 1);
  let atr = calcATR(atrCandles);

  // Final SL/TP logic:
  // 1. If DB has non-zero SL/TP (like from ICT strategy), use them.
  // 2. Otherwise use ATR multipliers.
  let sl = sig.stop_loss || 0;
  let tp = sig.take_profit || 0;

  if (sl === 0 || tp === 0) {
    if (atr <= 0) atr = entryPrice * 0.015; // 1.5% fixed fallback
    sl = dir === "LONG" ? entryPrice - slMult * atr : entryPrice + slMult * atr;
    tp = dir === "LONG" ? entryPrice + tpMult * atr : entryPrice - tpMult * atr;
  }

  // Bar-by-bar walk (SL checked before TP — worst case)
  let exitPrice: number | null = null;
  let exitTimestamp: number | null = null;
  let durationBars: number | null = null;
  let result: "WIN" | "LOSS" | "OPEN" = "OPEN";

  const walkEnd = Math.min(entryIdx + maxForwardBars, candles.length);
  for (let j = entryIdx; j < walkEnd; j++) {
    const bar = candles[j];
    if (dir === "LONG") {
      if (bar.low <= sl) { exitPrice = sl; result = "LOSS"; }
      else if (bar.high >= tp) { exitPrice = tp; result = "WIN"; }
    } else {
      if (bar.high >= sl) { exitPrice = sl; result = "LOSS"; }
      else if (bar.low <= tp) { exitPrice = tp; result = "WIN"; }
    }
    if (result !== "OPEN") {
      exitTimestamp = bar.openTime;
      durationBars = j - entryIdx + 1;
      break;
    }
  }

  let pnlPct: number | null = null;
  if (exitPrice !== null) {
    pnlPct = dir === "LONG"
      ? ((exitPrice - entryPrice) / entryPrice) * 100
      : ((entryPrice - exitPrice) / entryPrice) * 100;
    pnlPct = Math.round(pnlPct * 100) / 100;
  }

  return {
    symbol: sig.symbol,
    direction: dir,
    entryTimestamp: entryTime,
    exitTimestamp,
    entryPrice,
    exitPrice,
    pnlPct,
    durationCandles: durationBars,
    result,
  };
}

// ─── Main export ──────────────────────────────────────────────────────────────

export async function runSignalBacktest(
  signals: DbSignal[],
  opts: {
    slMult?: number;
    tpMult?: number;
    maxForwardBars?: number;
  } = {},
): Promise<EMABacktestTrade[]> {
  const slMult = opts.slMult ?? 2;
  const tpMult = opts.tpMult ?? 3;
  const maxForwardBars = opts.maxForwardBars ?? 500;

  // Group by symbol + timeframe
  const groups = new Map<string, DbSignal[]>();
  for (const sig of signals) {
    const key = `${sig.symbol}::${sig.timeframe}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key)!.push(sig);
  }

  const allTrades: EMABacktestTrade[] = [];
  const groupArr = [...groups.entries()];

  // Process in batches of 5 to respect Binance rate limits
  const BATCH = 5;
  for (let b = 0; b < groupArr.length; b += BATCH) {
    const batch = groupArr.slice(b, b + BATCH);

    const batchTrades = await Promise.all(
      batch.map(async ([key, sigs]) => {
        const [symbol, timeframe] = key.split("::");
        const trades: EMABacktestTrade[] = [];
        try {
          const candles = await fetchCandles(symbol, timeframe);
          if (candles.length < ATR_PERIOD + 2) return [];
          for (const sig of sigs) {
            const trade = simulateSignal(sig, candles, { slMult, tpMult, maxForwardBars });
            if (trade) trades.push(trade);
          }
        } catch (err) {
           console.error(`[Backtest] Failed group ${key}:`, err);
        }
        return trades;
      }),
    );

    for (const bt of batchTrades) allTrades.push(...bt);
    
    // Slight pause between batches
    if (b + BATCH < groupArr.length) {
      await new Promise(r => setTimeout(r, 300));
    }
  }

  return allTrades.sort((a, b) => a.entryTimestamp - b.entryTimestamp);
}
