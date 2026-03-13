"use client";

import * as React from "react";
import { useState, useMemo } from "react";
import {
  BarChart2, TrendingUp,
  Target, AlertTriangle, RefreshCw, ChevronUp, ChevronDown,
  Trophy, Skull, SlidersHorizontal, Zap,
  Activity, Download, LayoutDashboard, Focus,
  Database, ShieldCheck, Info, Fingerprint, FlaskConical,
  Lock, ChevronRight, Clock, History, Trash2, Eye, Save, CheckCircle2, RefreshCcw
} from "lucide-react";
import { cn } from "@/lib/utils";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  Table, TableBody, TableCell, TableHead,
  TableHeader, TableRow,
} from "@/components/ui/table";
import {
  runDbSignalBacktestAction,
  saveBacktestRunAction,
  getBacktestRunsAction,
  deleteBacktestRunAction,
  exportBacktestRunCsvAction,
  exportBacktestRunCsvAllAction,
  resolveOpenTradesAction,
} from "@/app/actions";
import type { EMABacktestResult, EMABacktestTrade } from "@/lib/services/ema-backtest";
import type { DbBacktestRun } from "@/lib/db";

// ─── Helpers ──────────────────────────────────────────────────────────────────

function fmt(n: number): string {
  if (n < 0.001 && n > 0) return n.toFixed(8);
  if (n < 1) return n.toFixed(5);
  if (n < 100) return n.toFixed(4);
  return n.toFixed(2).replace(/\B(?=(\d{3})+(?!\d))/g, ",");
}

function fmtMoney(n: number): string {
  return "$" + Math.abs(n).toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
}

function fmtTime(ts: number): string {
  return new Date(ts).toLocaleString([], {
    month: "short", day: "numeric",
    hour: "2-digit", minute: "2-digit",
  });
}

function todayStr() {
  return new Date().toISOString().split("T")[0];
}

function monthAgoStr() {
  const d = new Date();
  d.setMonth(d.getMonth() - 1);
  return d.toISOString().split("T")[0];
}

// ─── Stat card ────────────────────────────────────────────────────────────────

function StatCard({
  label, value, sub, color = "default", icon: Icon, trend
}: {
  label: string; value: string; sub?: string;
  color?: "green" | "red" | "amber" | "default";
  icon?: React.ElementType;
  trend?: { val: string; isPos: boolean };
}) {
  const accent = {
    green: "text-[#23d565]",
    red: "text-[#f6465d]",
    amber: "text-amber-500",
    default: "text-[#2a90f7]",
  }[color];

  const bg = {
    green: "bg-[#23d565]/5 border-[#23d565]/15",
    red: "bg-[#f6465d]/5 border-[#f6465d]/15",
    amber: "bg-amber-500/5 border-amber-500/15",
    default: "bg-[#2a90f7]/5 border-[#2a90f7]/15",
  }[color];

  return (
    <div className={cn(
      "relative overflow-hidden p-5 rounded-2xl border backdrop-blur-md transition-all duration-300 hover:scale-[1.03] group",
      bg
    )}>
      <div className="absolute top-0 right-0 p-4 opacity-[0.03] group-hover:scale-125 transition-transform duration-500">
        {Icon && <Icon size={64} />}
      </div>
      
      <div className="flex items-center gap-2 mb-4">
        <div className={cn("p-1.5 rounded-lg bg-white/5 border border-white/5", accent)}>
           {Icon && <Icon size={14} />}
        </div>
        <span className="text-[10px] font-black uppercase tracking-widest text-muted-foreground/60 transition-colors group-hover:text-muted-foreground">
          {label}
        </span>
      </div>

      <div className="flex items-baseline gap-2">
        <p className={cn("text-3xl font-black tracking-tighter tabular-nums", accent)}>
          {value}
        </p>
        {trend && (
          <div className={cn(
            "flex items-center gap-1 text-[9px] font-black px-2 py-0.5 rounded-full",
            trend.isPos ? "bg-[#23d565]/10 text-[#23d565]" : "bg-[#f6465d]/10 text-[#f6465d]"
          )}>
            {trend.val}
          </div>
        )}
      </div>
      
      {sub && (
        <div className="text-[10px] text-muted-foreground font-bold mt-2 flex items-center gap-1.5 opacity-60">
          <div className={cn("w-1 h-1 rounded-full", accent)} />
          {sub}
        </div>
      )}
    </div>
  );
}

// ─── Equity curve ─────────────────────────────────────────────────────────────

function EquityCurve({ trades, capital, pctPerTrade }: {
  trades: EMABacktestTrade[]; capital: number; pctPerTrade: number;
}) {
  const completed = trades.filter(t => t.result !== "OPEN" && t.pnlPct !== null);
  if (completed.length < 2) return (
    <div className="h-24 flex items-center justify-center text-[11px] text-muted-foreground">
      Not enough completed trades to draw equity curve
    </div>
  );

  const tradeSize = capital * (pctPerTrade / 100);
  let cum = 0;
  const points = [0, ...completed.map(t => {
    cum += t.pnlPct!;
    return Math.round(cum * 100) / 100;
  })];
  const maxV = Math.max(...points, 0.1);
  const minV = Math.min(...points, -0.1);
  const range = maxV - minV || 1;

  const W = 600, H = 80, PAD = 4;
  const x = (i: number) => PAD + (i / (points.length - 1)) * (W - PAD * 2);
  const y = (v: number) => PAD + ((maxV - v) / range) * (H - PAD * 2);

  const pathD = points.map((v, i) => `${i === 0 ? "M" : "L"} ${x(i).toFixed(1)} ${y(v).toFixed(1)}`).join(" ");
  const zeroY = y(0);
  const finalV = points[points.length - 1];
  const isPos = finalV >= 0;
  const dollarReturn = tradeSize * (finalV / 100);

  return (
    <div className="w-full">
      <svg viewBox={`0 0 ${W} ${H}`} className="w-full h-24" preserveAspectRatio="none">
        <line x1={PAD} y1={zeroY} x2={W - PAD} y2={zeroY}
          stroke="currentColor" strokeWidth="0.5" className="text-border" strokeDasharray="4 4" />
        <path
          d={`${pathD} L ${x(points.length - 1).toFixed(1)} ${zeroY} L ${x(0).toFixed(1)} ${zeroY} Z`}
          fill={isPos ? "rgba(35,213,101,0.08)" : "rgba(246,70,93,0.08)"}
        />
        <path d={pathD} fill="none" stroke={isPos ? "#23d565" : "#f6465d"} strokeWidth="1.5" />
        <circle cx={x(points.length - 1)} cy={y(finalV)} r="3" fill={isPos ? "#23d565" : "#f6465d"} />
      </svg>
      <div className="flex justify-between text-[9px] font-bold text-muted-foreground px-1 mt-1">
        <span>Start</span>
        <span className={cn("font-black", isPos ? "text-[#23d565]" : "text-[#f6465d]")}>
          {isPos ? "+" : ""}{finalV.toFixed(2)}% ({isPos ? "+" : "-"}{fmtMoney(Math.abs(dollarReturn))} on {fmtMoney(tradeSize)} per trade)
        </span>
        <span>End</span>
      </div>
    </div>
  );
}

// ─── Coin results table ───────────────────────────────────────────────────────

