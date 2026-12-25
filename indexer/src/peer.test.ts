import { test } from "node:test";
import assert from "node:assert/strict";
import { PeerWatch } from "./peer.ts";

const reply = (status: number, body: unknown) => async () => ({ ok: status >= 200 && status < 300, status, json: async () => body });

test("a standby's keeper takes over only after the peer is unhealthy for the whole window, and hands back", async () => {
  let now = 0;
  let answer = reply(200, { ready: true, keeper: "on", keeperFailingSince: null });
  const w = new PeerWatch("https://primary.example/", { fetch: () => answer(), now: () => now, takeoverMs: 180_000 });
  assert.equal(w.keeperActive(), false, "before any check");
  assert.equal(await w.check(), true);
  assert.equal(w.keeperActive(), false);

  // Down: not yet, then after 3 minutes yes.
  answer = async () => { throw new Error("connect ECONNREFUSED"); };
  now = 10_000; await w.check();
  assert.equal(w.keeperActive(), false);
  now = 150_000; await w.check();
  assert.equal(w.keeperActive(), false);
  now = 190_000; await w.check();
  assert.equal(w.keeperActive(), true);
  assert.match(w.status().lastError ?? "", /ECONNREFUSED/);
  assert.equal(w.status().unhealthySince, new Date(10_000).toISOString());

  // Back: hands back at once.
  answer = reply(200, { ready: true, keeper: "on" });
  now = 200_000; await w.check();
  assert.equal(w.keeperActive(), false);
  assert.equal(w.status().healthy, true);
});

test("a peer that answers but can't keep counts as unhealthy", async () => {
  for (const body of [{ ready: false, keeper: "on" }, { ready: true, keeper: "off" }, { ready: true, keeper: "on", keeperFailingSince: "2026-12-25T10:00:00Z" }]) {
    const w = new PeerWatch("https://p.example", { fetch: reply(200, body), now: () => 0, takeoverMs: 0 });
    assert.equal(await w.check(), false, JSON.stringify(body));
    assert.equal(w.keeperActive(), true);
  }
  const w = new PeerWatch("https://p.example", { fetch: reply(503, {}), now: () => 0 });
  assert.equal(await w.check(), false);
  assert.match(w.status().lastError ?? "", /HTTP 503/);
});

test("time passing between checks never turns the standby's keeper on by itself", async () => {
  let now = 0;
  const w = new PeerWatch("https://p.example", { fetch: async () => { throw new Error("fetch failed"); }, now: () => now, takeoverMs: 30_000 });
  await w.check(); // down at 0
  now = 60_000; // the window has passed on the clock, but no check has seen the peer still down
  assert.equal(w.keeperActive(), false);
  assert.equal(w.status().keeperActive, false);
  await w.check(); // a check confirms it is still down
  assert.equal(w.keeperActive(), true);
});

test("a peer that is the wrong network, lockbox or another standby counts as down", async () => {
  const expect = { network: "testnet", lockbox: "CLB" };
  const ok = { ready: true, keeper: "on", network: "testnet", lockbox: "CLB", role: "primary" };
  for (const [body, why] of [
    [{ ...ok, network: "mainnet" }, /serves mainnet/],
    [{ ...ok, lockbox: "COTHER" }, /lockbox COTHER/],
    [{ ...ok, role: "standby" }, /is a standby/],
  ] as const) {
    const w = new PeerWatch("https://p.example", { fetch: reply(200, body), now: () => 0, takeoverMs: 0, expect });
    assert.equal(await w.check(), false);
    assert.match(w.status().lastError ?? "", why);
  }
  const w = new PeerWatch("https://p.example", { fetch: reply(200, ok), now: () => 0, expect });
  assert.equal(await w.check(), true);
});
