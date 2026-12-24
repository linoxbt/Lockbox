// The front page tells one real invoice's story: the newest invoice whose financing was repaid by its client's
// payment. Every step carries the transaction that did it, so every number on the page can be checked.
import type { IndexedEvent, IndexedInvoice, Payment } from "./indexer.ts";

export interface StoryStep {
  key: "created" | "acknowledged" | "requested" | "advanced" | "paid" | "swept" | "settled" | "withdrawn";
  at: string;
  ledger: number;
  tx: string;
  amount: bigint | null;
}

export interface Story {
  invoice: string;
  amount: bigint;
  principal: bigint;
  fee: bigint;
  /** What the client paid into the invoice's address after the advance. */
  paid: bigint;
  /** What the lockbox sent the lender. */
  repaid: bigint;
  /** What was left for the business once the lender was repaid. */
  rest: bigint;
  steps: StoryStep[];
}

const step = (key: StoryStep["key"], e: { closedAt: string; ledger: number; txHash: string }, amount: bigint | null = null): StoryStep =>
  ({ key, at: e.closedAt, ledger: e.ledger, tx: e.txHash, amount });

/**
 * Picks the newest invoice that was advanced, then paid by its client and swept to the lender until settled. Returns
 * null when no financing on this network has gone that way yet (a new deployment): the page then says so rather than
 * show made-up numbers.
 */
export function pickStory(events: IndexedEvent[], invoices: IndexedInvoice[]): Story | null {
  const byId = new Map<string, IndexedEvent[]>();
  for (const e of events) {
    if (!e.invoiceId) continue;
    const list = byId.get(e.invoiceId) ?? [];
    list.push(e);
    byId.set(e.invoiceId, list);
  }
  const candidates = [...byId.entries()]
    .map(([id, list]) => ({ id, list, settled: list.find((e) => e.name === "settled") }))
    .filter((c) => c.settled && c.list.some((e) => e.name === "swept"))
    .sort((a, b) => b.settled!.ledger - a.settled!.ledger);

  for (const c of candidates) {
    const inv = invoices.find((i) => i.id === c.id);
    const created = c.list.find((e) => e.name === "invoice_created");
    const advanced = [...c.list].reverse().find((e) => e.name === "advanced" && e.ledger <= c.settled!.ledger);
    if (!inv || !created || !advanced) continue;
    const ack = c.list.find((e) => e.name === "acknowledged");
    const requested = [...c.list].reverse().find((e) => e.name === "advance_requested" && e.ledger <= advanced.ledger);
    const sweeps = c.list.filter((e) => e.name === "swept" && e.ledger >= advanced.ledger && e.ledger <= c.settled!.ledger);
    const pays: Payment[] = inv.payments.filter((p) => p.ledger >= advanced.ledger && p.ledger <= c.settled!.ledger);
    if (!sweeps.length || !pays.length) continue;

    const principal = BigInt(advanced.data.principal ?? "0");
    const fee = BigInt(advanced.data.fee ?? "0");
    const paid = pays.reduce((t, p) => t + BigInt(p.amount), 0n);
    const repaid = sweeps.reduce((t, e) => t + BigInt(e.data.paid ?? "0"), 0n);
    const rest = paid > repaid ? paid - repaid : 0n;
    // The business's withdrawal of what was left, if it came straight after (withdrawals carry no invoice id).
    const withdrawn = events.find((e) => e.name === "withdrawn" && e.ledger >= c.settled!.ledger && BigInt(e.data.amount ?? "0") === rest);

    const steps: StoryStep[] = [step("created", created, BigInt(inv.amount))];
    if (ack) steps.push(step("acknowledged", ack));
    if (requested) steps.push(step("requested", requested, principal));
    steps.push(step("advanced", advanced, principal));
    for (const p of pays) steps.push(step("paid", p, BigInt(p.amount)));
    for (const e of sweeps) steps.push(step("swept", e, BigInt(e.data.paid ?? "0")));
    steps.push(step("settled", c.settled!));
    if (withdrawn && rest > 0n) steps.push(step("withdrawn", withdrawn, rest));
    steps.sort((a, b) => a.ledger - b.ledger);
    return { invoice: c.id, amount: BigInt(inv.amount), principal, fee, paid, repaid, rest, steps };
  }
  return null;
}
