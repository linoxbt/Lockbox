// Plain-language descriptions of what the lockbox did, shared by the
// activity ledger, the invoice timeline and the overview.
import { CONFIG } from "./config.ts";
import type { IndexedEvent, IndexedInvoice, Payment } from "./indexer.ts";
import { usdc } from "./chain.ts";

const amt = (v: string | undefined) => (v ? usdc(BigInt(v)) : "0.00");
const tail = (a: string | undefined) => (a ? `${a.slice(0, 4)}…${a.slice(-4)}` : "");

export type Kind = "invoice" | "financing" | "payment" | "withdrawal";

const EVENT_INFO: Record<string, { title: string; kind: Kind; tone: "neutral" | "good" | "warn" | "bad" | "info" }> = {
  invoice_created: { title: "Invoice issued", kind: "invoice", tone: "neutral" },
  acknowledged: { title: "Acknowledged", kind: "invoice", tone: "good" },
  invoice_cancelled: { title: "Cancelled", kind: "invoice", tone: "bad" },
  advance_requested: { title: "Advance requested", kind: "financing", tone: "info" },
  request_revoked: { title: "Request revoked", kind: "financing", tone: "neutral" },
  advanced: { title: "Advanced", kind: "financing", tone: "info" },
  swept: { title: "Swept to financier", kind: "financing", tone: "good" },
  repaid: { title: "Repaid by business", kind: "financing", tone: "good" },
  settled: { title: "Settled", kind: "financing", tone: "good" },
  released: { title: "Released", kind: "financing", tone: "warn" },
  withdrawn: { title: "Withdrawn", kind: "withdrawal", tone: "neutral" },
  held: { title: "Held for financier", kind: "financing", tone: "warn" },
  claimed: { title: "Claimed by financier", kind: "financing", tone: "neutral" },
};

/** One sentence for one contract event. */
function sentence(e: IndexedEvent): string {
  const d = e.data, id = e.invoiceId;
  switch (e.name) {
    case "invoice_created": return `Invoice ${id} issued for ${amt(d.amount)} USDC, billed to ${tail(d.debtor)}.`;
    case "acknowledged": return `The client confirmed on-chain that invoice ${id} is owed.`;
    case "invoice_cancelled": return `The business cancelled invoice ${id}.`;
    case "advance_requested": return `The business asked ${tail(d.financier)} for ${amt(d.principal)} USDC against invoice ${id}, for a ${amt(d.fee)} USDC fee. Withdrawals are locked.`;
    case "request_revoked": return `The business withdrew its advance request on invoice ${id}. Withdrawals are unlocked.`;
    case "advanced": return `${tail(d.financier)} paid the business ${amt(d.principal)} USDC against invoice ${id}. Every payment now repays them first.`;
    case "swept": return `${amt(d.paid)} USDC moved from the lockbox to the financier. ${d.owed === "0" ? "Nothing more is owed." : `${amt(d.owed)} USDC still owed.`}`;
    case "repaid": return `The business paid the financier ${amt(d.amount)} USDC from its own wallet on invoice ${id}. ${d.owed === "0" ? "Nothing more is owed." : d.owed ? `${amt(d.owed)} USDC still owed.` : ""}`.trim();
    case "settled": return `The financing on invoice ${id} is repaid in full, fee included. Withdrawals are unlocked.`;
    case "released": return `The financier closed the financing on invoice ${id} with ${amt(d.unpaid)} USDC unpaid.`;
    case "withdrawn": return `The business withdrew ${amt(d.amount)} USDC to ${tail(d.to)}.`;
    case "held": return `USDC refused a payout to the financier, so ${amt(d.amount)} USDC stays in the lockbox, held for ${tail(d.financier)}. It counts as repaid.`;
    case "claimed": return `The financier ${tail(d.financier)} claimed ${amt(d.amount)} USDC held for it${d.to && d.to !== d.financier ? `, sent to ${tail(d.to)}` : ""}.${d.held && d.held !== "0" ? ` ${amt(d.held)} USDC is still held.` : ""}`;
    default: return e.name;
  }
}

