/**
 * ICT / SMC Strategy Backtester
 *
 * Runs the ICT signal detection logic across historical candles for a single
 * symbol/timeframe and simulates trades using the SL/TP produced by the scanner.
 *
 * Trade logic:
 *   - Detect sweeps + FVG/OB on a sliding window up to candle[i]
 *   - Entry at OPEN of the next bar after the setup is confirmed
 *   - SL = sweep extreme ± 0.2 %; TP = opposing liquidity
 *   - Bar-by-bar walk forward; SL checked before TP
 */

import type { EMABacktestTrade, EMABacktestResult } from "./ema-backtest";

const BINANCE_FAPI = "https://fapi.binance.com/fapi/v1";

// ─── Types ────────────────────────────────────────────────────────────────────

interface Candle {
  openTime: number;
  open: number;
  high: number;
  low: number;
  close: number;
  volume: number;
}

interface SwingPoint {
  idx: number;
  price: number;
}

interface Zone {
  high: number;
  low: number;
}

interface Setup {
  direction: "BULLISH" | "BEARISH";
  entryHigh: number;
  entryLow: number;
  stopLoss: number;
  takeProfit: number;
  signalIdx: number; // candle index where the setup was confirmed
}

// ─── Constants (mirrors ict.ts) ───────────────────────────────────────────────

const PIVOT_PERIOD = 3;
const EQUAL_THRESHOLD = 0.003;
const SWEEP_LOOKBACK = 10;
const INVALIDATION_CANDLES = 6;
const MIN_RR = 1.5;

// ─── Candle fetching ──────────────────────────────────────────────────────────

async function fetchCandles(symbol: string, interval: string, limit: number): Promise<Candle[]> {
  const bSymbol = symbol.endsWith("USDT") ? symbol : `${symbol}USDT`;
  try {
    const res = await fetch(
      `${BINANCE_FAPI}/klines?symbol=${bSymbol}&interval=${interval}&limit=${limit}`,
      { cache: "no-store" },
    );
    if (!res.ok) return [];
    const raw: [number, string, string, string, string, string, ...unknown[]][] = await res.json();
    return raw.map(k => ({
      openTime: k[0],
      open: parseFloat(k[1]),
      high: parseFloat(k[2]),
      low: parseFloat(k[3]),
      close: parseFloat(k[4]),
      volume: parseFloat(k[5]),
    }));
  } catch {
    return [];
  }
}

// ─── Pivot helpers ────────────────────────────────────────────────────────────

function findPivotHighs(candles: Candle[]): SwingPoint[] {
  const result: SwingPoint[] = [];
  for (let i = PIVOT_PERIOD; i < candles.length - PIVOT_PERIOD; i++) {
    const h = candles[i].high;
    let ok = true;
    for (let j = i - PIVOT_PERIOD; j <= i + PIVOT_PERIOD; j++) {
      if (j !== i && candles[j].high >= h) { ok = false; break; }
    }
    if (ok) result.push({ idx: i, price: h });
  }
  return result;
}

function findPivotLows(candles: Candle[]): SwingPoint[] {
  const result: SwingPoint[] = [];
  for (let i = PIVOT_PERIOD; i < candles.length - PIVOT_PERIOD; i++) {
    const l = candles[i].low;
    let ok = true;
    for (let j = i - PIVOT_PERIOD; j <= i + PIVOT_PERIOD; j++) {
      if (j !== i && candles[j].low <= l) { ok = false; break; }
    }
    if (ok) result.push({ idx: i, price: l });
  }
  return result;
}

// ─── Market structure ─────────────────────────────────────────────────────────

function detectStructure(
  highs: SwingPoint[],
  lows: SwingPoint[],
): "BULLISH" | "BEARISH" | "RANGING" {
  if (highs.length < 2 || lows.length < 2) return "RANGING";
  const lastH = highs.slice(-3);
  const lastL = lows.slice(-3);
  const hh = lastH.every((h, i) => i === 0 || h.price > lastH[i - 1].price);
  const hl = lastL.every((l, i) => i === 0 || l.price > lastL[i - 1].price);
  const lh = lastH.every((h, i) => i === 0 || h.price < lastH[i - 1].price);
  const ll = lastL.every((l, i) => i === 0 || l.price < lastL[i - 1].price);
  if (hh && hl) return "BULLISH";
  if (lh && ll) return "BEARISH";
  return "RANGING";
}

