// The financier's pre-advance checklist (spec v2: gap 1 and gap 9).
//
// Advance stays disabled unless every check passes. "No inflow" is checked
// twice, against RPC directly and against the indexer, so neither source alone
// can hide an earlier payment. Used by scripts/demo.sh and the /financier page.

import { Address, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { decodeSacTransfer } from "./events.ts";
import { ContractError, view } from "./rpc.ts";
import { errorName } from "./errors.ts";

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
  /** Base URL of the indexer API, e.g. http://localhost:8787. */
  indexerUrl: string;
  /** The lockbox's deploy ledger: the RPC scan starts here (or at the oldest retained ledger). */
  fromLedger?: number;
  /** Ledger time to compare the due date with; defaults to the wall clock. */
  nowSeconds?: number;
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
}

const u64 = (v: bigint) => nativeToScVal(v, { type: "u64" });
const STATUS = ["Open", "Financed", "Settled", "Released", "Cancelled"];

/** The ledger an RPC events cursor ("<toid>-<index>") points into. */
export function cursorLedger(cursor: string): number {
  const toid = cursor.split("-")[0];
  return toid && /^\d+$/.test(toid) ? Number(BigInt(toid) >> 32n) : 0;
}

/**
 * Debtor payments that could be for this invoice: to this id, with no id, or
 * to an id that was never issued. Payments the debtor made to *other* issued
 * invoices are explained by those invoices and don't block a repeat customer
 * (D-021). Overpayments on other invoices are caught on the indexer side.
 */
export function suspiciousFromDebtor<T extends { toMuxedId: bigint | null }>(
  fromDebtor: T[],
  invoiceId: bigint,
  isIssued: (id: bigint) => boolean,
): T[] {
  return fromDebtor.filter((f) => f.toMuxedId === null || f.toMuxedId === invoiceId || !isIssued(f.toMuxedId));
}

/** Error text from an Error or a plain RPC error object ({code, message}). */
export function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

/** getEvents, retried with smaller pages when RPC reports its processing limit (-32001). */
async function getEventsAdaptive(server: rpc.Server, req: rpc.Api.GetEventsRequest): Promise<rpc.Api.GetEventsResponse> {
  let limit = req.limit ?? 200;
  for (;;) {
    try {
      return await server.getEvents({ ...req, limit } as rpc.Api.GetEventsRequest);
    } catch (e) {
      if (!/-32001|processing limit/.test(errorText(e)) || limit <= 10) throw e;
      limit = Math.max(10, Math.floor(limit / 4));
    }
  }
}

/**
 * USDC transfers into `lockbox` that RPC still holds, from `fromLedger` (the
 * lockbox's deploy ledger) or the oldest retained ledger, whichever is later.
 * Scanning all of USDC's traffic for the full window exceeds RPC limits.
 */
export async function rpcInflows(server: rpc.Server, usdcSac: string, lockbox: string, fromLedger = 0) {
  const health = await server.getHealth();
  const start = Math.max(fromLedger, health.oldestLedger);
  const filters: rpc.Api.EventFilter[] = [{
    type: "contract",
    contractIds: [usdcSac],
    topics: [[xdr.ScVal.scvSymbol("transfer").toXDR("base64"), "*", new Address(lockbox).toScVal().toXDR("base64"), "*"]],
  }];
  const out: Array<{ from: string; amount: bigint; toMuxedId: bigint | null; txHash: string }> = [];
  // RPC scans a bounded ledger range per call, so a short page is not the
  // end: keep going until the cursor reaches the latest ledger.
  let page = await getEventsAdaptive(server, { filters, startLedger: start, limit: 200 });
  for (let i = 0; i < 1000; i++) {
    for (const ev of page.events) {
      const t = decodeSacTransfer(ev.topic, ev.value);
      if (t && t.to === lockbox) out.push({ from: t.from, amount: t.amount, toMuxedId: t.toMuxedId, txHash: ev.txHash });
    }
    if (page.events.length === 0 && cursorLedger(page.cursor) >= page.latestLedger) break;
    if (page.events.length < 200 && cursorLedger(page.cursor) >= page.latestLedger) break;
    page = await getEventsAdaptive(server, { filters, cursor: page.cursor, limit: 200 });
  }
  return { inflows: out, oldestLedger: start };
}

function describe(toId: number, elsewhere: number): string {
  const parts = [];
  if (toId) parts.push(`${toId} payment(s) to this invoice`);
  if (elsewhere > 0) parts.push(`${elsewhere} debtor payment(s) with no id, an unknown id, or overpaying another invoice`);
  return parts.join("; ") || "suspicious payments found";
}

