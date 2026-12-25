import { test } from "node:test";
import assert from "node:assert/strict";
import type { AddressInfo } from "node:net";
import { Keypair } from "@stellar/stellar-sdk";
import { Store } from "./db.ts";
import { startApi } from "./api.ts";
import { STATUS_AFTER } from "./status.ts";

const DEBTOR = Keypair.random().publicKey();

async function withApi(fn: (get: (p: string) => Promise<{ status: number; body: any; total: string | null }>, store: Store) => Promise<void>, ready = true) {
  const store = new Store(":memory:", "CLOCKBOX");
  const logs: unknown[] = [];
  const server = startApi(store, 0, { health: () => ({ ok: 1 }), ready: () => ready, log: (...a) => logs.push(a) });
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  try {
    await fn(async (p) => {
      const res = await fetch(`http://127.0.0.1:${port}${p}`);
      return { status: res.status, body: await res.json(), total: res.headers.get("x-total-count") };
    }, store);
  } finally {
    server.close();
  }
}

const seed = (s: Store) => {
  s.addEvent({ eventId: "e1", ledger: 5, closedAt: "t", txHash: "t1", name: "invoice_created", invoiceId: 1n,
    data: { amount: 100n, due: 9, debtor: DEBTOR } }, STATUS_AFTER);
  for (let k = 0; k < 3; k++) {
    s.addTransfer({ eventId: `p${k}`, ledger: 6 + k, closedAt: "t", txHash: `x${k}`, direction: "in", from: DEBTOR, to: "CLOCKBOX",
      amount: 10n, muxedId: 1n, memo: null });
  }
};

test("lists page with limit/offset and report the total", async () => {
  await withApi(async (get, s) => {
    seed(s);
    const r = await get(`/payments?from=${DEBTOR}&limit=2&offset=1`);
    assert.equal(r.status, 200);
    assert.equal(r.total, "3");
    assert.deepEqual(r.body.map((p: { eventId: string }) => p.eventId), ["p1", "p2"]);
  });
});

test("invoice views come from the cache and update when the store changes", async () => {
  await withApi(async (get, s) => {
    seed(s);
    assert.equal((await get("/invoices/1")).body.paid, "30");
    s.addTransfer({ eventId: "p9", ledger: 20, closedAt: "t", txHash: "x9", direction: "in", from: DEBTOR, to: "CLOCKBOX",
      amount: 70n, muxedId: 1n, memo: null });
    const r = await get("/invoices/1");
    assert.deepEqual([r.body.paid, r.body.paymentStatus], ["100", "Paid"]);
    assert.equal((await get("/invoices/2")).status, 404);
  });
});

test("bad input is a 400, not a 500, and nothing internal leaks", async () => {
  await withApi(async (get) => {
    assert.equal((await get("/payments")).status, 400);
    assert.equal((await get("/payments?from=not-an-address")).status, 400);
    assert.equal((await get("/events?limit=-1")).status, 400);
    assert.equal((await get("/invoices/abc")).status, 400);
    assert.equal((await get("/invoices/99999999999999999999")).status, 400);
  });
});

test("/ready is 503 until the indexer has caught up", async () => {
  await withApi(async (get) => assert.equal((await get("/ready")).status, 503), false);
  await withApi(async (get) => assert.equal((await get("/ready")).status, 200), true);
});

test("pending keeper runs are settled by their swept event or expire; GET /keeper doesn't write", async () => {
  await withApi(async (get, s) => {
    s.addKeeperRun("txk", 0, 5n, "pending");
    s.addKeeperRun("txlost", 0, 5n, "pending");
    assert.equal((await get("/keeper")).body[0].status, "pending");
    s.addEvent({ eventId: "sw", ledger: 30, closedAt: "t", txHash: "txk", name: "swept", invoiceId: 1n,
      data: { paid: 4n, repaid: 4n, owed: 0n } }, STATUS_AFTER);
    assert.equal((await get("/keeper")).body[0].status, "pending", "a read changes nothing");
    s.settleKeeperRuns();
    const [run, lost] = (await get("/keeper")).body;
    assert.deepEqual([run.status, run.ledger, String(run.paid)], ["confirmed", 30, "4"]);
    assert.equal(lost.status, "pending", "recent: may still land");
    s.settleKeeperRuns(Date.now() + 11 * 60_000);
    assert.equal((await get("/keeper")).body[1].status, "expired");
  });
});

test("newest-first paging in SQL, HEAD, gzip and the rate limit", async () => {
  await withApi(async (get, s) => {
    seed(s);
    const r = await get(`/payments?from=${DEBTOR}&order=desc&limit=1`);
    assert.deepEqual([r.total, r.body.map((p: { eventId: string }) => p.eventId)], ["3", ["p2"]]);
    assert.equal((await get("/events?order=sideways")).status, 400);
  });
  const store = new Store(":memory:", "CLOCKBOX");
  seed(store);
  for (let k = 0; k < 40; k++) {
    store.addTransfer({ eventId: `q${k}`, ledger: 50 + k, closedAt: "t", txHash: `y${k}`, direction: "in", from: DEBTOR, to: "CLOCKBOX",
      amount: 1n, muxedId: 1n, memo: null });
  }
  const server = startApi(store, 0, { health: () => ({ ok: 1 }), ready: () => true });
  await new Promise((r) => server.once("listening", r));
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  try {
    const head = await fetch(`${base}/health`, { method: "HEAD" });
    assert.equal(head.status, 200);
    assert.equal(await head.text(), "");
    // fetch asks for gzip and decodes it.
    const big = await fetch(`${base}/payments?from=${DEBTOR}`);
    assert.equal(big.headers.get("content-encoding"), "gzip");
    assert.equal(((await big.json()) as unknown[]).length, 43);
    let last = 0;
    for (let k = 0; k < 310; k++) last = (await fetch(`${base}/ready`)).status;
    assert.equal(last, 429);
  } finally {
    server.close();
  }
});

