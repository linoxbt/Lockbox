import { test } from "node:test";
import assert from "node:assert/strict";
import { TxFailedError, TxPendingError } from "@lockbox/core";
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

// ------------------------------------------------------------ fee budget, spendable XLM, pending sweeps (audit, Dec 25)

import { Store } from "./db.ts";
import { settlePending, spendableXlm, SpendBudget } from "./keeper.ts";

test("the fee budget stops sweeps past the daily total and the per-lockbox cap, and survives a restart", async () => {
  const st = new Store(":memory:", "CPRIMARY");
  let now = Date.parse("2026-12-25T10:00:00Z");
  const limits = { maxTxFee: 100n, daily: 900n, perLockboxDaily: 250n, maxRenewFee: 400n };
  const logs: string[] = [];
  const budget = new SpendBudget(st, limits, () => now, (m) => logs.push(String(m)));
  const fees: bigint[] = [];
  const mk = (lockbox: string) => {
    const { c } = chain(5_000_000n, 5_000_000n, async () => { fees.push(90n); return { hash: `h${fees.length}`, ledger: 1, paid: 5n, fee: 90n }; });
    return new Keeper(c, { budget, lockbox, minIntervalMs: 0 });
  };
  const a = mk("CA");
  // 250 per lockbox, 100 reserved per tx: two sweeps of 90 fit, a third (180 + 100 > 250) does not.
  assert.equal((await a.run()).kind, "swept");
  assert.equal((await a.run()).kind, "swept");
  const third = await a.run();
  assert.equal(third.kind, "skipped");
  assert.match((third as { reason: string }).reason, /lockbox's daily fee budget/);
  assert.ok(logs.some((l) => l.includes("until tomorrow")));
  // Others still sweep until the daily total is spent.
  for (const l of ["CB", "CC", "CD", "CE"]) { await mk(l).run(); await mk(l).run(); }
  const status = budget.status();
  assert.equal(status.exhausted, true);
  assert.match((await mk("CZ").run() as { reason: string }).reason, /keeper's daily fee budget/);
  // A restart reads today's spend back; a new UTC day starts over.
  const again = new SpendBudget(st, limits, () => now);
  assert.equal(again.status().spentXlm, status.spentXlm);
  now += 86_400_000;
  assert.equal(again.refuses("CA"), null);
  // A renewal has its own cap and is held to the daily total only: a lockbox past its sweep cap still renews.
  again.record("CA", 240n); // a sweep
  assert.match(again.refuses("CA") ?? "", /lockbox's daily fee budget/);
  assert.equal(again.refuses("CA", "renew"), null);
  again.record("CB", 300n);
  assert.match(again.refuses("CA", "renew") ?? "", /keeper's daily fee budget/, "540 spent + 400 renewal cap > 900");
  now += 86_400_000;
  // A pending sweep's fee is unknown: it counts at the per-transaction cap.
  const pending = new Keeper(chain(5_000_000n, 5_000_000n, async () => { throw new TxPendingError("hp", "slow"); }).c, { budget: again, lockbox: "CP" });
  assert.equal((await pending.run()).kind, "pending");
  assert.equal(again.status().spentXlm, "0.00001");
});

test("spendable XLM is the balance less reserves (base, subentries, sponsorship) and selling liabilities", () => {
  const entry = (sub: number, extra: Record<string, unknown> = {}) => ({ balance: 100_000_000n, numSubEntries: sub, ...extra });
  assert.equal(spendableXlm(entry(0)), 90_000_000n, "2 base reserves locked");
  assert.equal(spendableXlm(entry(3)), 75_000_000n);
  // SDK-style XDR accessors (methods) work too, with v1/v2 extensions.
  const xdrLike = {
    balance: () => 100_000_000n, numSubEntries: () => 1,
    ext: () => ({ value: () => ({ liabilities: () => ({ selling: () => 5_000_000n }), ext: () => ({ value: () => ({ numSponsoring: () => 2, numSponsored: () => 1 }) }) }) }),
  };
  assert.equal(spendableXlm(xdrLike), 100_000_000n - 4n * 5_000_000n - 5_000_000n);
  assert.equal(spendableXlm(entry(1000)), 0n);
});

test("a pending sweep that landed paying nothing is 'noop', not 'expired'; a failed one is 'failed'", async () => {
  const st = new Store(":memory:", "CLOCKBOX");
  st.addKeeperRun("landed", 0, 5n, "pending");
  st.addKeeperRun("failed", 0, 5n, "pending");
  st.addKeeperRun("unknown", 0, 5n, "pending");
  const later = Date.now() + 120_000;
  await settlePending(st, async (h) => (h === "landed" ? { status: "SUCCESS", ledger: 9, paid: 0n } : h === "failed" ? { status: "FAILED", ledger: 9 } : { status: "NOT_FOUND" }), later);
  const by = Object.fromEntries(st.keeperRuns().map((r) => [r.txHash, r.status]));
  assert.deepEqual(by, { landed: "noop", failed: "failed", unknown: "pending" });
  await settlePending(st, async () => ({ status: "NOT_FOUND" }), Date.now() + 11 * 60_000);
  assert.equal(st.keeperRuns().find((r) => r.txHash === "unknown")!.status, "expired");
});

test("renewals never use up a lockbox's sweep cap, and failed or pending transactions still count (review, Dec 25)", async () => {
  const st = new Store(":memory:", "CPRIMARY");
  let now = Date.parse("2026-12-25T10:00:00Z");
  const limits = { maxTxFee: 100n, daily: 10_000n, perLockboxDaily: 250n, maxRenewFee: 400n };
  const budget = new SpendBudget(st, limits, () => now);
  // Nine renewals of 45 on one lockbox: 405, past its 250 sweep cap, but renewals are kept apart.
  for (let i = 0; i < 9; i++) await budget.renew("CA", async () => ({ hash: `r${i}`, fee: 45n }));
  assert.equal(budget.refuses("CA"), null, "the lockbox still sweeps");
  assert.equal(budget.status().spentXlm, "0.0000405");
  assert.equal(budget.status().lockboxesAtCap, 0);
  // A restart reads them back the same way.
  const again = new SpendBudget(st, limits, () => now);
  assert.equal(again.refuses("CA"), null);
  // A renewal that fails on-chain or is left pending is counted at the renewal cap, and the error still surfaces.
  await assert.rejects(again.renew("CB", async () => { throw new TxFailedError("hf", "resource limit exceeded"); }), TxFailedError);
  await assert.rejects(again.renew("CB", async () => { throw new TxPendingError("hp", "slow"); }), TxPendingError);
  assert.equal(again.status().spentXlm, "0.0001205", "405 + 400 + 400");
  // One that fails before it is sent (simulation) paid nothing.
  await assert.rejects(again.renew("CB", async () => { throw new Error("simulation failed"); }));
  assert.equal(again.status().spentXlm, "0.0001205");
  // A sweep that fails on-chain counts at the sweep cap.
  const failing = new Keeper(chain(5_000_000n, 5_000_000n, async () => { throw new TxFailedError("hs", "failed"); }).c, { budget: again, lockbox: "CC", minIntervalMs: 0 });
  await assert.rejects(failing.run(), TxFailedError);
  assert.equal(again.status().spentXlm, "0.0001305");
  now += 86_400_000;
  assert.equal(again.status().spentXlm, "0");
});