export async function preAdvanceChecklist(i: ChecklistInput): Promise<Check[]> {
  const fetchJson = async (path: string) => {
    const res = await (i.fetchImpl ?? fetch)(`${i.indexerUrl}${path}`);
    if (!res.ok) throw new Error(`${path}: HTTP ${res.status}`);
    return res.json() as Promise<unknown>;
  };
  const v = <T>(contract: string, method: string, args: xdr.ScVal[] = []) =>
    view<T>(i.server, i.passphrase, contract, method, args);
  const checks: Check[] = [];
  const add = (key: string, label: string, ok: boolean, detail: string) => checks.push({ key, label, ok, detail });
  const safe = async (key: string, label: string, fn: () => Promise<[boolean, string]>) => {
    try {
      const [ok, detail] = await fn();
      add(key, label, ok, detail);
    } catch (e) {
      const msg = e instanceof ContractError ? errorName(e.code) : errorText(e);
      add(key, label, false, `could not check: ${msg}`);
    }
  };

  await safe("factory", "Lockbox was created by the factory", async () => {
    const ok = await v<boolean>(i.factory, "is_lockbox", [new Address(i.lockbox).toScVal()]);
    return [ok, ok ? `factory ${i.factory} deployed it` : `factory ${i.factory} does not know this contract`];
  });

  await safe("usdc", "Lockbox pays in the known USDC", async () => {
    const usdc = await v<string>(i.lockbox, "usdc");
    return [usdc === i.usdcSac, usdc === i.usdcSac ? `usdc() = ${usdc}` : `usdc() = ${usdc}, expected ${i.usdcSac}`];
  });

  await safe("terms", "Open request matches these terms", async () => {
    const r = await v<ChainRequest | undefined>(i.lockbox, "get_request");
    if (!r) return [false, "no open request"];
    const diffs: string[] = [];
    if (BigInt(r.invoice_id) !== i.invoiceId) diffs.push(`invoice ${r.invoice_id}`);
    if (r.financier !== i.financier) diffs.push(`financier ${r.financier}`);
    if (BigInt(r.principal) !== i.principal) diffs.push(`principal ${r.principal}`);
    if (BigInt(r.fee) !== i.fee) diffs.push(`fee ${r.fee}`);
    return [diffs.length === 0, diffs.length ? `request differs: ${diffs.join(", ")}` : "invoice, financier, principal and fee match"];
  });

  let debtor: string | null = null;
  await safe("invoice", "Invoice is acknowledged, open, never financed, not past due", async () => {
    const inv = await v<ChainInvoice>(i.lockbox, "get_invoice", [u64(i.invoiceId)]);
    debtor = inv.debtor;
    const now = BigInt(i.nowSeconds ?? Math.floor(Date.now() / 1000));
    const problems: string[] = [];
    if (!inv.acknowledged) problems.push("not acknowledged by the debtor");
    if (STATUS[inv.status] !== "Open") problems.push(`status ${STATUS[inv.status] ?? inv.status}`);
    if (inv.ever_financed) problems.push("already financed once");
    if (BigInt(inv.due) <= now) problems.push("past due");
    return [problems.length === 0, problems.length ? problems.join("; ") : `debtor ${inv.debtor} acknowledged on-chain`];
  });

  await safe("rpc", "No earlier payment to this invoice or from the debtor (RPC)", async () => {
    if (!debtor) return [false, "debtor unknown"];
    const { inflows, oldestLedger } = await rpcInflows(i.server, i.usdcSac, i.lockbox, i.fromLedger);
    const nextId = BigInt(await v<bigint>(i.lockbox, "next_id"));
    const toId = inflows.filter((f) => f.toMuxedId === i.invoiceId);
    const fromDebtor = inflows.filter((f) => f.from === debtor);
    const risky = suspiciousFromDebtor(fromDebtor, i.invoiceId, (id) => id >= 1n && id < nextId);
    const ok = toId.length === 0 && risky.length === 0;
    const other = fromDebtor.length - risky.length;
    return [ok, (ok ? `none since ledger ${oldestLedger}` : describe(toId.length, risky.filter((f) => f.toMuxedId !== i.invoiceId).length)) +
      (other ? `; ${other} debtor payment(s) to other invoices` : "")];
  });

  await safe("indexer", "No earlier payment to this invoice or from the debtor (indexer)", async () => {
    if (!debtor) return [false, "debtor unknown"];
    const health = (await fetchJson("/health")) as { lockbox?: string; historyGap?: string | null };
    if (health.lockbox !== i.lockbox) return [false, `indexer follows ${health.lockbox}, not this lockbox`];
    const fromDebtor = ((await fetchJson(`/payments?from=${debtor}`)) as Array<{ muxedId: string | null }>)
      .map((p) => ({ toMuxedId: p.muxedId === null ? null : BigInt(p.muxedId) }));
    const all = (await fetchJson("/invoices")) as Array<{ id: string; payments: unknown[]; paymentStatus: string }>;
    const issued = new Set(all.map((x) => BigInt(x.id)));
    const overpaid = new Set(all.filter((x) => x.paymentStatus === "Overpaid").map((x) => BigInt(x.id)));
    const toId = all.find((x) => BigInt(x.id) === i.invoiceId)?.payments ?? [];
    const risky = suspiciousFromDebtor(fromDebtor, i.invoiceId, (id) => issued.has(id))
      .concat(fromDebtor.filter((f) => f.toMuxedId !== null && f.toMuxedId !== i.invoiceId && overpaid.has(f.toMuxedId)));
    const ok = toId.length === 0 && risky.length === 0;
    const other = fromDebtor.length - risky.length;
    const gap = health.historyGap ? ` (history gap: ${health.historyGap})` : "";
    return [ok, (ok ? "none in the indexed history" : describe(toId.length, risky.filter((f) => f.toMuxedId !== i.invoiceId).length)) +
      (other ? `; ${other} debtor payment(s) to other invoices` : "") + gap];
  });

  return checks;
}
