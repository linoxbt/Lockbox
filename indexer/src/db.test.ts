import { test } from "node:test";
import assert from "node:assert/strict";
import { Store } from "./db.ts";
import { STATUS_AFTER } from "./status.ts";

const L = "CLOCKBOX";
let n = 0;
const ev = (name: string, invoiceId: bigint | null, data: Record<string, unknown> = {}) => ({
  eventId: `ev${n++}`, ledger: n, closedAt: "2026-12-14T00:00:00Z", txHash: `tx${n}`, name, invoiceId, data,
});

test("lockbox events project into invoices; re-adding an event is a no-op", () => {
  const s = new Store(":memory:", L);
  const created = ev("invoice_created", 1n, { amount: 100_000_000n, due: 1_900_000_000n, debtor: "GDEBTOR" });
  assert.equal(s.addEvent(created, STATUS_AFTER), true);
  assert.equal(s.addEvent(created, STATUS_AFTER), false);
  s.addEvent(ev("acknowledged", 1n, { debtor: "GDEBTOR" }), STATUS_AFTER);
  s.addEvent(ev("advanced", 1n, { principal: 80_000_000n, fee: 2_000_000n }), STATUS_AFTER);
  assert.deepEqual(s.invoices(), [
    { id: 1n, amount: 100_000_000n, due: 1_900_000_000, debtor: "GDEBTOR", acknowledged: true, status: "Financed", createdLedger: 1, createdEventId: "ev0" },
  ]);
  s.addEvent(ev("settled", 1n), STATUS_AFTER);
  assert.equal(s.invoices()[0]!.status, "Settled");
  assert.equal(s.events(1n).length, 4);
  assert.equal(s.events(1n)[2]!.data.principal, "80000000", "bigints stored as strings");
});

test("transfers keep i128 amounts exactly and filter by direction and sender", () => {
  const s = new Store(":memory:", L);
  const big = 2n ** 100n;
  const base = { ledger: 1, closedAt: "", txHash: "t", to: L, memo: null };
  assert.equal(s.addTransfer({ ...base, eventId: "a", direction: "in", from: "GA", amount: big, muxedId: 7n }), true);
  assert.equal(s.addTransfer({ ...base, eventId: "a", direction: "in", from: "GA", amount: big, muxedId: 7n }), false);
  s.addTransfer({ ...base, eventId: "b", direction: "in", from: "GB", amount: 1n, muxedId: null });
  s.addTransfer({ ...base, eventId: "c", direction: "out", from: L, to: "GF", amount: 5n, muxedId: null });
  assert.equal(s.transfers("in").length, 2);
  assert.equal(s.transfers("in", { from: "GA" })[0]!.amount, big);
  assert.equal(s.transfers("in", { from: "GA" })[0]!.muxedId, 7n);
  assert.equal(s.transfers("out").length, 1);
});

test("a failed batch rolls back its events and its cursor together", () => {
  const s = new Store(":memory:", L);
  s.setMeta("cursor", "old");
  assert.throws(() =>
    s.tx(() => {
      s.addEvent(ev("invoice_cancelled", 3n), STATUS_AFTER);
      s.setMeta("cursor", "new");
      throw new Error("boom");
    }),
  );
  assert.equal(s.getMeta("cursor"), "old");
  assert.equal(s.events().length, 0);
});
