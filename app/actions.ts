"use server";

import { calculateCoingeckoSignals } from "@/lib/services/coingecko";
import { getICTSignals } from "@/lib/services/ict";
import { runICTBacktest } from "@/lib/services/ict-backtest";

import { runSignalBacktest } from "@/lib/services/signal-backtest";
import {
  upsertSignals, exportCsv, querySignals, queryDistinctSymbols,
  saveBacktestRun, queryBacktestRuns, getBacktestRun, deleteBacktestRun,
  exportBacktestRunCsv, exportBacktestRunCsvAll, updateBacktestRunTrades,
} from "@/lib/db";
import type { DbBacktestRun } from "@/lib/db";
import type { EMABacktestTrade, EMABacktestResult } from "@/lib/services/ema-backtest";

const ALL_TIMEFRAMES = ["5m", "15m", "30m", "1h", "4h", "1d"];

/**
 * Scans ALL timeframes in parallel and returns every signal combined.
 * Each timeframe's results are also persisted to SQLite.
 */
export async function getBinanceFuturesSignalsAction(timeframe: string = "1h") {
  try {
    const { getBinanceFuturesSignals } = await import("@/lib/services/binance");

    const tfsToScan = timeframe === "all" ? ALL_TIMEFRAMES : [timeframe];
    const allResults: Awaited<ReturnType<typeof getBinanceFuturesSignals>>[] = [];

    // Scan timeframes sequentially — parallel would trigger Binance 418 IP ban
    for (const tf of tfsToScan) {
      try {
        const sigs = await getBinanceFuturesSignals(tf);
        allResults.push(sigs);
      } catch (err) {
        console.warn(`⚠️ [BF] Scan failed for ${tf}:`, err);
        allResults.push([]);
      }
    }

    // Flatten, deduplicate by entryId, persist to DB
    const seen = new Set<string>();
    const allSignals: Awaited<ReturnType<typeof getBinanceFuturesSignals>> = [];

    for (const signals of allResults) {
      for (const sig of signals) {
        const id = `${sig.coinId}::${sig.signalType}::${sig.timeframe}::${sig.crossoverTimestamp}`;
        if (seen.has(id)) continue;
        seen.add(id);
        allSignals.push(sig);
      }
    }

    if (allSignals.length > 0) {
      try {
        const inserted = upsertSignals(allSignals, "binance");
        if (inserted > 0) console.log(`💾 [DB] Saved ${inserted} new Binance signals (${timeframe})`);
      } catch (dbErr) {
        console.warn("⚠️ [DB] Binance upsert failed:", dbErr);
      }
    }

    return allSignals;
  } catch (error) {
    console.error("Error fetching Binance signals:", error);
    return [];
  }
}

/**
 * Get CoinGecko signals + persist new ones to SQLite.
 * Passing timeframe="all" scans every timeframe sequentially.
 */
export async function getCoingeckoSignalsAction(timeframe: string = "1h") {
  try {
    const tfsToScan = timeframe === "all" ? ALL_TIMEFRAMES : [timeframe];
    const allResults: Awaited<ReturnType<typeof calculateCoingeckoSignals>>[] = [];

    for (const tf of tfsToScan) {
      try {
        const sigs = await calculateCoingeckoSignals(tf);
        allResults.push(sigs);
      } catch (err) {
        console.warn(`⚠️ [CG] Scan failed for ${tf}:`, err);
        allResults.push([]);
      }
    }

    // Flatten and deduplicate
    const seen = new Set<string>();
    const allSignals: Awaited<ReturnType<typeof calculateCoingeckoSignals>> = [];
    for (const signals of allResults) {
      for (const sig of signals) {
        const id = `${sig.coinId}::${sig.signalType}::${sig.timeframe}::${sig.crossoverTimestamp}`;
        if (seen.has(id)) continue;
        seen.add(id);
        allSignals.push(sig);
      }
    }

    if (allSignals.length > 0) {
      try {
        const inserted = upsertSignals(allSignals, "coingecko");
        if (inserted > 0) console.log(`💾 [DB] Saved ${inserted} new CoinGecko signals (${timeframe})`);
      } catch (dbErr) {
        console.warn("⚠️ [DB] CoinGecko upsert failed:", dbErr);
      }
    }

    return allSignals;
  } catch (error) {
    console.error("Error fetching CoinGecko signals:", error);
    return [];
  }
}

/**
 * Get ICT / SMC signals — scans ALL timeframes sequentially, returns combined
 */
