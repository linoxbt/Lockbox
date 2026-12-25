// SQLite store (node:sqlite, built into Node 22). The indexer is the
// long-term record: RPC only keeps about 7 days of events (D-005).
//
// Amounts are i128 on-chain, so they are stored as decimal TEXT and summed
// with BigInt in JS, never as SQLite integers.

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Inflow, InvoiceRow } from "./status.ts";

/** Ledgers missing from the indexed history: [from, to). Repaired by a backfill (or an operator's forced clear). */
export interface HistoryGap {
  id: number;
  from: number;
  /** First ledger indexed again after the gap (exclusive end). */
  to: number;
  why: string;
  /** "start": before the history's first ledger (start_ledger); "cursor": inside it (the cursor expired). */
  kind: "start" | "cursor";
  recordedAt: string;
  repairedAt: string | null;
  /** How it was repaired: "backfill from <origin>", or "forced by operator". */
  repairedBy: string | null;
}

const SCHEMA = `
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- USDC SAC transfers into (direction 'in') or out of ('out') the lockbox.
CREATE TABLE IF NOT EXISTS transfers (
  event_id  TEXT PRIMARY KEY,
  lockbox   TEXT NOT NULL,
  ledger    INTEGER NOT NULL,
  closed_at TEXT NOT NULL,
  tx_hash   TEXT NOT NULL,
  direction TEXT NOT NULL CHECK (direction IN ('in', 'out')),
  from_addr TEXT NOT NULL,
  to_addr   TEXT NOT NULL,
  muxed_id  TEXT,            -- u64 as text; NULL when not a muxed payment
  memo      TEXT,
  amount    TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS transfers_by_id   ON transfers (lockbox, direction, muxed_id);
CREATE INDEX IF NOT EXISTS transfers_by_from ON transfers (from_addr);

-- The lockbox contract's own events, as emitted.
CREATE TABLE IF NOT EXISTS lockbox_events (
  event_id   TEXT PRIMARY KEY,
  lockbox    TEXT NOT NULL,
  ledger     INTEGER NOT NULL,
  closed_at  TEXT NOT NULL,
  tx_hash    TEXT NOT NULL,
  name       TEXT NOT NULL,
  invoice_id TEXT,
  data       TEXT NOT NULL   -- JSON, bigints as strings
);
CREATE INDEX IF NOT EXISTS lockbox_events_by_id ON lockbox_events (lockbox, invoice_id);

-- Invoices, projected from the events above (or read from the contract
-- when their creation is older than the indexed history).
CREATE TABLE IF NOT EXISTS invoices (
  lockbox      TEXT NOT NULL,
  id           TEXT NOT NULL,
  amount       TEXT NOT NULL,
  due          INTEGER NOT NULL,
  debtor       TEXT NOT NULL,
  acknowledged INTEGER NOT NULL DEFAULT 0,
  status       TEXT NOT NULL,
  source       TEXT NOT NULL DEFAULT 'event',
  PRIMARY KEY (lockbox, id)
);

-- sweep() calls the keeper submitted. status: 'confirmed', 'pending' or 'noop'
-- (landed but paid 0: another account swept first);
-- (sent, outcome not seen yet; resolved from the swept events by tx hash).
CREATE TABLE IF NOT EXISTS keeper_runs (
  tx_hash TEXT PRIMARY KEY,
  lockbox TEXT NOT NULL,
  ledger  INTEGER NOT NULL,
  paid    TEXT NOT NULL,
  at      TEXT NOT NULL,
  status  TEXT NOT NULL DEFAULT 'confirmed'
);
CREATE INDEX IF NOT EXISTS lockbox_events_by_tx ON lockbox_events (tx_hash);
`;

/**
 * Schema migrations, applied in order and recorded in `schema_migrations` (audit, Dec 25: columns were patched in with
 * ad-hoc checks). Each runs once, in a transaction with its record. Never edit a released migration: add one.
 */
