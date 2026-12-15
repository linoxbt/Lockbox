// The pre-advance rule (D-034) and the indexer coverage gate, without I/O.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assessHistory, indexerCoverageProblem, type OtherInvoice, type PaymentFact } from "./checklist.ts";

const U = 10_000_000n; // 1 USDC
const DEBTOR = "GDEBTOR";
const base = { invoiceId: 3n, amount: 10n * U, debtor: DEBTOR, principal: 8n * U, fee: U / 5n };
const others = new Map<bigint, OtherInvoice>([
  [1n, { debtor: DEBTOR, status: "Open", amount: 5n * U }],
  [2n, { debtor: "GSOMEONE", status: "Open", amount: 5n * U }],
  [4n, { debtor: DEBTOR, status: "Cancelled", amount: 5n * U }],
]);
const run = (payments: PaymentFact[], over: Partial<typeof base> = {}) =>
  assessHistory({ ...base, ...over, payments, invoice: (id) => others.get(id) });

test("a clean invoice passes", () => {
  const a = run([]);
  assert.equal(a.ok, true);
  assert.equal(a.stillExpected, 10n * U);
});

test("a dust payment no longer blocks financing (audit S5)", () => {
  const a = run([{ from: "GANYONE", amount: 1n, toMuxedId: 3n }]);
  assert.equal(a.ok, true);
  assert.equal(a.paidToInvoice, 1n);
});

test("a partly paid invoice can only be financed for what is left", () => {
  // The e2e case: 6 USDC invoice, 2 paid, 4 + 0.2 asked -> 4 < 4.2 fails.
  const partial = run([{ from: DEBTOR, amount: 2n * U, toMuxedId: 3n }], { amount: 6n * U, principal: 4n * U });
  assert.equal(partial.ok, false);
  assert.match(partial.detail, /2 USDC already paid/);
  // Asking for 3.8 + 0.2 = 4 fits exactly.
  const fits = run([{ from: DEBTOR, amount: 2n * U, toMuxedId: 3n }], { amount: 6n * U, principal: 38n * U / 10n });
  assert.equal(fits.ok, true);
});

test("debtor payments that could be for this invoice count against it (S6)", () => {
  const cases: Array<[bigint | null, RegExp]> = [
    [null, /no invoice id/],
    [9n, /never issued/],
    [4n, /cancelled invoice/],
    [2n, /another debtor's invoice/],
  ];
  for (const [toMuxedId, why] of cases) {
    const a = run([{ from: DEBTOR, amount: 2n * U, toMuxedId }]);
    assert.equal(a.unexplained, 2n * U, String(toMuxedId));
    assert.equal(a.ok, false, String(toMuxedId)); // 10 - 2 = 8 < 8.2
    assert.match(a.detail, why);
  }
});

test("payments to the debtor's own other invoices are explained, up to their amount", () => {
  const paid = run([{ from: DEBTOR, amount: 5n * U, toMuxedId: 1n }]);
  assert.equal(paid.ok, true);
  assert.equal(paid.unexplained, 0n);
  assert.equal(paid.explainedPayments, 1);
  // 3 USDC more than invoice 1's amount: the excess is unexplained.
  const over = run([
    { from: DEBTOR, amount: 5n * U, toMuxedId: 1n },
    { from: DEBTOR, amount: 3n * U, toMuxedId: 1n },
  ]);
  assert.equal(over.unexplained, 3n * U);
  assert.equal(over.ok, false);
  assert.match(over.detail, /overpaying another invoice/);
});

test("other people's payments to other invoices are ignored", () => {
  assert.equal(run([{ from: "GANYONE", amount: 50n * U, toMuxedId: null }]).ok, true);
});

const healthy = { lockbox: "CLOCK", ready: true, startLedger: 100, cursorLedger: 500, historyGap: null };

test("the indexer must be the right one, ready, gap-free, current and cover the invoice (S2)", () => {
  assert.equal(indexerCoverageProblem(healthy, "CLOCK", 150, 510, 24), null);
  assert.match(indexerCoverageProblem({ ...healthy, lockbox: "COTHER" }, "CLOCK", 150, 510, 24)!, /follows COTHER/);
  assert.match(indexerCoverageProblem({ ...healthy, ready: false }, "CLOCK", 150, 510, 24)!, /catching up/);
  assert.match(indexerCoverageProblem({ ...healthy, historyGap: "cursor expired" }, "CLOCK", 150, 510, 24)!, /gap/);
  assert.match(indexerCoverageProblem(healthy, "CLOCK", 150, 600, 24)!, /100 ledgers behind/);
  assert.match(indexerCoverageProblem(healthy, "CLOCK", null, 510, 24)!, /not in the indexed history/);
  assert.match(indexerCoverageProblem(healthy, "CLOCK", 50, 510, 24)!, /before the indexed history/);
  assert.match(indexerCoverageProblem({}, "CLOCK", 150, 510, 24)!, /follows nothing/);
});