export async function getICTSignalsAction(timeframe: string = "1h") {
  try {
    const tfsToScan = timeframe === "all" ? ALL_TIMEFRAMES : [timeframe];
    const allResults: Awaited<ReturnType<typeof getICTSignals>>[] = [];

    for (const tf of tfsToScan) {
      try {
        const sigs = await getICTSignals(tf);
        allResults.push(sigs);
      } catch (err) {
        console.warn(`⚠️ [ICT] Scan failed for ${tf}:`, err);
        allResults.push([]);
      }
    }

    // Flatten and deduplicate by coinId::signalType::timeframe::sweepTimestamp
    const seen = new Set<string>();
    const allSignals: Awaited<ReturnType<typeof getICTSignals>> = [];
    for (const signals of allResults) {
      for (const sig of signals) {
        const id = `${sig.coinId}::${sig.signalType}::${sig.timeframe}::${sig.sweepTimestamp}`;
        if (seen.has(id)) continue;
        seen.add(id);
        allSignals.push(sig);
      }
    }

    // Persist ICT signals to DB
    if (allSignals.length > 0) {
      try {
        const mapped = allSignals.map(s => ({
          coinId: s.coinId,
          symbol: s.symbol,
          name: s.name,
          image: s.image,
          signalType: s.signalType,
          signalName: s.setupType,
          timeframe: s.timeframe,
          score: s.score,
          price: s.currentPrice,
          crossoverTimestamp: s.sweepTimestamp,
          candlesAgo: s.candlesSinceSweep,
          stopLoss: s.stopLoss,
          takeProfit: s.takeProfit,
          volatility: 0,
          formula: s.formula,
          ema7: 0,
          ema25: 0,
          ema99: 0,
          crossoverStrength: s.riskReward,
          change1h: 0,
          change24h: s.change24h,
          volume24h: s.volume24h,
          marketCap: 0,
        }));
        const inserted = upsertSignals(mapped, "ict");
        if (inserted > 0) console.log(`💾 [DB] Saved ${inserted} new ICT signals (${timeframe})`);
      } catch (dbErr) {
        console.warn("⚠️ [DB] ICT upsert failed:", dbErr);
      }
    }

    return allSignals.sort((a, b) => b.score - a.score);
  } catch (error) {
    console.error("Error fetching ICT signals:", error);
    return [];
  }
}

/**
 * Backtest using historical DB signals with real Binance OHLCV data.
 *
 * Engine (signal-backtest.ts):
 *  - Entry at OPEN of next bar after signal
 *  - SL = entry ± (slMult × ATR14)
 *  - TP = entry ± (tpMult × ATR14)
 *  - Bar-by-bar walk up to maxForwardBars; SL checked before TP
 */
