// Read-only JSON API for the web app. No endpoint changes state or moves
// funds; the indexer has no key that could.
//
//   GET /health                 cursor, ledgers, readiness, history gap, keeper
//   GET /ready                  200 once caught up and polling, else 503 (for health checks)
//   GET /invoices               every invoice with payment status
//   GET /invoices/:id           one invoice, its payments and lockbox events
//   GET /flags                  unknown-id and unattributed inflows
//   GET /payments?from=G...     inflows from one address (debtor history)
//   GET /outflows               sweeps, withdrawals and clawbacks (USDC leaving the lockbox)
//   GET /events                 lockbox events
//   GET /keeper                 sweep() calls the keeper submitted
//   GET /lockboxes              every lockbox this indexer follows (the primary first)
//   GET /book                   acknowledged, never-financed, unpaid invoices in every followed lockbox, with each
//                               debtor's raw payment history (the spec's lender book; no score)
//   GET /lender/:address        the lockboxes where :address requested or funded a financing, with their events
//   GET /l/:lockbox/...         any route above for one of those lockboxes (D-074)
//
// List endpoints take ?limit= (default and maximum 5000; /lender: 200), ?offset= and
// ?order=desc (newest first; /flags is newest first unless ?order=asc), and send the
// total in an X-Total-Count header. Event and transfer lists are paged in SQL;
// derived views are cached until the store changes (the largest, per-lockbox
// reconciliations, in a bounded LRU). Responses carry an ETag and answer a
// matching If-None-Match with 304; /book, /lockboxes and /lender may be cached
// for 5 s, other lists must be revalidated, /health and /ready never cached.
// Responses are gzipped when the client accepts it, and each client address
// gets RATE requests per WINDOW_MS (429 beyond), each in a bucket of its own.

import { createHash } from "node:crypto";
import { createServer, type IncomingMessage, type Server } from "node:http";
import { gzip } from "node:zlib";
import { StrKey } from "@stellar/stellar-sdk";
import type { Store } from "./db.ts";
import { reconcile, repayTxs, type Reconciliation } from "./status.ts";

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
const MAX_LIMIT = 5000;
const RATE = 300;
const WINDOW_MS = 60_000;
/** Distinct clients tracked at once; beyond this the least recently seen is forgotten (it starts a fresh window). */
const MAX_CLIENTS = 20_000;
/** Default items per list in /flags (audit S3). */
const FLAGS_LIMIT = 500;
/** Default lockboxes per /lender page. */
const LENDER_LIMIT = 200;
/** Lockbox reconciliations kept in memory (each holds every invoice and payment of one lockbox). */
const RECONCILE_CACHE = 64;
/** Seconds a shared answer (/book, /lockboxes, /lender) may be reused. */
const SHORT_MAX_AGE = 5;

const U64_MAX = (1n << 64n) - 1n;

export interface ApiInfo {
  health: () => Record<string, unknown>;
  ready: () => boolean;
  log?: (...a: unknown[]) => void;
  /**
   * The one request header a trusted proxy sets to the client's address
   * (Railway: x-real-ip). Unset, the socket's address is used and every
   * forwarding header is ignored, since a client can send any of them.
   */
  clientIpHeader?: string;
  /** The lockboxes beside the primary (fleet.ts). Without it, only the primary is served. */
  members?: {
    get: (id: string) => { store: Store; health: () => Record<string, unknown>; ready: () => boolean } | undefined;
    list: () => unknown[];
    /** Every followed lockbox with its history, the primary first (for /book and /lender). */
    all?: () => Array<{ lockbox: string; business: string; deployLedger: number; store: Store }>;
    /** An id the fleet doesn't follow was asked for: let it check the factory. */
    request: (id: string) => void;
  };
}

class BadRequest extends Error {}