/** A row in a merged ledger of contract events and USDC payments. */
export interface Entry {
  key: string;
  ledger: number;
  at: string;
  tx: string;
  kind: Kind;
  title: string;
  tone: "neutral" | "good" | "warn" | "bad" | "info";
  text: string;
  invoiceId: string | null;
  amount: string | null;
  parties: string[];
}

export function eventEntry(e: IndexedEvent): Entry {
  const info = EVENT_INFO[e.name] ?? { title: e.name, kind: "financing" as Kind, tone: "neutral" as const };
  const d = e.data;
  return {
    key: e.eventId, ledger: e.ledger, at: e.closedAt, tx: e.txHash,
    kind: info.kind, title: info.title, tone: info.tone, text: sentence(e),
    invoiceId: e.invoiceId,
    amount: d.amount ?? d.paid ?? d.principal ?? null,
    parties: [d.debtor, d.financier, d.to].filter((x): x is string => !!x),
  };
}

export function paymentEntry(p: Payment): Entry {
  const toInvoice = p.muxedId !== null;
  return {
    key: p.eventId, ledger: p.ledger, at: p.closedAt, tx: p.txHash,
    kind: "payment", title: toInvoice ? "Payment received" : "Untagged inflow", tone: toInvoice ? "good" : "warn",
    text: toInvoice
      ? `${tail(p.from)} paid ${amt(p.amount)} USDC to the address of invoice ${p.muxedId}.`
      : `${tail(p.from)} sent ${amt(p.amount)} USDC to the lockbox without an invoice id.`,
    invoiceId: p.muxedId, amount: p.amount, parties: [p.from],
  };
}

/** Events plus inflows, newest first. Event ids sort in ledger order. */
export function ledgerOf(events: IndexedEvent[], invoices: IndexedInvoice[], extra: Payment[] = []): Entry[] {
  const seen = new Set<string>();
  const out: Entry[] = [];
  for (const e of events) out.push(eventEntry(e));
  for (const p of [...invoices.flatMap((i) => i.payments), ...extra]) {
    if (p.to !== CONFIG.lockbox || seen.has(p.eventId)) continue;
    seen.add(p.eventId);
    out.push(paymentEntry(p));
  }
  return out.sort((a, b) => (a.key < b.key ? 1 : a.key > b.key ? -1 : 0));
}

export const when = (iso: string) =>
  new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
export const day = (secs: number | bigint) =>
  new Date(Number(secs) * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });
export function ago(iso: string): string {
  const s = Math.max(0, Math.round((Date.now() - Date.parse(iso)) / 1000));
  if (s < 60) return `${s}s ago`;
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86_400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86_400)} d ago`;
}

/** What each financing did, reconstructed from the event stream. */
export interface FinancingRecord {
  invoiceId: string;
  financier: string;
  principal: bigint;
  fee: bigint;
  repaid: bigint;
  outcome: "Open" | "Settled" | "Released";
  advancedTx: string;
  closedTx: string | null;
  at: string;
}

export function financings(events: IndexedEvent[]): FinancingRecord[] {
  const out: FinancingRecord[] = [];
  const open = new Map<string, FinancingRecord>();
  for (const e of [...events].sort((a, b) => (a.eventId < b.eventId ? -1 : 1))) {
    const id = e.invoiceId ?? "";
    if (e.name === "advanced") {
      const r: FinancingRecord = {
        invoiceId: id, financier: e.data.financier ?? "", principal: BigInt(e.data.principal ?? 0), fee: BigInt(e.data.fee ?? 0),
        repaid: 0n, outcome: "Open", advancedTx: e.txHash, closedTx: null, at: e.closedAt,
      };
      open.set(id, r);
      out.push(r);
    }
    const r = open.get(id);
    if (!r) continue;
    if (e.name === "swept") r.repaid = BigInt(e.data.repaid ?? 0);
    if (e.name === "repaid") r.repaid = BigInt(e.data.repaid ?? r.repaid + BigInt(e.data.amount ?? 0)); // running total (D-033)
    if (e.name === "settled") { r.outcome = "Settled"; r.repaid = r.principal + r.fee; r.closedTx = e.txHash; open.delete(id); }
    if (e.name === "released") { r.outcome = "Released"; r.repaid = BigInt(e.data.repaid ?? r.repaid); r.closedTx = e.txHash; open.delete(id); }
  }
  return out;
}
