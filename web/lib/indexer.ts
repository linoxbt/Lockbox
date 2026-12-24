// Client for the indexer's read-only API (payment status lives only there).
import { CONFIG, onNetworkChange } from "./config.ts";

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

/** An indexer request that takes longer than this is abandoned (audit B6). */
const FETCH_TIMEOUT_MS = 15_000;

async function fetchIndexer(path: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(CONFIG.indexerUrl + path, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (e) {
    if (e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError")) {
      throw new Error(`the indexer didn't answer within ${FETCH_TIMEOUT_MS / 1000} s`);
    }
    throw new Error(`the indexer can't be reached (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!res.ok) throw new Error(`indexer ${path}: HTTP ${res.status}`);
  return res;
}

const recent = new Map<string, { at: number; p: Promise<unknown> }>();

/** GETs `path`; components asking for the same path within 2 s share one request. */
function get<T>(path: string): Promise<T> {
  const hit = recent.get(path);
  if (hit && Date.now() - hit.at < 2000) return hit.p as Promise<T>;
  const p = (async () => {
    const res = await fetchIndexer(path);
    return res.json() as Promise<T>;
  })();
  recent.set(path, { at: Date.now(), p });
  p.catch(() => { if (recent.get(path)?.p === p) recent.delete(path); });
  return p;
}

/** One page of a list endpoint and the list's total (X-Total-Count). */
async function getPage<T>(path: string): Promise<{ rows: T[]; total: number }> {
  const res = await fetchIndexer(path);
  const total = Number(res.headers.get("x-total-count"));
  const rows = (await res.json()) as T[];
  return { rows, total: Number.isSafeInteger(total) ? total : rows.length };
}

/** Every row of a list, page by page (the API sends at most 5000 per request). */
async function getAll<T>(path: string): Promise<T[]> {
  const sep = path.includes("?") ? "&" : "?";
  const rows: T[] = [];
  for (let i = 0; i < 100; i++) {
    const p = await getPage<T>(`${path}${sep}offset=${rows.length}`);
    rows.push(...p.rows);
    if (rows.length >= p.total || p.rows.length === 0) return rows;
  }
  return rows;
}

/**
 * Lockbox events only ever append (the indexer ingests in ledger order), so
 * after the first load each poll asks only for the rows after the ones held.
 * If the indexer's count drops (a new database), everything is reloaded.
 */
let eventCache: IndexedEvent[] = [];
let eventLoad: Promise<IndexedEvent[]> | null = null;
function loadEvents(): Promise<IndexedEvent[]> {
  eventLoad ??= (async () => {
    try {
      const held = eventCache.length;
      const p = await getPage<IndexedEvent>(`/events?offset=${held}`);
      if (p.total < held) eventCache = await getAll<IndexedEvent>("/events");
      else {
        if (p.rows.length) eventCache = [...eventCache, ...p.rows];
        if (eventCache.length < p.total) eventCache = [...eventCache, ...(await getAll<IndexedEvent>(`/events?offset=${eventCache.length}`))];
      }
      return eventCache;
    } finally {
      eventLoad = null;
    }
  })();
  return eventLoad;
}

const recentLists = new Map<string, { at: number; p: Promise<unknown> }>();
/** getAll, shared by components asking within 2 s (like `get`). */
function getAllShared<T>(path: string): Promise<T[]> {
  const hit = recentLists.get(path);
  if (hit && Date.now() - hit.at < 2000) return hit.p as Promise<T[]>;
  const p = getAll<T>(path);
  recentLists.set(path, { at: Date.now(), p });
  p.catch(() => { if (recentLists.get(path)?.p === p) recentLists.delete(path); });
  return p;
}

// Another network's answers must not be served from these caches.
onNetworkChange(() => {
  recent.clear();
  recentLists.clear();
  eventCache = [];
  eventLoad = null;
});

/** The indexer's /health payload (indexer/src/main.ts). */
export interface Health {
  lockbox: string;
  /** The commit the backend runs, when its host reports one. */
  build?: string | null;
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
  invoices: () => getAllShared<IndexedInvoice>("/invoices"),
  invoice: (id: string | bigint) => get<IndexedInvoice & { events: IndexedEvent[] }>(`/invoices/${id}`),
  events: () => loadEvents(),
  flags: () => get<{ unknownId: Payment[]; beforeCreation?: Payment[]; unattributed: Payment[]; totalIn: string }>("/flags"),
};
