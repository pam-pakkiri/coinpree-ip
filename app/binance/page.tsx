import ExchangeFuturesTerminal from "@/components/ExchangeFuturesTerminal";
import { getBinanceFuturesSignalsAction } from "@/app/actions";

// No server-side prefetch — terminal restores from localStorage immediately,
// then the client auto-refresh picks up fresh signals. Avoids Binance 418 on page load.
export default function BinanceFuturesPage() {
    return (
        <div className="p-4 md:p-6 lg:p-8">
            <ExchangeFuturesTerminal
                title="BINANCE FUTURES MARKET"
                description="Binance Futures · Triple EMA Strategy 7 › 25 › 99"
                storageKey="coinpree_bf_signals_v11"
                exportSource="binance"
                scanInterval={2 * 60_000}
                fetchAction={getBinanceFuturesSignalsAction}
            />
        </div>
    );
}
