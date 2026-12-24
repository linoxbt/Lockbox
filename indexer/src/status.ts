// Payment status: pure functions over indexed rows, no I/O.
//
// Financing status lives on-chain (Invoice.status). Payment status exists
// only here: it is the sum of USDC inflows whose to_muxed_id is the invoice id.

import { happenedBefore } from "@lockbox/core";

export type PaymentStatus = "Unpaid" | "Partial" | "Paid" | "Overpaid";

export function paymentStatus(amount: bigint, paid: bigint): PaymentStatus {
  if (paid <= 0n) return "Unpaid";
  if (paid < amount) return "Partial";
  if (paid === amount) return "Paid";
  return "Overpaid";
}

export interface Inflow {
  eventId: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  from: string;
  amount: bigint;
  /** null: no u64 muxed id (plain transfer to C, or a classic memo). */
  muxedId: bigint | null;
  memo: string | null;
}

export interface InvoiceRow {
  id: bigint;
  amount: bigint;
  due: number;
  debtor: string;
  acknowledged: boolean;
  /** Financing status as last seen in the lockbox's events. */
  status: string;
  /** Ledger of its invoice_created event, if indexed. */
  createdLedger?: number | null;
  /** Its invoice_created event id, to order it within a ledger. */
  createdEventId?: string | null;
}

export interface InvoiceView extends InvoiceRow {
  paid: bigint;
  outstanding: bigint;
  paymentStatus: PaymentStatus;
  payments: Inflow[];
  /**
   * Payments to this id that landed before the invoice was created: not counted as paid, but a financier must
   * count them (the business may have handed out the address early and withdrawn the money, audit S2).
   */
  beforeCreation: Inflow[];
}

export interface Reconciliation {
  invoices: InvoiceView[];
  /** Payments to an id that was never issued. */
  unknownId: Inflow[];
  /**
   * Payments to an invoice's id that landed before the invoice was created:
   * not counted as paid (whoever sent them couldn't have had the invoice).
   */
  beforeCreation: Inflow[];
  /** Inflows with no muxed id: can't be matched to an invoice. */
  unattributed: Inflow[];
  /** The business's own money moved in by repay() on its way to the financier (D-039). */
  repayments: Inflow[];
  totalIn: bigint;
}

/** Transaction hashes of the lockbox's `repaid` events, so their inflows aren't read as client payments. */
export const repayTxs = (events: Array<{ name: string; txHash: string }>) =>
  new Set(events.filter((e) => e.name === "repaid").map((e) => e.txHash));

export function reconcile(invoices: InvoiceRow[], inflows: Inflow[], repaid: Set<string> = new Set()): Reconciliation {
  const byId = new Map<bigint, Inflow[]>();
  const unknownId: Inflow[] = [];
  const unattributed: Inflow[] = [];
  const repayments: Inflow[] = [];
  const beforeCreation: Inflow[] = [];
  const earlyById = new Map<bigint, Inflow[]>();
  const known = new Set(invoices.map((i) => i.id));
  const created = new Map(invoices.filter((i) => typeof i.createdLedger === "number")
    .map((i) => [i.id, { ledger: i.createdLedger!, eventId: i.createdEventId ?? undefined }]));
  let totalIn = 0n;

  for (const f of inflows) {
    totalIn += f.amount;
    if (f.muxedId === null && repaid.has(f.txHash)) repayments.push(f);
    else if (f.muxedId === null) unattributed.push(f);
    else if (!known.has(f.muxedId)) unknownId.push(f);
    else if (created.has(f.muxedId) && happenedBefore(f, created.get(f.muxedId)!)) {
      beforeCreation.push(f);
      earlyById.set(f.muxedId, [...(earlyById.get(f.muxedId) ?? []), f]);
    }
    else {
      const list = byId.get(f.muxedId);
      if (list) list.push(f);
      else byId.set(f.muxedId, [f]);
    }
  }

  return {
    invoices: invoices.map((inv) => {
      const payments = byId.get(inv.id) ?? [];
      const paid = payments.reduce((s, p) => s + p.amount, 0n);
      const outstanding = inv.amount > paid ? inv.amount - paid : 0n;
      return { ...inv, paid, outstanding, paymentStatus: paymentStatus(inv.amount, paid), payments, beforeCreation: earlyById.get(inv.id) ?? [] };
    }),
    unknownId,
    beforeCreation,
    unattributed,
    repayments,
    totalIn,
  };
}

/** Lockbox event name -> the financing status it moves the invoice to. */
export const STATUS_AFTER: Record<string, string> = {
  invoice_created: "Open",
  invoice_cancelled: "Cancelled",
  advanced: "Financed",
  settled: "Settled",
  released: "Released",
};