// ─── FVG ──────────────────────────────────────────────────────────────────────

function findFVG(candles: Candle[], sweepIdx: number, dir: "BULLISH" | "BEARISH"): Zone | null {
  const start = Math.max(0, sweepIdx - 2);
  const end = Math.min(candles.length - 3, sweepIdx + 5);
  for (let i = start; i <= end; i++) {
    const c1 = candles[i], c3 = candles[i + 2];
    if (!c1 || !c3) continue;
    if (dir === "BULLISH" && c1.high < c3.low) return { high: c3.low, low: c1.high };
    if (dir === "BEARISH" && c1.low > c3.high) return { high: c1.low, low: c3.high };
  }
  return null;
}

// ─── Order Block ──────────────────────────────────────────────────────────────

function findOB(candles: Candle[], sweepIdx: number, dir: "BULLISH" | "BEARISH"): Zone | null {
  const start = Math.max(0, sweepIdx - 4);
  for (let i = sweepIdx; i >= start; i--) {
    const c = candles[i], next = candles[i + 1];
    if (!c || !next) continue;
    const body = Math.abs(c.close - c.open);
    const range = c.high - c.low;
    if (range <= 0 || body / range < 0.25) continue;
    if (dir === "BULLISH" && c.close < c.open && next.close > c.open * 0.998)
      return { high: c.open, low: c.close };
    if (dir === "BEARISH" && c.close > c.open && next.close < c.open * 1.002)
      return { high: c.close, low: c.open };
  }
  return null;
}

// ─── Opposing liquidity (TP target) ──────────────────────────────────────────

function findTP(
  candles: Candle[],
  highs: SwingPoint[],
  lows: SwingPoint[],
  dir: "BULLISH" | "BEARISH",
  currentPrice: number,
  sessionLen: number,
): number {
  if (dir === "BULLISH") {
    const above = highs.filter(h => h.price > currentPrice * 1.004);
    if (above.length) return Math.min(...above.map(h => h.price));
    return Math.max(...candles.slice(-sessionLen).map(c => c.high));
  } else {
    const below = lows.filter(l => l.price < currentPrice * 0.996);
    if (below.length) return Math.max(...below.map(l => l.price));
    return Math.min(...candles.slice(-sessionLen).map(c => c.low));
  }
}

const SESSION_CANDLES: Record<string, number> = {
  "5m": 288, "15m": 96, "30m": 48, "1h": 24, "4h": 6, "1d": 7,
};

// ─── Detect one setup from a window ending at windowEnd (exclusive) ───────────