/** A map that forgets its least recently used entry beyond `max`. */
export class Lru<K, V> {
  readonly #map = new Map<K, V>();
  readonly #max: number;
  constructor(max: number) { this.#max = max; }
  get size(): number { return this.#map.size; }
  get(k: K): V | undefined {
    const v = this.#map.get(k);
    if (v !== undefined) { this.#map.delete(k); this.#map.set(k, v); }
    return v;
  }
  set(k: K, v: V): void {
    this.#map.delete(k);
    this.#map.set(k, v);
    while (this.#map.size > this.#max) this.#map.delete(this.#map.keys().next().value!);
  }
}

/**
 * Fixed-window request counts, one bucket per client key. When the table is full the least recently seen key is
 * forgotten, so there is no shared bucket for a flood of addresses to exhaust (audit, Dec 25: clients past 20,000
 * shared one, which a spoofed-address flood could fill for everyone).
 */
export class RateLimiter {
  readonly #buckets = new Map<string, { start: number; n: number }>();
  readonly #rate: number;
  readonly #windowMs: number;
  readonly #max: number;
  constructor(rate = RATE, windowMs = WINDOW_MS, maxKeys = MAX_CLIENTS) {
    this.#rate = rate;
    this.#windowMs = windowMs;
    this.#max = maxKeys;
  }
  get size(): number { return this.#buckets.size; }
  /** Counts a request from `key`; false when it is over the limit. */
  hit(key: string, now = Date.now()): boolean {
    let b = this.#buckets.get(key);
    this.#buckets.delete(key);
    if (!b || now - b.start >= this.#windowMs) b = { start: now, n: 0 };
    b.n++;
    this.#buckets.set(key, b);
    while (this.#buckets.size > this.#max) this.#buckets.delete(this.#buckets.keys().next().value!);
    return b.n <= this.#rate;
  }
}

function page(url: URL, defaultLimit = MAX_LIMIT): { limit: number; offset: number; newestFirst: boolean } {
  const num = (k: string, dflt: number, max: number) => {
    const raw = url.searchParams.get(k);
    if (raw === null) return dflt;
    if (!/^\d{1,9}$/.test(raw)) throw new BadRequest(`${k} must be a non-negative integer`);
    return Math.min(Number(raw), max);
  };
  const order = url.searchParams.get("order");
  if (order !== null && order !== "asc" && order !== "desc") throw new BadRequest("order must be asc or desc");
  return { limit: num("limit", defaultLimit, MAX_LIMIT), offset: num("offset", 0, Number.MAX_SAFE_INTEGER), newestFirst: order === "desc" };
}

/**
 * The client's address for rate limiting. Only a header the operator named is
 * read, and only its last value (the one the proxy wrote); a client-chosen
 * X-Forwarded-For hop could dodge the limit or spend someone else's (final review M3).
 */
function clientOf(req: IncomingMessage, header?: string): string {
  if (header) {
    const raw = req.headers[header.toLowerCase()];
    const last = (Array.isArray(raw) ? raw.at(-1) : raw)?.split(",").at(-1)?.trim();
    if (last) return clientKey(last);
  }
  return clientKey(req.socket.remoteAddress || "?");
}

/**
 * The rate-limit key for an address: IPv4 as is, IPv6 by its /64 (one subscriber's allocation), so a client
 * can't get a fresh bucket per address from its own /64 (audit S9).
 */
export function clientKey(addr: string): string {
  const v4 = /^(?:::ffff:)?(\d{1,3}(?:\.\d{1,3}){3})$/i.exec(addr);
  if (v4) return v4[1]!;
  if (!addr.includes(":")) return addr;
  const [head, tail] = addr.split("::");
  const h = head ? head.split(":") : [];
  const t = tail !== undefined ? (tail ? tail.split(":") : []) : [];
  const groups = tail !== undefined ? [...h, ...Array(Math.max(0, 8 - h.length - t.length)).fill("0"), ...t] : h;
  return `${groups.slice(0, 4).map((g) => (g || "0").toLowerCase().replace(/^0+(?=.)/, "")).join(":")}::/64`;
}

/** A muxed (M…) account's base G address: SAC events name the base account, never the M form (audit L7). */
export function baseAccount(a: string): string {
  if (!StrKey.isValidMed25519PublicKey(a)) return a;
  return StrKey.encodeEd25519PublicKey(Buffer.from(StrKey.decodeMed25519PublicKey(a).subarray(0, 32)));
}

/**
 * A debtor's raw payment record across every followed lockbox. Only what the debtor did counts (audit, Dec 25: a
 * business could create invoices naming anyone and pay them itself): invoices the debtor acknowledged, payments sent
 * from the debtor's own address (not mints, not a business's repay), and invoices paid in full by those payments.
 */
export interface DebtorHistory {
  payments: number;
  paid: bigint;
  /** Invoices naming the debtor that the debtor acknowledged. */
  invoices: number;
  /** Of those, paid in full by the debtor's own payments. */
  paidInFull: number;
  /** Some followed lockbox has a gap in its indexed history, so this record may be missing payments. */
  incomplete: boolean;
}

/** One row of the lender book. */
export interface BookEntry {
  lockbox: string;
  business: string;
  id: bigint;
  amount: bigint;
  due: number;
  debtor: string;
  paid: bigint;
  outstanding: bigint;
  paymentStatus: string;
  debtorHistory: DebtorHistory;
  /** Payments to this invoice's address from before it existed: not counted as paid, but a lender must count them. */
  beforeCreation: { payments: number; amount: bigint };
  /** This lockbox's history gap, if any: its payments may be incomplete and the checklist will refuse it. */
  historyGap: string | null;
}

type Counts = Omit<DebtorHistory, "incomplete">;

/** One lockbox's share of the book, computed once per change of its history. */
export interface BookPart {
  candidates: Array<Omit<BookEntry, "debtorHistory" | "business" | "lockbox" | "historyGap">>;
  debtors: Map<string, Counts>;
  historyGap: string | null;
}

/** A lockbox's book candidates (acknowledged, Open, not paid) and its debtors' raw counts. */
export function bookPart(
  r: Reconciliation, inflows: Array<{ from: string; amount: bigint; memo?: string | null; txHash?: string }>, repaid: Set<string> = new Set(),
  historyGap: string | null = null,
): BookPart {
  const debtors = new Map<string, Counts>();
  const of = (d: string) => {
    let h = debtors.get(d);
    if (!h) debtors.set(d, (h = { payments: 0, paid: 0n, invoices: 0, paidInFull: 0 }));
    return h;
  };
  for (const t of inflows) {
    // Sent from the address itself: an issuer's mint or a business's repay is not the debtor paying.
    if (t.memo === "mint" || (t.txHash && repaid.has(t.txHash))) continue;
    const h = of(t.from);
    h.payments++;
    h.paid += t.amount;
  }
  const candidates: BookPart["candidates"] = [];
  for (const i of r.invoices) {
    if (!i.acknowledged) continue;
    const h = of(i.debtor);
    h.invoices++;
    const byDebtor = i.payments.filter((p) => p.from === i.debtor).reduce((a, p) => a + p.amount, 0n);
    if (byDebtor >= i.amount) h.paidInFull++;
    if (i.status !== "Open" || i.paymentStatus === "Paid" || i.paymentStatus === "Overpaid") continue;
    candidates.push({
      id: i.id, amount: i.amount, due: i.due, debtor: i.debtor, paid: i.paid, outstanding: i.outstanding, paymentStatus: i.paymentStatus,
      beforeCreation: { payments: i.beforeCreation.length, amount: i.beforeCreation.reduce((a, p) => a + p.amount, 0n) },
    });
  }
  return { candidates, debtors, historyGap };
}

/** Merges every lockbox's part: rows not yet due, soonest first, each with its debtor's record across all lockboxes. */
export function mergeBook(parts: Array<{ lockbox: string; business: string; part: BookPart }>, nowSecs: number): BookEntry[] {
  const hist = new Map<string, Counts>();
  for (const { part } of parts) {
    for (const [d, c] of part.debtors) {
      const h = hist.get(d) ?? { payments: 0, paid: 0n, invoices: 0, paidInFull: 0 };
      hist.set(d, { payments: h.payments + c.payments, paid: h.paid + c.paid, invoices: h.invoices + c.invoices, paidInFull: h.paidInFull + c.paidInFull });
    }
  }
  const incomplete = parts.some((p) => p.part.historyGap !== null);
  const out: BookEntry[] = [];
  for (const { lockbox, business, part } of parts) {
    for (const c of part.candidates) {
      if (c.due <= nowSecs) continue;
      const h = hist.get(c.debtor) ?? { payments: 0, paid: 0n, invoices: 0, paidInFull: 0 };
      out.push({ lockbox, business, ...c, debtorHistory: { ...h, incomplete }, historyGap: part.historyGap });
    }
  }
  return out.sort((a, b) => a.due - b.due || (a.id < b.id ? -1 : 1));
}

/**
 * The book: invoices a lender could be asked to finance. Acknowledged by the debtor, never financed (status Open: a
 * financed invoice ends Settled or Released), not yet paid, not yet due. Each with its debtor's raw history in every
 * followed lockbox (see DebtorHistory). Soonest due first.
 */
export function book(
  boxes: Array<{ lockbox: string; business: string; r: Reconciliation; inflows: Array<{ from: string; amount: bigint; memo?: string | null; txHash?: string }>; historyGap?: string | null }>,
  nowSecs: number,
): BookEntry[] {
  return mergeBook(boxes.map((b) => ({ lockbox: b.lockbox, business: b.business, part: bookPart(b.r, b.inflows, new Set(b.r.repayments.map((p) => p.txHash)), b.historyGap ?? null) })), nowSecs);
}

/** Every address named as financier in a lockbox's events (a request to it, or a financing it funded). */
export function financiersIn(events: Array<{ name: string; data: Record<string, unknown> }>): Set<string> {
  const out = new Set<string>();
  for (const e of events) {
    if ((e.name === "advance_requested" || e.name === "advanced") && typeof e.data.financier === "string") out.add(e.data.financier);
  }
  return out;
}

const isAddress = (a: string) =>
  StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a) || StrKey.isValidMed25519PublicKey(a);

export function startApi(primary: Store, port: number, info: ApiInfo): Server {
  // Recomputed only when the store changed. A poll writes its whole batch in one synchronous transaction, so this
  // runs at most once per poll however many events arrive, and is never stale (a checklist must see every indexed
  // payment, so the view is not throttled). Bounded: a large fleet keeps only the most recently used lockboxes'.
  const caches = new Lru<Store, { version: number; r: Reconciliation }>(RECONCILE_CACHE);
  const reconcileOf = (st: Store) => {
    let cache = caches.get(st);
    if (!cache || cache.version !== st.version) {
      cache = { version: st.version, r: reconcile(st.invoices(), st.transfers("in"), repayTxs(st.events())) };
      caches.set(st, cache);
    }
    return cache.r;
  };

  // Small per-lockbox summaries, recomputed only when that lockbox's history changed.
  const lenderCaches = new WeakMap<Store, { version: number; set: Set<string> }>();
  const financiersOf = (st: Store) => {
    let c = lenderCaches.get(st);
    if (!c || c.version !== st.version) {
      c = { version: st.version, set: financiersIn(st.events()) };
      lenderCaches.set(st, c);
    }
    return c.set;
  };
  const bookCaches = new WeakMap<Store, { version: number; part: BookPart }>();
  const bookPartOf = (st: Store) => {
    let c = bookCaches.get(st);
    if (!c || c.version !== st.version) {
      const r = reconcileOf(st);
      c = { version: st.version, part: bookPart(r, st.transfers("in"), new Set(r.repayments.map((p) => p.txHash)), st.getMeta("history_gap")) };
      bookCaches.set(st, c);
    }
    return c.part;
  };
  // The whole book, until any lockbox changes (or a minute passes: rows drop out as they fall due).
  let bookCache: { key: string; rows: BookEntry[] } | null = null;
  const allBoxes = () => info.members?.all?.() ?? [{ lockbox: primary.lockbox, business: "", deployLedger: 0, store: primary }];
  const currentBook = () => {
    const boxes = allBoxes();
    const now = Math.floor(Date.now() / 1000);
    const key = `${Math.floor(now / 60)}|${boxes.map((b) => `${b.lockbox}:${b.store.version}`).join(",")}`;
    if (bookCache?.key !== key) {
      bookCache = { key, rows: mergeBook(boxes.map((b) => ({ lockbox: b.lockbox, business: b.business, part: bookPartOf(b.store) })), now) };
    }
    return bookCache.rows;
  };

  const limiter = new RateLimiter();

  const server = createServer((req, res) => {
    const head = req.method === "HEAD";
    /** How a 200 may be cached: never (live state), revalidated by ETag every time, or reused for a few seconds. */
    let caching: "none" | "revalidate" | "short" = "none";
    const send = (status: number, body: unknown, total?: number) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
        "access-control-expose-headers": "X-Total-Count, ETag",
        "cache-control": "no-store",
        vary: "Accept-Encoding",
      };
      if (total !== undefined) headers["x-total-count"] = String(total);
      const out: Buffer = Buffer.from(json(body));
      if (status === 200 && caching !== "none") {
        // The tag covers the total too: a page with the same rows but a new total is a new answer.
        const etag = `W/"${createHash("sha1").update(out).update(String(total ?? "")).digest("base64url").slice(0, 22)}"`;
        headers.etag = etag;
        headers["cache-control"] = caching === "short" ? `public, max-age=${SHORT_MAX_AGE}` : "no-cache";
        const match = String(req.headers["if-none-match"] ?? "").split(",").map((t) => t.trim());
        if (match.includes(etag) || match.includes("*")) {
          delete headers["content-type"];
          res.writeHead(304, headers);
          return res.end();
        }
      }
      const finish = (b: Buffer) => {
        headers["content-length"] = String(b.length);
        res.writeHead(status, headers);
        res.end(head ? undefined : b);
      };
      // Compressed off the event loop, so a large response can't stall the poller (audit S3).
      if (out.length > 1024 && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
        headers["content-encoding"] = "gzip";
        gzip(out, (err, z) => {
          if (err) { delete headers["content-encoding"]; finish(out); } else finish(z);
        });
      } else finish(out);
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, HEAD" });
      return res.end();
    }
    if (req.method !== "GET" && !head) return send(405, { error: "read-only API" });
    if (!limiter.hit(clientOf(req, info.clientIpHeader))) {
      res.setHeader("retry-after", String(Math.ceil(WINDOW_MS / 1000)));
      return send(429, { error: "too many requests" });
    }

    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      let path = url.pathname.replace(/\/+$/, "") || "/";
      // /l/<lockbox>/... answers for one followed lockbox; the bare routes answer for the primary.
      let store = primary;
      let health = info.health;
      let ready = info.ready;
      const scoped = /^\/l\/([A-Z0-9]{56})(\/.*)?$/.exec(path);
      if (scoped) {
        const id = scoped[1]!;
        path = scoped[2] || "/health";
        if (id !== primary.lockbox) {
          const m = info.members?.get(id);
          if (!m) {
            info.members?.request(id);
            return send(404, { error: "lockbox not followed yet", lockbox: id });
          }
          ({ store, health, ready } = m);
        }
      } else if (path.startsWith("/l/")) throw new BadRequest("not a lockbox address");
      const reconciled = () => reconcileOf(store);
      /** A list already in memory (derived views). */
      const list = <T>(rows: T[]) => {
        const { limit, offset, newestFirst } = page(url);
        const ordered = newestFirst ? [...rows].reverse() : rows;
        return send(200, ordered.slice(offset, offset + limit), rows.length);
      };
      if (path !== "/health" && path !== "/ready") caching = "revalidate";
      if (path === "/lockboxes" && !scoped) {
        caching = "short";
        return list(info.members?.list() ?? [{ lockbox: primary.lockbox }]);
      }
      if (path === "/book" && !scoped) {
        caching = "short";
        return list(currentBook());
      }
      const lender = /^\/lender\/([A-Z0-9]{56})$/.exec(path);
      if (lender && !scoped) {
        const who = lender[1]!;
        if (!StrKey.isValidEd25519PublicKey(who) && !StrKey.isValidContract(who)) throw new BadRequest("not a Stellar address");
        // One request for the lender's desk, instead of one per lockbox: only lockboxes that name this address,
        // a page at a time (default 200 lockboxes), each with its events.
        caching = "short";
        const { limit, offset, newestFirst } = page(url, LENDER_LIMIT);
        const named = allBoxes().filter((b) => financiersOf(b.store).has(who));
        const ordered = newestFirst ? [...named].reverse() : named;
        const rows = ordered.slice(offset, offset + limit)
          .map((b) => ({ lockbox: b.lockbox, business: b.business, deployLedger: b.deployLedger, events: b.store.events() }));
        return send(200, rows, named.length);
      }
      if (path.startsWith("/lender")) throw new BadRequest("not a Stellar address");
      if (path === "/health") return send(200, health());
      if (path === "/ready") return ready() ? send(200, { ready: true }) : send(503, { ready: false });
      if (path === "/invoices") return list(reconciled().invoices);
      const m = /^\/invoices\/(\d{1,20})$/.exec(path);
      if (m) {
        const id = BigInt(m[1]!);
        if (id > U64_MAX) throw new BadRequest("invoice id out of range");
        const inv = reconciled().invoices.find((i) => i.id === id);
        if (!inv) return send(404, { error: `invoice ${id} not indexed` });
        return send(200, { ...inv, events: store.events(id) });
      }
      if (path.startsWith("/invoices/")) throw new BadRequest("invoice id must be a number");
      if (path === "/flags") {
        // Newest `limit` of each list (default 500), with full counts (audit S3).
        // Newest first unless ?order=asc.
        const { unknownId, beforeCreation, unattributed, totalIn } = reconciled();
        const q = page(url, FLAGS_LIMIT);
        const newestFirst = url.searchParams.get("order") !== "asc";
        const cut = <T>(rows: T[]) => (newestFirst ? [...rows].reverse() : rows).slice(q.offset, q.offset + q.limit);
        return send(200, {
          unknownId: cut(unknownId), beforeCreation: cut(beforeCreation), unattributed: cut(unattributed), totalIn,
          counts: { unknownId: unknownId.length, beforeCreation: beforeCreation.length, unattributed: unattributed.length },
        });
      }
      if (path === "/payments") {
        const from = url.searchParams.get("from");
        if (!from) throw new BadRequest("from= is required");
        if (!isAddress(from)) throw new BadRequest("from= must be a Stellar address");
        const base = baseAccount(from);
        return send(200, store.transfers("in", { from: base, ...page(url) }), store.countTransfers("in", base));
      }
      if (path === "/outflows") return send(200, store.transfers("out", page(url)), store.countTransfers("out"));
      if (path === "/events") return send(200, store.events(undefined, page(url)), store.countEvents());
      if (path === "/keeper") return list(store.keeperRuns());
      return send(404, { error: "not found" });
    } catch (e) {
      if (e instanceof BadRequest) return send(400, { error: e.message });
      // Never echo internal errors (paths, SQL) to clients.
      (info.log ?? console.error)("api error:", req.url, e);
      return send(500, { error: "internal error" });
    }
  });
  server.on("error", (e) => {
    (info.log ?? console.error)("api server error:", e);
    // Couldn't listen (port taken, no permission): a process without its API must not look healthy (audit L5).
    if (!server.listening) process.exit(1);
  });
  server.listen(port);
  return server;
}
