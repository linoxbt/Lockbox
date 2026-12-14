// Reads events from RPC getEvents into the store.
//
// Three filters per request:
//   1. USDC SAC `transfer` with the lockbox as `to`   (inflows: payments)
//   2. USDC SAC `transfer` with the lockbox as `from` (outflows: sweeps, withdrawals)
//   3. every event the lockbox contract emits
// The first run starts at DEPLOY_LEDGER; after that the RPC cursor is stored
// in SQLite in the same transaction as the events it covers, so a crash can
// re-read a page but never skip one (inserts are idempotent by event id).

import { Address, rpc, xdr } from "@stellar/stellar-sdk";
import { decodeLockboxEvent, decodeSacTransfer } from "@lockbox/core";
import type { Store } from "./db.ts";
import { STATUS_AFTER } from "./status.ts";

export interface IngestConfig {
  usdcSac: string;
  lockbox: string;
  deployLedger: number;
  /** Events per getEvents page. */
  pageSize?: number;
}

export interface PollResult {
  inflows: number;
  outflows: number;
  events: number;
  latestLedger: number;
}

const sym = (s: string) => xdr.ScVal.scvSymbol(s).toXDR("base64");

export class Ingestor {
  readonly #server: rpc.Server;
  readonly #store: Store;
  readonly #cfg: IngestConfig;
  readonly #filters: rpc.Api.EventFilter[];

  constructor(server: rpc.Server, store: Store, cfg: IngestConfig) {
    this.#server = server;
    this.#store = store;
    this.#cfg = cfg;
    const lockbox = new Address(cfg.lockbox).toScVal().toXDR("base64");
    this.#filters = [
      { type: "contract", contractIds: [cfg.usdcSac], topics: [[sym("transfer"), "*", lockbox, "*"]] },
      { type: "contract", contractIds: [cfg.usdcSac], topics: [[sym("transfer"), lockbox, "*", "*"]] },
      { type: "contract", contractIds: [cfg.lockbox] },
    ];
  }

  /** Reads every page available now. */
  async poll(): Promise<PollResult> {
    const total: PollResult = { inflows: 0, outflows: 0, events: 0, latestLedger: 0 };
    const limit = this.#cfg.pageSize ?? 200;
    for (;;) {
      const res = await this.#page(limit);
      const counts = this.#store.tx(() => {
        const c = this.#apply(res.events);
        this.#store.setMeta("cursor", res.cursor);
        this.#store.setMeta("latest_ledger", String(res.latestLedger));
        if (res.events.length) this.#store.setMeta("last_event_ledger", String(res.events.at(-1)!.ledger));
        return c;
      });
      total.inflows += counts.inflows;
      total.outflows += counts.outflows;
      total.events += counts.events;
      total.latestLedger = res.latestLedger;
      if (res.events.length < limit) return total;
    }
  }

  async #page(limit: number): Promise<rpc.Api.GetEventsResponse> {
    const cursor = this.#store.getMeta("cursor");
    if (cursor) {
      try {
        return await this.#server.getEvents({ filters: this.#filters, cursor, limit });
      } catch (e) {
        // The cursor fell out of RPC retention (indexer down for > ~7 days).
        if (!/range|retention|cursor/i.test(String(e))) throw e;
        const { oldestLedger } = await this.#retention();
        this.#store.setMeta("history_gap", `cursor ${cursor} expired; resumed at ledger ${oldestLedger}`);
        return this.#server.getEvents({ filters: this.#filters, startLedger: oldestLedger, limit });
      }
    }
    let start = this.#cfg.deployLedger;
    const { oldestLedger } = await this.#retention();
    if (start < oldestLedger) {
      // History before the RPC window is gone; record where ours begins.
      this.#store.setMeta("history_gap", `deploy ledger ${start} is older than RPC retention; started at ${oldestLedger}`);
      start = oldestLedger;
    }
    this.#store.setMeta("start_ledger", String(start));
    return this.#server.getEvents({ filters: this.#filters, startLedger: start, limit });
  }

  async #retention(): Promise<{ oldestLedger: number }> {
    const h = await this.#server.getHealth();
    return { oldestLedger: h.oldestLedger };
  }

  #apply(events: rpc.Api.EventResponse[]): { inflows: number; outflows: number; events: number } {
    const c = { inflows: 0, outflows: 0, events: 0 };
    for (const ev of events) {
      const base = { eventId: ev.id, ledger: ev.ledger, closedAt: ev.ledgerClosedAt, txHash: ev.txHash };
      const contract = ev.contractId?.contractId();

      if (contract === this.#cfg.lockbox) {
        const le = decodeLockboxEvent(ev.topic, ev.value);
        if (!le) continue;
        const data = le.to ? { ...le.data, to: le.to } : le.data;
        if (this.#store.addEvent({ ...base, name: le.name, invoiceId: le.id, data }, STATUS_AFTER)) c.events++;
        continue;
      }

      const t = decodeSacTransfer(ev.topic, ev.value);
      if (!t) continue;
      const direction = t.to === this.#cfg.lockbox ? "in" : t.from === this.#cfg.lockbox ? "out" : null;
      if (!direction) continue;
      const added = this.#store.addTransfer({
        ...base, direction, from: t.from, to: t.to, amount: t.amount,
        muxedId: direction === "in" ? t.toMuxedId : null, memo: t.memo,
      });
      if (added) direction === "in" ? c.inflows++ : c.outflows++;
    }
    return c;
  }
}
