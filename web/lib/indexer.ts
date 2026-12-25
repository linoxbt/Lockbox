// Client for the indexer's read-only API (payment status lives only there). Every call is for one lockbox: the
// active one (lib/active.ts) unless another is named. The demo lockbox is the indexer's primary and answers on the
// bare routes; any other on /l/<lockbox>/... (D-074).
import { CONFIG, onNetworkChange } from "./config.ts";
import { L } from "./active.ts";

/** The path prefix for `lb`'s routes. */
const scope = (lb: string) => (!lb || lb === CONFIG.lockbox ? "" : `/l/${lb}`);
// Failover (D-080): a network may have a standby indexer. Requests go to the primary; after it fails to answer (a
// network error, a timeout or a 5xx) they go to the standby for a minute, then the primary is tried again. Both are
// read-only and follow the same chain, and the lender's checklist cross-checks the chain whichever one answers.
const RETRY_PRIMARY_MS = 60_000;
let primaryDownAt: { url: string; at: number } | null = null;

/** The indexer this page reads now: the primary, or its standby while the primary is down. */
export function activeIndexerUrl(): string {
  const standby = CONFIG.indexerStandbyUrl;
  if (standby && primaryDownAt?.url === CONFIG.indexerUrl && Date.now() - primaryDownAt.at < RETRY_PRIMARY_MS) return standby;
  return CONFIG.indexerUrl;
}
/** Whether the page is reading from the standby. */
export const onStandby = () => activeIndexerUrl() !== CONFIG.indexerUrl;

/** The indexer base URL for one lockbox. */
export const indexerBase = (lb: string) => activeIndexerUrl() + scope(lb);

/**
 * What the pre-advance checklist needs to read the indexer for `lb` through the same failover as every other read
 * (review, Dec 25): a relative base and a fetch that tries the primary, then the standby. Its answers keep their HTTP
 * status (the checklist accepts a 404 for some reads) and a network error still throws.
 */
export function checklistIndexer(lb: string): { indexerUrl: string; fetchImpl: typeof fetch } {
  const fetchImpl = (async (input: string | URL | Request) => {
    try {
      return await fetchIndexer(String(input));
    } catch (e) {
      if (e instanceof IndexerError) return new Response(null, { status: e.status });
      throw e;
    }
  }) as typeof fetch;
  return { indexerUrl: scope(lb), fetchImpl };
}

/** A lockbox the indexer follows. */
export interface FollowedLockbox {
  lockbox: string;
  business?: string;
  deployLedger?: number;
}

/** A lockbox where a lender requested or funded a financing, with its events (one request for the lender's desk). */
export interface LenderLockbox extends FollowedLockbox {
  events: IndexedEvent[];
}

/** One row of the lender book: an acknowledged, never-financed, unpaid invoice, with its debtor's raw history. */
export interface BookEntry {
  lockbox: string;
  business: string;
  id: string;
  amount: string;
  due: number;
  debtor: string;
  paid: string;
  outstanding: string;
  paymentStatus: string;
  debtorHistory: { payments: number; paid: string; invoices: number; paidInFull: number };
}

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
  const base = activeIndexerUrl();
  const standby = CONFIG.indexerStandbyUrl;
  try {
    const res = await fetchFrom(base, path);
    if (res.status >= 500 && base === CONFIG.indexerUrl && standby) throw new IndexerError(`indexer ${path}: HTTP ${res.status}`, res.status);
    return res;
  } catch (e) {
    // A 4xx is an answer (not found, bad request): only an unreachable or failing primary moves to the standby.
    if (base !== CONFIG.indexerUrl || !standby || (e instanceof IndexerError && e.status < 500)) throw e;
    primaryDownAt = { url: CONFIG.indexerUrl, at: Date.now() };
    return fetchFrom(standby, path);
  }
}

async function fetchFrom(base: string, path: string): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(base + path, { cache: "no-store", signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
  } catch (e) {
    if (e instanceof DOMException && (e.name === "TimeoutError" || e.name === "AbortError")) {
      throw new Error(`the indexer didn't answer within ${FETCH_TIMEOUT_MS / 1000} s`);
    }
    throw new Error(`the indexer can't be reached (${e instanceof Error ? e.message : String(e)})`);
  }
  if (!res.ok) throw new IndexerError(`indexer ${path}: HTTP ${res.status}`, res.status);
  return res;
}