function CoinResultsTable({ coinResults, fullLength }: {
  coinResults: ReturnType<typeof computeStats>["coinResults"];
  fullLength: number;
}) {
  const [show, setShow] = useState<"top" | "all">("top");
  const coins = show === "top" ? coinResults.slice(0, 10) : coinResults;

  return (
    <div className="gecko-card rounded-xl border border-border overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-border">
        <h2 className="text-[11px] font-black uppercase tracking-wide text-muted-foreground">
          Performance by Coin
        </h2>
        <button
          onClick={() => setShow(s => s === "top" ? "all" : "top")}
          className="text-[10px] font-bold text-primary hover:underline"
        >
          {show === "top" ? `Show all ${fullLength}` : "Show top 10"}
        </button>
      </div>
      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="gecko-table-header">
              <TableHead className="w-8 text-center text-[10px] font-black">#</TableHead>
              <TableHead className="text-[10px] font-black">Symbol</TableHead>
              <TableHead className="text-right text-[10px] font-black">Trades</TableHead>
              <TableHead className="text-right text-[10px] font-black">Win Rate</TableHead>
              <TableHead className="text-right text-[10px] font-black">Total P&amp;L %</TableHead>
              <TableHead className="text-right text-[10px] font-black">Avg P&amp;L %</TableHead>
              <TableHead className="text-right text-[10px] font-black">Best</TableHead>
              <TableHead className="text-right text-[10px] font-black">Worst</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {coins.map((c, i) => (
              <TableRow key={c.symbol} className="text-[11px]">
                <TableCell className="text-center text-muted-foreground font-bold">{i + 1}</TableCell>
                <TableCell>
                  <div className="flex items-center gap-2">
                    {i === 0 && <Trophy size={12} className="text-amber-500" />}
                    {i === fullLength - 1 && show === "all" && <Skull size={12} className="text-[#f6465d]" />}
                    <span className="font-black text-foreground">{c.symbol.replace("USDT", "")}</span>
                    <span className="text-[9px] text-muted-foreground">USDT</span>
                  </div>
                </TableCell>
                <TableCell className="text-right tabular-nums text-muted-foreground">{c.trades}</TableCell>
                <TableCell className="text-right tabular-nums">
                  <span className={cn("font-bold", c.winRate >= 50 ? "text-[#23d565]" : "text-[#f6465d]")}>
                    {c.winRate}%
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <span className={cn("font-black", c.totalPnlPct >= 0 ? "text-[#23d565]" : "text-[#f6465d]")}>
                    {c.totalPnlPct >= 0 ? "+" : ""}{c.totalPnlPct}%
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums">
                  <span className={cn("font-bold text-[10px]", c.avgPnlPct >= 0 ? "text-[#23d565]" : "text-[#f6465d]")}>
                    {c.avgPnlPct >= 0 ? "+" : ""}{c.avgPnlPct}%
                  </span>
                </TableCell>
                <TableCell className="text-right tabular-nums text-[#23d565] font-bold text-[10px]">
                  +{c.bestTrade}%
                </TableCell>
                <TableCell className="text-right tabular-nums text-[#f6465d] font-bold text-[10px]">
                  {c.worstTrade}%
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </div>
    </div>
  );
}

// ─── Trade log ────────────────────────────────────────────────────────────────

function TradeLog({ trades, capital, pctPerTrade }: {
  trades: EMABacktestTrade[]; capital: number; pctPerTrade: number;
}) {
  const [filterResult, setFilterResult] = useState<"ALL" | "WIN" | "LOSS" | "OPEN">("ALL");
  const [filterDir, setFilterDir] = useState<"ALL" | "LONG" | "SHORT">("ALL");
  const [sortDir, setSortDir] = useState<"desc" | "asc">("desc");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(0);
  const PAGE_SIZE = 50;
  const tradeSize = capital * (pctPerTrade / 100);
  const [mounted, setMounted] = React.useState(false);
  React.useEffect(() => { setMounted(true); }, []);

  const filtered = useMemo(() => {
    return trades.filter(t => {
      if (filterResult !== "ALL" && t.result !== filterResult) return false;
      if (filterDir !== "ALL" && t.direction !== filterDir) return false;
      if (search && !t.symbol.toLowerCase().includes(search.toLowerCase())) return false;
      return true;
    }).sort((a, b) =>
      sortDir === "desc" ? b.entryTimestamp - a.entryTimestamp : a.entryTimestamp - b.entryTimestamp,
    );
  }, [trades, filterResult, filterDir, search, sortDir]);

  const paginated = filtered.slice(page * PAGE_SIZE, (page + 1) * PAGE_SIZE);
  const totalPages = Math.ceil(filtered.length / PAGE_SIZE);

  return (
    <div className="gecko-card rounded-xl border border-border overflow-hidden">
      <div className="flex flex-wrap items-center gap-2 px-4 py-3 border-b border-border">
        <h2 className="text-[11px] font-black uppercase tracking-wide text-muted-foreground mr-2">Trade Log</h2>

        <input
          type="text" placeholder="Search symbol..."
          value={search} onChange={e => { setSearch(e.target.value); setPage(0); }}
          className="h-7 px-2 rounded-md border border-border bg-background text-[11px] w-28 focus:outline-none focus:ring-1 focus:ring-primary"
        />

        <div className="flex bg-muted rounded-lg p-0.5 border border-border">
          {(["ALL", "WIN", "LOSS", "OPEN"] as const).map(f => (
            <button key={f} onClick={() => { setFilterResult(f); setPage(0); }}
              className={cn("px-2 py-0.5 text-[9px] font-bold rounded-md transition-all",
                filterResult === f ? "bg-background text-primary shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {f}
            </button>
          ))}
        </div>

        <div className="flex bg-muted rounded-lg p-0.5 border border-border">
          {(["ALL", "LONG", "SHORT"] as const).map(f => (
            <button key={f} onClick={() => { setFilterDir(f); setPage(0); }}
              className={cn("px-2 py-0.5 text-[9px] font-bold rounded-md transition-all",
                filterDir === f ? "bg-background text-primary shadow-sm" : "text-muted-foreground hover:text-foreground")}>
              {f}
            </button>
          ))}
        </div>

        <button onClick={() => setSortDir(d => d === "asc" ? "desc" : "asc")}
          className="flex items-center gap-1 text-[9px] font-bold text-muted-foreground hover:text-foreground px-2 py-1 rounded border border-border bg-muted">
          {sortDir === "desc" ? <ChevronDown size={10} /> : <ChevronUp size={10} />} Date
        </button>

        <span className="text-[10px] text-muted-foreground ml-auto">{filtered.length} trades</span>
      </div>

      <div className="overflow-x-auto">
        <Table>
          <TableHeader>
            <TableRow className="gecko-table-header">
              <TableHead className="text-[10px] font-black">Symbol</TableHead>
              <TableHead className="text-[10px] font-black">Dir</TableHead>
              <TableHead className="text-[10px] font-black">Entry Time</TableHead>
              <TableHead className="text-right text-[10px] font-black">Entry $</TableHead>
              <TableHead className="text-[10px] font-black">Exit Time</TableHead>
              <TableHead className="text-right text-[10px] font-black">Exit $</TableHead>
              <TableHead className="text-right text-[10px] font-black">Duration</TableHead>
              <TableHead className="text-[10px] font-black">Result</TableHead>
              <TableHead className="text-right text-[10px] font-black">P&amp;L %</TableHead>
              <TableHead className="text-right text-[10px] font-black">P&amp;L $</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {paginated.map((t, i) => {
              const dollar = t.pnlPct != null ? tradeSize * (t.pnlPct / 100) : null;
              return (
                <TableRow key={i} className={cn("text-[11px]",
                  t.result === "WIN" && "bg-[#0ecb81]/[0.03]",
                  t.result === "LOSS" && "bg-[#f6465d]/[0.03]")}>
                  <TableCell className="font-black text-foreground">{t.symbol.replace("USDT", "")}</TableCell>
                  <TableCell>
                    <Badge className={cn("font-bold text-[9px] px-1.5 py-0 border-0",
                      t.direction === "LONG" ? "bg-[#23d565]/15 text-[#23d565]" : "bg-[#f6465d]/15 text-[#f6465d]")}>
                      {t.direction}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground tabular-nums text-[10px]" suppressHydrationWarning>
                    {mounted ? fmtTime(t.entryTimestamp) : "—"}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-bold">${fmt(t.entryPrice)}</TableCell>
                  <TableCell className="text-muted-foreground tabular-nums text-[10px]" suppressHydrationWarning>
                    {t.exitTimestamp && mounted ? fmtTime(t.exitTimestamp) : <span className="text-muted-foreground/50">—</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums font-bold">
                    {t.exitPrice ? `$${fmt(t.exitPrice)}` : <span className="text-muted-foreground/50">—</span>}
                  </TableCell>
                  <TableCell className="text-right tabular-nums text-muted-foreground text-[10px]">
                    {t.durationCandles != null ? `${t.durationCandles}c` : "—"}
                  </TableCell>
                  <TableCell>
                    <Badge className={cn("font-bold text-[9px] border-0",
                      t.result === "WIN" ? "bg-[#0ecb81]/20 text-[#0ecb81]"
                        : t.result === "LOSS" ? "bg-[#f6465d]/20 text-[#f6465d]"
                          : "bg-muted text-muted-foreground")}>
                      {t.result}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-right">
                    {t.pnlPct != null
                      ? <span className={cn("font-black tabular-nums", t.pnlPct >= 0 ? "text-[#23d565]" : "text-[#f6465d]")}>
                        {t.pnlPct >= 0 ? "+" : ""}{t.pnlPct}%
                      </span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                  <TableCell className="text-right">
                    {dollar != null
                      ? <span className={cn("font-bold tabular-nums text-[10px]", dollar >= 0 ? "text-[#23d565]" : "text-[#f6465d]")}>
                        {dollar >= 0 ? "+" : "-"}{fmtMoney(Math.abs(dollar))}
                      </span>
                      : <span className="text-muted-foreground">—</span>}
                  </TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      </div>

      {totalPages > 1 && (
        <div className="flex items-center justify-center gap-2 p-3 border-t border-border">
          <button onClick={() => setPage(p => Math.max(0, p - 1))} disabled={page === 0}
            className="text-[10px] font-bold px-3 py-1 rounded border border-border bg-muted disabled:opacity-40">
            ← Prev
          </button>
          <span className="text-[10px] text-muted-foreground">{page + 1} / {totalPages}</span>
          <button onClick={() => setPage(p => Math.min(totalPages - 1, p + 1))} disabled={page === totalPages - 1}
            className="text-[10px] font-bold px-3 py-1 rounded border border-border bg-muted disabled:opacity-40">
            Next →
          </button>
        </div>
      )}
    </div>
  );
}

// ─── Config field wrapper ─────────────────────────────────────────────────────

function ConfigField({ label, sub, children }: { label: string; sub?: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-2 min-w-0">
      <div className="flex items-center justify-between px-0.5">
        <span className="text-[10px] font-black uppercase tracking-[0.1em] text-muted-foreground/80">{label}</span>
        {sub && <span className="text-[9px] text-primary/50 font-black uppercase tracking-tighter">{sub}</span>}
      </div>
      {children}
    </div>
  );
}

const fieldBase = "h-11 px-4 rounded-xl border border-white/5 bg-white/5 text-[13px] font-bold text-foreground focus:outline-none focus:ring-2 focus:ring-primary/40 focus:bg-white/[0.08] transition-all duration-300 w-full placeholder:text-muted-foreground/30";
const selectBase = fieldBase + " appearance-none cursor-pointer pr-10";

// ─── Stats computation (on filtered trades) ───────────────────────────────────

function computeStats(trades: EMABacktestTrade[]) {
  const completed = trades.filter(t => t.result !== "OPEN");
  const wins = completed.filter(t => t.result === "WIN");
  const losses = completed.filter(t => t.result === "LOSS");
  const open = trades.filter(t => t.result === "OPEN");
  const allPnls = completed.map(t => t.pnlPct ?? 0);
  const totalPnlPct = Math.round(allPnls.reduce((s, v) => s + v, 0) * 100) / 100;
  const avgPnlPct = completed.length > 0 ? Math.round((totalPnlPct / completed.length) * 100) / 100 : 0;
  const winRate = completed.length > 0 ? Math.round((wins.length / completed.length) * 1000) / 10 : 0;

  // Additional Metrics
  const avgWin = wins.length > 0 ? wins.reduce((s, t) => s + (t.pnlPct ?? 0), 0) / wins.length : 0;
  const avgLoss = losses.length > 0 ? Math.abs(losses.reduce((s, t) => s + (t.pnlPct ?? 0), 0) / losses.length) : 0;
  const expectancy = avgLoss > 0 ? (winRate / 100 * avgWin) - ((1 - winRate / 100) * avgLoss) : 0;

  // Sharpe Proxy (Daily-ish)
  let sharpe = 0;
  if (allPnls.length > 5) {
    const mean = totalPnlPct / allPnls.length;
    const vari = allPnls.reduce((s, x) => s + Math.pow(x - mean, 2), 0) / allPnls.length;
    const std = Math.sqrt(vari);
    sharpe = std > 0 ? (mean / std) * Math.sqrt(252) : 0; // annualized proxy
  }

  const coinMap = new Map<string, EMABacktestTrade[]>();

  for (const t of trades) {
    if (!coinMap.has(t.symbol)) coinMap.set(t.symbol, []);
    coinMap.get(t.symbol)!.push(t);
  }

  const coinResults = [...coinMap.entries()].map(([symbol, ct]) => {
    const comp = ct.filter(t => t.result !== "OPEN");
    const w = comp.filter(t => t.result === "WIN");
    const pnls = comp.map(t => t.pnlPct ?? 0);
    const total = pnls.reduce((s, v) => s + v, 0);
    return {
      symbol,
      trades: ct.length,
      wins: w.length,
      losses: comp.length - w.length,
      winRate: comp.length > 0 ? Math.round((w.length / comp.length) * 1000) / 10 : 0,
      totalPnlPct: Math.round(total * 100) / 100,
      avgPnlPct: comp.length > 0 ? Math.round((total / comp.length) * 100) / 100 : 0,
      bestTrade: pnls.length > 0 ? Math.round(Math.max(...pnls) * 100) / 100 : 0,
      worstTrade: pnls.length > 0 ? Math.round(Math.min(...pnls) * 100) / 100 : 0,
    };
  }).sort((a, b) => b.totalPnlPct - a.totalPnlPct);

  // Profit Factor
  const grossWin = wins.reduce((s, t) => s + (t.pnlPct ?? 0), 0);
  const grossLoss = Math.abs(losses.reduce((s, t) => s + (t.pnlPct ?? 0), 0));
  const profitFactor = grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : grossWin > 0 ? 999 : 0;

  // Max Drawdown (peak-to-trough on cumulative P&L)
  let peak = 0, maxDrawdown = 0, cum = 0;
  for (const t of completed) {
    cum += t.pnlPct ?? 0;
    if (cum > peak) peak = cum;
    const dd = peak - cum;
    if (dd > maxDrawdown) maxDrawdown = dd;
  }
  maxDrawdown = Math.round(maxDrawdown * 100) / 100;
  const recoveryFactor = maxDrawdown > 0 ? Math.round((totalPnlPct / maxDrawdown) * 100) / 100 : totalPnlPct > 0 ? 99 : 0;

  // Avg bars held
  const withDuration = completed.filter(t => t.durationCandles != null);
  const avgBarsHeld = withDuration.length > 0
    ? Math.round(withDuration.reduce((s, t) => s + (t.durationCandles ?? 0), 0) / withDuration.length)
    : null;

  return { 
    completed, wins, losses, open, 
    totalPnlPct, avgPnlPct, winRate, 
    expectancy: Math.round(expectancy * 100) / 100,
    sharpe: Math.round(sharpe * 100) / 100,
    recoveryFactor,
    coinResults, profitFactor, maxDrawdown, avgBarsHeld 
  };
}

// ─── Main terminal ────────────────────────────────────────────────────────────

export default function EMABacktestTerminal() {
  // Config
  const [source, setSource] = useState("all");
  const [timeframe, setTimeframe] = useState("1h");
  const [fromDate, setFromDate] = useState(monthAgoStr);
  const [toDate, setToDate] = useState(todayStr);
  const [capital, setCapital] = useState(1000);
  const [pctPerTrade, setPctPerTrade] = useState(10);
  const [direction, setDirection] = useState<"ALL" | "LONG" | "SHORT">("ALL");
  const [minScore, setMinScore] = useState(0);
  const [slMult, setSlMult] = useState(2);
  const [tpMult, setTpMult] = useState(3);
  const [maxForwardBars, setMaxForwardBars] = useState(500);
  const [showAdvanced, setShowAdvanced] = useState(false);

  // State
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [rawResult, setRawResult] = useState<EMABacktestResult | null>(null);
  const [isAuthenticated, setIsAuthenticated] = useState(false);
  const [password, setPassword] = useState("");
  const [passError, setPassError] = useState(false);

  // Saved runs
  const [savedRuns, setSavedRuns] = useState<DbBacktestRun[]>([]);
  const [showSavedRuns, setShowSavedRuns] = useState(false);
  const [savingRun, setSavingRun] = useState(false);
  const [savedRunId, setSavedRunId] = useState<string | null>(null);
  const [loadingRuns, setLoadingRuns] = useState(false);
  const [resolvingRunId, setResolvingRunId] = useState<string | null>(null);

  const SECRET_KEY = "Alpha5!Storm8@Cloud3#Fire";

  React.useEffect(() => {
    const auth = sessionStorage.getItem("backtest_auth");
    if (auth === "true") setIsAuthenticated(true);
  }, []);

  const loadSavedRuns = async () => {
    setLoadingRuns(true);
    try {
      const runs = await getBacktestRunsAction(200);
      setSavedRuns(runs);
    } catch { /* ignore */ } finally {
      setLoadingRuns(false);
    }
  };

  React.useEffect(() => {
    if (isAuthenticated) loadSavedRuns();
  }, [isAuthenticated]);

  const handleAuth = (e: React.FormEvent) => {
    e.preventDefault();
    if (password === SECRET_KEY) {
      setIsAuthenticated(true);
      sessionStorage.setItem("backtest_auth", "true");
      setPassError(false);
    } else {
      setPassError(true);
      setTimeout(() => setPassError(false), 2000);
    }
  };

  const logout = () => {
    setIsAuthenticated(false);
    sessionStorage.removeItem("backtest_auth");
    setPassword("");
  };

  const tradeSize = capital * (pctPerTrade / 100);
  const breakEvenWr = (slMult / (slMult + tpMult)) * 100;

  // Apply client-side filters to raw result (EMA mode only)
  const filteredTrades = useMemo(() => {
    if (!rawResult) return [];
    const fromTs = new Date(fromDate + "T00:00:00").getTime();
    const toTs = new Date(toDate + "T23:59:59").getTime();

    return rawResult.trades.filter(t => {
      if (t.entryTimestamp < fromTs || t.entryTimestamp > toTs) return false;
      return true;
    });
  }, [rawResult, fromDate, toDate]);

  const stats = useMemo(() => filteredTrades.length > 0 ? computeStats(filteredTrades) : null, [filteredTrades]);

  const handleExportCsv = () => {
    if (!filteredTrades.length) return;
    const headers = ["Symbol", "Direction", "Entry Time", "Entry Price", "Exit Time", "Exit Price", "Duration", "Result", "PnL %", "PnL $"];
    const csvContent = [
      headers.join(","),
      ...filteredTrades.map(t => {
        const dollar = t.pnlPct != null ? tradeSize * (t.pnlPct / 100) : 0;
        return [
          t.symbol,
          t.direction,
          new Date(t.entryTimestamp).toISOString(),
          t.entryPrice,
          t.exitTimestamp ? new Date(t.exitTimestamp).toISOString() : "",
          t.exitPrice || "",
          t.durationCandles || "",
          t.result,
          t.pnlPct || 0,
          dollar.toFixed(2)
        ].join(",");
      })
    ].join("\n");

    const blob = new Blob([csvContent], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.setAttribute("href", url);
    link.setAttribute("download", `backtest_${source}_${timeframe}_${new Date().getTime()}.csv`);
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    URL.revokeObjectURL(url);
  };

  const run = async () => {
    setLoading(true); setError(null); setRawResult(null); setSavedRunId(null);
    try {
      const fromTs = new Date(fromDate + "T00:00:00").getTime();
      const toTs = new Date(toDate + "T23:59:59").getTime();
      const r = await runDbSignalBacktestAction({
        source,
        timeframe: timeframe !== "all" ? timeframe : undefined,
        minScore,
        direction,
        slMult,
        tpMult,
        maxForwardBars,
        fromTs,
        toTs,
      });
      setRawResult(r);

      // Auto-save result to DB
      setSavingRun(true);
      try {
        const completed = r.trades.filter(t => t.result !== "OPEN");
        const wins = completed.filter(t => t.result === "WIN");
        const losses = completed.filter(t => t.result === "LOSS");
        const allPnls = completed.map(t => t.pnlPct ?? 0);
        const totalPnlPct = Math.round(allPnls.reduce((s, v) => s + v, 0) * 100) / 100;
        const grossWin = wins.reduce((s, t) => s + (t.pnlPct ?? 0), 0);
        const grossLoss = Math.abs(losses.reduce((s, t) => s + (t.pnlPct ?? 0), 0));
        const profitFactor = grossLoss > 0 ? Math.round((grossWin / grossLoss) * 100) / 100 : grossWin > 0 ? 999 : 0;
        let peak = 0, maxDrawdown = 0, cum = 0;
        for (const t of completed) {
          cum += t.pnlPct ?? 0;
          if (cum > peak) peak = cum;
          const dd = peak - cum;
          if (dd > maxDrawdown) maxDrawdown = dd;
        }
        let sharpe = 0;
        if (allPnls.length > 5) {
          const mean = totalPnlPct / allPnls.length;
          const vari = allPnls.reduce((s, x) => s + Math.pow(x - mean, 2), 0) / allPnls.length;
          const std = Math.sqrt(vari);
          sharpe = std > 0 ? Math.round((mean / std) * Math.sqrt(252) * 100) / 100 : 0;
        }
        const name = `${source.toUpperCase()} · ${timeframe} · ${direction} · ${fromDate} → ${toDate}`;
        const id = await saveBacktestRunAction({
          name,
          source,
          timeframe,
          direction,
          from_ts: fromTs,
          to_ts: toTs,
          sl_mult: slMult,
          tp_mult: tpMult,
          max_forward_bars: maxForwardBars,
          min_score: minScore,
          capital,
          pct_per_trade: pctPerTrade,
          total_trades: r.trades.length,
          wins: wins.length,
          losses: losses.length,
          open_trades: r.trades.filter(t => t.result === "OPEN").length,
          win_rate: r.winRate,
          avg_pnl_pct: r.avgPnlPct,
          total_pnl_pct: totalPnlPct,
          profit_factor: profitFactor,
          max_drawdown: Math.round(maxDrawdown * 100) / 100,
          sharpe,
          trades_json: JSON.stringify(r.trades),
          coin_results_json: JSON.stringify(r.coinResults),
        });
        setSavedRunId(id);
        loadSavedRuns();
      } catch { /* save failure is non-fatal */ } finally {
        setSavingRun(false);
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : "Backtest failed");
    } finally {
      setLoading(false);
    }
  };

  const handleExportRunCsv = async (id: string, name: string) => {
    const csv = await exportBacktestRunCsvAction(id);
    if (!csv) return;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `backtest_${name.replace(/[^a-z0-9]/gi, "_").slice(0, 50)}.csv`;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a); URL.revokeObjectURL(url);
  };

  const handleExportAllCsv = async () => {
    const csv = await exportBacktestRunCsvAllAction();
    if (!csv) return;
    const blob = new Blob([csv], { type: "text/csv;charset=utf-8;" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `backtest_runs_all_${Date.now()}.csv`;
    document.body.appendChild(a); a.click();
    document.body.removeChild(a); URL.revokeObjectURL(url);
  };

  const handleLoadRun = (run: DbBacktestRun) => {
    const trades: EMABacktestTrade[] = JSON.parse(run.trades_json);
    const coinResults = JSON.parse(run.coin_results_json);
    setRawResult({ timeframe: run.timeframe, candleCount: 0, coinsScanned: 1, totalTrades: run.total_trades, wins: run.wins, losses: run.losses, open: run.open_trades, winRate: run.win_rate, avgPnlPct: run.avg_pnl_pct, totalPnlPct: run.total_pnl_pct, trades, coinResults });
    setSavedRunId(run.id);
    setCapital(run.capital);
    setPctPerTrade(run.pct_per_trade);
    setShowSavedRuns(false);
    window.scrollTo({ top: 0, behavior: "smooth" });
  };

  const handleDeleteRun = async (id: string) => {
    await deleteBacktestRunAction(id);
    setSavedRuns(r => r.filter(x => x.id !== id));
    if (savedRunId === id) setSavedRunId(null);
  };

  const handleResolveOpen = async (id: string) => {
    setResolvingRunId(id);
    try {
      const updated = await resolveOpenTradesAction(id);
      if (updated) {
        setSavedRuns(runs => runs.map(r => r.id === id ? updated : r));
        // If this is the currently loaded run, refresh view
        if (savedRunId === id) {
          const trades: EMABacktestTrade[] = JSON.parse(updated.trades_json);
          const coinResults = JSON.parse(updated.coin_results_json);
          setRawResult(prev => prev ? {
            ...prev,
            totalTrades: updated.total_trades,
            wins: updated.wins,
            losses: updated.losses,
            open: updated.open_trades,
            winRate: updated.win_rate,
            avgPnlPct: updated.avg_pnl_pct,
            totalPnlPct: updated.total_pnl_pct,
            trades,
            coinResults,
          } : null);
        }
      }
    } catch { /* ignore */ } finally {
      setResolvingRunId(null);
    }
  };

  if (!isAuthenticated) {
    return (
      <div className="fixed inset-0 z-[100] flex items-center justify-center p-4">
        <div className="absolute inset-0 bg-background/60 backdrop-blur-3xl" />
        <div className="w-full max-w-md relative group">
          <div className="absolute -inset-1 bg-gradient-to-r from-[#2a90f7]/30 to-transparent rounded-3xl blur-2xl opacity-50 group-hover:opacity-100 transition duration-1000" />
          <div className="relative bg-card/10 backdrop-blur-3xl border border-white/10 rounded-3xl p-8 shadow-2xl overflow-hidden">
            <div className="absolute top-0 left-0 w-full h-1 bg-gradient-to-r from-transparent via-[#2a90f7]/50 to-transparent" />
            <div className="flex flex-col items-center text-center gap-6 mb-10 relative">
              <div className="bg-[#2a90f7]/15 p-5 rounded-2xl text-[#2a90f7] border border-[#2a90f7]/20 backdrop-blur-md shadow-2xl animate-pulse">
                <Lock size={44} className="fill-current" />
              </div>
              <div className="space-y-1">
                <h2 className="text-3xl font-black uppercase tracking-tighter text-foreground">Engine Locked</h2>
                <p className="text-[10px] font-black text-[#2a90f7] uppercase tracking-[0.2em] opacity-80">Access Strategy Terminal</p>
              </div>
            </div>
            <form onSubmit={handleAuth} className="space-y-6 relative">
              <div className="space-y-3">
                <div className="flex items-center justify-between px-1">
                  <label className="text-[10px] font-black uppercase text-muted-foreground tracking-widest">Digital Authentication</label>
                  <ShieldCheck size={12} className="text-[#2a90f7]/50" />
                </div>
                <div className="relative group/input">
                  <input 
                    type="password"
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="ENTER SECRET KEY"
                    className={cn(
                      "w-full bg-white/5 border rounded-2xl px-5 py-4 text-[14px] font-mono tracking-[0.3em] transition-all duration-300",
                      "focus:ring-2 focus:ring-[#2a90f7]/40 focus:bg-white/10 outline-none placeholder:opacity-20",
                      passError ? "border-red-500/50 bg-red-500/5" : "border-white/10"
                    )}
                    autoFocus
                  />
                  <Clock size={16} className="absolute right-5 top-1/2 -translate-y-1/2 text-[#2a90f7]/40" />
                </div>
                {passError && <p className="text-[9px] font-black text-red-400 uppercase text-center tracking-widest">Security Breach: Invalid Key</p>}
              </div>
              <button 
                type="submit" 
                className="w-full h-14 rounded-2xl font-black uppercase tracking-[0.2em] text-[12px] flex items-center justify-center gap-3 transition-all duration-500 bg-[#2a90f7] text-white hover:scale-[1.02] shadow-[0_0_30px_-5px_rgba(42,144,247,0.4)]"
              >
                Decrypt Engine
                <ChevronRight size={18} />
              </button>
            </form>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6">
      <div className="flex flex-col md:flex-row md:items-end justify-between gap-6 pb-2">
        <div className="space-y-1">
          <div className="flex items-center gap-2 mb-2">
            <div className="bg-[#2a90f7]/20 p-2 rounded-lg text-[#2a90f7] shadow-lg shadow-[#2a90f7]/20 backdrop-blur-md">
              <Activity size={24} />
            </div>
            <Badge variant="outline" className="text-[10px] font-black uppercase tracking-wider border-[#2a90f7]/30 text-[#2a90f7] bg-[#2a90f7]/5">
              Advanced Backtesting
            </Badge>
          </div>
          <h1 className="text-3xl md:text-5xl font-black text-foreground tracking-tighter uppercase leading-none">
            Strategy Engine
          </h1>
          <p className="text-[11px] font-bold text-muted-foreground uppercase opacity-80 flex items-center gap-2 tracking-widest">
            <Fingerprint size={12} className="text-[#2a90f7]" />
            Verifying: {source === "coingecko" ? "CoinGecko Market Records"
              : source === "binance" ? "Binance Market Records"
              : source === "ict" ? "ICT / SMC Setup History"
              : "Cross-Market Signal Database"}
          </p>
        </div>
        
        <div className="flex flex-col md:flex-row items-center gap-3">
          <div className="bg-white/5 border border-white/10 rounded-2xl p-4 backdrop-blur-xl hidden md:block">
            <div className="flex items-center gap-3 text-muted-foreground mb-1">
              <ShieldCheck size={14} className="text-[#23d565]" />
              <span className="text-[10px] font-black uppercase">Data Integrity Active</span>
            </div>
            <p className="text-[9px] font-bold opacity-60 max-w-[200px] leading-tight uppercase">
              Simulating using immutable database records and live exchange klines.
            </p>
          </div>
          <button
            onClick={() => { setShowSavedRuns(v => !v); if (!showSavedRuns) loadSavedRuns(); }}
            className={cn(
              "flex items-center gap-2 px-4 py-2 rounded-xl text-[10px] font-black uppercase transition-all border shadow-lg",
              showSavedRuns
                ? "bg-[#2a90f7]/20 text-[#2a90f7] border-[#2a90f7]/30"
                : "bg-white/5 hover:bg-white/10 text-muted-foreground border-white/10"
            )}
          >
            <History size={12} />
            Saved Runs
            {savedRuns.length > 0 && (
              <span className="bg-[#2a90f7] text-white text-[8px] font-black px-1.5 py-0.5 rounded-full min-w-[18px] text-center">
                {savedRuns.length}
              </span>
            )}
          </button>
          <button
            onClick={logout}
            className="flex items-center gap-2 px-4 py-2 rounded-xl bg-red-500/5 hover:bg-red-500/10 text-[10px] font-black uppercase text-red-500 transition-all border border-red-500/10 shadow-lg shadow-red-500/5 group/lock"
          >
            <Lock size={12} className="group-hover:scale-110 transition-transform" />
            Lock Engine
          </button>
        </div>
      </div>

      <div className="relative group/config">
        <div className="absolute -inset-1 bg-gradient-to-r from-primary/20 to-transparent rounded-3xl blur-2xl opacity-50 transition duration-1000 group-hover/config:opacity-75" />
        
        <div className="relative bg-card/10 backdrop-blur-3xl border border-white/10 rounded-3xl overflow-hidden shadow-2xl">
          <div className="flex items-center justify-between px-6 py-4 border-b border-white/5 bg-white/5">
            <div className="flex items-center gap-3">
              <div className="bg-[#2a90f7]/20 p-1.5 rounded-lg text-[#2a90f7]">
                <SlidersHorizontal size={14} />
              </div>
              <div className="flex flex-col">
                <span className="text-[12px] font-black uppercase tracking-widest text-foreground">Parameter Vault</span>
                <span className="text-[8px] font-bold text-muted-foreground uppercase">Configure Simulation Constraints</span>
              </div>
            </div>
            <button
              onClick={() => setShowAdvanced(v => !v)}
              className="flex items-center gap-2 px-3 py-1.5 rounded-xl bg-white/5 hover:bg-white/10 text-[10px] font-black uppercase text-muted-foreground hover:text-foreground transition-all border border-white/5"
            >
              <Activity size={12} className={cn("transition-transform duration-500", showAdvanced ? "rotate-180" : "")} />
              {showAdvanced ? "Basic View" : "Advanced Controls"}
            </button>
          </div>

          <div className="p-6 space-y-6">
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-7 gap-4 items-end">
              <ConfigField label="Signal Source">
                <div className="relative">
                  <select value={source} onChange={e => setSource(e.target.value)} className={selectBase}>
                    <option value="all">All Sources</option>
                    <option value="coingecko">CoinGecko Market</option>
                    <option value="binance">Binance Market</option>
                    <option value="ict">ICT / SMC</option>
                  </select>
                  <ChevronDown size={12} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                </div>
              </ConfigField>

              <ConfigField label="Timeframe">
                <div className="relative">
                  <select value={timeframe} onChange={e => setTimeframe(e.target.value)} className={selectBase}>
                    <option value="all">All Timeframes</option>
                    {["5m", "15m", "30m", "1h", "4h", "1d"].map(tf => (
                      <option key={tf} value={tf}>{tf.toUpperCase()}</option>
                    ))}
                  </select>
                  <ChevronDown size={12} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                </div>
              </ConfigField>

              <ConfigField label="From Date">
                <input type="date" value={fromDate} onChange={e => setFromDate(e.target.value)} className={fieldBase} />
              </ConfigField>

              <ConfigField label="To Date">
                <input type="date" value={toDate} onChange={e => setToDate(e.target.value)} className={fieldBase} />
              </ConfigField>

              <ConfigField label="Capital ($)" sub="total account">
                <input
                  type="number" min={0} value={capital}
                  onChange={e => setCapital(Math.max(0, parseFloat(e.target.value) || 0))}
                  className={fieldBase}
                />
              </ConfigField>

              <ConfigField label="% Per Trade" sub="of capital">
                <input
                  type="number" min={0.1} max={100} step={0.1} value={pctPerTrade}
                  onChange={e => setPctPerTrade(Math.min(100, Math.max(0.1, parseFloat(e.target.value) || 0.1)))}
                  className={fieldBase}
                />
              </ConfigField>

              <ConfigField label="Per-Trade Size" sub="computed exec">
                <div className="h-11 px-4 rounded-xl border border-[#2a90f7]/20 bg-[#2a90f7]/5 flex items-center justify-between backdrop-blur-xl group/size relative overflow-hidden">
                  <div className="absolute top-0 left-0 w-full h-px bg-gradient-to-r from-transparent via-[#2a90f7]/30 to-transparent" />
                  <span className="text-[14px] font-black text-[#2a90f7] tabular-nums drop-shadow-sm">{fmtMoney(tradeSize)}</span>
                  <Badge className="text-[9px] font-black bg-[#2a90f7] text-primary-foreground border-none px-1.5 rounded-md">{pctPerTrade}%</Badge>
                </div>
              </ConfigField>
            </div>

            <div className="grid grid-cols-2 lg:grid-cols-4 gap-4 items-end">
              <ConfigField label="Signal Direction">
                <div className="relative">
                  <select value={direction} onChange={e => setDirection(e.target.value as "ALL" | "LONG" | "SHORT")} className={selectBase}>
                    <option value="ALL">All (BUY + SELL)</option>
                    <option value="LONG">Long / Buy only</option>
                    <option value="SHORT">Short / Sell only</option>
                  </select>
                  <ChevronDown size={12} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                </div>
              </ConfigField>

              <ConfigField label="Min Score">
                <div className="relative">
                  <select value={minScore} onChange={e => setMinScore(parseInt(e.target.value))} className={selectBase}>
                    <option value={0}>All signals</option>
                    <option value={50}>Score ≥ 50</option>
                    <option value={60}>Score ≥ 60</option>
                    <option value={70}>Score ≥ 70</option>
                    <option value={80}>Score ≥ 80</option>
                  </select>
                  <ChevronDown size={12} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                </div>
              </ConfigField>
            </div>

            {showAdvanced && (
              <div className="pt-4 border-t border-white/5 grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-4 items-end">
                <ConfigField label="SL Multiplier" sub="× ATR14">
                  <input type="number" min={0.5} max={10} step={0.5} value={slMult} onChange={e => setSlMult(parseFloat(e.target.value) || 2)} className={fieldBase} />
                </ConfigField>
                <ConfigField label="TP Multiplier" sub="× ATR14">
                  <input type="number" min={0.5} max={20} step={0.5} value={tpMult} onChange={e => setTpMult(parseFloat(e.target.value) || 3)} className={fieldBase} />
                </ConfigField>
                <ConfigField label="Max Forward Bars" sub="per trade">
                  <div className="relative">
                    <select value={maxForwardBars} onChange={e => setMaxForwardBars(parseInt(e.target.value))} className={selectBase}>
                      <option value={100}>100 bars</option>
                      <option value={200}>200 bars</option>
                      <option value={500}>500 bars</option>
                      <option value={1000}>1000 bars</option>
                    </select>
                    <ChevronDown size={12} className="absolute right-3.5 top-1/2 -translate-y-1/2 text-muted-foreground pointer-events-none" />
                  </div>
                </ConfigField>
                <div className="flex flex-col gap-1 text-[10px] text-muted-foreground pt-4">
                  <span className="font-bold text-foreground">R:R = 1:{(tpMult / slMult).toFixed(2)}</span>
                  <span>Break-even win rate: {Math.round((slMult / (slMult + tpMult)) * 1000) / 10}%</span>
                </div>
              </div>
            )}

            <div className="flex flex-col sm:flex-row items-center gap-6 pt-6 border-t border-white/5">
              <button
                onClick={run}
                disabled={loading}
                className={cn(
                  "w-full sm:w-auto flex items-center justify-center gap-3 h-14 px-10 rounded-2xl font-black text-[14px] uppercase tracking-widest transition-all duration-500 relative overflow-hidden group/btn",
                  "bg-[#2a90f7] text-white shadow-[0_0_40px_-10px_rgba(42,144,247,0.5)]",
                  "hover:scale-[1.02] hover:shadow-[0_0_60px_-10px_rgba(42,144,247,0.7)] active:scale-[0.98] disabled:opacity-40"
                )}
              >
                <div className="absolute inset-0 bg-gradient-to-r from-transparent via-white/10 to-transparent -translate-x-full group-hover/btn:translate-x-full transition-transform duration-1000" />
                {loading
                  ? <><RefreshCw size={18} className="animate-spin" /> Decompressing Data...</>
                  : <><Zap size={18} className="fill-current animate-pulse" /> Launch Backtest</>}
              </button>

              <div className="flex flex-col">
                {rawResult && !loading ? (
                  <div className="flex flex-col gap-1">
                    <span className="text-[10px] font-black text-foreground uppercase tracking-wider">Simulation Ready</span>
                    <span className="text-[11px] font-bold text-muted-foreground">
                      Analyzed <span className="text-[#2a90f7]">{rawResult.coinsScanned}</span> vectors · <span className="text-[#2a90f7]">{filteredTrades.length}</span> executions
                    </span>
                    {savingRun && (
                      <span className="flex items-center gap-1 text-[9px] font-black text-amber-400 uppercase tracking-widest">
                        <Save size={10} className="animate-pulse" /> Saving run...
                      </span>
                    )}
                    {savedRunId && !savingRun && (
                      <span className="flex items-center gap-1 text-[9px] font-black text-[#23d565] uppercase tracking-widest">
                        <CheckCircle2 size={10} /> Saved to history
                      </span>
                    )}
                  </div>
                ) : (
                  <div className="flex flex-col">
                     <span className="text-[10px] font-black text-muted-foreground/60 uppercase tracking-wider">Engine Idle</span>
                     <p className="text-[11px] font-bold text-muted-foreground max-w-[400px]">
                      Using permanent <span className="text-[#2a90f7] underline">ledger records</span> from {source === "all" ? "global database" : source.toUpperCase() + " module"}.
                    </p>
                  </div>
                )}
              </div>
            </div>
          </div>
        </div>
      </div>

      {error && (
        <div className="rounded-2xl border border-red-500/20 bg-red-500/5 p-4 text-[12px] text-red-500 font-bold backdrop-blur-md animate-in fade-in slide-in-from-top-2">
          {error}
        </div>
      )}

      {loading && (
        <div className="space-y-6">
          <div className="grid grid-cols-2 lg:grid-cols-6 gap-4">
            {[...Array(6)].map((_, i) => <Skeleton key={i} className="h-32 rounded-2xl bg-white/5" />)}
          </div>
          <Skeleton className="h-40 rounded-2xl bg-white/5" />
          <Skeleton className="h-96 rounded-2xl bg-white/5" />
        </div>
      )}

      {stats && !loading && (
        <div className="space-y-8 animate-in fade-in duration-700">
          <div className="flex flex-wrap gap-4 items-center text-[11px] font-black text-muted-foreground uppercase tracking-widest bg-white/5 px-4 py-2 rounded-full border border-white/5 w-fit">
            <span>{rawResult!.coinsScanned} Pairs Scanned</span>
            <div className="w-1 h-1 rounded-full bg-white/20" />
            <span>{filteredTrades.length} Trades Executed</span>
            <div className="w-1 h-1 rounded-full bg-white/20" />
            <span className="text-[#23d565]">{stats.wins.length}W</span>
            <span>/</span>
            <span className="text-[#f6465d]">{stats.losses.length}L</span>
            <div className="w-1 h-1 rounded-full bg-white/20" />
            <span>Basis: {fmtMoney(tradeSize)}</span>
          </div>

          <div className="grid grid-cols-2 md:grid-cols-3 lg:grid-cols-6 gap-4">
            <StatCard label="Win Rate" value={`${stats.winRate}%`} sub={`${stats.wins.length}W · ${stats.losses.length}L`} color={stats.winRate >= breakEvenWr ? "green" : "red"} icon={Target} trend={{ val: stats.winRate >= breakEvenWr ? "Profitable" : "Losing", isPos: stats.winRate >= breakEvenWr }} />
            <StatCard label="Profit Factor" value={stats.profitFactor === 999 ? "∞" : `${stats.profitFactor}×`} sub="Gross P&L Ratio" color={stats.profitFactor >= 1.3 ? "green" : stats.profitFactor >= 1 ? "amber" : "red"} icon={TrendingUp} />
            <StatCard label="Net Return" value={`${stats.totalPnlPct >= 0 ? "+" : ""}${stats.totalPnlPct}%`} sub={fmtMoney(tradeSize * stats.totalPnlPct / 100) + " Profit"} color={stats.totalPnlPct >= 0 ? "green" : "red"} icon={BarChart2} />
            <StatCard label="Sharpe Proxy" value={`${stats.sharpe}`} sub="Efficiency Score" color={stats.sharpe >= 2 ? "green" : stats.sharpe >= 1 ? "amber" : "red"} icon={Activity} />
            <StatCard label="Expectancy" value={`${stats.expectancy > 0 ? "+" : ""}${stats.expectancy}%`} sub="Avg. Gain/Trade" color={stats.expectancy >= 0.5 ? "green" : stats.expectancy >= 0 ? "amber" : "red"} icon={Focus} />
            <StatCard label="Drawdown" value={`-${stats.maxDrawdown}%`} sub={`RF: ${stats.recoveryFactor}`} color={stats.maxDrawdown <= 10 ? "green" : stats.maxDrawdown <= 25 ? "amber" : "red"} icon={AlertTriangle} />
          </div>

          <div className="flex items-center justify-between p-1">
            <div className="flex items-center gap-10">
               <div className="flex flex-col"><span className="text-[10px] uppercase font-black text-muted-foreground/40 tracking-widest mb-1">Avg Duration</span><span className="text-[16px] font-black">{stats.avgBarsHeld || 0} bars</span></div>
               <div className="flex flex-col"><span className="text-[10px] uppercase font-black text-muted-foreground/40 tracking-widest mb-1">Avg Trade</span><span className={cn("text-[16px] font-black", stats.avgPnlPct >= 0 ? "text-[#23d565]" : "text-[#f6465d]")}>{stats.avgPnlPct >= 0 ? "+" : ""}{stats.avgPnlPct}%</span></div>
               <div className="flex flex-col"><span className="text-[10px] uppercase font-black text-muted-foreground/40 tracking-widest mb-1">Recov. Factor</span><span className="text-[16px] font-black text-amber-500">{stats.recoveryFactor}</span></div>
            </div>
            <button onClick={handleExportCsv} className="flex items-center gap-2 px-6 py-3 rounded-2xl border border-white/10 bg-white/5 hover:bg-white/10 text-[11px] font-black uppercase tracking-widest transition-all shadow-xl backdrop-blur-md">
              <Download size={14} /> 
              Export Dataset
            </button>
          </div>

          <div className="relative overflow-hidden bg-card/10 backdrop-blur-3xl border border-white/10 rounded-3xl p-6 shadow-2xl">
            <div className="flex items-center gap-3 mb-6">
               <div className="p-1.5 rounded-lg bg-[#2a90f7]/20 text-[#2a90f7]"><BarChart2 size={16} /></div>
               <h2 className="text-[12px] font-black uppercase tracking-[0.2em] text-foreground">Cumulative Performance Spectrum</h2>
            </div>
            <EquityCurve trades={filteredTrades} capital={capital} pctPerTrade={pctPerTrade} />
          </div>

          <CoinResultsTable coinResults={stats!.coinResults} fullLength={stats!.coinResults.length} />
          <TradeLog trades={filteredTrades} capital={capital} pctPerTrade={pctPerTrade} />
        </div>
      )}

      {/* ── Saved Runs Panel ─────────────────────────────────────────── */}
      {showSavedRuns && (
        <div className="relative bg-card/10 backdrop-blur-3xl border border-white/10 rounded-3xl overflow-hidden shadow-2xl animate-in fade-in slide-in-from-top-3 duration-300">
          <div className="flex items-center justify-between px-6 py-4 border-b border-white/5 bg-white/5">
            <div className="flex items-center gap-3">
              <div className="bg-[#2a90f7]/20 p-1.5 rounded-lg text-[#2a90f7]"><History size={14} /></div>
              <div>
                <span className="text-[12px] font-black uppercase tracking-widest text-foreground">Saved Backtest Runs</span>
                <p className="text-[9px] font-bold text-muted-foreground uppercase tracking-wide">{savedRuns.length} runs stored · auto-saved on every execution</p>
              </div>
            </div>
            <button
              onClick={handleExportAllCsv}
              disabled={savedRuns.length === 0}
              className="flex items-center gap-2 px-4 py-2 rounded-xl bg-white/5 hover:bg-white/10 text-[10px] font-black uppercase text-muted-foreground transition-all border border-white/10 disabled:opacity-30"
            >
              <Download size={12} /> Export All
            </button>
          </div>

          {loadingRuns ? (
            <div className="p-8 text-center text-[11px] text-muted-foreground font-bold uppercase">
              <RefreshCw size={16} className="animate-spin mx-auto mb-2" /> Loading runs...
            </div>
          ) : savedRuns.length === 0 ? (
            <div className="p-12 text-center">
              <Database size={32} className="text-muted-foreground/20 mx-auto mb-3" />
              <p className="text-[12px] font-black text-muted-foreground uppercase tracking-widest">No runs saved yet</p>
              <p className="text-[10px] font-bold text-muted-foreground/50 mt-1">Every backtest run is automatically stored here.</p>
            </div>
          ) : (
            <div className="overflow-x-auto">
              <Table>
                <TableHeader>
                  <TableRow className="gecko-table-header">
                    <TableHead className="text-[10px] font-black">Run Name</TableHead>
                    <TableHead className="text-[10px] font-black">Date</TableHead>
                    <TableHead className="text-right text-[10px] font-black">Trades</TableHead>
                    <TableHead className="text-right text-[10px] font-black">Win Rate</TableHead>
                    <TableHead className="text-right text-[10px] font-black">Total P&L %</TableHead>
                    <TableHead className="text-right text-[10px] font-black">Profit Factor</TableHead>
                    <TableHead className="text-right text-[10px] font-black">Max DD %</TableHead>
                    <TableHead className="text-right text-[10px] font-black">Capital</TableHead>
                    <TableHead className="text-[10px] font-black text-center">Actions</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {savedRuns.map(run => (
                    <TableRow
                      key={run.id}
                      className={cn("text-[11px] cursor-pointer hover:bg-white/[0.02]",
                        savedRunId === run.id && "bg-[#2a90f7]/5 border-l-2 border-l-[#2a90f7]")}
                    >
                      <TableCell className="max-w-[220px]">
                        <div className="font-black text-foreground truncate" title={run.name}>{run.name || run.id}</div>
                        <div className="flex gap-1 mt-0.5 flex-wrap">
                          <Badge className="text-[8px] font-black px-1 py-0 bg-[#2a90f7]/10 text-[#2a90f7] border-0">{run.source}</Badge>
                          <Badge className="text-[8px] font-black px-1 py-0 bg-white/5 text-muted-foreground border-0">{run.timeframe}</Badge>
                          <Badge className="text-[8px] font-black px-1 py-0 bg-white/5 text-muted-foreground border-0">{run.direction}</Badge>
                        </div>
                      </TableCell>
                      <TableCell className="text-muted-foreground text-[10px] whitespace-nowrap" suppressHydrationWarning>
                        {new Date(run.created_at).toLocaleString([], { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-muted-foreground">{run.total_trades}</TableCell>
                      <TableCell className="text-right tabular-nums">
                        <span className={cn("font-bold", run.win_rate >= 50 ? "text-[#23d565]" : "text-[#f6465d]")}>{run.win_rate}%</span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <span className={cn("font-black", run.total_pnl_pct >= 0 ? "text-[#23d565]" : "text-[#f6465d]")}>
                          {run.total_pnl_pct >= 0 ? "+" : ""}{run.total_pnl_pct}%
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <span className={cn("font-bold", run.profit_factor >= 1.3 ? "text-[#23d565]" : run.profit_factor >= 1 ? "text-amber-400" : "text-[#f6465d]")}>
                          {run.profit_factor === 999 ? "∞" : `${run.profit_factor}×`}
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums">
                        <span className={cn("font-bold", run.max_drawdown <= 10 ? "text-[#23d565]" : run.max_drawdown <= 25 ? "text-amber-400" : "text-[#f6465d]")}>
                          -{run.max_drawdown}%
                        </span>
                      </TableCell>
                      <TableCell className="text-right tabular-nums text-muted-foreground">${run.capital.toLocaleString()}</TableCell>
                      <TableCell>
                        <div className="flex items-center justify-center gap-1">
                          <button
                            onClick={() => handleLoadRun(run)}
                            title="Load & view this run"
                            className="p-1.5 rounded-lg bg-[#2a90f7]/10 hover:bg-[#2a90f7]/20 text-[#2a90f7] transition-all"
                          >
                            <Eye size={12} />
                          </button>
                          {run.open_trades > 0 && (
                            <button
                              onClick={() => handleResolveOpen(run.id)}
                              disabled={resolvingRunId === run.id}
                              title={`Resolve ${run.open_trades} open trade${run.open_trades > 1 ? "s" : ""}`}
                              className="flex items-center gap-1 px-2 py-1.5 rounded-lg bg-amber-500/10 hover:bg-amber-500/20 text-amber-400 transition-all text-[9px] font-black uppercase disabled:opacity-40"
                            >
                              {resolvingRunId === run.id
                                ? <RefreshCcw size={10} className="animate-spin" />
                                : <RefreshCcw size={10} />}
                              {run.open_trades}
                            </button>
                          )}
                          <button
                            onClick={() => handleExportRunCsv(run.id, run.name || run.id)}
                            title="Export trades as CSV"
                            className="p-1.5 rounded-lg bg-white/5 hover:bg-white/10 text-muted-foreground hover:text-foreground transition-all"
                          >
                            <Download size={12} />
                          </button>
                          <button
                            onClick={() => handleDeleteRun(run.id)}
                            title="Delete run"
                            className="p-1.5 rounded-lg bg-red-500/5 hover:bg-red-500/15 text-red-500/50 hover:text-red-500 transition-all"
                          >
                            <Trash2 size={12} />
                          </button>
                        </div>
                      </TableCell>
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </div>
          )}
        </div>
      )}

      {rawResult && filteredTrades.length === 0 && !loading && (
        <div className="rounded-3xl border border-white/10 bg-white/5 p-12 text-center backdrop-blur-md">
          <div className="bg-white/5 w-16 h-16 rounded-full flex items-center justify-center mx-auto mb-4 border border-white/5">
             <AlertTriangle size={32} className="text-muted-foreground/20" />
          </div>
          <h3 className="text-[14px] font-black text-foreground uppercase tracking-widest mb-2">Null Vector Set</h3>
          <p className="text-[11px] text-muted-foreground font-bold uppercase tracking-tight max-w-[300px] mx-auto opacity-60">
            No trades match the current vault filters. Adjust your parameters to widen the simulation scope.
          </p>
        </div>
      )}
    </div>
  );
}

