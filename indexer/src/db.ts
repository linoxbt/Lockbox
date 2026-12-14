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

-- sweep() calls the keeper submitted.
CREATE TABLE IF NOT EXISTS keeper_runs (
  tx_hash TEXT PRIMARY KEY,
  lockbox TEXT NOT NULL,
  ledger  INTEGER NOT NULL,
  paid    TEXT NOT NULL,
  at      TEXT NOT NULL
);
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
    this.db.exec("PRAGMA journal_mode = WAL;");
    this.db.exec(SCHEMA);
    this.lockbox = lockbox;
  }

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
    return r.changes > 0;
  }

  /** Stores a lockbox event and applies it to the invoices projection. */
  addEvent(e: EventRow, statusAfter: Record<string, string>): boolean {
    const r = this.db.prepare(
      `INSERT OR IGNORE INTO lockbox_events (event_id, lockbox, ledger, closed_at, tx_hash, name, invoice_id, data)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    ).run(e.eventId, this.lockbox, e.ledger, e.closedAt, e.txHash, e.name, e.invoiceId?.toString() ?? null, jsonBig(e.data));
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
  }

  invoices(): InvoiceRow[] {
    const rows = this.db.prepare(
      "SELECT id, amount, due, debtor, acknowledged, status FROM invoices WHERE lockbox = ? ORDER BY CAST(id AS INTEGER)",
    ).all(this.lockbox) as Array<{ id: string; amount: string; due: number; debtor: string; acknowledged: number; status: string }>;
    return rows.map((r) => ({
      id: BigInt(r.id), amount: BigInt(r.amount), due: r.due, debtor: r.debtor,
      acknowledged: r.acknowledged === 1, status: r.status,
    }));
  }

  transfers(direction: "in" | "out", filter: { from?: string } = {}): TransferRow[] {
    const rows = this.db.prepare(
      `SELECT * FROM transfers WHERE lockbox = ? AND direction = ? ${filter.from ? "AND from_addr = ?" : ""}
       ORDER BY ledger, event_id`,
    ).all(...([this.lockbox, direction, ...(filter.from ? [filter.from] : [])] as string[])) as Array<Record<string, string | number | null>>;
    return rows.map((r) => ({
      eventId: String(r.event_id), ledger: Number(r.ledger), closedAt: String(r.closed_at), txHash: String(r.tx_hash),
      direction: r.direction as "in" | "out", from: String(r.from_addr), to: String(r.to_addr),
      muxedId: r.muxed_id == null ? null : BigInt(r.muxed_id), memo: r.memo == null ? null : String(r.memo),
      amount: BigInt(r.amount as string),
    }));
  }

  events(invoiceId?: bigint): Array<EventRow> {
    const rows = this.db.prepare(
      `SELECT * FROM lockbox_events WHERE lockbox = ? ${invoiceId !== undefined ? "AND invoice_id = ?" : ""}
       ORDER BY ledger, event_id`,
    ).all(...([this.lockbox, ...(invoiceId !== undefined ? [invoiceId.toString()] : [])] as string[])) as Array<Record<string, string | number | null>>;
    return rows.map((r) => ({
      eventId: String(r.event_id), ledger: Number(r.ledger), closedAt: String(r.closed_at), txHash: String(r.tx_hash),
      name: String(r.name), invoiceId: r.invoice_id == null ? null : BigInt(r.invoice_id),
      data: JSON.parse(String(r.data)) as Record<string, unknown>,
    }));
  }

  addKeeperRun(hash: string, ledger: number, paid: bigint): void {
    this.db.prepare("INSERT OR IGNORE INTO keeper_runs (tx_hash, lockbox, ledger, paid, at) VALUES (?, ?, ?, ?, ?)")
      .run(hash, this.lockbox, ledger, paid.toString(), new Date().toISOString());
  }

  keeperRuns(): Array<{ txHash: string; ledger: number; paid: string; at: string }> {
    return this.db.prepare("SELECT tx_hash AS txHash, ledger, paid, at FROM keeper_runs WHERE lockbox = ? ORDER BY ledger")
      .all(this.lockbox) as Array<{ txHash: string; ledger: number; paid: string; at: string }>;
  }

  close(): void {
    this.db.close();
  }
}
