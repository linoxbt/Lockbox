// Reads events from RPC getEvents into the store.
//
// Five filters per request (RPC's maximum):
//   1. USDC SAC `transfer` with the lockbox as `to`   (inflows: payments)
//   2. USDC SAC `transfer` with the lockbox as `from` (outflows: sweeps, withdrawals)
//   3. USDC SAC `mint` to the lockbox                 (inflow from the issuer)
//   4. USDC SAC `clawback` from the lockbox           (outflow to the issuer)
//   5. every event the lockbox contract emits
// Every event's contract id is checked again here: the RPC filter is not
// trusted to be the only guard.
// The first run starts at DEPLOY_LEDGER; after that the RPC cursor is stored
// in SQLite in the same transaction as the events it covers, so a crash can
// re-read a page but never skip one (inserts are idempotent by event id).

import { Address, rpc, xdr } from "@stellar/stellar-sdk";
import { cursorLedger, decodeLockboxEvent, decodeSacSupplyChange, decodeSacTransfer, errorText } from "@lockbox/core";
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
      { type: "contract", contractIds: [cfg.usdcSac], topics: [[sym("mint"), lockbox, "*"]] },
      { type: "contract", contractIds: [cfg.usdcSac], topics: [[sym("clawback"), lockbox, "*"]] },
      { type: "contract", contractIds: [cfg.lockbox] },
    ];
  }

  /** Reads every page available now. */
  async poll(): Promise<PollResult> {
    const total: PollResult = { inflows: 0, outflows: 0, events: 0, latestLedger: 0 };
    let limit = this.#cfg.pageSize ?? 200;
    for (;;) {
      let res: rpc.Api.GetEventsResponse;
      try {
        res = await this.#page(limit);
      } catch (e) {
        // RPC's processing limit (-32001): ask for less per page and retry.
        if (!/-32001|processing limit/.test(errorText(e)) || limit <= 10) throw e;
        limit = Math.max(10, Math.floor(limit / 4));
        continue;
      }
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
      // RPC scans a bounded ledger range per call: a short page is only the
      // end once the cursor has reached the latest ledger.
      if (res.events.length < limit && cursorLedger(res.cursor) >= res.latestLedger) return total;
    }
  }

  async #page(limit: number): Promise<rpc.Api.GetEventsResponse> {
    const cursor = this.#store.getMeta("cursor");
    if (cursor) {
      try {
        return await this.#server.getEvents({ filters: this.#filters, cursor, limit });
      } catch (e) {
        // Only a cursor that really fell out of RPC retention (indexer down
        // for more than ~7 days) restarts the scan, and that is recorded as a
        // gap. Any other error (timeouts, -32001) propagates and is retried.
        const { oldestLedger } = await this.#retention();
        if (cursorLedger(cursor) >= oldestLedger) throw e;
        this.#recordGap(`cursor ${cursor} expired (${errorText(e)}); resumed at ledger ${oldestLedger}`, oldestLedger);
        return this.#server.getEvents({ filters: this.#filters, startLedger: oldestLedger, limit });
      }
    }
    let start = this.#cfg.deployLedger;
    const { oldestLedger } = await this.#retention();
    if (start < oldestLedger) {
      // History before the RPC window is gone; record where ours begins.
      this.#recordGap(`deploy ledger ${start} is older than RPC retention; started at ${oldestLedger}`, oldestLedger);
      start = oldestLedger;
    }
    this.#store.setMeta("start_ledger", String(start));
    return this.#server.getEvents({ filters: this.#filters, startLedger: start, limit });
  }

  /**
   * Ledgers before `resumedAt` may be missing. Invoices created from
   * `resumedAt` on still have a complete history (second audit H2): only
   * older ones lose it. Gaps accumulate; the latest end wins.
   */
  #recordGap(why: string, resumedAt: number): void {
    const before = Number(this.#store.getMeta("history_gap_until") ?? 0);
    this.#store.setMeta("history_gap", why);
    this.#store.setMeta("history_gap_until", String(Math.max(before, resumedAt)));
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
        if (!le) {
          // A name this indexer doesn't know (a newer contract?): keep it raw rather than skip it for good, since the
          // cursor moves past it (audit L3). It changes no invoice.
          const raw = { topics: ev.topic.map((t) => t.toXDR("base64")), value: ev.value.toXDR("base64") };
          if (this.#store.addEvent({ ...base, name: "unrecognized", invoiceId: null, data: raw }, STATUS_AFTER)) c.events++;
          continue;
        }
        const data = le.to ? { ...le.data, [le.name === "withdrawn" ? "to" : "financier"]: le.to } : le.data;
        if (this.#store.addEvent({ ...base, name: le.name, invoiceId: le.id, data }, STATUS_AFTER)) c.events++;
        continue;
      }

      if (contract !== this.#cfg.usdcSac) continue;
      const supply = decodeSacSupplyChange(ev.topic, ev.value);
      if (supply && supply.account === this.#cfg.lockbox) {
        const inflow = supply.kind === "mint";
        const added = this.#store.addTransfer({
          ...base, direction: inflow ? "in" : "out",
          from: inflow ? supply.issuer : supply.account, to: inflow ? supply.account : supply.issuer,
          amount: supply.amount, muxedId: inflow ? supply.toMuxedId : null, memo: supply.kind,
        });
        if (added) inflow ? c.inflows++ : c.outflows++;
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