function detectSetup(candles: Candle[], windowEnd: number, sessionLen: number): Setup | null {
  const slice = candles.slice(0, windowEnd);
  if (slice.length < 80) return null;

  const pivotHighs = findPivotHighs(slice);
  const pivotLows = findPivotLows(slice);
  const structure = detectStructure(pivotHighs, pivotLows);
  if (structure === "RANGING") return null;

  const totalLen = slice.length;
  const searchStart = Math.max(0, totalLen - SWEEP_LOOKBACK);

  // Build liquidity levels (equal highs/lows + session extremes)
  type LiqType = "EQUAL_HIGHS" | "EQUAL_LOWS" | "SESSION_HIGH" | "SESSION_LOW";
  interface Level { type: LiqType; price: number; }
  const levels: Level[] = [];

  for (let i = 0; i < pivotHighs.length; i++) {
    for (let j = i + 1; j < pivotHighs.length; j++) {
      const diff = Math.abs(pivotHighs[i].price - pivotHighs[j].price) / pivotHighs[i].price;
      if (diff < EQUAL_THRESHOLD) {
        const avg = (pivotHighs[i].price + pivotHighs[j].price) / 2;
        if (!levels.some(l => l.type === "EQUAL_HIGHS" && Math.abs(l.price - avg) / avg < EQUAL_THRESHOLD))
          levels.push({ type: "EQUAL_HIGHS", price: avg });
      }
    }
  }
  for (let i = 0; i < pivotLows.length; i++) {
    for (let j = i + 1; j < pivotLows.length; j++) {
      const diff = Math.abs(pivotLows[i].price - pivotLows[j].price) / pivotLows[i].price;
      if (diff < EQUAL_THRESHOLD) {
        const avg = (pivotLows[i].price + pivotLows[j].price) / 2;
        if (!levels.some(l => l.type === "EQUAL_LOWS" && Math.abs(l.price - avg) / avg < EQUAL_THRESHOLD))
          levels.push({ type: "EQUAL_LOWS", price: avg });
      }
    }
  }
  const session = slice.slice(-sessionLen);
  levels.push({ type: "SESSION_HIGH", price: Math.max(...session.map(c => c.high)) });
  levels.push({ type: "SESSION_LOW", price: Math.min(...session.map(c => c.low)) });

  // Find sweeps
  for (let i = searchStart; i < totalLen - 1; i++) {
    const c = slice[i];
    const candlesSince = totalLen - 1 - i;
    if (candlesSince > INVALIDATION_CANDLES) continue;

    for (const level of levels) {
      let sweepDir: "BULLISH" | "BEARISH" | null = null;
      let sweepExtreme = 0;

      if (structure === "BULLISH" &&
          (level.type === "EQUAL_LOWS" || level.type === "SESSION_LOW") &&
          c.low < level.price && c.close > level.price) {
        sweepDir = "BULLISH";
        sweepExtreme = c.low;
      } else if (structure === "BEARISH" &&
          (level.type === "EQUAL_HIGHS" || level.type === "SESSION_HIGH") &&
          c.high > level.price && c.close < level.price) {
        sweepDir = "BEARISH";
        sweepExtreme = c.high;
      }

      if (!sweepDir) continue;

      const fvg = findFVG(slice, i, sweepDir);
      const ob = findOB(slice, i, sweepDir);
      if (!fvg && !ob) continue;

      let entryHigh: number, entryLow: number;
      if (fvg && ob) {
        entryHigh = Math.max(fvg.high, ob.high);
        entryLow = Math.min(fvg.low, ob.low);
      } else if (fvg) {
        entryHigh = fvg.high; entryLow = fvg.low;
      } else {
        entryHigh = ob!.high; entryLow = ob!.low;
      }
      if (entryHigh <= entryLow) continue;

      const currentPrice = slice[totalLen - 1].close;
      const stopLoss = sweepDir === "BULLISH"
        ? sweepExtreme * 0.998
        : sweepExtreme * 1.002;

      const takeProfit = findTP(slice, pivotHighs, pivotLows, sweepDir, currentPrice, sessionLen);

      const entryMid = (entryHigh + entryLow) / 2;
      const risk = Math.abs(entryMid - stopLoss);
      const reward = Math.abs(takeProfit - entryMid);
      if (risk <= 0 || reward / risk < MIN_RR) continue;
      if (sweepDir === "BULLISH" && takeProfit <= currentPrice) continue;
      if (sweepDir === "BEARISH" && takeProfit >= currentPrice) continue;

      return {
        direction: sweepDir,
        entryHigh,
        entryLow,
        stopLoss,
        takeProfit,
        signalIdx: totalLen - 1, // last candle of the window = signal confirmation candle
      };
    }
  }
  return null;
}

// ─── Main export ──────────────────────────────────────────────────────────────

