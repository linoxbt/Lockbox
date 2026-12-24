import { test } from "node:test";
import assert from "node:assert/strict";
import { paymentStatus, reconcile, repayTxs, type Inflow, type InvoiceRow } from "./status.ts";

const inv = (id: bigint, amount: bigint): InvoiceRow => ({
  id, amount, due: 0, debtor: "GDEBTOR", acknowledged: true, status: "Open",
});
let n = 0;
const pay = (muxedId: bigint | null, amount: bigint, from = "GCLIENT"): Inflow => ({
  eventId: `e${n++}`, ledger: n, closedAt: "", txHash: `t${n}`, from, amount, muxedId, memo: null,
});

test("payment status thresholds", () => {
  assert.equal(paymentStatus(10n, 0n), "Unpaid");
  assert.equal(paymentStatus(10n, 3n), "Partial");
  assert.equal(paymentStatus(10n, 10n), "Paid");
  assert.equal(paymentStatus(10n, 11n), "Overpaid");
});

test("inflows are matched by muxed id; partial payments add up", () => {
  const r = reconcile([inv(1n, 10n), inv(2n, 5n)], [pay(1n, 3n), pay(1n, 7n), pay(2n, 1n)]);
  const [a, b] = r.invoices;
  assert.equal(a!.paid, 10n);
  assert.equal(a!.paymentStatus, "Paid");
  assert.equal(a!.payments.length, 2);
  assert.equal(b!.paid, 1n);
  assert.equal(b!.outstanding, 4n);
  assert.equal(b!.paymentStatus, "Partial");
  assert.equal(r.totalIn, 11n);
});

test("overpayment is flagged, outstanding never negative", () => {
  const r = reconcile([inv(1n, 10n)], [pay(1n, 12n)]);
  assert.equal(r.invoices[0]!.paymentStatus, "Overpaid");
  assert.equal(r.invoices[0]!.outstanding, 0n);
});

test("unknown ids and unattributed inflows are flagged, not matched", () => {
  const r = reconcile([inv(1n, 10n)], [pay(0n, 1n), pay(9n, 2n), pay(null, 4n)]);
  assert.equal(r.invoices[0]!.paymentStatus, "Unpaid");
  assert.deepEqual(r.unknownId.map((p) => p.muxedId), [0n, 9n]);
  assert.equal(r.unattributed.length, 1);
  assert.equal(r.totalIn, 7n);
});

test("repay()'s own inflow is a repayment, not an unattributed client payment", () => {
  const p = { ...pay(null, 4n), txHash: "REPAYTX" };
  const r = reconcile([inv(1n, 10n)], [p, pay(null, 1n)], repayTxs([{ name: "repaid", txHash: "REPAYTX" }]));
  assert.deepEqual(r.repayments.map((f) => f.amount), [4n]);
  assert.deepEqual(r.unattributed.map((f) => f.amount), [1n]);
});

test("payments from before an invoice existed are listed on that invoice, not counted as paid (audit S2)", () => {
  const early = pay(1n, 4n);
  const later = { ...pay(1n, 3n), ledger: early.ledger + 10 };
  const r = reconcile([{ ...inv(1n, 10n), createdLedger: early.ledger + 5 }], [early, later]);
  const i = r.invoices[0]!;
  assert.equal(i.beforeCreation.length, 1);
  assert.equal(i.beforeCreation[0]!.amount, 4n);
  assert.equal(r.beforeCreation.length, 1);
});
