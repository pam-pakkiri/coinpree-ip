/**
 * Node.js-only background signal scanner.
 * Imported exclusively from instrumentation.ts under NEXT_RUNTIME === "nodejs",
 * so the Edge bundler never traces these Node.js-only imports.
 *
 * Stores all sources × all timeframes to SQLite every 3 minutes,
 * regardless of whether any browser tab is open.
 */

export {}; // marks this as a module so TypeScript accepts the dynamic import()

const ALL_TIMEFRAMES = ["5m", "15m", "30m", "1h", "4h", "1d"];
const SCAN_INTERVAL_MS = 3 * 60_000; // every 3 minutes
const INITIAL_DELAY_MS  = 20_000;    // wait 20s after server start before first scan

console.log("📡 [BG] Signal scanner registered — will start in 20s");

setTimeout(() => {
  runScan(); // first scan
  setInterval(runScan, SCAN_INTERVAL_MS);
}, INITIAL_DELAY_MS);

let scanning = false; // lock — prevents overlapping scans

async function runScan() {
  if (scanning) {
    console.log("⏭️ [BG] Previous scan still running — skipping this cycle");
    return;
  }
  scanning = true;
  const start = Date.now();
  console.log("🔄 [BG] Background scan started — all sources × all timeframes");

  try {
    const [
      { getBinanceFuturesSignals },
      { calculateCoingeckoSignals },
      { getICTSignals },
      { upsertSignals },
    ] = await Promise.all([
      import("./lib/services/binance"),
      import("./lib/services/coingecko"),
      import("./lib/services/ict"),
      import("./lib/db"),
    ]);

    let totalNew = 0;

    // ── Binance — sequential to avoid 418 IP ban ────────────────────────────
    for (const tf of ALL_TIMEFRAMES) {
      try {
        const sigs = await getBinanceFuturesSignals(tf);
        if (sigs.length > 0) {
          const n = upsertSignals(sigs, "binance");
          if (n > 0) console.log(`  ✅ [BG] Binance ${tf}: +${n} new`);
          totalNew += n;
        }
      } catch (e) {
        console.warn(`  ⚠️ [BG] Binance ${tf} failed:`, (e as Error).message);
      }
      // 1200ms gap between timeframes — respect Binance rate limits
      await delay(1200);
    }

    // ── CoinGecko — sequential (API has its own rate limits) ────────────────
    for (const tf of ALL_TIMEFRAMES) {
      try {
        const sigs = await calculateCoingeckoSignals(tf);
        if (sigs.length > 0) {
          const n = upsertSignals(sigs, "coingecko");
          if (n > 0) console.log(`  ✅ [BG] CoinGecko ${tf}: +${n} new`);
          totalNew += n;
        }
      } catch (e) {
        console.warn(`  ⚠️ [BG] CoinGecko ${tf} failed:`, (e as Error).message);
      }
    }

    // ── ICT — sequential (hits Binance Futures too) ──────────────────────────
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
          const n = upsertSignals(mapped, "ict");
          if (n > 0) console.log(`  ✅ [BG] ICT ${tf}: +${n} new`);
          totalNew += n;
        }
      } catch (e) {
        console.warn(`  ⚠️ [BG] ICT ${tf} failed:`, (e as Error).message);
      }
      await delay(1200);
    }

    const elapsed = ((Date.now() - start) / 1000).toFixed(1);
    console.log(`✅ [BG] Scan complete in ${elapsed}s — ${totalNew} new signals stored`);
  } catch (err) {
    console.error("❌ [BG] Scan error:", err);
  } finally {
    scanning = false;
  }
}

function delay(ms: number) {
  return new Promise(r => setTimeout(r, ms));
}
