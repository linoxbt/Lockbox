import { test } from "node:test";
import assert from "node:assert/strict";
import { TxPendingError } from "@lockbox/core";
import { Keeper, type KeeperChain } from "./keeper.ts";

function chain(wouldPay: bigint, owed: bigint, sweep?: () => Promise<{ hash: string; ledger: number; paid: bigint }>) {
  const sent: string[] = [];
  const c: KeeperChain = {
    wouldPay: async () => wouldPay,
    owed: async () => owed,
    sweep: sweep ?? (async () => { sent.push("sweep"); return { hash: "h1", ledger: 9, paid: wouldPay }; }),
    xlmBalance: async () => 100n,
  };
  return { c, sent };
}

test("does nothing when sweep() would pay nothing", async () => {
  const { c, sent } = chain(0n, 10n);
  assert.equal((await new Keeper(c).run()).kind, "skipped");
  assert.deepEqual(sent, []);
});

test("skips dust below the minimum unless it settles the financing (S7)", async () => {
  const dust = chain(5n, 1_000_000_000n);
  const out = await new Keeper(dust.c, { minSweep: 1_000_000n }).run();
  assert.deepEqual([out.kind, out.kind === "skipped" && out.reason], ["skipped", "below the minimum sweep and doesn't settle"]);
  assert.deepEqual(dust.sent, []);
  const settles = chain(5n, 5n);
  assert.equal((await new Keeper(settles.c, { minSweep: 1_000_000n }).run()).kind, "swept");
});

test("submits at most once per interval", async () => {
  let t = 0;
  const { c, sent } = chain(2_000_000n, 10_000_000n);
  const k = new Keeper(c, { minIntervalMs: 30_000, now: () => t });
  assert.equal((await k.run()).kind, "swept");
  t = 10_000;
  const again = await k.run();
  assert.deepEqual([again.kind, again.kind === "skipped" && again.reason], ["skipped", "rate limited"]);
  t = 31_000;
  assert.equal((await k.run()).kind, "swept");
  assert.equal(sent.length, 2);
});

test("a sweep sent but not confirmed is reported as pending, with its hash", async () => {
  const { c } = chain(2_000_000n, 10_000_000n, async () => { throw new TxPendingError("abc", "timeout"); });
  assert.deepEqual(await new Keeper(c).run(), { kind: "pending", hash: "abc", paid: 2_000_000n });
});

test("a keeper pass that failed is never skipped as 'nothing changed' (audit B1)", async () => {
  const { ActivityGate } = await import("./keeper.ts");
  const g = new ActivityGate(60_000);
  assert.equal(g.start(7, 0), true, "first pass runs");
  g.done(7);
  assert.equal(g.start(7, 1_000), false, "nothing changed: skipped");
  assert.equal(g.start(8, 2_000), true, "history changed: runs");
  // That pass throws, so done() is never called: the next pass must run again, even with no new activity.
  assert.equal(g.start(8, 3_000), true, "after a failure the next pass runs");
  g.done(8);
  assert.equal(g.start(8, 4_000), false);
  assert.equal(g.start(8, 64_000), true, "the backstop runs it after a minute");
});
