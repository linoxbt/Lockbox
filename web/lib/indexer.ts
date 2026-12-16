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

const recent = new Map<string, { at: number; p: Promise<unknown> }>();

/** GETs `path`; components asking for the same path within 2 s share one request. */
function get<T>(path: string): Promise<T> {
  const hit = recent.get(path);
  if (hit && Date.now() - hit.at < 2000) return hit.p as Promise<T>;
  const p = (async () => {
    const res = await fetch(CONFIG.indexerUrl + path, { cache: "no-store" });
    if (!res.ok) throw new Error(`indexer ${path}: HTTP ${res.status}`);
    return res.json() as Promise<T>;
  })();
  recent.set(path, { at: Date.now(), p });
  p.catch(() => { if (recent.get(path)?.p === p) recent.delete(path); });
  return p;
}

/** The indexer's /health payload (indexer/src/main.ts). */
export interface Health {
  lockbox: string;
  usdcSac?: string;
  /** Polling works and the last successful poll is recent. */
  ready?: boolean;
  startLedger?: number;
  /** The ledger the event cursor has reached. */
  cursorLedger: number;
  rpcLatestLedger?: number;
  lagLedgers?: number | null;
  lastEventLedger?: number;
  historyGap: string | null;
  historyGapUntil?: number | null;
  keeperLastError?: string | null;
  keeper: string;
  keeperXlm?: string | null;
  keeperLowBalance?: boolean;
  lastPoll?: { at: string; latestLedger: number };
  lastError?: string | null;
}

export const indexer = {
  health: () => get<Health>("/health"),
  invoices: () => get<IndexedInvoice[]>("/invoices"),
  invoice: (id: string | bigint) => get<IndexedInvoice & { events: IndexedEvent[] }>(`/invoices/${id}`),
  events: () => get<IndexedEvent[]>("/events"),
  flags: () => get<{ unknownId: Payment[]; beforeCreation?: Payment[]; unattributed: Payment[]; totalIn: string }>("/flags"),
};
