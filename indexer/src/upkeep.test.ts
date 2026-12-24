import { test } from "node:test";
import assert from "node:assert/strict";
import { Keypair, StrKey } from "@stellar/stellar-sdk";
import { ledgerKey, RENEW_BELOW_LEDGERS, runUpkeep, type Target, type UpkeepChain } from "./upkeep.ts";

const DAY = 17_280;
const LOCKBOX = StrKey.encodeContract(Buffer.alloc(32, 1));
const FACTORY = StrKey.encodeContract(Buffer.alloc(32, 2));

/** A fake chain whose entries have `left(target)` days to live. */
function chain(left: (t: Target) => number | null) {
  const calls: string[] = [];
  const c: UpkeepChain = {
    latestLedger: async () => 1_000_000,
    liveUntil: async (ts) => ts.map((t) => { const d = left(t); return d === null ? null : 1_000_000 + Math.round(d * DAY); }),
    extendInvoice: async (id) => { calls.push(`invoice ${id}`); return `tx-i${id}`; },
    extendFactory: async () => { calls.push("factory"); return "tx-f"; },
  };
  return { c, calls };
}

test("nothing is sent while every entry has more than 29 days left (audit G3)", async () => {
  const { c, calls } = chain(() => 117);
  const r = await runUpkeep(c, { lockbox: LOCKBOX, invoiceIds: [1n, 2n], factory: true });
  assert.deepEqual(calls, []);
  assert.equal(r.checked, 6);
  assert.equal(r.minLedgersLeft, 117 * DAY);
});

test("an invoice inside the window is extended, which also renews the instance", async () => {
  const { c, calls } = chain((t) => (t.kind === "invoice" && t.id === 2n ? 20 : t.kind === "instance" ? 25 : 100));
  const r = await runUpkeep(c, { lockbox: LOCKBOX, invoiceIds: [1n, 2n], factory: true });
  assert.deepEqual(calls, ["invoice 2"], "one extend(2) covers invoice 2 and the instance");
  assert.deepEqual(r.extended, [{ what: "invoice 2", tx: "tx-i2" }]);
});

test("a due instance with no due invoice is renewed through any invoice; the factory through factory.extend", async () => {
  const { c, calls } = chain((t) => (t.kind === "instance" ? 10 : t.kind === "factory-entry" && t.name === "IsLockbox" ? 5 : 100));
  await runUpkeep(c, { lockbox: LOCKBOX, invoiceIds: [3n], factory: true });
  assert.deepEqual(calls, ["invoice 3", "factory"]);
});

test("archived entries are reported, not extended; missing ones are ignored", async () => {
  const { c, calls } = chain((t) => (t.kind === "invoice" && t.id === 1n ? -2 : t.kind === "invoice" ? null : 100));
  const r = await runUpkeep(c, { lockbox: LOCKBOX, invoiceIds: [1n, 2n], factory: false });
  assert.deepEqual(calls, []);
  assert.deepEqual(r.archived, ["invoice 1"]);
  assert.equal(RENEW_BELOW_LEDGERS, 29 * DAY);
});

test("ledger keys name the contract and the storage key of each entry", () => {
  const ids = { lockbox: LOCKBOX, factory: FACTORY, business: Keypair.random().publicKey() };
  const json = (t: Target, i = ids) => JSON.parse(JSON.stringify((ledgerKey(t, i) as unknown as { toJSON(): unknown }).toJSON()));
  assert.deepEqual(json({ kind: "invoice", id: 7n }), {
    contract_data: { contract: LOCKBOX, key: { vec: [{ symbol: "Invoice" }, { u64: "7" }] }, durability: "persistent" },
  });
  assert.equal(json({ kind: "instance", contract: LOCKBOX }).contract_data.key, "ledger_key_contract_instance");
  const of = json({ kind: "factory-entry", name: "LockboxOf", address: "" });
  assert.equal(of.contract_data.contract, FACTORY);
  assert.deepEqual(of.contract_data.key.vec, [{ symbol: "LockboxOf" }, { address: ids.business }]);
  assert.equal(ledgerKey({ kind: "factory-instance" }, { ...ids, factory: null }), null);
});

test("a due instance is renewed through a live invoice, never an archived one (final review)", async () => {
  const { c, calls } = chain((t) => (t.kind === "instance" ? 10 : t.kind === "invoice" && t.id === 1n ? -3 : 100));
  const r = await runUpkeep(c, { lockbox: LOCKBOX, invoiceIds: [1n, 2n], factory: false });
  assert.deepEqual(calls, ["invoice 2"]);
  assert.deepEqual(r.archived, ["invoice 1"]);
});

test("with no live invoice the instance's renewal is reported, not attempted", async () => {
  const { c, calls } = chain((t) => (t.kind === "instance" ? 10 : t.kind === "invoice" ? -1 : 100));
  const r = await runUpkeep(c, { lockbox: LOCKBOX, invoiceIds: [1n], factory: false });
  assert.deepEqual(calls, []);
  assert.ok(r.archived.some((a) => a.startsWith("lockbox instance")));
});
