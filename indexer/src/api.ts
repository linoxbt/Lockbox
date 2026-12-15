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
// List endpoints take ?limit= (default and maximum 5000) and ?offset=, and
// send the total in an X-Total-Count header. Derived views are cached until
// the store changes.

import { createServer, type Server } from "node:http";
import { StrKey } from "@stellar/stellar-sdk";
import type { Store } from "./db.ts";
import { reconcile, repayTxs, type Reconciliation } from "./status.ts";

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);
const MAX_LIMIT = 5000;
const U64_MAX = (1n << 64n) - 1n;

export interface ApiInfo {
  health: () => Record<string, unknown>;
  ready: () => boolean;
  log?: (...a: unknown[]) => void;
}

class BadRequest extends Error {}

function page(url: URL): { limit: number; offset: number } {
  const num = (k: string, dflt: number, max: number) => {
    const raw = url.searchParams.get(k);
    if (raw === null) return dflt;
    if (!/^\d{1,9}$/.test(raw)) throw new BadRequest(`${k} must be a non-negative integer`);
    return Math.min(Number(raw), max);
  };
  return { limit: num("limit", MAX_LIMIT, MAX_LIMIT), offset: num("offset", 0, Number.MAX_SAFE_INTEGER) };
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

  const server = createServer((req, res) => {
    const send = (status: number, body: unknown, total?: number) => {
      const headers: Record<string, string> = {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
        "access-control-expose-headers": "X-Total-Count",
        "cache-control": "no-store",
      };
      if (total !== undefined) headers["x-total-count"] = String(total);
      res.writeHead(status, headers);
      res.end(json(body));
    };
    if (req.method === "OPTIONS") {
      res.writeHead(204, { "access-control-allow-origin": "*", "access-control-allow-methods": "GET" });
      return res.end();
    }
    if (req.method !== "GET") return send(405, { error: "read-only API" });

    try {
      const url = new URL(req.url ?? "/", "http://localhost");
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const list = <T>(rows: T[]) => {
        const { limit, offset } = page(url);
        return send(200, rows.slice(offset, offset + limit), rows.length);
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
        const { unknownId, unattributed, totalIn } = reconciled();
        return send(200, { unknownId, unattributed, totalIn });
      }
      if (path === "/payments") {
        const from = url.searchParams.get("from");
        if (!from) throw new BadRequest("from= is required");
        if (!isAddress(from)) throw new BadRequest("from= must be a Stellar address");
        return list(store.transfers("in", { from }));
      }
      if (path === "/outflows") return list(store.transfers("out"));
      if (path === "/events") return list(store.events());
      if (path === "/keeper") return list(store.keeperRuns());
      return send(404, { error: "not found" });
    } catch (e) {
      if (e instanceof BadRequest) return send(400, { error: e.message });
      // Never echo internal errors (paths, SQL) to clients.
      (info.log ?? console.error)("api error:", req.url, e);
      return send(500, { error: "internal error" });
    }
  });
  server.on("error", (e) => (info.log ?? console.error)("api server error:", e));
  server.listen(port);
  return server;
}
