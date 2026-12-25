// Reads events from RPC getEvents into the store.
//
// Two filters per request (RPC allows five): the USDC SAC with three topic patterns,
//   - `transfer` with the lockbox as `to`   (inflows: payments)
//   - `transfer` with the lockbox as `from` (outflows: sweeps, withdrawals)
//   - any three-topic event naming the lockbox second: `mint` to it (inflow from the issuer), `clawback`
//     and `burn` from it (outflows to the issuer; a payment to the issuer's own account is a burn, CAP-67)
// and every event the lockbox contract emits.
// Every event's contract id is checked again here: the RPC filter is not
// trusted to be the only guard.
// The first run starts at DEPLOY_LEDGER; after that the RPC cursor is stored
// in SQLite in the same transaction as the events it covers, so a crash can
// re-read a page but never skip one (inserts are idempotent by event id).

import { Address, rpc, xdr } from "@stellar/stellar-sdk";
import { cursorLedger, decodeLockboxEvent, decodeSacSupplyChange, decodeSacTransfer, errorText } from "@lockbox/core";
import type { HistoryGap, Store } from "./db.ts";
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
const addrTopic = (a: string) => new Address(a).toScVal().toXDR("base64");

/** RPC's processing limit (-32001): ask for less per page and retry (D-022). */
export const isProcessingLimit = (e: unknown) => /-32001|processing limit/.test(errorText(e));
export const shrink = (limit: number) => Math.max(10, Math.floor(limit / 4));

/** The USDC topic patterns that select one lockbox's money: transfers to and from it, mints, clawbacks and burns. */
export function usdcTopics(lockbox: string): string[][] {
  const l = addrTopic(lockbox);
  return [[sym("transfer"), "*", l, "*"], [sym("transfer"), l, "*", "*"], ["*", l, "*"]];
}

/** What one backfill read and stored. */
export interface BackfillResult extends PollResult {
  /** Invoices named by lockbox events in the range: their projection must be refreshed from the contract. */
  touched: bigint[];
  pages: number;
}

export class Ingestor {
  readonly #server: rpc.Server;
  readonly #store: Store;
  readonly #cfg: IngestConfig;
  readonly #filters: rpc.Api.EventFilter[];

