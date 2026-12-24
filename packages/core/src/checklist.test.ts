// The pre-advance rule (D-034) and the indexer coverage gate, without I/O.
import { test } from "node:test";
import assert from "node:assert/strict";
import { assessHistory, happenedBefore, indexerCoverageProblem, type EventPoint, type OtherInvoice, type PaymentFact } from "./checklist.ts";

const U = 10_000_000n; // 1 USDC
const DEBTOR = "GDEBTOR";
const base = { invoiceId: 3n, amount: 10n * U, debtor: DEBTOR, principal: 8n * U, fee: U / 5n };
const inv = (o: Partial<OtherInvoice>): OtherInvoice =>
  ({ debtor: DEBTOR, status: "Open", amount: 5n * U, acknowledged: true, createdLedger: 50, ...o });
const others = new Map<bigint, OtherInvoice>([
  [1n, inv({})],
  [2n, inv({ debtor: "GSOMEONE" })],
  [4n, inv({ status: "Cancelled" })],
  [5n, inv({ acknowledged: false })],
  [6n, inv({ createdLedger: 200 })],
]);
/** Payments land at ledger 100 unless given. */
type P = Omit<PaymentFact, "ledger"> & { ledger?: number };
/** This invoice was acknowledged at ledger 90, before the payments, unless given. */
const run = (payments: P[], over: Partial<typeof base> & { acknowledgedAt?: EventPoint | null } = {}) =>
  assessHistory({
    ...base, acknowledgedAt: { ledger: 90 }, ...over,
    payments: payments.map((p) => ({ ledger: 100, ...p })), invoice: (id) => others.get(id),
  });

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
    // Final review H1: the business can create invoices naming anyone, so an
    // unacknowledged one, or one created after the payment, explains nothing.
    [5n, /never acknowledged/],
    [6n, /created after the payment/],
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
  assert.match(over.detail, /already paid in full/);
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
  // A gap spoils every invoice, also one created after history resumed: its address may have been paid in the gap,
  // before the invoice existed (final review of the S2 fix).
  const gap = { ...healthy, historyGap: "cursor expired", historyGapUntil: 300 };
  assert.match(indexerCoverageProblem(gap, "CLOCK", 299, 510, 24)!, /gap/);
  assert.match(indexerCoverageProblem(gap, "CLOCK", 300, 510, 24)!, /before it existed/);
  assert.match(indexerCoverageProblem(healthy, "CLOCK", 150, 600, 24)!, /100 ledgers behind/);
  assert.match(indexerCoverageProblem(healthy, "CLOCK", null, 510, 24)!, /not in the indexed history/);
  assert.match(indexerCoverageProblem(healthy, "CLOCK", 50, 510, 24)!, /before the indexed history/);
  assert.match(indexerCoverageProblem({}, "CLOCK", 150, 510, 24)!, /follows nothing/);
});

test("an acknowledged invoice created before the payment explains it; the same invoice created later doesn't", () => {
  assert.equal(run([{ from: DEBTOR, amount: 5n * U, toMuxedId: 6n, ledger: 250 }]).unexplained, 0n);
  assert.equal(run([{ from: DEBTOR, amount: 5n * U, toMuxedId: 6n, ledger: 150 }]).unexplained, 5n * U);
});

test("a repeat customer who paid an unacknowledged invoice before acknowledging this one is not blocked (audit 2 H1)", () => {
  // Invoice 5 was never acknowledged; the debtor paid it at ledger 100 and acknowledged invoice 3 at 150.
  const before = run([{ from: DEBTOR, amount: 5n * U, toMuxedId: 5n }], { acknowledgedAt: { ledger: 150 } });
  assert.equal(before.ok, true);
  assert.equal(before.unexplained, 0n);
  // Paid after acknowledging this one: could be this invoice paid via the wrong link.
  const after = run([{ from: DEBTOR, amount: 5n * U, toMuxedId: 5n }], { acknowledgedAt: { ledger: 90 } });
  assert.equal(after.ok, false);
  assert.match(after.detail, /ask them to acknowledge it/);
  // Unknown acknowledgement time: strict.
  assert.equal(run([{ from: DEBTOR, amount: 5n * U, toMuxedId: 5n }], { acknowledgedAt: null }).ok, false);
  // Still capped at that invoice's amount.
  const over = run([{ from: DEBTOR, amount: 7n * U, toMuxedId: 5n }], { acknowledgedAt: { ledger: 150 } });
  assert.equal(over.unexplained, 2n * U);
});

