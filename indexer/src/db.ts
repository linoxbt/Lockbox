// SQLite store (node:sqlite, built into Node 22). The indexer is the
// long-term record: RPC only keeps about 7 days of events (D-005).
//
// Amounts are i128 on-chain, so they are stored as decimal TEXT and summed
// with BigInt in JS, never as SQLite integers.

import { DatabaseSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import type { Inflow, InvoiceRow } from "./status.ts";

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
    this.db.exec(SCHEMA);
    // Databases created before keeper_runs.status existed.
    const cols = this.db.prepare("PRAGMA table_info(keeper_runs)").all() as Array<{ name: string }>;
    if (!cols.some((c) => c.name === "status")) {
      this.db.exec("ALTER TABLE keeper_runs ADD COLUMN status TEXT NOT NULL DEFAULT 'confirmed'");
    }
    this.lockbox = lockbox;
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

  /** Stores a lockbox event and applies it to the invoices projection. */
  addEvent(e: EventRow, statusAfter: Record<string, string>): boolean {
    const r = this.db.prepare(
      `INSERT OR IGNORE INTO lockbox_events (event_id, lockbox, ledger, closed_at, tx_hash, name, invoice_id, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(e.eventId, this.lockbox, e.ledger, e.closedAt, e.txHash, e.name, e.invoiceId?.toString() ?? null, jsonBig(e.data));
    if (r.changes > 0) this.version++;
    if (r.changes === 0 || e.invoiceId === null) return r.changes > 0;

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

  /**
   * Settles pending sweeps: confirmed once their swept event is indexed, and
   * 'expired' once a pending one is older than `expireMs` with no such event
   * (a transaction is valid for one minute, so it can no longer land). Called
   * by the keeper, not by reads: GET /keeper no longer writes.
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
