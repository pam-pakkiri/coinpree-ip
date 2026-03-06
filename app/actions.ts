"use server";

import { calculateCoingeckoSignals } from "@/lib/services/coingecko";
import { getICTSignals } from "@/lib/services/ict";

/**
 * Get Binance Futures MA crossover signals
 */
export async function getBinanceFuturesSignalsAction(timeframe: string = "1h") {
  try {
    const { getBinanceFuturesSignals } = await import("@/lib/services/binance");
    return await getBinanceFuturesSignals(timeframe);
  } catch (error) {
    console.error("Error fetching Binance signals:", error);
    return [];
  }
}

/**
 * Get CoinGecko signals using CoinGecko + 7/25/99 triple-EMA strategy
 */
export async function getCoingeckoSignalsAction(timeframe: string = "1h") {
  try {
    return await calculateCoingeckoSignals(timeframe);
  } catch (error) {
    console.error("Error fetching CoinGecko signals:", error);
    return [];
  }
}

/**
 * Get ICT / SMC liquidity sweep + FVG / Order Block signals (Binance Futures, all timeframes)
 */
export async function getICTSignalsAction(timeframe: string = "15m") {
  try {
    return await getICTSignals(timeframe);
  } catch (error) {
    console.error("Error fetching ICT signals:", error);
    return [];
  }
}
