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
//
// List endpoints take ?limit= (default and maximum 5000), ?offset= and
// ?order=desc (newest first), and send the total in an X-Total-Count header.
// Event and transfer lists are paged in SQL; derived views are cached until
// the store changes. Responses are gzipped when the client accepts it, and
// each client address gets RATE requests per WINDOW_MS (429 beyond).

import { createServer, type IncomingMessage, type Server } from "node:http";
import { gzipSync } from "node:zlib";
import { StrKey } from "@stellar/stellar-sdk";
import type { Store } from "./db.ts";
import { reconcile, repayTxs, type Reconciliation } from "./status.ts";

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x));
const MAX_LIMIT = 5000;
const RATE = 300;
const WINDOW_MS = 60_000;
/** Distinct clients tracked per window; beyond this, new ones share one bucket. */
const MAX_CLIENTS = 20_000;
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
}

class BadRequest extends Error {}

function page(url: URL): { limit: number; offset: number; newestFirst: boolean } {
  const num = (k: string, dflt: number, max: number) => {
    const raw = url.searchParams.get(k);
    if (raw === null) return dflt;
    if (!/^\d{1,9}$/.test(raw)) throw new BadRequest(`${k} must be a non-negative integer`);
    return Math.min(Number(raw), max);
  };
  const order = url.searchParams.get("order");
  if (order !== null && order !== "asc" && order !== "desc") throw new BadRequest("order must be asc or desc");
  return { limit: num("limit", MAX_LIMIT, MAX_LIMIT), offset: num("offset", 0, Number.MAX_SAFE_INTEGER), newestFirst: order === "desc" };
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
    if (last) return last;
  }
  return req.socket.remoteAddress || "?";
}

const isAddress = (a: string) =>
  StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a) || StrKey.isValidMed25519PublicKey(a);

export function startApi(store: Store, port: number, info: ApiInfo): Server {
  let cache: { version: number; r: Reconciliation } | null = null;
  const reconciled = () => {
    if (!cache || cache.version !== store.version) {
      cache = { version: store.version, r: reconcile(store.invoices(), store.transfers("in"), repayTxs(store.events())) };
    }
    return cache.r;
  };

  // Fixed-window request counts per client; the map is cleared every window.
  let hits = new Map<string, number>();
  const sweep = setInterval(() => { hits = new Map(); }, WINDOW_MS);
  sweep.unref();

  const server = createServer((req, res) => {
    const head = req.method === "HEAD";
    const send = (status: number, body: unknown, total?: number) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
        "access-control-expose-headers": "X-Total-Count",
        "cache-control": "no-store",
        vary: "Accept-Encoding",
      };
      if (total !== undefined) headers["x-total-count"] = String(total);
      let out: Buffer = Buffer.from(json(body));
      if (out.length > 1024 && /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""))) {
        out = gzipSync(out);
        headers["content-encoding"] = "gzip";
      }
      headers["content-length"] = String(out.length);
      res.writeHead(status, headers);
      res.end(head ? undefined : out);
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET, HEAD" });
      return res.end();
    }
    if (req.method !== "GET" && !head) return send(405, { error: "read-only API" });
    let who = clientOf(req, info.clientIpHeader);
    if (!hits.has(who) && hits.size >= MAX_CLIENTS) who = "(overflow)";
    const n = (hits.get(who) ?? 0) + 1;
    hits.set(who, n);
    if (n > RATE) {
      res.setHeader("retry-after", String(Math.ceil(WINDOW_MS / 1000)));
      return send(429, { error: "too many requests" });
    }

    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname.replace(/\/+$/, "") || "/";
      /** A list already in memory (derived views). */
      const list = <T>(rows: T[]) => {
        const { limit, offset, newestFirst } = page(url);
        const ordered = newestFirst ? [...rows].reverse() : rows;
        return send(200, ordered.slice(offset, offset + limit), rows.length);
      };
      if (path === "/health") return send(200, info.health());
      if (path === "/ready") return info.ready() ? send(200, { ready: true }) : send(503, { ready: false });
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
        const { unknownId, beforeCreation, unattributed, totalIn } = reconciled();
        return send(200, { unknownId, beforeCreation, unattributed, totalIn });
      }
      if (path === "/payments") {
        const from = url.searchParams.get("from");
        if (!from) throw new BadRequest("from= is required");
        if (!isAddress(from)) throw new BadRequest("from= must be a Stellar address");
        return send(200, store.transfers("in", { from, ...page(url) }), store.countTransfers("in", from));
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
  server.on("close", () => clearInterval(sweep));
  server.on("error", (e) => (info.log ?? console.error)("api server error:", e));
  server.listen(port);
  return server;
}
