import ExchangeFuturesTerminal from "@/components/ExchangeFuturesTerminal";
import { getBinanceFuturesSignalsAction } from "@/app/actions";

export default async function BinanceFuturesPage() {
    // Server-side prefetch for first paint
    const initialData = await getBinanceFuturesSignalsAction("1h");

    return (
        <div className="p-4 md:p-6 lg:p-8">
            <ExchangeFuturesTerminal
                title="BINANCE FUTURES MARKET"
                description="Binance Futures · Triple EMA Strategy 7 › 25 › 99"
                storageKey="coinpree_bf_signals_v5"
                initialData={initialData}
                fetchAction={getBinanceFuturesSignalsAction}
            />
        </div>
    );
}
