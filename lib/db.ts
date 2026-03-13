/**
 * SQLite signal storage — server-side persistent database.
 * File: data/signals.db (auto-created on first run)
 */
import Database from "better-sqlite3";
import path from "path";
import fs from "fs";

const DATA_DIR = path.join(process.cwd(), "data");
if (!fs.existsSync(DATA_DIR)) fs.mkdirSync(DATA_DIR, { recursive: true });

const DB_PATH = path.join(DATA_DIR, "signals.db");

// Bump this whenever the stored data format changes (e.g. price calculation fix).
// On mismatch the signals table is wiped so fresh correct data is stored.
const SCHEMA_VERSION = 6;

let _db: Database.Database | null = null;

function getDb(): Database.Database {
  if (!_db) {
    _db = new Database(DB_PATH);
    _db.pragma("journal_mode = WAL");
    _db.pragma("synchronous = NORMAL");
    initSchema(_db);
  }
  return _db;
}

function initSchema(db: Database.Database) {
  // Version check — wipe signals if schema version changed
  const currentVersion = (db.pragma("user_version") as { user_version: number }[])[0].user_version;
  if (currentVersion !== SCHEMA_VERSION) {
    db.exec("DROP TABLE IF EXISTS signals;");
    db.pragma(`user_version = ${SCHEMA_VERSION}`);
    console.log(`🗄️ [DB] Schema version changed (${currentVersion} → ${SCHEMA_VERSION}). Signals table cleared.`);
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS signals (
      id                  TEXT    PRIMARY KEY,
      coin_id             TEXT    NOT NULL,
      symbol              TEXT    NOT NULL,
      name                TEXT    NOT NULL,
      image               TEXT    DEFAULT '',
      signal_type         TEXT    NOT NULL,
      signal_name         TEXT    DEFAULT '',
      timeframe           TEXT    NOT NULL,
      score               INTEGER NOT NULL,
      entry_price         REAL    NOT NULL,
      detected_at         INTEGER NOT NULL,
      crossover_timestamp INTEGER NOT NULL,
      candles_ago         INTEGER DEFAULT 0,
      stop_loss           REAL    DEFAULT 0,
      take_profit         REAL    DEFAULT 0,
      volatility          REAL    DEFAULT 0,
      formula             TEXT    DEFAULT '',
      ema7                REAL    DEFAULT 0,
      ema25               REAL    DEFAULT 0,
      ema99               REAL    DEFAULT 0,
      crossover_strength  REAL    DEFAULT 0,
      change1h            REAL    DEFAULT 0,
      change24h           REAL    DEFAULT 0,
      volume24h           REAL    DEFAULT 0,
      market_cap          REAL    DEFAULT 0,
      source              TEXT    NOT NULL,
      created_at          INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_source    ON signals(source);
    CREATE INDEX IF NOT EXISTS idx_timeframe ON signals(timeframe);
    CREATE INDEX IF NOT EXISTS idx_created   ON signals(created_at DESC);
    CREATE INDEX IF NOT EXISTS idx_cross_ts  ON signals(crossover_timestamp DESC);

    CREATE TABLE IF NOT EXISTS backtest_runs (
      id                TEXT    PRIMARY KEY,
      name              TEXT    DEFAULT '',
      source            TEXT    NOT NULL,
      timeframe         TEXT    NOT NULL,
      direction         TEXT    NOT NULL,
      from_ts           INTEGER,
      to_ts             INTEGER,
      sl_mult           REAL    NOT NULL,
      tp_mult           REAL    NOT NULL,
      max_forward_bars  INTEGER NOT NULL,
      min_score         INTEGER NOT NULL,
      capital           REAL    NOT NULL,
      pct_per_trade     REAL    NOT NULL,
      total_trades      INTEGER NOT NULL,
      wins              INTEGER NOT NULL,
      losses            INTEGER NOT NULL,
      open_trades       INTEGER NOT NULL,
      win_rate          REAL    NOT NULL,
      avg_pnl_pct       REAL    NOT NULL,
      total_pnl_pct     REAL    NOT NULL,
      profit_factor     REAL    DEFAULT 0,
      max_drawdown      REAL    DEFAULT 0,
      sharpe            REAL    DEFAULT 0,
      trades_json       TEXT    NOT NULL,
      coin_results_json TEXT    NOT NULL,
      created_at        INTEGER NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_bt_created ON backtest_runs(created_at DESC);
  `);
}

// ─── Types ────────────────────────────────────────────────────────────────────

export interface DbSignal {
  id: string;
  coin_id: string;
  symbol: string;
  name: string;
  image: string;
  signal_type: string;
  signal_name: string;
  timeframe: string;
  score: number;
  entry_price: number;
  detected_at: number;
  crossover_timestamp: number;
  candles_ago: number;
  stop_loss: number;
  take_profit: number;
  volatility: number;
  formula: string;
  ema7: number;
  ema25: number;
  ema99: number;
  crossover_strength: number;
  change1h: number;
  change24h: number;
  volume24h: number;
  market_cap: number;
  source: string;
  created_at: number;
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

/** Same dedup logic as the UI's buildEventId */
export function buildSignalId(
  coinId: string,
  signalType: string,
  timeframe: string,
  crossoverTimestamp: number,
): string {
  const minuteFloor = Math.floor(crossoverTimestamp / 60_000) * 60_000;
  return `${coinId}::${signalType}::${timeframe}::${minuteFloor}`;
}

// ─── Write ────────────────────────────────────────────────────────────────────

/**
 * Insert new signals, skip duplicates (INSERT OR IGNORE).
 * Returns the number of newly inserted rows.
 */
export function upsertSignals(
  signals: Array<{
    coinId: string;
    symbol: string;
    name: string;
    image: string;
    signalType: string;
    signalName: string;
    timeframe: string;
    score: number;
    price: number;
    crossoverTimestamp: number;
    candlesAgo: number;
    stopLoss: number;
    takeProfit: number;
    volatility: number;
    formula: string;
    ema7: number;
    ema25?: number;
    ema99: number;
    crossoverStrength: number;
    change1h: number;
    change24h: number;
    volume24h: number;
    marketCap: number;
  }>,
  source: string,
): number {
  const db = getDb();
  const now = Date.now();

  const stmt = db.prepare(`
    INSERT OR IGNORE INTO signals (
      id, coin_id, symbol, name, image,
      signal_type, signal_name, timeframe, score,
      entry_price, detected_at, crossover_timestamp, candles_ago,
      stop_loss, take_profit, volatility, formula,
      ema7, ema25, ema99, crossover_strength,
      change1h, change24h, volume24h, market_cap,
      source, created_at
    ) VALUES (
      @id, @coin_id, @symbol, @name, @image,
      @signal_type, @signal_name, @timeframe, @score,
      @entry_price, @detected_at, @crossover_timestamp, @candles_ago,
      @stop_loss, @take_profit, @volatility, @formula,
      @ema7, @ema25, @ema99, @crossover_strength,
      @change1h, @change24h, @volume24h, @market_cap,
      @source, @created_at
    )
  `);

  const insertAll = db.transaction((items: typeof signals) => {
    let inserted = 0;
    for (const s of items) {
      const id = buildSignalId(s.coinId, s.signalType, s.timeframe, s.crossoverTimestamp);
      const result = stmt.run({
        id,
        coin_id: s.coinId,
        symbol: s.symbol,
        name: s.name,
        image: s.image ?? "",
        signal_type: s.signalType,
        signal_name: s.signalName ?? "",
        timeframe: s.timeframe,
        score: s.score,
        entry_price: s.price,
        detected_at: now,
        crossover_timestamp: s.crossoverTimestamp,
        candles_ago: s.candlesAgo ?? 0,
        stop_loss: s.stopLoss ?? 0,
        take_profit: s.takeProfit ?? 0,
        volatility: s.volatility ?? 0,
        formula: s.formula ?? "",
        ema7: s.ema7 ?? 0,
        ema25: s.ema25 ?? 0,
        ema99: s.ema99 ?? 0,
        crossover_strength: s.crossoverStrength ?? 0,
        change1h: s.change1h ?? 0,
        change24h: s.change24h ?? 0,
        volume24h: s.volume24h ?? 0,
        market_cap: s.marketCap ?? 0,
        source,
        created_at: now,
      });
      inserted += result.changes;
    }
    return inserted;
  });

  return insertAll(signals) as number;
}

// ─── Read ─────────────────────────────────────────────────────────────────────

export function querySignals(opts: {
  source?: string;
  timeframe?: string;
  signalType?: string;
  minScore?: number;
  maxScore?: number;
  fromTs?: number;
  toTs?: number;
  limit?: number;
} = {}): DbSignal[] {
  const db = getDb();
  const params: Record<string, string | number> = {};
  let sql = "SELECT * FROM signals WHERE 1=1";

  if (opts.source) {
    sql += " AND source = @source";
    params.source = opts.source;
  }
  if (opts.timeframe) {
    sql += " AND timeframe = @timeframe";
    params.timeframe = opts.timeframe;
  }
  if (opts.signalType) {
    sql += " AND signal_type = @signalType";
    params.signalType = opts.signalType;
  }
  if (opts.minScore != null && opts.minScore > 0) {
    sql += " AND score >= @minScore";
    params.minScore = opts.minScore;
  }
  if (opts.maxScore != null && opts.maxScore > 0) {
    sql += " AND score <= @maxScore";
    params.maxScore = opts.maxScore;
  }
  if (opts.fromTs != null) {
    sql += " AND crossover_timestamp >= @fromTs";
    params.fromTs = opts.fromTs;
  }
  if (opts.toTs != null) {
    sql += " AND crossover_timestamp <= @toTs";
    params.toTs = opts.toTs;
  }

  sql += " ORDER BY crossover_timestamp ASC";
  sql += ` LIMIT ${opts.limit ?? 50000}`;

  return db.prepare(sql).all(params) as DbSignal[];
}

/** Returns distinct symbols stored in the DB, optionally filtered by source. */
export function queryDistinctSymbols(source?: string): string[] {
  const db = getDb();
  if (source && source !== "all") {
    const rows = db
      .prepare("SELECT DISTINCT symbol FROM signals WHERE source = ? ORDER BY symbol ASC")
      .all(source) as { symbol: string }[];
    return rows.map(r => r.symbol);
  }
  const rows = db
    .prepare("SELECT DISTINCT symbol FROM signals ORDER BY symbol ASC")
    .all() as { symbol: string }[];
  return rows.map(r => r.symbol);
}

export function getSignalCount(source?: string): number {
  const db = getDb();
  if (source) {
    return (
      db
        .prepare("SELECT COUNT(*) as c FROM signals WHERE source = ?")
        .get(source) as { c: number }
    ).c;
  }
  return (db.prepare("SELECT COUNT(*) as c FROM signals").get() as { c: number }).c;
}

// ─── CSV ─────────────────────────────────────────────────────────────────────

const CSV_HEADERS = [
  "ID", "Coin ID", "Symbol", "Name", "Signal Type", "Signal Name",
  "Timeframe", "Score", "Entry Price", "Stop Loss", "Take Profit",
  "Detected At", "Crossover Time", "Candles Ago",
  "EMA7", "EMA25", "EMA99", "Crossover Strength",
  "Change 1h %", "Change 24h %", "Volume 24h", "Market Cap",
  "Volatility", "Formula", "Source", "Created At",
];

function escCsv(val: unknown): string {
  const s = String(val ?? "");
  if (s.includes(",") || s.includes('"') || s.includes("\n")) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

function fmtDate(ms: number): string {
  if (!ms) return "";
  return new Date(ms).toISOString().replace("T", " ").slice(0, 19);
}

// ─── Backtest Runs ────────────────────────────────────────────────────────────

export interface DbBacktestRun {
  id: string;
  name: string;
  source: string;
  timeframe: string;
  direction: string;
  from_ts: number | null;
  to_ts: number | null;
  sl_mult: number;
  tp_mult: number;
  max_forward_bars: number;
  min_score: number;
  capital: number;
  pct_per_trade: number;
  total_trades: number;
  wins: number;
  losses: number;
  open_trades: number;
  win_rate: number;
  avg_pnl_pct: number;
  total_pnl_pct: number;
  profit_factor: number;
  max_drawdown: number;
  sharpe: number;
  trades_json: string;
  coin_results_json: string;
  created_at: number;
}

export function saveBacktestRun(run: Omit<DbBacktestRun, "id" | "created_at">): string {
  const db = getDb();
  const id = `bt_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
  const now = Date.now();
  db.prepare(`
    INSERT INTO backtest_runs (
      id, name, source, timeframe, direction, from_ts, to_ts,
      sl_mult, tp_mult, max_forward_bars, min_score, capital, pct_per_trade,
      total_trades, wins, losses, open_trades, win_rate, avg_pnl_pct, total_pnl_pct,
      profit_factor, max_drawdown, sharpe, trades_json, coin_results_json, created_at
    ) VALUES (
      @id, @name, @source, @timeframe, @direction, @from_ts, @to_ts,
      @sl_mult, @tp_mult, @max_forward_bars, @min_score, @capital, @pct_per_trade,
      @total_trades, @wins, @losses, @open_trades, @win_rate, @avg_pnl_pct, @total_pnl_pct,
      @profit_factor, @max_drawdown, @sharpe, @trades_json, @coin_results_json, @created_at
    )
  `).run({ ...run, id, created_at: now });
  return id;
}

export function queryBacktestRuns(limit = 100): DbBacktestRun[] {
  const db = getDb();
  return db.prepare(
    "SELECT * FROM backtest_runs ORDER BY created_at DESC LIMIT ?"
  ).all(limit) as DbBacktestRun[];
}

export function getBacktestRun(id: string): DbBacktestRun | null {
  const db = getDb();
  return db.prepare("SELECT * FROM backtest_runs WHERE id = ?").get(id) as DbBacktestRun | null;
}

export function deleteBacktestRun(id: string): void {
  const db = getDb();
  db.prepare("DELETE FROM backtest_runs WHERE id = ?").run(id);
}

export function updateBacktestRunTrades(
  id: string,
  trades_json: string,
  wins: number,
  losses: number,
  open_trades: number,
  win_rate: number,
  avg_pnl_pct: number,
  total_pnl_pct: number,
  profit_factor: number,
  max_drawdown: number,
  sharpe: number,
): void {
  const db = getDb();
  db.prepare(`
    UPDATE backtest_runs SET
      trades_json = ?, wins = ?, losses = ?, open_trades = ?,
      win_rate = ?, avg_pnl_pct = ?, total_pnl_pct = ?,
      profit_factor = ?, max_drawdown = ?, sharpe = ?
    WHERE id = ?
  `).run(trades_json, wins, losses, open_trades, win_rate, avg_pnl_pct,
    total_pnl_pct, profit_factor, max_drawdown, sharpe, id);
}

export function exportBacktestRunCsv(id: string): string {
  const run = getBacktestRun(id);
  if (!run) return "";
  type Trade = {
    symbol: string; direction: string; entryTimestamp: number; exitTimestamp: number | null;
    entryPrice: number; exitPrice: number | null; pnlPct: number | null;
    durationCandles: number | null; result: string;
  };
  const trades: Trade[] = JSON.parse(run.trades_json);
  const tradeSize = run.capital * (run.pct_per_trade / 100);
  const headers = ["Symbol","Direction","Entry Time","Entry Price","Exit Time","Exit Price","Duration (candles)","Result","P&L %","P&L $"];
  const lines = [headers.join(",")];
  for (const t of trades) {
    const dollar = t.pnlPct != null ? tradeSize * (t.pnlPct / 100) : "";
    lines.push([
      escCsv(t.symbol),
      escCsv(t.direction),
      escCsv(t.entryTimestamp ? new Date(t.entryTimestamp).toISOString() : ""),
      escCsv(t.entryPrice),
      escCsv(t.exitTimestamp ? new Date(t.exitTimestamp).toISOString() : ""),
      escCsv(t.exitPrice ?? ""),
      escCsv(t.durationCandles ?? ""),
      escCsv(t.result),
      escCsv(t.pnlPct ?? ""),
      escCsv(typeof dollar === "number" ? dollar.toFixed(2) : ""),
    ].join(","));
  }
  return lines.join("\r\n");
}

export function exportBacktestRunCsvAll(): string {
  const runs = queryBacktestRuns(10000);
  const headers = ["Run ID","Name","Source","Timeframe","Direction","From","To","SL Mult","TP Mult","Trades","Wins","Losses","Open","Win Rate %","Avg P&L %","Total P&L %","Profit Factor","Max Drawdown %","Sharpe","Capital","% Per Trade","Run Date"];
  const lines = [headers.join(",")];
  for (const r of runs) {
    lines.push([
      escCsv(r.id), escCsv(r.name), escCsv(r.source), escCsv(r.timeframe), escCsv(r.direction),
      escCsv(r.from_ts ? new Date(r.from_ts).toISOString().split("T")[0] : ""),
      escCsv(r.to_ts ? new Date(r.to_ts).toISOString().split("T")[0] : ""),
      escCsv(r.sl_mult), escCsv(r.tp_mult),
      escCsv(r.total_trades), escCsv(r.wins), escCsv(r.losses), escCsv(r.open_trades),
      escCsv(r.win_rate), escCsv(r.avg_pnl_pct), escCsv(r.total_pnl_pct),
      escCsv(r.profit_factor), escCsv(r.max_drawdown), escCsv(r.sharpe),
      escCsv(r.capital), escCsv(r.pct_per_trade),
      escCsv(new Date(r.created_at).toISOString()),
    ].join(","));
  }
  return lines.join("\r\n");
}

export function exportCsv(opts: { source?: string; timeframe?: string; signalType?: string; minScore?: number } = {}): string {
  const rows = querySignals({ ...opts, limit: 100_000 });
  const lines: string[] = [CSV_HEADERS.join(",")];

  for (const r of rows) {
    lines.push([
      escCsv(r.id),
      escCsv(r.coin_id),
      escCsv(r.symbol),
      escCsv(r.name),
      escCsv(r.signal_type),
      escCsv(r.signal_name),
      escCsv(r.timeframe),
      escCsv(r.score),
      escCsv(r.entry_price),
      escCsv(r.stop_loss),
      escCsv(r.take_profit),
      escCsv(fmtDate(r.detected_at)),
      escCsv(fmtDate(r.crossover_timestamp)),
      escCsv(r.candles_ago),
      escCsv(r.ema7),
      escCsv(r.ema25),
      escCsv(r.ema99),
      escCsv(r.crossover_strength),
      escCsv(r.change1h),
      escCsv(r.change24h),
      escCsv(r.volume24h),
      escCsv(r.market_cap),
      escCsv(r.volatility),
      escCsv(r.formula),
      escCsv(r.source),
      escCsv(fmtDate(r.created_at)),
    ].join(","));
  }

  return lines.join("\r\n");
}
