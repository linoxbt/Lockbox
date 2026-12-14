// Read-only JSON API for the web app. No endpoint changes state or moves
// funds; the indexer has no key that could.
//
//   GET /health                 cursor, ledgers, history gap
//   GET /invoices               every invoice with payment status
//   GET /invoices/:id           one invoice, its payments and lockbox events
//   GET /flags                  unknown-id and unattributed inflows
//   GET /payments?from=G...     inflows from one address (debtor history)
//   GET /outflows               sweeps and withdrawals (USDC leaving the lockbox)
//   GET /events                 all lockbox events
//   GET /keeper                 sweep() calls the keeper submitted

import { createServer, type Server } from "node:http";
import type { Store } from "./db.ts";
import { reconcile } from "./status.ts";

const json = (v: unknown) => JSON.stringify(v, (_, x) => (typeof x === "bigint" ? x.toString() : x), 2);

export function startApi(store: Store, port: number, info: () => Record<string, unknown>): Server {
  const server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://localhost");
    const send = (status: number, body: unknown) => {
      res.writeHead(status, {
        "content-type": "application/json",
        "access-control-allow-origin": "*",
        "cache-control": "no-store",
      });
      res.end(json(body));
    };
    if (req.method !== "GET") return send(405, { error: "read-only API" });

    try {
      const path = url.pathname.replace(/\/+$/, "") || "/";
      const r = () => reconcile(store.invoices(), store.transfers("in"));
      if (path === "/health") return send(200, info());
      if (path === "/invoices") return send(200, r().invoices);
      const m = /^\/invoices\/(\d+)$/.exec(path);
      if (m) {
        const id = BigInt(m[1]!);
        const inv = r().invoices.find((i) => i.id === id);
        if (!inv) return send(404, { error: `invoice ${id} not indexed` });
        return send(200, { ...inv, events: store.events(id) });
      }
      if (path === "/flags") {
        const { unknownId, unattributed, totalIn } = r();
        return send(200, { unknownId, unattributed, totalIn });
      }
      if (path === "/payments") {
        const from = url.searchParams.get("from");
        if (!from) return send(400, { error: "from= is required" });
        return send(200, store.transfers("in", { from }));
      }
      if (path === "/outflows") return send(200, store.transfers("out"));
      if (path === "/events") return send(200, store.events());
      if (path === "/keeper") return send(200, store.keeperRuns());
      return send(404, { error: "not found" });
    } catch (e) {
      return send(500, { error: String(e) });
    }
  });
  server.listen(port);
  return server;
}