export async function runICTBacktest(
  symbol: string,
  timeframe: string,
  candleLimit: number,
): Promise<EMABacktestResult> {
  const interval = ["5m","15m","30m","1h","4h","1d"].includes(timeframe) ? timeframe : "1h";
  const sessionLen = SESSION_CANDLES[interval] ?? 24;
  const limit = Math.min(Math.max(candleLimit, 300), 1500);

  const candles = await fetchCandles(symbol, interval, limit);
  if (candles.length < 100) {
    return {
      timeframe: interval, candleCount: 0, coinsScanned: 1,
      totalTrades: 0, wins: 0, losses: 0, open: 0,
      winRate: 0, avgPnlPct: 0, totalPnlPct: 0,
      trades: [], coinResults: [],
    };
  }

  const trades: EMABacktestTrade[] = [];
  const MIN_WINDOW = 80;
  // Slide a window: detect setup at each candle position, then simulate
  // Use a step of 1 but skip forward after a trade entry to avoid overlapping signals
  let i = MIN_WINDOW;
  while (i < candles.length - 1) {
    const setup = detectSetup(candles, i + 1, sessionLen);
    if (!setup) { i++; continue; }

    // Entry at OPEN of next candle after signal
    const entryIdx = i + 1;
    if (entryIdx >= candles.length) break;

    const entryPrice = candles[entryIdx].open;
    const entryTime = candles[entryIdx].openTime;
    const dir: "LONG" | "SHORT" = setup.direction === "BULLISH" ? "LONG" : "SHORT";
    const sl = setup.stopLoss;
    const tp = setup.takeProfit;

    // Bar-by-bar walk (SL before TP)
    let result: "WIN" | "LOSS" | "OPEN" = "OPEN";
    let exitPrice: number | null = null;
    let exitTime: number | null = null;
    let duration: number | null = null;
    const maxBars = Math.min(entryIdx + 500, candles.length);

    for (let j = entryIdx; j < maxBars; j++) {
      const bar = candles[j];
      if (dir === "LONG") {
        if (bar.low <= sl) { exitPrice = sl; result = "LOSS"; }
        else if (bar.high >= tp) { exitPrice = tp; result = "WIN"; }
      } else {
        if (bar.high >= sl) { exitPrice = sl; result = "LOSS"; }
        else if (bar.low <= tp) { exitPrice = tp; result = "WIN"; }
      }
      if (result !== "OPEN") {
        exitTime = bar.openTime;
        duration = j - entryIdx + 1;
        break;
      }
    }

    let pnlPct: number | null = null;
    if (exitPrice !== null && entryPrice > 0) {
      pnlPct = dir === "LONG"
        ? ((exitPrice - entryPrice) / entryPrice) * 100
        : ((entryPrice - exitPrice) / entryPrice) * 100;
      pnlPct = Math.round(pnlPct * 100) / 100;
    }

    trades.push({
      symbol: symbol.endsWith("USDT") ? symbol : `${symbol}USDT`,
      direction: dir,
      entryTimestamp: entryTime,
      exitTimestamp: exitTime,
      entryPrice,
      exitPrice,
      pnlPct,
      durationCandles: duration,
      result,
    });

    // Jump past the entry so we don't detect the same setup repeatedly
    i = entryIdx + 1;
  }

  // Aggregate
  const completed = trades.filter(t => t.result !== "OPEN");
  const wins = completed.filter(t => t.result === "WIN");
  const losses = completed.filter(t => t.result === "LOSS");
  const open = trades.filter(t => t.result === "OPEN");
  const allPnls = completed.map(t => t.pnlPct ?? 0);
  const totalPnlPct = Math.round(allPnls.reduce((s, v) => s + v, 0) * 100) / 100;

  const sym = symbol.endsWith("USDT") ? symbol : `${symbol}USDT`;
  const coinResults = trades.length > 0 ? [{
    symbol: sym,
    trades: trades.length,
    wins: wins.length,
    losses: losses.length,
    winRate: completed.length > 0 ? Math.round((wins.length / completed.length) * 1000) / 10 : 0,
    totalPnlPct,
    avgPnlPct: completed.length > 0 ? Math.round((totalPnlPct / completed.length) * 100) / 100 : 0,
    bestTrade: allPnls.length > 0 ? Math.round(Math.max(...allPnls) * 100) / 100 : 0,
    worstTrade: allPnls.length > 0 ? Math.round(Math.min(...allPnls) * 100) / 100 : 0,
  }] : [];

  return {
    timeframe: interval,
    candleCount: candles.length,
    coinsScanned: 1,
    totalTrades: trades.length,
    wins: wins.length,
    losses: losses.length,
    open: open.length,
    winRate: completed.length > 0 ? Math.round((wins.length / completed.length) * 1000) / 10 : 0,
    avgPnlPct: completed.length > 0 ? Math.round((totalPnlPct / completed.length) * 100) / 100 : 0,
    totalPnlPct,
    trades,
    coinResults,
  };
}