  constructor(server: rpc.Server, store: Store, cfg: IngestConfig) {
    this.#server = server;
    this.#store = store;
    this.#cfg = cfg;
    this.#filters = [
      { type: "contract", contractIds: [cfg.usdcSac], topics: usdcTopics(cfg.lockbox) },
      { type: "contract", contractIds: [cfg.lockbox] },
    ];
  }

  get lockbox(): string {
    return this.#cfg.lockbox;
  }

  /** The ledger the stored cursor points into, or null before the first page. */
  cursorLedger(): number | null {
    const c = this.#store.getMeta("cursor");
    return c ? cursorLedger(c) : null;
  }

  /**
   * Stores one page and moves the cursor to its end, in one transaction: a crash re-reads a page, never skips one.
   * The fleet's batched reads (fleet.ts) commit each lockbox's share of a shared page through this too.
   */
  commitPage(res: { events: rpc.Api.EventResponse[]; cursor: string; latestLedger: number }): { inflows: number; outflows: number; events: number } {
    return this.#store.tx(() => {
      const c = this.#apply(res.events);
      this.#store.setMeta("cursor", res.cursor);
      this.#store.setMeta("latest_ledger", String(res.latestLedger));
      if (res.events.length) this.#store.setMeta("last_event_ledger", String(Math.max(...res.events.map((e) => e.ledger))));
      return c;
    });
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
        if (!isProcessingLimit(e) || limit <= 10) throw e;
        limit = shrink(limit);
        continue;
      }
      const counts = this.commitPage(res);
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
        const at = cursorLedger(cursor);
        if (at >= oldestLedger) throw e;
        // Ledgers from the cursor's (events after it in that ledger may be missing) up to the new start.
        this.#store.addGap(at, oldestLedger, `cursor ${cursor} expired (${errorText(e).slice(0, 200)}); resumed at ledger ${oldestLedger}`, "cursor");
        return this.#server.getEvents({ filters: this.#filters, startLedger: oldestLedger, limit });
      }
    }
    let start = this.#cfg.deployLedger;
    const { oldestLedger } = await this.#retention();
    if (start < oldestLedger) {
      // History before the RPC window is gone; record where ours begins.
      this.#store.addGap(start, oldestLedger, `deploy ledger ${start} is older than RPC retention; started at ${oldestLedger}`, "start");
      start = oldestLedger;
    }
    this.#store.setMeta("start_ledger", String(start));
    return this.#server.getEvents({ filters: this.#filters, startLedger: start, limit });
  }

  /**
   * Reads ledgers [gap.from, gap.to) from `archive` (an RPC that still keeps them) and stores what it finds. Events are
   * stored without applying them to the invoices (an old event applied after newer ones would roll an invoice back);
   * the caller refreshes the touched invoices from the contract and only then marks the gap repaired. Idempotent: a
   * second run stores nothing new. Throws, changing nothing about the gap, when the archive doesn't reach back to
   * the gap's start or forward to its end, or the scan doesn't reach the end (D-022 paging rules).
   */
  async backfill(archive: rpc.Server, gap: Pick<HistoryGap, "from" | "to">, opts: { pageSize?: number; maxPages?: number } = {}): Promise<BackfillResult> {
    const health = await archive.getHealth();
    if (health.oldestLedger > gap.from) {
      throw new Error(`the archive RPC keeps ledgers from ${health.oldestLedger}, after the gap's start ${gap.from}`);
    }
    if (health.latestLedger < gap.to - 1) throw new Error(`the archive RPC is at ledger ${health.latestLedger}, before the gap's end ${gap.to}`);
    const out: BackfillResult = { inflows: 0, outflows: 0, events: 0, latestLedger: health.latestLedger, touched: [], pages: 0 };
    let limit = opts.pageSize ?? this.#cfg.pageSize ?? 200;
    let cursor: string | null = null;
    for (;;) {
      if (out.pages >= (opts.maxPages ?? 100_000)) throw new Error(`backfill stopped after ${out.pages} pages at ${cursor}`);
      let res: rpc.Api.GetEventsResponse;
      try {
        res = cursor
          ? await archive.getEvents({ filters: this.#filters, cursor, limit })
          : await archive.getEvents({ filters: this.#filters, startLedger: gap.from, endLedger: gap.to, limit });
      } catch (e) {
        if (!isProcessingLimit(e) || limit <= 10) throw e;
        limit = shrink(limit);
        continue;
      }
      out.pages++;
      const inRange = res.events.filter((e) => e.ledger >= gap.from && e.ledger < gap.to);
      const c = this.#store.tx(() => this.#apply(inRange, { project: false }));
      out.inflows += c.inflows;
      out.outflows += c.outflows;
      out.events += c.events;
      const at = cursorLedger(res.cursor);
      // Past the range, or a short page that reached its last ledger (or the archive's latest): nothing is left.
      if (at >= gap.to || (res.events.length < limit && at >= Math.min(res.latestLedger, gap.to - 1))) break;
      if (res.cursor === cursor) throw new Error(`the archive RPC returned the same cursor twice (${cursor})`);
      cursor = res.cursor;
    }
    out.touched = this.#store.invoiceIdsInLedgers(gap.from, gap.to);
    return out;
  }

  async #retention(): Promise<{ oldestLedger: number }> {
    const h = await this.#server.getHealth();
    return { oldestLedger: h.oldestLedger };
  }

  #apply(events: rpc.Api.EventResponse[], opts: { project?: boolean } = {}): { inflows: number; outflows: number; events: number } {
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
          if (this.#store.addEvent({ ...base, name: "unrecognized", invoiceId: null, data: raw }, STATUS_AFTER, opts)) c.events++;
          continue;
        }
        const data = le.to ? { ...le.data, [le.name === "withdrawn" ? "to" : "financier"]: le.to } : le.data;
        if (this.#store.addEvent({ ...base, name: le.name, invoiceId: le.id, data }, STATUS_AFTER, opts)) c.events++;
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