test("inside one ledger, event ids order payment and creation; without them it is strict", () => {
  const sameLedger = new Map<bigint, OtherInvoice>([[7n, inv({ createdLedger: 100, createdEventId: "0000000000000000100-0000000001" })]]);
  const go = (eventId?: string) => assessHistory({
    ...base, acknowledgedAt: { ledger: 90 }, invoice: (id) => sameLedger.get(id),
    payments: [{ from: DEBTOR, amount: 5n * U, toMuxedId: 7n, ledger: 100, eventId }],
  });
  assert.equal(go("0000000000000000100-0000000005").unexplained, 0n); // created, then paid
  assert.equal(go("0000000000000000100-0000000000").unexplained, 5n * U); // paid first
  assert.equal(go(undefined).unexplained, 5n * U); // can't tell
  assert.equal(happenedBefore({ ledger: 1 }, { ledger: 2 }), true);
  assert.equal(happenedBefore({ ledger: 2 }, { ledger: 2 }), false);
});

test("a debtor payment to another invoice that others already paid in full counts against this one (final review M1)", () => {
  // Invoice 1 (5 USDC) was already paid in full by the debtor's treasury; the
  // debtor's later 5 to it is not a payment for invoice 1.
  const a = run([
    { from: "GTREASURY", amount: 5n * U, toMuxedId: 1n, ledger: 95 },
    { from: DEBTOR, amount: 5n * U, toMuxedId: 1n, ledger: 100 },
  ]);
  assert.equal(a.unexplained, 5n * U);
  assert.equal(a.ok, false);
  assert.match(a.detail, /already paid in full/);
  // Only what didn't fit counts: 3 paid by others leaves room for 2 of the debtor's 5.
  const part = run([
    { from: "GTREASURY", amount: 3n * U, toMuxedId: 1n, ledger: 95 },
    { from: DEBTOR, amount: 5n * U, toMuxedId: 1n, ledger: 100 },
  ]);
  assert.equal(part.unexplained, 3n * U);
});

test("payments are assessed in ledger order, whatever order they arrive in (final review M1)", () => {
  // The treasury's payment came first on-chain even though it is listed last.
  const a = run([
    { from: DEBTOR, amount: 5n * U, toMuxedId: 1n, ledger: 100 },
    { from: "GTREASURY", amount: 5n * U, toMuxedId: 1n, ledger: 95 },
  ]);
  assert.equal(a.unexplained, 5n * U);
  // Paid after the debtor, the treasury's money is the excess, not the debtor's.
  const b = run([
    { from: DEBTOR, amount: 5n * U, toMuxedId: 1n, ledger: 100 },
    { from: "GTREASURY", amount: 5n * U, toMuxedId: 1n, ledger: 105 },
  ]);
  assert.equal(b.unexplained, 0n);
  assert.equal(b.ok, true);
});

test("an invoice whose history may be incomplete vouches for no payment (final review M2)", () => {
  others.set(7n, inv({ unverifiable: "created before the indexer's history gap, so payments to it may be missing" }));
  try {
    const a = run([{ from: DEBTOR, amount: 5n * U, toMuxedId: 7n }]);
    assert.equal(a.unexplained, 5n * U);
    assert.equal(a.ok, false);
    assert.match(a.detail, /history gap/);
  } finally {
    others.delete(7n);
  }
});