test("the rate limit keys on the configured proxy header only (final review M3)", async () => {
  const start = async (clientIpHeader?: string) => {
    const server = startApi(new Store(":memory:", "CLOCKBOX"), 0, { health: () => ({ ok: 1 }), ready: () => true, clientIpHeader });
    await new Promise((r) => server.once("listening", r));
    return { server, base: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
  };
  // No proxy configured: a fresh X-Forwarded-For per request doesn't dodge the limit.
  const direct = await start();
  try {
    let last = 0;
    for (let k = 0; k < 310; k++) last = (await fetch(`${direct.base}/ready`, { headers: { "x-forwarded-for": `10.0.${k >> 8}.${k & 255}` } })).status;
    assert.equal(last, 429);
  } finally {
    direct.server.close();
  }
  // Behind Railway: X-Real-IP identifies the client; X-Forwarded-For can't spend a victim's quota.
  const proxied = await start("x-real-ip");
  try {
    for (let k = 0; k < 305; k++) await fetch(`${proxied.base}/ready`, { headers: { "x-real-ip": "198.51.100.9", "x-forwarded-for": "203.0.113.7" } });
    const victim = await fetch(`${proxied.base}/ready`, { headers: { "x-real-ip": "203.0.113.7" } });
    assert.equal(victim.status, 200);
    const flooder = await fetch(`${proxied.base}/ready`, { headers: { "x-real-ip": "198.51.100.9" } });
    assert.equal(flooder.status, 429);
  } finally {
    proxied.server.close();
  }
});

test("/flags lists the newest of each kind with full counts; /payments accepts an M address (audit S3, L7)", async () => {
  await withApi(async (get, s) => {
    for (let k = 0; k < 3; k++) {
      s.addTransfer({ eventId: `f${k}`, ledger: 20 + k, closedAt: "t", txHash: `fx${k}`, direction: "in", from: DEBTOR, to: "CLOCKBOX",
        amount: 1n, muxedId: 900n + BigInt(k), memo: null });
    }
    const f = await get("/flags?limit=2");
    assert.equal(f.body.unknownId.length, 2);
    assert.equal(f.body.counts.unknownId, 3);
    assert.equal(f.body.unknownId[0].muxedId, "902", "newest first");
    const { MuxedAccount, Account } = await import("@stellar/stellar-sdk");
    const m = new MuxedAccount(new Account(DEBTOR, "0"), "5").accountId();
    const p = await get(`/payments?from=${m}`);
    assert.equal(p.status, 200);
    assert.equal(p.body.length, 3, "the M form finds the base account's payments");
  });
});

test("rate-limit keys group IPv6 by /64", async () => {
  const { clientKey } = await import("./api.ts");
  assert.equal(clientKey("2001:db8:1:2:aaaa::1"), clientKey("2001:db8:1:2:bbbb::9"));
  assert.notEqual(clientKey("2001:db8:1:2::1"), clientKey("2001:db8:1:3::1"));
  assert.equal(clientKey("::ffff:10.0.0.1"), "10.0.0.1");
});

test("/l/<lockbox>/ routes answer for a followed lockbox; an unknown one is a 404 that asks the fleet", async () => {
  const primary = new Store(":memory:", "C".padEnd(56, "A"));
  const other = new Store(":memory:", "C".padEnd(56, "B"));
  const asked: string[] = [];
  other.addEvent({ eventId: "o1", ledger: 7, closedAt: "t", txHash: "t7", name: "invoice_created", invoiceId: 1n,
    data: { amount: 55n, due: 9, debtor: DEBTOR } }, STATUS_AFTER);
  const server = startApi(primary, 0, {
    health: () => ({ lockbox: primary.lockbox }), ready: () => true,
    members: {
      get: (id) => (id === other.lockbox ? { store: other, health: () => ({ lockbox: other.lockbox }), ready: () => false } : undefined),
      list: () => [{ lockbox: primary.lockbox }, { lockbox: other.lockbox }],
      request: (id) => asked.push(id),
    },
  });
  await new Promise((r) => server.once("listening", r));
  const port = (server.address() as AddressInfo).port;
  const get = async (p: string) => { const r = await fetch(`http://127.0.0.1:${port}${p}`); return { status: r.status, body: await r.json() }; };
  try {
    assert.equal((await get("/invoices")).body.length, 0);
    assert.equal((await get(`/l/${other.lockbox}/invoices`)).body[0].amount, "55");
    assert.equal((await get(`/l/${other.lockbox}`)).body.lockbox, other.lockbox);
    assert.equal((await get(`/l/${other.lockbox}/ready`)).status, 503);
    assert.equal((await get(`/l/${primary.lockbox}/health`)).body.lockbox, primary.lockbox);
    assert.equal((await get("/lockboxes")).body.length, 2);
    const unknown = "C".padEnd(56, "Z");
    assert.equal((await get(`/l/${unknown}/invoices`)).status, 404);
    assert.deepEqual(asked, [unknown]);
    assert.equal((await get("/l/nope/invoices")).status, 400);
  } finally {
    server.close();
  }
});
