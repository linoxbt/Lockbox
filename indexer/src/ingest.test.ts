// The ingestor against a fake RPC: paging, contract-id checks, mint and
// clawback, and when an RPC error counts as an expired cursor.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Contract, Keypair, nativeToScVal, StrKey, xdr, type rpc } from "@stellar/stellar-sdk";
import { Store } from "./db.ts";
import { Ingestor } from "./ingest.ts";

const cid = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const USDC = cid();
const LOCKBOX = cid();
const ISSUER = Keypair.random().publicKey();
const PAYER = Keypair.random().publicKey();
const ASSET = `USDC:${ISSUER}`;
const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const addr = (a: string) => new Address(a).toScVal();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const muxed = (amount: bigint, id: bigint) =>
  xdr.ScVal.scvMap([
    new xdr.ScMapEntry({ key: sym("amount"), val: i128(amount) }),
    new xdr.ScMapEntry({ key: sym("to_muxed_id"), val: xdr.ScVal.scvU64(id) }),
  ]);
// A cursor for `ledger` (TOID: ledger << 32).
const cursorAt = (ledger: number) => `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-0000000000`;

let n = 0;
function event(contract: string, topic: xdr.ScVal[], value: xdr.ScVal, ledger = 100): rpc.Api.EventResponse {
  n++;
  return {
    id: `${cursorAt(ledger)}-${n}`, type: "contract", ledger, ledgerClosedAt: "2026-12-15T00:00:00Z", txHash: `tx${n}`,
    contractId: new Contract(contract), topic, value, inSuccessfulContractCall: true, transactionIndex: 1, operationIndex: 0,
  } as unknown as rpc.Api.EventResponse;
}

function fakeServer(pages: Array<{ events: rpc.Api.EventResponse[]; cursorLedger: number }>, latest: number, opts: { oldest?: number; failCursor?: Error } = {}) {
  const calls: Array<Record<string, unknown>> = [];
  let k = 0;
  const server = {
    getHealth: async () => ({ status: "healthy", oldestLedger: opts.oldest ?? 1, latestLedger: latest, ledgerRetentionWindow: 120960 }),
    getEvents: async (req: Record<string, unknown>) => {
      calls.push(req);
      if (opts.failCursor && req.cursor) throw opts.failCursor;
      const p = pages[Math.min(k++, pages.length - 1)]!;
      return { events: k > pages.length ? [] : p.events, cursor: cursorAt(p.cursorLedger), latestLedger: latest };
    },
  } as unknown as rpc.Server;
  return { server, calls };
}

test("pages until the cursor reaches the latest ledger, and records transfers by direction", async () => {
  const store = new Store(":memory:", LOCKBOX);
  const pay = event(USDC, [sym("transfer"), addr(PAYER), addr(LOCKBOX), xdr.ScVal.scvString(ASSET)], muxed(5n, 3n));
  const out = event(USDC, [sym("transfer"), addr(LOCKBOX), addr(PAYER), xdr.ScVal.scvString(ASSET)], i128(2n));
  // Page 1 is short but the cursor is behind: there must be a second page.
  const { server, calls } = fakeServer([{ events: [pay], cursorLedger: 150 }, { events: [out], cursorLedger: 200 }], 200);
  const r = await new Ingestor(server, store, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 90 }).poll();
  assert.deepEqual([r.inflows, r.outflows], [1, 1]);
  assert.equal(calls.length, 2);
  assert.equal(calls[0]!.startLedger, 90);
  assert.equal(store.transfers("in")[0]!.muxedId, 3n);
});

test("events from any other contract are ignored even if RPC returns them", async () => {
  const store = new Store(":memory:", LOCKBOX);
  const fake = event(cid(), [sym("transfer"), addr(PAYER), addr(LOCKBOX), xdr.ScVal.scvString(ASSET)], i128(5n));
  const { server } = fakeServer([{ events: [fake], cursorLedger: 200 }], 200);
  const r = await new Ingestor(server, store, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 90 }).poll();
  assert.equal(r.inflows, 0);
});

test("a mint to the lockbox is an inflow from the issuer; a clawback is an outflow", async () => {
  const store = new Store(":memory:", LOCKBOX);
  const mint = event(USDC, [sym("mint"), addr(LOCKBOX), xdr.ScVal.scvString(ASSET)], muxed(7n, 4n));
  const claw = event(USDC, [sym("clawback"), addr(LOCKBOX), xdr.ScVal.scvString(ASSET)], i128(1n));
  const { server, calls } = fakeServer([{ events: [mint, claw], cursorLedger: 200 }], 200);
  await new Ingestor(server, store, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 90 }).poll();
  const [inflow] = store.transfers("in");
  assert.deepEqual([inflow!.from, inflow!.amount, inflow!.muxedId, inflow!.memo], [ISSUER, 7n, 4n, "mint"]);
  assert.equal(store.transfers("out")[0]!.to, ISSUER);
  assert.equal((calls[0]!.filters as unknown[]).length, 2, "one USDC filter (three topic patterns) and the lockbox");
});

test("a burn from the lockbox (a payment to the issuer, CAP-67) is an outflow", async () => {
  const store = new Store(":memory:", LOCKBOX);
  const burn = event(USDC, [sym("burn"), addr(LOCKBOX), xdr.ScVal.scvString(ASSET)], i128(3n));
  const { server } = fakeServer([{ events: [burn], cursorLedger: 200 }], 200);
  await new Ingestor(server, store, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 90 }).poll();
  const [out] = store.transfers("out");
  assert.deepEqual([out!.to, out!.amount], [ISSUER, 3n]);
});

test("an RPC error on a cursor still in retention is retried, not treated as a gap", async () => {
  const store = new Store(":memory:", LOCKBOX);
  store.setMeta("cursor", cursorAt(150));
  const { server } = fakeServer([{ events: [], cursorLedger: 200 }], 200, { oldest: 100, failCursor: new Error("request timed out, out of range of patience") });
  await assert.rejects(new Ingestor(server, store, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 90 }).poll(), /timed out/);
  assert.equal(store.getMeta("history_gap"), null);
});

test("a cursor older than RPC retention restarts at the oldest ledger and records the gap", async () => {
  const store = new Store(":memory:", LOCKBOX);
  store.setMeta("cursor", cursorAt(50));
  const { server, calls } = fakeServer([{ events: [], cursorLedger: 200 }], 200, { oldest: 100, failCursor: new Error("cursor is before the oldest ledger") });
  await new Ingestor(server, store, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 40 }).poll();
  assert.match(store.getMeta("history_gap")!, /expired/);
  assert.equal(calls.at(-1)!.startLedger, 100);
  assert.equal(store.getMeta("history_gap_until"), "100");
});

test("a deploy ledger older than retention is a recorded gap from the start", async () => {
  const store = new Store(":memory:", LOCKBOX);
  const { server } = fakeServer([{ events: [], cursorLedger: 200 }], 200, { oldest: 100 });
  await new Ingestor(server, store, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 40 }).poll();
  assert.match(store.getMeta("history_gap")!, /older than RPC retention/);
  assert.equal(store.getMeta("history_gap_until"), "100");
  assert.equal(store.getMeta("start_ledger"), "100");
});