const MIGRATIONS: Array<{ version: number; name: string; up: (db: DatabaseSync) => void }> = [
  {
    version: 1,
    name: "base schema",
    up: (db) => {
      db.exec(SCHEMA);
      // Databases created before keeper_runs.status existed.
      const cols = db.prepare("PRAGMA table_info(keeper_runs)").all() as Array<{ name: string }>;
      if (!cols.some((c) => c.name === "status")) db.exec("ALTER TABLE keeper_runs ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed'");
    },
  },
  {
    version: 2,
    name: "history gaps as ledger ranges",
    up: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS history_gaps (
        id          INTEGER PRIMARY KEY AUTOINCREMENT,
        from_ledger INTEGER NOT NULL,
        to_ledger   INTEGER NOT NULL,
        why         TEXT NOT NULL,
        kind        TEXT NOT NULL CHECK (kind IN ('start', 'cursor')),
        recorded_at TEXT NOT NULL,
        repaired_at TEXT,
        repaired_by TEXT
      )`);
      // A gap recorded before ranges existed: only its reason and the ledger the history resumed at were kept.
      const meta = (k: string) => (db.prepare("SELECT value FROM meta WHERE key = ?").get(k) as { value: string } | undefined)?.value ?? null;
      const why = meta("history_gap");
      if (!why) return;
      const until = Number(meta("history_gap_until") ?? 0);
      const start = Number(meta("start_ledger") ?? 0);
      const deploy = /deploy ledger (\d+) is older/.exec(why);
      // A deploy-ledger gap names its start. Otherwise the range is widened to the whole history before the resume
      // point: earlier gaps may have been folded into the same record, so nothing narrower is safe.
      const [from, kind] = deploy ? [Number(deploy[1]), "start"] : [start > 0 && start < until ? start : 1, "cursor"];
      db.prepare("INSERT INTO history_gaps (from_ledger, to_ledger, why, kind, recorded_at) VALUES (?, ?, ?, ?, ?)")
        .run(from, Math.max(until, from), `${why} (recorded before gap ranges)`, kind, new Date().toISOString());
    },
  },
  {
    version: 3,
    name: "keeper fee spend per day and lockbox",
    up: (db) => {
      db.exec(`CREATE TABLE IF NOT EXISTS keeper_spend (
        day     TEXT NOT NULL,
        lockbox TEXT NOT NULL,
        stroops TEXT NOT NULL,
        txs     INTEGER NOT NULL,
        PRIMARY KEY (day, lockbox)
      )`);
    },
  },
];

export const SCHEMA_VERSION = MIGRATIONS.at(-1)!.version;

export interface TransferRow extends Inflow {
  direction: "in" | "out";
  to: string;
}

export interface EventRow {
  eventId: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  name: string;
  invoiceId: bigint | null;
  data: Record<string, unknown>;
}

const jsonBig = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));

export class Store {
  readonly db: DatabaseSync;
  readonly lockbox: string;

  constructor(path: string, lockbox: string) {
    if (path !== ":memory:") mkdirSync(dirname(path), { recursive: true });
    this.db = new DatabaseSync(path);
    // The API and the poller share this connection, but a backup or a second
    // reader can briefly hold the file: wait instead of failing.
    this.db.exec("PRAGMA busy_timeout = 5000;");
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.lockbox = lockbox;
    this.#migrate();
  }

  #migrate(): void {
    this.db.exec("CREATE TABLE IF NOT EXISTS schema_migrations (version INTEGER PRIMARY KEY, name TEXT NOT NULL, applied_at TEXT NOT NULL)");
    this.db.exec("CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    const done = new Set((this.db.prepare("SELECT version FROM schema_migrations").all() as Array<{ version: number }>).map((r) => r.version));
    const newest = Math.max(0, ...done);
    if (newest > SCHEMA_VERSION) throw new Error(`database schema ${newest} is newer than this indexer's (${SCHEMA_VERSION}): update the indexer`);
    for (const m of MIGRATIONS) {
      if (done.has(m.version)) continue;
      this.tx(() => {
        m.up(this.db);
        this.db.prepare("INSERT INTO schema_migrations (version, name, applied_at) VALUES (?, ?, ?)").run(m.version, m.name, new Date().toISOString());
      });
    }
    this.#syncGapMeta();
  }

  /** The schema version this database is at. */
  schemaVersion(): number {
    return (this.db.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number | null }).v ?? 0;
  }

  /** Bumped on every write; the API caches derived views per version. */
  version = 0;

  getMeta(key: string): string | null {
    const row = this.db.prepare("SELECT value FROM meta WHERE key = ?").get(key) as { value: string } | undefined;
    return row?.value ?? null;
  }

  setMeta(key: string, value: string): void {
    this.db.prepare("INSERT INTO meta (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
      .run(key, value);
  }

  /** Runs `fn` in one transaction: a batch of events and its cursor commit together. */
  tx<T>(fn: () => T): T {
    this.db.exec("BEGIN");
    try {
      const out = fn();
      this.db.exec("COMMIT");
      return out;
    } catch (e) {
      this.db.exec("ROLLBACK");
      throw e;
    }
  }

  /** Returns false if the event was already stored. */
  addTransfer(t: TransferRow): boolean {
    const r = this.db.prepare(
      `INSERT OR IGNORE INTO transfers
       (event_id, lockbox, ledger, closed_at, tx_hash, direction, from_addr, to_addr, muxed_id, memo, amount)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(
      t.eventId, this.lockbox, t.ledger, t.closedAt, t.txHash, t.direction, t.from, t.to,
      t.muxedId === null ? null : t.muxedId.toString(), t.memo, t.amount.toString(),
    );
    if (r.changes > 0) this.version++;
    return r.changes > 0;
  }

  /**
   * Stores a lockbox event and applies it to the invoices projection. With `project: false` (a backfill of older
   * ledgers) the event is only stored: applying an old event after newer ones would roll an invoice back, so the
   * caller refreshes the invoices it touched instead.
   */
  addEvent(e: EventRow, statusAfter: Record<string, string>, opts: { project?: boolean } = {}): boolean {
    const r = this.db.prepare(
      `INSERT OR IGNORE INTO lockbox_events (event_id, lockbox, ledger, closed_at, tx_hash, name, invoice_id, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(e.eventId, this.lockbox, e.ledger, e.closedAt, e.txHash, e.name, e.invoiceId?.toString() ?? null, jsonBig(e.data));
    if (r.changes > 0) this.version++;
    if (r.changes === 0 || e.invoiceId === null || opts.project === false) return r.changes > 0;

    const id = e.invoiceId.toString();
    if (e.name === "invoice_created") {
      this.upsertInvoice({
        id: e.invoiceId,
        amount: BigInt(e.data.amount as bigint),
        due: Number(e.data.due),
        debtor: String(e.data.debtor),
        acknowledged: false,
        status: "Open",
      }, "event");
    } else if (e.name === "acknowledged") {
      this.db.prepare("UPDATE invoices SET acknowledged = 1 WHERE lockbox = ? AND id = ?").run(this.lockbox, id);
    } else if (statusAfter[e.name]) {
      this.db.prepare("UPDATE invoices SET status = ? WHERE lockbox = ? AND id = ?")
        .run(statusAfter[e.name]!, this.lockbox, id);
    }
    return true;
  }

  upsertInvoice(inv: InvoiceRow, source: "event" | "rpc"): void {
    this.db.prepare(
      `INSERT INTO invoices (lockbox, id, amount, due, debtor, acknowledged, status, source)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(lockbox, id) DO UPDATE SET
         amount = excluded.amount, due = excluded.due, debtor = excluded.debtor,
         acknowledged = excluded.acknowledged, status = excluded.status, source = excluded.source`,
    ).run(this.lockbox, inv.id.toString(), inv.amount.toString(), inv.due, inv.debtor, inv.acknowledged ? 1 : 0, inv.status, source);
    this.version++;
  }

  hasInvoice(id: bigint): boolean {
    return this.db.prepare("SELECT 1 FROM invoices WHERE lockbox = ? AND id = ?").get(this.lockbox, id.toString()) !== undefined;
  }

  /** Ids seen in payments or lockbox events with no invoice row yet. */
  idsWithoutInvoice(): bigint[] {
    return this.unresolvedIds(Number.MAX_SAFE_INTEGER).map((r) => r.id);
  }

  /**
   * Ids with no invoice row whose mention count (payments + events) differs from the count recorded when they were
   * last looked up (meta `checked:<id>`), at most `limit`, oldest id first. One grouped query over the indexes, so
   * dust payments to many made-up ids cost one scan per tick, not several queries per id (audit S3).
   */
  unresolvedIds(limit: number): Array<{ id: bigint; mentions: number }> {
    const rows = this.db.prepare(
      `WITH m AS (
         SELECT muxed_id AS id, COUNT(*) AS n FROM transfers
           WHERE lockbox = ? AND direction = 'in' AND muxed_id IS NOT NULL GROUP BY muxed_id
         UNION ALL
         SELECT invoice_id AS id, COUNT(*) AS n FROM lockbox_events
           WHERE lockbox = ? AND invoice_id IS NOT NULL GROUP BY invoice_id
       ), t AS (SELECT id, SUM(n) AS n FROM m GROUP BY id)
       SELECT t.id AS id, t.n AS n FROM t
         LEFT JOIN invoices i ON i.lockbox = ? AND i.id = t.id
         LEFT JOIN meta k ON k.key = 'checked:' || t.id
       WHERE i.id IS NULL AND (k.value IS NULL OR k.value != CAST(t.n AS TEXT))
       ORDER BY CAST(t.id AS INTEGER) LIMIT ?`,
    ).all(this.lockbox, this.lockbox, this.lockbox, Math.trunc(limit)) as Array<{ id: string; n: number }>;
    return rows.map((r) => ({ id: BigInt(r.id), mentions: Number(r.n) }));
  }

  invoices(): InvoiceRow[] {
    const rows = this.db.prepare(
      `SELECT i.id, i.amount, i.due, i.debtor, i.acknowledged, i.status,
         (SELECT MIN(e.ledger) FROM lockbox_events e
           WHERE e.lockbox = i.lockbox AND e.invoice_id = i.id AND e.name = 'invoice_created') AS created_ledger,
         (SELECT MIN(e.event_id) FROM lockbox_events e
           WHERE e.lockbox = i.lockbox AND e.invoice_id = i.id AND e.name = 'invoice_created') AS created_event_id
       FROM invoices i WHERE i.lockbox = ? ORDER BY CAST(i.id AS INTEGER)`,
    ).all(this.lockbox) as Array<{
      id: string; amount: string; due: number; debtor: string; acknowledged: number; status: string; created_ledger: number | null;
      created_event_id: string | null;
    }>;
    return rows.map((r) => ({
      id: BigInt(r.id), amount: BigInt(r.amount), due: r.due, debtor: r.debtor,
      acknowledged: r.acknowledged === 1, status: r.status, createdLedger: r.created_ledger ?? null,
      createdEventId: r.created_event_id ?? null,
    }));
  }

  /** Newest last. `limit`/`offset` page from the newest end when `newestFirst`. */
  transfers(
    direction: "in" | "out",
    f: { from?: string; muxedId?: bigint; limit?: number; offset?: number; newestFirst?: boolean } = {},
  ): TransferRow[] {
    const where = ["lockbox = ?", "direction = ?"];
    const args: Array<string | number> = [this.lockbox, direction];
    if (f.from) { where.push("from_addr = ?"); args.push(f.from); }
    if (f.muxedId !== undefined) { where.push("muxed_id = ?"); args.push(f.muxedId.toString()); }
    const order = f.newestFirst ? "ORDER BY ledger DESC, event_id DESC" : "ORDER BY ledger, event_id";
    const page = f.limit !== undefined ? ` LIMIT ${Math.trunc(f.limit)} OFFSET ${Math.trunc(f.offset ?? 0)}` : "";
    const rows = this.db.prepare(`SELECT * FROM transfers WHERE ${where.join(" AND ")} ${order}${page}`)
      .all(...args) as Array<Record<string, string | number | null>>;
    return rows.map((r) => ({
      eventId: String(r.event_id), ledger: Number(r.ledger), closedAt: String(r.closed_at), txHash: String(r.tx_hash),
      direction: r.direction as "in" | "out", from: String(r.from_addr), to: String(r.to_addr),
      muxedId: r.muxed_id == null ? null : BigInt(r.muxed_id), memo: r.memo == null ? null : String(r.memo),
      amount: BigInt(r.amount as string),
    }));
  }

  events(invoiceId?: bigint, f: { limit?: number; offset?: number; newestFirst?: boolean } = {}): Array<EventRow> {
    const order = f.newestFirst ? "ORDER BY ledger DESC, event_id DESC" : "ORDER BY ledger, event_id";
    const page = f.limit !== undefined ? ` LIMIT ${Math.trunc(f.limit)} OFFSET ${Math.trunc(f.offset ?? 0)}` : "";
    const rows = this.db.prepare(
      `SELECT * FROM lockbox_events WHERE lockbox = ? ${invoiceId !== undefined ? "AND invoice_id = ?" : ""} ${order}${page}`,
    ).all(...([this.lockbox, ...(invoiceId !== undefined ? [invoiceId.toString()] : [])] as string[])) as Array<Record<string, string | number | null>>;
    return rows.map((r) => ({
      eventId: String(r.event_id), ledger: Number(r.ledger), closedAt: String(r.closed_at), txHash: String(r.tx_hash),
      name: String(r.name), invoiceId: r.invoice_id == null ? null : BigInt(r.invoice_id),
      data: JSON.parse(String(r.data)) as Record<string, unknown>,
    }));
  }

  /** Row counts for paged lists (X-Total-Count), without loading the rows. */
  countTransfers(direction: "in" | "out", from?: string): number {
    const sql = `SELECT COUNT(*) AS n FROM transfers WHERE lockbox = ? AND direction = ?${from ? " AND from_addr = ?" : ""}`;
    return (this.db.prepare(sql).get(...[this.lockbox, direction, ...(from ? [from] : [])]) as { n: number }).n;
  }

  countEvents(): number {
    return (this.db.prepare("SELECT COUNT(*) AS n FROM lockbox_events WHERE lockbox = ?").get(this.lockbox) as { n: number }).n;
  }

  counts(): { transfersIn: number; transfersOut: number; events: number } {
    const n = (sql: string) => (this.db.prepare(sql).get(this.lockbox) as { n: number }).n;
    return {
      transfersIn: n("SELECT COUNT(*) AS n FROM transfers WHERE lockbox = ? AND direction = 'in'"),
      transfersOut: n("SELECT COUNT(*) AS n FROM transfers WHERE lockbox = ? AND direction = 'out'"),
      events: n("SELECT COUNT(*) AS n FROM lockbox_events WHERE lockbox = ?"),
    };
  }

  addKeeperRun(hash: string, ledger: number, paid: bigint, status: "confirmed" | "pending" | "noop" = "confirmed"): void {
    this.db.prepare(
      `INSERT INTO keeper_runs (tx_hash, lockbox, ledger, paid, at, status) VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(tx_hash) DO UPDATE SET ledger = excluded.ledger, paid = excluded.paid, status = excluded.status`,
    ).run(hash, this.lockbox, ledger, paid.toString(), new Date().toISOString(), status);
    this.version++;
  }

  /**
   * The keeper's sweeps. A run sent but not confirmed in time is 'pending'
   * until its swept event is indexed, which settles it (D-035).
   */
  keeperRuns(): Array<{ txHash: string; ledger: number; paid: string; at: string; status: string }> {
    return this.db.prepare("SELECT tx_hash AS txHash, ledger, paid, at, status FROM keeper_runs WHERE lockbox = ? ORDER BY at")
      .all(this.lockbox) as Array<{ txHash: string; ledger: number; paid: string; at: string; status: string }>;
  }

  /** Pending sweeps sent before `beforeMs` whose swept event isn't indexed: candidates for a getTransaction lookup. */
  pendingKeeperRuns(beforeMs: number): string[] {
    return (this.db.prepare(
      `SELECT tx_hash AS h FROM keeper_runs k WHERE lockbox = ? AND status = 'pending' AND at < ?
         AND NOT EXISTS (SELECT 1 FROM lockbox_events e WHERE e.tx_hash = k.tx_hash AND e.name = 'swept')`,
    ).all(this.lockbox, new Date(beforeMs).toISOString()) as Array<{ h: string }>).map((r) => r.h);
  }

  /** Records what the network says became of a pending sweep. */
  markKeeperRun(hash: string, status: "confirmed" | "noop" | "failed", ledger: number, paid = 0n): void {
    const r = this.db.prepare("UPDATE keeper_runs SET status = ?, ledger = ?, paid = ? WHERE lockbox = ? AND tx_hash = ? AND status = 'pending'")
      .run(status, ledger, paid.toString(), this.lockbox, hash);
    if (r.changes > 0) this.version++;
  }

  /**
   * Settles pending sweeps: confirmed once their swept event is indexed, and 'expired' once a pending one is older
   * than `expireMs` with no such event. A sweep that landed but paid nothing emits no swept event: the keeper looks
   * those up first (keeper.ts settlePending) and marks them 'noop', so only one the network never applied expires.
   * Called by the keeper, not by reads: GET /keeper doesn't write.
   */
  settleKeeperRuns(now = Date.now(), expireMs = 10 * 60_000): void {
    this.db.prepare(
      `UPDATE keeper_runs SET status = 'confirmed',
         ledger = (SELECT e.ledger FROM lockbox_events e WHERE e.tx_hash = keeper_runs.tx_hash AND e.name = 'swept' LIMIT 1),
         paid = (SELECT json_extract(e.data, '$.paid') FROM lockbox_events e WHERE e.tx_hash = keeper_runs.tx_hash AND e.name = 'swept' LIMIT 1)
       WHERE lockbox = ? AND status = 'pending'
         AND EXISTS (SELECT 1 FROM lockbox_events e WHERE e.tx_hash = keeper_runs.tx_hash AND e.name = 'swept')`,
    ).run(this.lockbox);
    const r = this.db.prepare(
      "UPDATE keeper_runs SET status = 'expired' WHERE lockbox = ? AND status = 'pending' AND at < ?",
    ).run(this.lockbox, new Date(now - expireMs).toISOString());
    this.version += r.changes > 0 ? 1 : 0;
  }

  // ---------------------------------------------------------- history gaps

  /** Records ledgers [from, to) as missing. Shown on /health until repaired; the checklist refuses while any is open. */
  addGap(from: number, to: number, why: string, kind: HistoryGap["kind"]): void {
    this.db.prepare("INSERT INTO history_gaps (from_ledger, to_ledger, why, kind, recorded_at) VALUES (?, ?, ?, ?, ?)")
      .run(Math.trunc(from), Math.trunc(Math.max(from, to)), why, kind, new Date().toISOString());
    this.#syncGapMeta();
    this.version++;
  }

  /** Every gap, repaired ones too, oldest range first. */
  gaps(f: { open?: boolean } = {}): HistoryGap[] {
    const rows = this.db.prepare(
      `SELECT * FROM history_gaps ${f.open ? "WHERE repaired_at IS NULL" : ""} ORDER BY from_ledger, id`,
    ).all() as Array<Record<string, string | number | null>>;
    return rows.map((r) => ({
      id: Number(r.id), from: Number(r.from_ledger), to: Number(r.to_ledger), why: String(r.why), kind: r.kind as HistoryGap["kind"],
      recordedAt: String(r.recorded_at), repairedAt: r.repaired_at == null ? null : String(r.repaired_at),
      repairedBy: r.repaired_by == null ? null : String(r.repaired_by),
    }));
  }

  /** Marks a gap repaired. A repaired "start" gap moves the history's first ledger back to the gap's start. */
  repairGap(id: number, by: string): void {
    this.tx(() => {
      const g = this.gaps().find((x) => x.id === id);
      if (!g || g.repairedAt) return;
      this.db.prepare("UPDATE history_gaps SET repaired_at = ?, repaired_by = ? WHERE id = ?").run(new Date().toISOString(), by, id);
      if (g.kind === "start") {
        const start = Number(this.getMeta("start_ledger") ?? g.to);
        if (g.from < start) this.setMeta("start_ledger", String(g.from));
      }
      this.#syncGapMeta();
    });
    this.version++;
  }

  /**
   * The summary older clients read (`history_gap`, `history_gap_until` in meta and on /health), kept in step with the
   * open ranges: a reason while any gap is open, and the end of the latest one.
   */
  #syncGapMeta(): void {
    const open = this.gaps({ open: true });
    if (!open.length) {
      this.deleteMeta("history_gap");
      this.deleteMeta("history_gap_until");
      return;
    }
    const why = open.length === 1 ? open[0]!.why : `${open.length} gaps: ${open.map((g) => `ledgers ${g.from}-${g.to} (${g.why})`).join("; ")}`;
    this.setMeta("history_gap", why.slice(0, 1000));
    this.setMeta("history_gap_until", String(Math.max(...open.map((g) => g.to))));
  }

  /** Invoice ids named by lockbox events in ledgers [from, to). */
  invoiceIdsInLedgers(from: number, to: number): bigint[] {
    return (this.db.prepare(
      "SELECT DISTINCT invoice_id AS id FROM lockbox_events WHERE lockbox = ? AND invoice_id IS NOT NULL AND ledger >= ? AND ledger < ?",
    ).all(this.lockbox, from, to) as Array<{ id: string }>).map((r) => BigInt(r.id));
  }

  // ---------------------------------------------------------- activity (keeper, fleet priority)

  /** The name of the newest event among `names`, by ledger and event order; null if none. */
  #latestOf(names: string[]): string | null {
    const row = this.db.prepare(
      `SELECT name FROM lockbox_events WHERE lockbox = ? AND name IN (${names.map(() => "?").join(", ")})
       ORDER BY ledger DESC, event_id DESC LIMIT 1`,
    ).get(this.lockbox, ...names) as { name: string } | undefined;
    return row?.name ?? null;
  }

  /** A financing was advanced and has not settled or been released, by the indexed events. */
  hasOpenFinancing(): boolean {
    return this.#latestOf(["advanced", "settled", "released"]) === "advanced";
  }

  /** An advance request is open (not yet advanced or revoked), by the indexed events. */
  hasOpenRequest(): boolean {
    return this.#latestOf(["advance_requested", "request_revoked", "advanced"]) === "advance_requested";
  }

  /**
   * Invoices whose financing status is final (Settled, Released or Cancelled), with the ledger of the event that made
   * it final, or null when that event is not indexed (an invoice loaded from the contract).
   */
  terminalInvoices(): Map<bigint, number | null> {
    const rows = this.db.prepare(
      `SELECT i.id AS id,
         (SELECT MAX(e.ledger) FROM lockbox_events e WHERE e.lockbox = i.lockbox AND e.invoice_id = i.id
           AND e.name IN ('settled', 'released', 'invoice_cancelled')) AS ledger
       FROM invoices i WHERE i.lockbox = ? AND i.status IN ('Settled', 'Released', 'Cancelled')`,
    ).all(this.lockbox) as Array<{ id: string; ledger: number | null }>;
    return new Map(rows.map((r) => [BigInt(r.id), r.ledger ?? null]));
  }

  // ---------------------------------------------------------- keeper spend

  /** Adds a keeper transaction's fee to the day's spend for `lockbox`. */
  addSpend(day: string, lockbox: string, stroops: bigint): void {
    const row = this.db.prepare("SELECT stroops, txs FROM keeper_spend WHERE day = ? AND lockbox = ?").get(day, lockbox) as
      | { stroops: string; txs: number } | undefined;
    this.db.prepare(
      `INSERT INTO keeper_spend (day, lockbox, stroops, txs) VALUES (?, ?, ?, ?)
       ON CONFLICT(day, lockbox) DO UPDATE SET stroops = excluded.stroops, txs = excluded.txs`,
    ).run(day, lockbox, ((row ? BigInt(row.stroops) : 0n) + stroops).toString(), (row?.txs ?? 0) + 1);
  }

  /** The keeper's fees on `day`, per lockbox. */
  spendOn(day: string): Array<{ lockbox: string; stroops: bigint; txs: number }> {
    return (this.db.prepare("SELECT lockbox, stroops, txs FROM keeper_spend WHERE day = ?").all(day) as Array<{ lockbox: string; stroops: string; txs: number }>)
      .map((r) => ({ lockbox: r.lockbox, stroops: BigInt(r.stroops), txs: r.txs }));
  }

  /** Forgets spend records older than `day` (they only ever decide today's budget). */
  pruneSpend(beforeDay: string): void {
    this.db.prepare("DELETE FROM keeper_spend WHERE day < ?").run(beforeDay);
  }

  deleteMeta(key: string): void {
    this.db.prepare("DELETE FROM meta WHERE key = ?").run(key);
  }

  /** A consistent copy of the database at `path` (for off-box backups). */
  snapshot(path: string): void {
    this.db.prepare("VACUUM INTO ?").run(path);
  }

  close(): void {
    this.db.close();
  }
}