export class IndexerError extends Error {
  readonly status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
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

/**
 * Every row of a list, page by page (the API sends at most 5000 per request). Pages are offsets into one indexer's
 * rows, so a list that switched between the primary and the standby part way is read again from the start, once
 * (review, Dec 25).
 */
async function getAll<T>(path: string): Promise<T[]> {
  const sep = path.includes("?") ? "&" : "?";
  for (let attempt = 0; ; attempt++) {
    const source = activeIndexerUrl();
    const rows: T[] = [];
    let switched = false;
    for (let i = 0; i < 100; i++) {
      const p = await getPage<T>(`${path}${sep}offset=${rows.length}`);
      if (activeIndexerUrl() !== source) { switched = true; break; }
      rows.push(...p.rows);
      if (rows.length >= p.total || p.rows.length === 0) break;
    }
    if (!switched || attempt >= 1) return rows;
  }
}

/**
 * Lockbox events only ever append (the indexer ingests in ledger order), so
 * after the first load each poll asks only for the rows after the ones held.
 * If the indexer's count drops (a new database), everything is reloaded.
 */
const eventCaches = new Map<string, { rows: IndexedEvent[]; load: Promise<IndexedEvent[]> | null; source?: string }>();
function loadEvents(lb: string): Promise<IndexedEvent[]> {
  const base = scope(lb);
  let c = eventCaches.get(base);
  if (!c) { c = { rows: [], load: null }; eventCaches.set(base, c); }
  const cache = c;
  cache.load ??= (async () => {
    try {
      // Rows held are offsets into one indexer's list: after a switch between primary and standby, start over.
      const source = activeIndexerUrl();
      if (cache.source !== source) { cache.rows = []; cache.source = source; }
      const held = cache.rows.length;
      const p = await getPage<IndexedEvent>(`${base}/events?offset=${held}`);
      if (activeIndexerUrl() !== source) {
        cache.rows = await getAll<IndexedEvent>(`${base}/events`);
        cache.source = activeIndexerUrl();
      } else if (p.total < held) cache.rows = await getAll<IndexedEvent>(`${base}/events`);
      else {
        if (p.rows.length) cache.rows = [...cache.rows, ...p.rows];
        if (cache.rows.length < p.total) cache.rows = [...cache.rows, ...(await getAll<IndexedEvent>(`${base}/events?offset=${cache.rows.length}`))];
      }
      return cache.rows;
    } finally {
      cache.load = null;
    }
  })();
  return cache.load;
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
  eventCaches.clear();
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

/**
 * A lockbox the indexer isn't following yet answers 404 (asking makes it check the factory and start, D-074). Its
 * lists are empty until then, which is true: a lockbox that new has nothing in it yet.
 */
async function emptyUntilFollowed<T>(lb: string, read: () => Promise<T[]>): Promise<T[]> {
  try {
    return await read();
  } catch (e) {
    if (scope(lb) && e instanceof IndexerError && e.status === 404) return [];
    throw e;
  }
}

/** The lockbox a read is for. With none named and no active one, refuse: an empty scope is the demo lockbox's routes. */
function want(lb: string | undefined): string {
  const id = lb ?? L;
  if (!id) throw new Error("no lockbox");
  return id;
}

export const indexer = {
  health: (lb?: string) => get<Health>(`${scope(want(lb))}/health`),
  invoices: async (lb?: string) => { const id = want(lb); return emptyUntilFollowed(id, () => getAllShared<IndexedInvoice>(`${scope(id)}/invoices`)); },
  /** The newest `limit` invoices, newest first: what a desk's table shows, without every older invoice's payments. */
  recentInvoices: async (limit: number, lb?: string) => {
    const id = want(lb);
    return emptyUntilFollowed(id, () => get<IndexedInvoice[]>(`${scope(id)}/invoices?order=desc&limit=${Math.max(1, Math.floor(limit))}`));
  },
  invoice: (id: string | bigint, lb?: string) => get<IndexedInvoice & { events: IndexedEvent[] }>(`${scope(want(lb))}/invoices/${id}`),
  events: async (lb?: string) => { const id = want(lb); return emptyUntilFollowed(id, () => loadEvents(id)); },
  flags: (lb?: string) => get<{ unknownId: Payment[]; beforeCreation?: Payment[]; unattributed: Payment[]; totalIn: string }>(`${scope(want(lb))}/flags`),
  /** The lockboxes where `address` requested or funded a financing, with their events (D-078). */
  lender: (address: string) => getAllShared<LenderLockbox>(`/lender/${address}`),
  /** The lender book across every followed lockbox (D-078). */
  book: () => getAllShared<BookEntry>("/book"),
  /** Every lockbox the indexer follows; an indexer from before D-074 follows only the demo lockbox. */
  lockboxes: async (): Promise<FollowedLockbox[]> => {
    try {
      return await getAllShared<FollowedLockbox>("/lockboxes");
    } catch (e) {
      if (e instanceof IndexerError && e.status === 404) return [{ lockbox: CONFIG.lockbox, deployLedger: CONFIG.deployLedger }];
      throw e;
    }
  },
};
