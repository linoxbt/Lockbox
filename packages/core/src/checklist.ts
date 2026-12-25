// The financier's pre-advance checklist (spec v2: gap 1 and gap 9; D-034).
//
// Advance stays disabled unless every check passes. The payment history is
// checked twice, against RPC directly and against the indexer, so neither
// source alone can hide an earlier payment. Every check fails closed: a
// source that is unreachable, behind, missing history or doesn't know the
// invoice is a failed check, never a pass.
//
// The history checks are amount-based (D-034): an invoice may already have
// received some money, as long as what the client still owes covers
// principal + fee. A dust payment can't block financing, and a partly paid
// invoice can only be financed for what is left on it.
//
// Used by scripts/demo.sh (through scripts/tools/checklist.ts) and the
// /financier page.

import { Address, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { decodeSacSupplyChange, decodeSacTransfer } from "./events.ts";
import { decodeLockboxEvent } from "./lockbox-events.ts";
import { ContractError, view } from "./rpc.ts";
import { errorName } from "./errors.ts";
import { fromStroops } from "./config.ts";

export interface ChecklistInput {
  server: rpc.Server;
  passphrase: string;
  factory: string;
  usdcSac: string;
  lockbox: string;
  invoiceId: bigint;
  /** The financier running the check: the request must name them. */
  financier: string;
  principal: bigint;
  fee: bigint;
  /** The open request's sequence number the financier will sign (D-032). */
  seq: bigint;
  /** Base URL of the indexer API, e.g. http://localhost:8787. */
  indexerUrl: string;
  /** The lockbox's deploy ledger: the RPC scan starts here (or at the oldest retained ledger). */
  fromLedger?: number;
  /** Ledger time to compare the due date with; defaults to the wall clock. */
  nowSeconds?: number;
  /** How far behind RPC's latest ledger the indexer may be (default 24, about 2 minutes). */
  maxIndexerLag?: number;
  fetchImpl?: typeof fetch;
}

export interface Check {
  key: string;
  label: string;
  ok: boolean;
  detail: string;
}

interface ChainInvoice {
  amount: bigint;
  due: bigint;
  debtor: string;
  acknowledged: boolean;
  ever_financed: boolean;
  status: number;
}

interface ChainRequest {
  invoice_id: bigint;
  financier: string;
  principal: bigint;
  fee: bigint;
  seq: bigint;
}

const u64 = (v: bigint) => nativeToScVal(v, { type: "u64" });
export const INVOICE_STATUS = ["Open", "Financed", "Settled", "Released", "Cancelled"] as const;

export const CHECK_LABELS = {
  factory: "Factory",
  usdc: "USDC",
  terms: "Terms",
  invoice: "Invoice",
  rpc: "Payments (RPC)",
  indexer: "Payments (indexer)",
} as const;

/** The ledger an RPC events cursor ("<toid>-<index>") points into. */
export function cursorLedger(cursor: string): number {
  const toid = cursor.split("-")[0];
  return toid && /^\d+$/.test(toid) ? Number(BigInt(toid) >> 32n) : 0;
}

/** Error text from an Error or a plain RPC error object ({code, message}). */
export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

// ------------------------------------------------------------ the rule

export interface PaymentFact {
  from: string;
  amount: bigint;
  /** null: no u64 muxed id (plain transfer to the lockbox, or a classic memo). */
  toMuxedId: bigint | null;
  /** Ledger the payment landed in. */
  ledger: number;
  /** RPC event id (TOID-based, zero-padded): orders events inside one ledger. */
  eventId?: string;
}

/** A point in the ledger's event order. */
export interface EventPoint {
  ledger: number;
  eventId?: string;
}

/**
 * True if `a` certainly happened before `b`. Inside one ledger only event ids
 * can tell; without them the answer is no, which keeps the checks strict.
 */
export function happenedBefore(a: EventPoint, b: EventPoint): boolean {
  if (a.ledger !== b.ledger) return a.ledger < b.ledger;
  return !!a.eventId && !!b.eventId && a.eventId < b.eventId;
}

/** What is known about an invoice other than the one being financed. */
export interface OtherInvoice {
  debtor: string;
  status: string;
  amount: bigint;
  /** The debtor confirmed it on-chain. */
  acknowledged: boolean;
  /** Ledger it was created in; a payment before that can't have been for it. */
  createdLedger: number;
  /** Its invoice_created event id, to order it against a payment in the same ledger. */
  createdEventId?: string;
  /**
   * Why its payment history can't be trusted to be complete (e.g. it predates
   * the indexer's history gap). Such an invoice vouches for no payment.
   */
  unverifiable?: string;
}

export interface HistoryAssessment {
  ok: boolean;
  /** Paid to W(lockbox, id) by anyone. */
  paidToInvoice: bigint;
  /** Debtor money that isn't explained by another of their invoices. */
  unexplained: bigint;
  /** amount - paidToInvoice - unexplained, floored at 0. */
  stillExpected: bigint;
  explainedPayments: number;
  detail: string;
}

/**
 * The rule both history checks apply (D-034). `payments` are inflows to the
 * lockbox: every payment to this invoice, plus every payment from its debtor.
 *
 * A debtor payment is *explained* when it went to another issued invoice
 * that names the same debtor, which already existed when the payment landed,
 * which isn't cancelled or overpaid, and which the debtor vouched for: either
 * they acknowledged that invoice too, or they paid it before acknowledging
 * this one (so they confirmed owing this invoice knowing about that payment;
 * second audit H1: a repeat customer who pays without acknowledging).
 * Anything else from the debtor (no id, an unknown id, a cancelled or later
 * invoice, someone else's invoice, an unacknowledged invoice paid after
 * acknowledging this one, the excess over another invoice's amount) may be
 * money for this invoice paid the wrong way, so it counts against it.
 *
 * `payments` must also hold every payment *to* each other invoice the debtor
 * paid, from anyone: a debtor payment only counts as paying another invoice
 * up to what that invoice still had to receive when it landed, whoever paid
 * the rest (final review M1). Payments are assessed in ledger order. The
 * business can create invoices naming anyone, so only the debtor's own
 * actions and the order of events vouch for one (final review H1).
 *
 * The check passes when what the client is still expected to pay to this
 * invoice covers principal + fee.
 */
export function assessHistory(a: {
  invoiceId: bigint;
  amount: bigint;
  debtor: string;
  principal: bigint;
  fee: bigint;
  payments: PaymentFact[];
  /** Other invoices by id; undefined means never issued. */
  invoice: (id: bigint) => OtherInvoice | undefined;
  /** When the debtor acknowledged this invoice; null if unknown. */
  acknowledgedAt: EventPoint | null;
}): HistoryAssessment {
  let paidToInvoice = 0n;
  let unexplained = 0n;
  let explainedPayments = 0;
  const paidToOther = new Map<bigint, bigint>();
  const reasons = new Set<string>();

  // Ledger order, then event order within a ledger; stable for equal points.
  const ordered = a.payments
    .map((p, n) => ({ p, n }))
    .sort((x, y) => x.p.ledger - y.p.ledger
      || (x.p.eventId && y.p.eventId ? (x.p.eventId < y.p.eventId ? -1 : x.p.eventId > y.p.eventId ? 1 : 0) : 0)
      || x.n - y.n)
    .map((x) => x.p);

  for (const p of ordered) {
    if (p.toMuxedId === a.invoiceId) {
      paidToInvoice += p.amount;
      continue;
    }
    if (p.from !== a.debtor) {
      // Someone else's payment to another invoice fills that invoice first.
      if (p.toMuxedId !== null) paidToOther.set(p.toMuxedId, (paidToOther.get(p.toMuxedId) ?? 0n) + p.amount);
      continue;
    }
    if (p.toMuxedId === null) {
      unexplained += p.amount;
      reasons.add("no invoice id");
      continue;
    }
    const other = a.invoice(p.toMuxedId);
    if (!other) {
      unexplained += p.amount;
      reasons.add("an id that was never issued");
    } else if (other.unverifiable) {
      unexplained += p.amount;
      reasons.add(`invoice ${p.toMuxedId}, ${other.unverifiable}`);
    } else if (other.status === "Cancelled") {
      unexplained += p.amount;
      reasons.add("a cancelled invoice");
    } else if (other.debtor !== a.debtor) {
      unexplained += p.amount;
      reasons.add("another client's invoice");
    } else if (!happenedBefore({ ledger: other.createdLedger, eventId: other.createdEventId }, p)) {
      unexplained += p.amount;
      reasons.add("an invoice created after the payment");
    } else if (!other.acknowledged && !(a.acknowledgedAt && happenedBefore(p, a.acknowledgedAt))) {
      unexplained += p.amount;
      reasons.add(`invoice ${p.toMuxedId}, which the client never acknowledged, paid after acknowledging this one (ask them to acknowledge it)`);
    } else {
      // Count toward the other invoice; only what exceeds it is unexplained.
      const before = paidToOther.get(p.toMuxedId) ?? 0n;
      const after = before + p.amount;
      paidToOther.set(p.toMuxedId, after);
      const excessBefore = before > other.amount ? before - other.amount : 0n;
      const excessAfter = after > other.amount ? after - other.amount : 0n;
      if (excessAfter > excessBefore) {
        unexplained += excessAfter - excessBefore;
        reasons.add(before >= other.amount ? "another invoice that was already paid in full" : "overpaying another invoice");
      }
      if (excessAfter === 0n) explainedPayments++;
    }
  }

  const left = a.amount - paidToInvoice - unexplained;
  const stillExpected = left > 0n ? left : 0n;
  const needed = a.principal + a.fee;
  const ok = needed <= stillExpected;
  const parts: string[] = [];
  if (paidToInvoice > 0n) parts.push(`${fromStroops(paidToInvoice)} USDC already paid to this invoice`);
  if (unexplained > 0n) parts.push(`${fromStroops(unexplained)} USDC from the client via ${[...reasons].join(", ")}`);
  const head = parts.length ? parts.join("; ") : "no earlier payment to this invoice or unexplained client payment";
  const tail = ok
    ? `${fromStroops(stillExpected)} USDC still expected covers principal + fee ${fromStroops(needed)}`
    : `only ${fromStroops(stillExpected)} USDC still expected, less than principal + fee ${fromStroops(needed)}`;
  const other = explainedPayments ? `; ${explainedPayments} client payment(s) to their other invoices` : "";
  return { ok, paidToInvoice, unexplained, stillExpected, explainedPayments, detail: `${head}; ${tail}${other}` };
}

// ------------------------------------------------------------ RPC side

/** getEvents, retried with smaller pages when RPC reports its processing limit (-32001). */
export async function getEventsAdaptive(
  server: rpc.Server,
  req: rpc.Api.GetEventsRequest,
): Promise<rpc.Api.GetEventsResponse & { limit: number }> {
  let limit = req.limit ?? 200;
  for (;;) {
    try {
      return { ...(await server.getEvents({ ...req, limit } as rpc.Api.GetEventsRequest)), limit };
    } catch (e) {
      if (!/-32001|processing limit/.test(errorText(e)) || limit <= 10) throw e;
      limit = Math.max(10, Math.floor(limit / 4));
    }
  }
}

/**
 * USDC into `lockbox` that RPC still holds, from `fromLedger` (the lockbox's
 * deploy ledger) or the oldest retained ledger, whichever is later: transfers
 * to it, and mints to it (the issuer paying, possibly to W(lockbox, id)),
 * which the indexer counts as inflows too, so both checks see the same money.
 * Throws if the scan can't reach the latest ledger, so a partial history is
 * never mistaken for a complete one.
 */
export async function rpcInflows(server: rpc.Server, usdcSac: string, lockbox: string, fromLedger = 0) {
  const health = await server.getHealth();
  const start = Math.max(fromLedger, health.oldestLedger);
  const filters: rpc.Api.EventFilter[] = [{
    type: "contract",
    contractIds: [usdcSac],
    topics: [
      [xdr.ScVal.scvSymbol("transfer").toXDR("base64"), "*", new Address(lockbox).toScVal().toXDR("base64"), "*"],
      [xdr.ScVal.scvSymbol("mint").toXDR("base64"), new Address(lockbox).toScVal().toXDR("base64"), "*"],
    ],
  }, {
    type: "contract",
    contractIds: [lockbox],
    topics: [
      [xdr.ScVal.scvSymbol("invoice_created").toXDR("base64"), "*"],
      [xdr.ScVal.scvSymbol("acknowledged").toXDR("base64"), "*"],
    ],
  }];
  const out: Array<PaymentFact & { txHash: string }> = [];
  /** Creation of each invoice created inside the scanned range. */
  const created = new Map<bigint, EventPoint>();
  /** Acknowledgement of each invoice acknowledged inside the scanned range. */
  const acknowledged = new Map<bigint, EventPoint>();
  // RPC scans a bounded ledger range per call, so a short page is not the
  // end: keep going until the cursor reaches the latest ledger.
  let page = await getEventsAdaptive(server, { filters, startLedger: start, limit: 200 });
  for (let i = 0; ; i++) {
    for (const ev of page.events) {
      if (ev.contractId?.contractId() === lockbox) {
        const le = decodeLockboxEvent(ev.topic, ev.value);
        if (le?.name === "invoice_created" && le.id !== null) created.set(le.id, { ledger: ev.ledger, eventId: ev.id });
        if (le?.name === "acknowledged" && le.id !== null) acknowledged.set(le.id, { ledger: ev.ledger, eventId: ev.id });
        continue;
      }
      if (ev.contractId?.contractId() !== usdcSac) continue;
      const mint = decodeSacSupplyChange(ev.topic, ev.value);
      if (mint?.kind === "mint" && mint.account === lockbox) {
        out.push({ from: mint.issuer, amount: mint.amount, toMuxedId: mint.toMuxedId, txHash: ev.txHash, ledger: ev.ledger, eventId: ev.id });
        continue;
      }
      const t = decodeSacTransfer(ev.topic, ev.value);
      if (t && t.to === lockbox) {
        out.push({ from: t.from, amount: t.amount, toMuxedId: t.toMuxedId, txHash: ev.txHash, ledger: ev.ledger, eventId: ev.id });
      }
    }
    // A full page may stop inside the latest ledger: only a short page that
    // reached it is the end (second audit M1; same rule as the indexer).
    if (page.events.length < page.limit && cursorLedger(page.cursor) >= page.latestLedger) break;
    if (i >= 2000) throw new Error(`RPC scan did not reach the latest ledger (stopped at ${cursorLedger(page.cursor)})`);
    page = await getEventsAdaptive(server, { filters, cursor: page.cursor, limit: 200 });
  }
  return { inflows: out, created, acknowledged, oldestLedger: start, latestLedger: page.latestLedger };
}

// ------------------------------------------------------------ indexer side

/** The indexer's /health body (indexer/src/main.ts). */
export interface IndexerHealth {
  lockbox?: string;
  usdcSac?: string;
  ready?: boolean;
  startLedger?: number;
  cursorLedger?: number;
  rpcLatestLedger?: number;
  historyGap?: string | null;
  /** First ledger after the last gap: invoices created from here on have a complete history. */
  historyGapUntil?: number | null;
  /** Every unrepaired gap as a ledger range [from, to) (newer indexers). */
  historyGaps?: Array<{ from: number; to: number; why: string }>;
}

/** Why the indexer can't vouch for an invoice's history, or null if it can. */
export function indexerCoverageProblem(
  h: IndexerHealth,
  lockbox: string,
  createdLedger: number | null,
  rpcLatest: number,
  maxLag: number,
): string | null {
  if (h.lockbox !== lockbox) return `indexer follows ${h.lockbox ?? "nothing"}, not this lockbox`;
  if (!h.ready) return "indexer is still catching up";
  const lag = rpcLatest - (h.cursorLedger ?? 0);
  if (lag > maxLag) return `indexer is ${lag} ledgers behind the network`;
  if (createdLedger === null) return "the invoice's creation is not in the indexed history";
  if (h.startLedger === undefined || createdLedger < h.startLedger) {
    return `invoice created at ledger ${createdLedger}, before the indexed history (from ${h.startLedger ?? "?"})`;
  }
  // Any recorded gap spoils every invoice: one created before the history resumed may have been paid in it, and one
  // created after may have been paid in it too, to its address before it existed (audit S2, final review). Nothing is
  // vouched for until an operator restores the range and clears the gap.
  // An indexer that lists gap ranges but no summary (or the reverse) is treated the same: any gap fails.
  const gap = h.historyGap || (Array.isArray(h.historyGaps) && h.historyGaps.length
    ? h.historyGaps.map((g) => `ledgers ${g.from}-${g.to}: ${g.why}`).join("; ") : null);
  if (gap) {
    return `indexer history has a gap (${gap}): payments to this invoice, or to its address before it existed, may be missing`;
  }
  return null;
}

// ------------------------------------------------------------ the checklist

export async function preAdvanceChecklist(i: ChecklistInput): Promise<Check[]> {
  const doFetch = i.fetchImpl ?? fetch;
  const fetchJson = async (path: string, allow404 = false) => {
    const res = await doFetch(`${i.indexerUrl}${path}`);
    if (allow404 && res.status === 404) return null;
    if (!res.ok) throw new Error(`indexer ${path}: HTTP ${res.status}`);
    return res.json() as Promise<unknown>;
  };
  /** Every row of a paged indexer list; fails rather than use a truncated one (final review M1). */
  const fetchAll = async <T>(path: string): Promise<T[]> => {
    const rows: T[] = [];
    const sep = path.includes("?") ? "&" : "?";
    for (let page = 0; page < 200; page++) {
      const res = await doFetch(`${i.indexerUrl}${path}${sep}offset=${rows.length}`);
      if (!res.ok) throw new Error(`indexer ${path}: HTTP ${res.status}`);
      const batch = (await res.json()) as T[];
      const total = Number(res.headers.get("x-total-count"));
      if (!Number.isSafeInteger(total)) throw new Error(`indexer ${path}: no X-Total-Count`);
      rows.push(...batch);
      if (rows.length >= total) return rows;
      if (batch.length === 0) throw new Error(`indexer ${path}: ended at ${rows.length} of ${total} rows`);
    }
    throw new Error(`indexer ${path}: too many rows to check`);
  };
  const v = <T>(contract: string, method: string, args: xdr.ScVal[] = []) =>
    view<T>(i.server, i.passphrase, contract, method, args);
  const checks: Check[] = [];
  const safe = async (key: keyof typeof CHECK_LABELS, fn: () => Promise<[boolean, string]>) => {
    let ok = false;
    let detail: string;
    try {
      [ok, detail] = await fn();
    } catch (e) {
      detail = `could not check: ${e instanceof ContractError ? errorName(e.code) : errorText(e)}`;
    }
    checks.push({ key, label: CHECK_LABELS[key], ok, detail });
  };

  await safe("factory", async () => {
    const ok = await v<boolean>(i.factory, "is_lockbox", [new Address(i.lockbox).toScVal()]);
    return [ok === true, ok ? `factory ${i.factory} deployed it` : `factory ${i.factory} does not know this contract`];
  });

  await safe("usdc", async () => {
    const usdc = await v<string>(i.lockbox, "usdc");
    if (usdc !== i.usdcSac) return [false, `usdc() = ${usdc}, expected ${i.usdcSac}`];
    // After an issuer clawback, held funds are short and the next inflows refill
    // them before this financier sees any (final review L2): don't advance into that.
    const short = BigInt(await v<bigint | string | number>(i.lockbox, "shortfall"));
    if (short > 0n) return [false, `the lockbox is ${fromStroops(short)} USDC short of what it holds for an earlier lender (an issuer clawback); new payments would refill that first`];
    return [true, `usdc() = ${usdc}; nothing held for others is missing`];
  });

  await safe("terms", async () => {
    const r = await v<ChainRequest | undefined>(i.lockbox, "get_request");
    if (!r) return [false, "no open request"];
    const diffs: string[] = [];
    if (BigInt(r.invoice_id) !== i.invoiceId) diffs.push(`invoice ${r.invoice_id}`);
    if (r.financier !== i.financier) diffs.push(`lender ${r.financier}`);
    if (BigInt(r.principal) !== i.principal) diffs.push(`principal ${r.principal}`);
    if (BigInt(r.fee) !== i.fee) diffs.push(`fee ${r.fee}`);
    if (BigInt(r.seq) !== i.seq) diffs.push(`request #${r.seq}, not #${i.seq}`);
    return [diffs.length === 0, diffs.length ? `request differs: ${diffs.join(", ")}` : `request #${r.seq}: invoice, lender, principal and fee match`];
  });

  let inv: ChainInvoice | null = null;
  await safe("invoice", async () => {
    inv = await v<ChainInvoice>(i.lockbox, "get_invoice", [u64(i.invoiceId)]);
    const now = BigInt(i.nowSeconds ?? Math.floor(Date.now() / 1000));
    const problems: string[] = [];
    if (!inv.acknowledged) problems.push("not acknowledged by the client");
    if (INVOICE_STATUS[inv.status] !== "Open") problems.push(`status ${INVOICE_STATUS[inv.status] ?? inv.status}`);
    if (inv.ever_financed) problems.push("already financed once");
    if (BigInt(inv.due) <= now) problems.push("past due");
    return [problems.length === 0, problems.length ? problems.join("; ") : `debtor ${inv.debtor} acknowledged on-chain`];
  });
  const invoice = inv as ChainInvoice | null;

  await safe("rpc", async () => {
    if (!invoice) return [false, "invoice unknown"];
    const { inflows, created, acknowledged, oldestLedger, latestLedger } = await rpcInflows(i.server, i.usdcSac, i.lockbox, i.fromLedger);
    // Look up every other invoice the debtor paid (bounded: a debtor paying
    // dozens of ids is itself worth a manual look).
    const others = new Map<bigint, OtherInvoice | undefined>();
    const ids = [...new Set(inflows.filter((p) => p.from === invoice.debtor && p.toMuxedId !== null && p.toMuxedId !== i.invoiceId)
      .map((p) => p.toMuxedId!))];
    if (ids.length > 50) return [false, `the debtor paid ${ids.length} other ids; check them by hand`];
    for (const id of ids) {
      try {
        const o = await v<ChainInvoice>(i.lockbox, "get_invoice", [u64(id)]);
        others.set(id, {
          debtor: o.debtor, status: INVOICE_STATUS[o.status] ?? String(o.status), amount: BigInt(o.amount),
          acknowledged: o.acknowledged,
          // Not created inside the scanned range: it existed before every payment in it.
          createdLedger: created.get(id)?.ledger ?? oldestLedger - 1,
          createdEventId: created.get(id)?.eventId,
        });
      } catch (e) {
        if (!(e instanceof ContractError && e.code === 1)) throw e; // 1 NotFound: never issued
        others.set(id, undefined);
      }
    }
    const a = assessHistory({
      invoiceId: i.invoiceId, amount: BigInt(invoice.amount), debtor: invoice.debtor,
      principal: i.principal, fee: i.fee, payments: inflows, invoice: (id) => others.get(id),
      // Acknowledged before the scanned range: no payment in it came first.
      acknowledgedAt: acknowledged.get(i.invoiceId) ?? (invoice.acknowledged ? { ledger: oldestLedger - 1 } : null),
    });
    // RPC keeps about 7 days; the indexer check covers older history.
    return [a.ok, `${a.detail} (ledgers ${oldestLedger}-${latestLedger})`];
  });

  await safe("indexer", async () => {
    if (!invoice) return [false, "invoice unknown"];
    const health = (await fetchJson("/health")) as IndexerHealth;
    const one = (await fetchJson(`/invoices/${i.invoiceId}`, true)) as
      | { events?: Array<{ name: string; ledger: number; eventId?: string }> }
      | null;
    if (!one) return [false, "the indexer has not seen this invoice"];
    // A backend older than the S2 fix sends no beforeCreation list: treat that as unknown, not as "none".
    if (!Array.isArray((one as { beforeCreation?: unknown }).beforeCreation)) {
      return [false, "the indexer does not report payments made before the invoice existed: update it"];
    }
    const created = one.events?.find((e) => e.name === "invoice_created")?.ledger ?? null;
    const latest = (await i.server.getLatestLedger()).sequence;
    const problem = indexerCoverageProblem(health, i.lockbox, created, latest, i.maxIndexerLag ?? 24);
    if (problem) return [false, problem];
    if (health.usdcSac !== i.usdcSac) return [false, `indexer follows token ${health.usdcSac ?? "unknown"}, not ${i.usdcSac}`];

    type Row = {
      id: string; debtor: string; status: string; amount: string; acknowledged: boolean;
      createdLedger?: number | null; createdEventId?: string | null;
    };
    type Pay = { from: string; amount: string; muxedId: string | null; eventId?: string; ledger: number };
    const all = await fetchAll<Row>("/invoices");
    const indexed = new Map<bigint, Row>(all.map((x) => [BigInt(x.id), x]));
    // Payments to this id from before the invoice existed count as paid here (audit S2): the business can hand
    // out W(lockbox, next id) early, take the money and finance the invoice once RPC has forgotten the payment.
    const toInvoice = [...((one as { payments?: Pay[] }).payments ?? []), ...((one as { beforeCreation?: Pay[] }).beforeCreation ?? [])];
    const fromDebtor = await fetchAll<Pay>(`/payments?from=${encodeURIComponent(invoice.debtor)}`);

    // Every other invoice the debtor paid: its live state from the contract
    // (an indexed status can be stale after a history gap, final review M2),
    // and every payment to it from anyone (final review M1).
    const ids = [...new Set(fromDebtor.filter((p) => p.muxedId !== null && BigInt(p.muxedId) !== i.invoiceId)
      .map((p) => BigInt(p.muxedId!)))];
    if (ids.length > 50) return [false, `the debtor paid ${ids.length} other ids; check them by hand`];
    const anyGap = !!health.historyGap || (Array.isArray(health.historyGaps) && health.historyGaps.length > 0);
    const gapUntil = anyGap ? (typeof health.historyGapUntil === "number" ? health.historyGapUntil : Number.MAX_SAFE_INTEGER) : null;
    const byId = new Map<bigint, OtherInvoice>();
    const toOthers: Pay[] = [];
    for (const id of ids) {
      let o: ChainInvoice;
      try {
        o = await v<ChainInvoice>(i.lockbox, "get_invoice", [u64(id)]);
      } catch (e) {
        if (!(e instanceof ContractError && e.code === 1)) throw e; // 1 NotFound: never issued
        continue;
      }
      const row = indexed.get(id);
      // An invoice with no indexed creation can't vouch for any payment.
      const createdLedger = typeof row?.createdLedger === "number" ? row.createdLedger : Number.MAX_SAFE_INTEGER;
      byId.set(id, {
        debtor: o.debtor, status: INVOICE_STATUS[o.status] ?? String(o.status), amount: BigInt(o.amount),
        acknowledged: o.acknowledged, createdLedger, createdEventId: row?.createdEventId ?? undefined,
        unverifiable: gapUntil !== null && createdLedger < gapUntil
          ? "created before the indexer's history gap, so payments to it may be missing" : undefined,
      });
      const detail = (await fetchJson(`/invoices/${id}`, true)) as { payments?: Pay[] } | null;
      toOthers.push(...(detail?.payments ?? []));
    }

    const seen = new Set<string>();
    const payments: PaymentFact[] = [];
    for (const p of [...toInvoice, ...fromDebtor, ...toOthers]) {
      if (p.eventId) {
        if (seen.has(p.eventId)) continue;
        seen.add(p.eventId);
      }
      payments.push({
        from: p.from, amount: BigInt(p.amount), toMuxedId: p.muxedId === null ? null : BigInt(p.muxedId),
        ledger: p.ledger, eventId: p.eventId,
      });
    }
    const ack = one.events?.find((e) => e.name === "acknowledged");
    const a = assessHistory({
      invoiceId: i.invoiceId, amount: BigInt(invoice.amount), debtor: invoice.debtor,
      principal: i.principal, fee: i.fee, payments, invoice: (id) => byId.get(id),
      acknowledgedAt: ack ? { ledger: ack.ledger, eventId: ack.eventId } : null,
    });
    return [a.ok, `${a.detail} (full history from ledger ${health.startLedger})`];
  });

  return checks;
}
