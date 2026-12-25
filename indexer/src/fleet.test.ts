import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Address, Contract, Keypair, nativeToScVal, type rpc, StrKey, xdr } from "@stellar/stellar-sdk";
import { decodeDeployed, Fleet, RequestGate } from "./fleet.ts";

test("decodes the factory's lockbox_deployed event and rejects anything else", () => {
  const business = Keypair.random().publicKey();
  const lockbox = StrKey.encodeContract(Buffer.alloc(32, 7));
  const topics = [xdr.ScVal.scvSymbol("lockbox_deployed"), new Address(business).toScVal()];
  const value = nativeToScVal({ lockbox: new Address(lockbox), max_advance_bps: 8000 }, { type: { lockbox: ["symbol", null], max_advance_bps: ["symbol", "u32"] } });
  assert.deepEqual(decodeDeployed(topics, value), { business, lockbox, maxBps: 8000 });
  assert.equal(decodeDeployed([xdr.ScVal.scvSymbol("other"), topics[1]!], value), null);
  assert.equal(decodeDeployed(topics, nativeToScVal({ lockbox: "nope" })), null);
});

test("the request gate allows each id once per window and a bounded number of checks a minute", () => {
  const g = new RequestGate(600_000, 3, 4);
  assert.equal(g.allow("a", 0), true);
  assert.equal(g.allow("a", 1000), false, "same id within 10 minutes");
  assert.equal(g.allow("b", 1000), true);
  assert.equal(g.allow("c", 1000), true);
  assert.equal(g.allow("d", 1000), false, "the minute's budget is spent");
  assert.equal(g.allow("d", 61_000), true, "a new minute");
  assert.equal(g.allow("a", 601_000), true, "the id's window passed");
  // Bounded memory: with room for 4 ids, the oldest is forgotten.
  for (const id of ["e", "f", "g"]) g.allow(id, 700_000 + id.charCodeAt(0));
  assert.equal(g.allow("b", 800_000), true);
});

/** A fake RPC that reports `n` lockbox_deployed events from `factory`. */
function fakeServer(factory: string, lockboxes: string[]): rpc.Server {
  const business = Keypair.random().publicKey();
  const events = lockboxes.map((lb, i) => ({
    ledger: 100 + i,
    contractId: new Contract(factory),
    topic: [xdr.ScVal.scvSymbol("lockbox_deployed"), new Address(business).toScVal()],
    value: nativeToScVal({ lockbox: new Address(lb), max_advance_bps: 8000 }, { type: { lockbox: ["symbol", null], max_advance_bps: ["symbol", "u32"] } }),
  }));
  return {
    getHealth: async () => ({ oldestLedger: 1, latestLedger: 200 }),
    getEvents: async () => ({ events, cursor: "0000000858993459200-0000000001", latestLedger: 200 }),
  } as unknown as rpc.Server;
}

test("a full fleet keeps the rest waiting and follows them after a restart with a higher limit", async () => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-"));
  try {
    const factory = StrKey.encodeContract(Buffer.alloc(32, 1));
    const primary = StrKey.encodeContract(Buffer.alloc(32, 2));
    const boxes = [3, 4, 5, 6].map((n) => StrKey.encodeContract(Buffer.alloc(32, n)));
    const server = fakeServer(factory, [primary, ...boxes]);
    const cfg = { passphrase: "x", usdcSac: "CUSDC", factory, primary, dataDir: dir, startLedger: 1, keeperSecret: null };
    const logs: string[] = [];
    const small = new Fleet(server, { ...cfg, max: 2 }, (...a) => logs.push(a.join(" ")));
    assert.equal(await small.discover(), 2);
    assert.deepEqual([...small.members.keys()], boxes.slice(0, 2), "the primary is never a member");
    assert.equal(small.waiting, 2);
    assert.equal(small.stats(() => false).waiting, 2);
    assert.ok(logs.some((l) => l.includes("INDEXER_FLEET_MAX")));
    small.close();
    const big = new Fleet(server, { ...cfg, max: 10 }, () => {});
    assert.deepEqual([...big.members.keys()], boxes);
    assert.equal(big.waiting, 0);
    assert.equal(big.entries().length, 4);
    big.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
