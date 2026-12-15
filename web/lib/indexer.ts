// Client for the indexer's read-only API (payment status lives only there).
import { CONFIG } from "./config.ts";

export interface Payment {
  eventId: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  direction?: "in" | "out";
  from: string;
  to: string;
  muxedId: string | null;
  memo?: string | null;
  amount: string;
}
export interface IndexedInvoice {
  id: string;
  amount: string;
  due: number;
  debtor: string;
  acknowledged: boolean;
  status: string;
  paid: string;
  outstanding: string;
  paymentStatus: "Unpaid" | "Partial" | "Paid" | "Overpaid";
  payments: Payment[];
}
export interface IndexedEvent {
  eventId: string;
  ledger: number;
  closedAt: string;
  txHash: string;
  name: string;
  invoiceId: string | null;
  data: Record<string, string>;
}

async function get<T>(path: string): Promise<T> {
  const res = await fetch(CONFIG.indexerUrl + path, { cache: "no-store" });
  if (!res.ok) throw new Error(`indexer ${path}: HTTP ${res.status}`);
  return res.json() as Promise<T>;
}

export interface Health {
  lockbox: string;
  usdcSac?: string;
  startLedger?: number;
  cursorLedger: number;
  lastEventLedger?: number;
  historyGap: string | null;
  keeper: string;
  lastPoll?: { at: string; latestLedger: number };
}
export interface KeeperRun { txHash: string; ledger: number; paid: string; at: string }

export const indexer = {
  health: () => get<Health>("/health"),
  invoices: () => get<IndexedInvoice[]>("/invoices"),
  invoice: (id: string | bigint) => get<IndexedInvoice & { events: IndexedEvent[] }>(`/invoices/${id}`),
  events: () => get<IndexedEvent[]>("/events"),
  flags: () => get<{ unknownId: Payment[]; unattributed: Payment[]; totalIn: string }>("/flags"),
  payments: (from: string) => get<Payment[]>(`/payments?from=${from}`),
  outflows: () => get<Payment[]>("/outflows"),
  keeper: () => get<KeeperRun[]>("/keeper"),
};