export async function runDbSignalBacktestAction(opts: {
  source: string;
  timeframe?: string;
  minScore?: number;
  direction?: "ALL" | "LONG" | "SHORT";
  symbolFilter?: string[];
  slMult?: number;
  tpMult?: number;
  maxForwardBars?: number;
  fromTs?: number;
  toTs?: number;
}): Promise<EMABacktestResult> {
  const {
    source, timeframe, minScore = 0, direction = "ALL", symbolFilter = [],
    slMult = 2, tpMult = 3, maxForwardBars = 500, fromTs, toTs
  } = opts;

  const dbSource = source === "all" ? undefined : source;
  const dbTf = timeframe && timeframe !== "all" ? timeframe : undefined;

  const rows = querySignals({ 
    source: dbSource, 
    timeframe: dbTf, 
    minScore, 
    fromTs, 
    toTs, 
    limit: 200_000 
  });

  // Filter by direction + symbol
  const toDir = (t: string) => (t === "BUY" || t === "LONG" ? "LONG" : t === "SELL" || t === "SHORT" ? "SHORT" : null);
  const filtered = rows.filter(r => {
    if (!toDir(r.signal_type)) return false;
    if (direction !== "ALL" && toDir(r.signal_type) !== direction) return false;
    if (symbolFilter.length > 0) {
      const base = r.symbol.replace("USDT", "").replace("PERP", "");
      if (!symbolFilter.includes(base) && !symbolFilter.includes(r.symbol)) return false;
    }
    return true;
  });

  // Run the real OHLCV ATR-based engine
  const allTrades = await runSignalBacktest(filtered, { slMult, tpMult, maxForwardBars });

  // Count unique symbol+timeframe groups scanned
  const scannedGroups = new Set(filtered.map(r => `${r.symbol}::${r.timeframe}`));

  // Build per-coin summary
  const coinMap = new Map<string, EMABacktestTrade[]>();
  for (const t of allTrades) {
    if (!coinMap.has(t.symbol)) coinMap.set(t.symbol, []);
    coinMap.get(t.symbol)!.push(t);
  }

  const coinResults = [...coinMap.entries()].map(([symbol, trades]) => {
    const completed = trades.filter(t => t.result !== "OPEN");
    const wins = completed.filter(t => t.result === "WIN");
    const pnls = completed.map(t => t.pnlPct ?? 0);
    const totalPnl = pnls.reduce((s, v) => s + v, 0);
    return {
      symbol,
      trades: trades.length,
      wins: wins.length,
      losses: completed.length - wins.length,
      winRate: completed.length > 0 ? Math.round((wins.length / completed.length) * 1000) / 10 : 0,
      totalPnlPct: Math.round(totalPnl * 100) / 100,
      avgPnlPct: completed.length > 0 ? Math.round((totalPnl / completed.length) * 100) / 100 : 0,
      bestTrade: pnls.length > 0 ? Math.round(Math.max(...pnls) * 100) / 100 : 0,
      worstTrade: pnls.length > 0 ? Math.round(Math.min(...pnls) * 100) / 100 : 0,
    };
  }).sort((a, b) => b.totalPnlPct - a.totalPnlPct);

  const completed = allTrades.filter(t => t.result !== "OPEN");
  const wins = allTrades.filter(t => t.result === "WIN");
  const losses = allTrades.filter(t => t.result === "LOSS");
  const open = allTrades.filter(t => t.result === "OPEN");
  const allPnls = completed.map(t => t.pnlPct ?? 0);
  const totalPnlPct = allPnls.reduce((s, v) => s + v, 0);

  return {
    timeframe: dbTf ?? "all",
    candleCount: maxForwardBars,
    coinsScanned: scannedGroups.size,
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



/**
 * Run ICT strategy backtest for a given symbol/timeframe
 */
export async function runICTBacktestAction(
  symbol: string,
  timeframe: string,
  candleLimit: number,
) {
  try {
    return await runICTBacktest(symbol, timeframe, candleLimit);
  } catch (error) {
    console.error("Backtest error:", error);
    throw new Error(error instanceof Error ? error.message : "Backtest failed");
  }
}

/**
 * Fetch signals directly from the database with optional filters.
 * Powers the "Signal History" page.
 */
export async function getDbSignalsAction(opts: {
  source?: string;
  timeframe?: string;
  minScore?: number;
  fromTs?: number;
  toTs?: number;
} = {}) {
  try {
    const source = opts.source === "all" ? undefined : opts.source;
    const timeframe = opts.timeframe === "all" ? undefined : opts.timeframe;
    
    return querySignals({
      ...opts,
      source,
      timeframe,
      limit: 5000 // Limit for safety, but can be increased
    });
  } catch (error) {
    console.error("Error querying DB signals:", error);
    return [];
  }
}

/**
 * Return distinct symbols stored in the DB for a given source (or all sources).
 */
export async function getDbSymbolsAction(source?: string): Promise<string[]> {
  try {
    return queryDistinctSymbols(source && source !== "all" ? source : undefined);
  } catch {
    return [];
  }
}

/**
 * Scans ALL sources × ALL timeframes sequentially and persists every signal.
 * Called from the History page "Sync" button to ensure the DB is fully populated.
 * Returns total counts stored.
 */
export async function syncAllTimeframesAction(): Promise<{ binance: number; coingecko: number; ict: number }> {
  let binanceCount = 0, coingeckoCount = 0, ictCount = 0;

  // Binance — all timeframes
  try {
    const { getBinanceFuturesSignals } = await import("@/lib/services/binance");
    for (const tf of ALL_TIMEFRAMES) {
      try {
        const sigs = await getBinanceFuturesSignals(tf);
        if (sigs.length > 0) binanceCount += upsertSignals(sigs, "binance");
      } catch { /* skip failed TF */ }
      await new Promise(r => setTimeout(r, 500)); // respect rate limits
    }
  } catch { /* ignore */ }

  // CoinGecko — all timeframes
  try {
    for (const tf of ALL_TIMEFRAMES) {
      try {
        const sigs = await calculateCoingeckoSignals(tf);
        if (sigs.length > 0) coingeckoCount += upsertSignals(sigs, "coingecko");
      } catch { /* skip */ }
    }
  } catch { /* ignore */ }

  // ICT — all timeframes
  try {
    for (const tf of ALL_TIMEFRAMES) {
      try {
        const sigs = await getICTSignals(tf);
        if (sigs.length > 0) {
          const mapped = sigs.map(s => ({
            coinId: s.coinId, symbol: s.symbol, name: s.name, image: s.image,
            signalType: s.signalType, signalName: s.setupType, timeframe: s.timeframe,
            score: s.score, price: s.currentPrice, crossoverTimestamp: s.sweepTimestamp,
            candlesAgo: s.candlesSinceSweep, stopLoss: s.stopLoss, takeProfit: s.takeProfit,
            volatility: 0, formula: s.formula, ema7: 0, ema25: 0, ema99: 0,
            crossoverStrength: s.riskReward, change1h: 0, change24h: s.change24h,
            volume24h: s.volume24h, marketCap: 0,
          }));
          ictCount += upsertSignals(mapped, "ict");
        }
      } catch { /* skip */ }
      await new Promise(r => setTimeout(r, 500));
    }
  } catch { /* ignore */ }

  return { binance: binanceCount, coingecko: coingeckoCount, ict: ictCount };
}

// ─── Backtest Run Persistence ──────────────────────────────────────────────────

export async function saveBacktestRunAction(
  run: Omit<DbBacktestRun, "id" | "created_at">,
): Promise<string> {
  return saveBacktestRun(run);
}

export async function getBacktestRunsAction(limit = 100): Promise<DbBacktestRun[]> {
  return queryBacktestRuns(limit);
}

export async function getBacktestRunAction(id: string): Promise<DbBacktestRun | null> {
  return getBacktestRun(id);
}

export async function deleteBacktestRunAction(id: string): Promise<void> {
  deleteBacktestRun(id);
}

export async function exportBacktestRunCsvAction(id: string): Promise<string> {
  return exportBacktestRunCsv(id);
}

export async function exportBacktestRunCsvAllAction(): Promise<string> {
  return exportBacktestRunCsvAll();
}

/**
 * Re-fetch candles for every OPEN trade in a saved run and attempt to resolve
 * them (hit SL or TP). Updates the run in-place and returns the updated run.
 */
export async function resolveOpenTradesAction(runId: string): Promise<DbBacktestRun | null> {
  const run = getBacktestRun(runId);
  if (!run) return null;

  type Trade = EMABacktestTrade & { _sl?: number; _tp?: number };
  const trades: Trade[] = JSON.parse(run.trades_json);
  const openTrades = trades.filter(t => t.result === "OPEN");
  if (openTrades.length === 0) return run;

  const BINANCE_FAPI = "https://fapi.binance.com/fapi/v1";
  const tf = run.timeframe !== "all" ? run.timeframe : "1h";

  // Group open trades by symbol to minimise API calls
  const bySymbol = new Map<string, Trade[]>();
  for (const t of openTrades) {
    const sym = t.symbol.endsWith("USDT") ? t.symbol : `${t.symbol}USDT`;
    if (!bySymbol.has(sym)) bySymbol.set(sym, []);
    bySymbol.get(sym)!.push(t);
  }

  const ATR_PERIOD = 14;

  async function fetchCandles(symbol: string) {
    try {
      const res = await fetch(
        `${BINANCE_FAPI}/klines?symbol=${symbol}&interval=${tf}&limit=1500`,
        { cache: "no-store" },
      );
      if (!res.ok) return [];
      const raw: [number, string, string, string, string, ...unknown[]][] = await res.json();
      return raw.map(k => ({
        openTime: k[0] as number,
        open: parseFloat(k[1] as string),
        high: parseFloat(k[2] as string),
        low: parseFloat(k[3] as string),
        close: parseFloat(k[4] as string),
      }));
    } catch { return []; }
  }

  function calcATR(candles: { high: number; low: number; close: number }[]): number {
    if (candles.length < 2) return 0;
    let sum = 0;
    for (let i = 1; i < candles.length; i++) {
      const c = candles[i], p = candles[i - 1];
      sum += Math.max(c.high - c.low, Math.abs(c.high - p.close), Math.abs(c.low - p.close));
    }
    return sum / (candles.length - 1);
  }

  // Process each symbol (batched to respect rate limits)
  const symbols = [...bySymbol.keys()];
  const BATCH = 5;
  for (let b = 0; b < symbols.length; b += BATCH) {
    const batch = symbols.slice(b, b + BATCH);
    await Promise.all(batch.map(async sym => {
      const candles = await fetchCandles(sym);
      if (candles.length < ATR_PERIOD + 2) return;

      for (const t of bySymbol.get(sym)!) {
        // Find index of entry candle
        let entryIdx = candles.findIndex(c => c.openTime >= t.entryTimestamp);
        if (entryIdx < 0) entryIdx = candles.length - 1;

        // ATR from pre-entry candles
        const atrSlice = candles.slice(Math.max(0, entryIdx - ATR_PERIOD), entryIdx);
        let atr = calcATR(atrSlice);
        if (atr <= 0) atr = t.entryPrice * 0.015;

        const sl = t.direction === "LONG"
          ? t.entryPrice - run.sl_mult * atr
          : t.entryPrice + run.sl_mult * atr;
        const tp = t.direction === "LONG"
          ? t.entryPrice + run.tp_mult * atr
          : t.entryPrice - run.tp_mult * atr;

        // Walk forward from entry to now
        const walkEnd = Math.min(entryIdx + run.max_forward_bars, candles.length);
        for (let j = entryIdx; j < walkEnd; j++) {
          const bar = candles[j];
          let hit: "WIN" | "LOSS" | null = null;
          let exitPrice = 0;
          if (t.direction === "LONG") {
            if (bar.low <= sl) { hit = "LOSS"; exitPrice = sl; }
            else if (bar.high >= tp) { hit = "WIN"; exitPrice = tp; }
          } else {
            if (bar.high >= sl) { hit = "LOSS"; exitPrice = sl; }
            else if (bar.low <= tp) { hit = "WIN"; exitPrice = tp; }
          }
          if (hit) {
            t.result = hit;
            t.exitPrice = exitPrice;
            t.exitTimestamp = bar.openTime;
            t.durationCandles = j - entryIdx + 1;
            t.pnlPct = t.direction === "LONG"
              ? Math.round(((exitPrice - t.entryPrice) / t.entryPrice) * 10000) / 100
              : Math.round(((t.entryPrice - exitPrice) / t.entryPrice) * 10000) / 100;
            break;
          }
        }
      }
    }));
    if (b + BATCH < symbols.length) await new Promise(r => setTimeout(r, 300));
  }

  // Recompute stats
  const completed = trades.filter(t => t.result !== "OPEN");
  const wins = completed.filter(t => t.result === "WIN");
  const losses = completed.filter(t => t.result === "LOSS");
  const open = trades.filter(t => t.result === "OPEN");
  const allPnls = completed.map(t => t.pnlPct ?? 0);
  const totalPnlPct = Math.round(allPnls.reduce((s, v) => s + v, 0) * 100) / 100;
  const avgPnlPct = completed.length > 0 ? Math.round((totalPnlPct / completed.length) * 100) / 100 : 0;
  const winRate = completed.length > 0 ? Math.round((wins.length / completed.length) * 1000) / 10 : 0;
  const grossWin = wins.reduce((s, t) => s + (t.pnlPct ?? 0), 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + (t.pnlPct ?? 0), 0));
  const profitFactor = grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : grossWin > 0 ? 999 : 0;
  let peak = 0, maxDD = 0, cum = 0;
  for (const t of completed) {
    cum += t.pnlPct ?? 0;
    if (cum > peak) peak = cum;
    const dd = peak - cum;
    if (dd > maxDD) maxDD = dd;
  }
  let sharpe = 0;
  if (allPnls.length > 5) {
    const mean = totalPnlPct / allPnls.length;
    const vari = allPnls.reduce((s, x) => s + Math.pow(x - mean, 2), 0) / allPnls.length;
    const std = Math.sqrt(vari);
    sharpe = std > 0 ? Math.round((mean / std) * Math.sqrt(252) * 100) / 100 : 0;
  }

  updateBacktestRunTrades(
    runId,
    JSON.stringify(trades),
    wins.length, losses.length, open.length,
    winRate, avgPnlPct, totalPnlPct,
    profitFactor, Math.round(maxDD * 100) / 100, sharpe,
  );

  return getBacktestRun(runId);
}

/**
 * Export signals as CSV string — called from the export API route
 */
export async function exportSignalsCsvAction(
  source?: string,
  timeframe?: string,
): Promise<string> {
  try {
    return exportCsv({ source, timeframe });
  } catch (error) {
    console.error("Error exporting CSV:", error);
    return "";
  }
}
