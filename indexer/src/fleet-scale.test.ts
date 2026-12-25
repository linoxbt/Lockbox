// The fleet against a fake RPC (audit, Dec 25): factory-scan gaps and their repair, priority for requested lockboxes
// when full, batched polling of caught-up lockboxes, readiness by ledger lag, and a corrupt registry or broken
// lockbox file never blocking discovery.
import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Address, Contract, Keypair, nativeToScVal, StrKey, xdr, type rpc, type Transaction } from "@stellar/stellar-sdk";
import { Store } from "./db.ts";
import { Fleet, batchFilters } from "./fleet.ts";

const cid = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const FACTORY = cid(1);
const PRIMARY = cid(2);
const USDC = cid(250);
const ISSUER = Keypair.random().publicKey();
const BUSINESS = Keypair.random().publicKey();
const PAYER = Keypair.random().publicKey();
const cursorAt = (ledger: number, i = 0) => `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-${String(i).padStart(10, "0")}`;
let seq = 0;

function deployed(lockbox: string, ledger: number): rpc.Api.EventResponse {
  return {
    id: cursorAt(ledger, ++seq), ledger, ledgerClosedAt: "t", txHash: `d${seq}`, contractId: new Contract(FACTORY),
    topic: [xdr.ScVal.scvSymbol("lockbox_deployed"), new Address(BUSINESS).toScVal()],
    value: nativeToScVal({ lockbox: new Address(lockbox), max_advance_bps: 8000 }, { type: { lockbox: ["symbol", null], max_advance_bps: ["symbol", "u32"] } }),
  } as unknown as rpc.Api.EventResponse;
}
function transfer(from: string, to: string, ledger: number, amount = 5n): rpc.Api.EventResponse {
  return {
    id: cursorAt(ledger, ++seq), ledger, ledgerClosedAt: "t", txHash: `t${seq}`, contractId: new Contract(USDC),
    topic: [xdr.ScVal.scvSymbol("transfer"), new Address(from).toScVal(), new Address(to).toScVal(), xdr.ScVal.scvString(`USDC:${ISSUER}`)],
    value: nativeToScVal(amount, { type: "i128" }),
  } as unknown as rpc.Api.EventResponse;
}

/**
 * A fake RPC: `pool` holds every event; a getEvents call returns those its filters select (factory deploys, events of
 * a listed lockbox contract, USDC events naming a lockbox listed in the call), paged by id. Ledgers before `oldest`
 * are gone; a cursor before it is an error.
 */
function fakeRpc(pool: rpc.Api.EventResponse[], s: { latest: number; oldest: number }) {
  const calls: Array<{ filters: rpc.Api.EventFilter[]; cursor?: string; startLedger?: number; limit: number }> = [];
  const server = {
    getHealth: async () => ({ oldestLedger: s.oldest, latestLedger: s.latest }),
    getLatestLedger: async () => ({ sequence: s.latest }),
    simulateTransaction: async (tx: Transaction) => {
      const c = (tx.operations[0] as unknown as { func: { value: { contractAddress: xdr.ScAddress; functionName: unknown } } }).func.value;
      const to = Address.fromScAddress(c.contractAddress).toString();
      const fn = String(c.functionName);
      if (to === FACTORY && fn === "is_lockbox") return { result: { retval: xdr.ScVal.scvBool(true), auth: [] } };
      if (fn === "business") return { result: { retval: new Address(BUSINESS).toScVal(), auth: [] } };
      return { error: "HostError: Error(Contract, #1)" };
    },
    getEvents: async (req: { filters: rpc.Api.EventFilter[]; cursor?: string; startLedger?: number; endLedger?: number; limit: number }) => {
      calls.push(req);
      const from = req.cursor ? Number(BigInt(req.cursor.split("-")[0]!) >> 32n) : req.startLedger!;
      if (from < s.oldest) throw new Error(`start ${from} is before the oldest ledger ${s.oldest}`);
      const ids = new Set(req.filters.flatMap((f) => f.contractIds ?? []));
      const named = new Set(req.filters.filter((f) => !f.contractIds?.includes(USDC)).flatMap((f) => f.contractIds ?? []));
      const end = req.endLedger ?? s.latest + 1;
      const hits = pool.filter((e) => {
        if (req.cursor ? e.id <= req.cursor : e.ledger < req.startLedger!) return false;
        if (e.ledger >= end || e.ledger < s.oldest) return false;
        const c = e.contractId!.contractId();
        if (c === USDC) {
          if (!ids.has(USDC)) return false;
          return e.topic.slice(1, 3).some((t) => named.has(Address.fromScVal(t).toString()));
        }
        return ids.has(c);
      }).sort((a, b) => (a.id < b.id ? -1 : 1));
      const page = hits.slice(0, req.limit);
      return { events: page, cursor: page.length === req.limit ? page.at(-1)!.id : cursorAt(Math.min(end - 1, s.latest), 999), latestLedger: s.latest };
    },
  } as unknown as rpc.Server;
  return { server, calls };
}

const withDir = async (fn: (dir: string) => Promise<void>) => {
  const dir = mkdtempSync(join(tmpdir(), "fleet-scale-"));
  try { await fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
};
const cfg = (dir: string, extra: Record<string, unknown> = {}) => ({
  passphrase: "Test SDF Network ; September 2015", usdcSac: USDC, factory: FACTORY, primary: PRIMARY, dataDir: dir, startLedger: 50,
  keeperSecret: null, ...extra,
});

test("batch filters fit RPC's limits: five lockboxes per call", () => {
  const five = [10, 11, 12, 13, 14].map(cid);
  const f = batchFilters(USDC, five);
  assert.equal(f.length, 4, "one contract filter, three USDC filters of five patterns");
  assert.ok(f.every((x) => (x.contractIds?.length ?? 0) <= 5 && (x.topics?.length ?? 0) <= 5));
  assert.throws(() => batchFilters(USDC, [...five, cid(15)]), /more than RPC's 5/);
});

test("a factory cursor past retention is a discovery gap on /health, repaired from an archive RPC", async () => {
  await withDir(async (dir) => {
    const early = cid(10), late = cid(11);
    const pool = [deployed(early, 120), deployed(late, 400)];
    const s = { latest: 500, oldest: 50 };
    const { server } = fakeRpc(pool, s);
    const logs: string[] = [];
    const f1 = new Fleet(server, cfg(dir), (...a) => logs.push(a.join(" ")));
    await f1.discover();
    assert.deepEqual([...f1.members.keys()], [early, late]);
    f1.close();
    // Down for a long time: deploys between its cursor (500) and RPC's oldest ledger are never seen.
    const missed = cid(12);
    pool.push(deployed(missed, 700));
    pool.push(deployed(cid(13), 1200));
    s.latest = 1300; s.oldest = 1000;
    const f2 = new Fleet(server, cfg(dir), (...a) => logs.push(a.join(" ")));
    await f2.discover();
    assert.ok(!f2.members.has(missed));
    assert.ok(f2.members.has(cid(13)));
    const stats = f2.stats() as { discoveryGaps: Array<{ from: number; to: number }> };
    assert.deepEqual(stats.discoveryGaps.map((g) => [g.from, g.to]), [[500, 1000]]);
    f2.close();
    // An archive that keeps those ledgers fills it in: the missed lockbox, with its real deploy ledger.
    const { server: arch } = fakeRpc(pool, { latest: 1300, oldest: 1 });
    const f3 = new Fleet(server, cfg(dir, { archive: arch }), () => {});
    await f3.discover();
    assert.equal(f3.members.get(missed)?.info.deployLedger, 700);
    assert.deepEqual((f3.stats() as { discoveryGaps: unknown[] }).discoveryGaps, []);
    f3.close();
  });
});

test("a full fleet makes room for a requested lockbox by setting aside the least recently active idle one", async () => {
  await withDir(async (dir) => {
    const quiet = cid(20), busy = cid(21), asked = cid(22);
    const pool = [deployed(quiet, 100), deployed(busy, 110)];
    const s = { latest: 100_000, oldest: 50 };
    const { server } = fakeRpc(pool, s);
    const logs: string[] = [];
    const fleet = new Fleet(server, cfg(dir, { max: 2, idleLedgers: 1000, minFollowMs: 0 }), (...a) => logs.push(a.join(" ")));
    await fleet.discover();
    // busy has an open advance request: never displaced, however old.
    fleet.members.get(busy)!.store.addEvent({ eventId: "r", ledger: 120, closedAt: "t", txHash: "rt", name: "advance_requested", invoiceId: 1n,
      data: { financier: PAYER, principal: 1n, fee: 0n, seq: 1n } }, {} as never);
    await fleet.poll();
    const quietCursor = fleet.members.get(quiet)!.store.getMeta("cursor");
    assert.ok(quietCursor);
    await fleet.request(asked);
    assert.deepEqual([...fleet.members.keys()].sort(), [busy, asked].sort(), logs.join("\n"));
    assert.equal(fleet.waiting, 1);
    assert.ok(existsSync(join(dir, `indexer-${quiet}.sqlite`)), "its history stays on disk");
    // Undiscovered lockboxes never displace anyone.
    pool.push(deployed(cid(23), 200));
    await fleet.discover();
    assert.ok(!fleet.members.has(cid(23)));
    fleet.close();
    // Asked for again later (with room): it resumes from its own cursor, with its real deploy ledger.
    const again = new Fleet(server, cfg(dir, { max: 5, idleLedgers: 1000, minFollowMs: 0 }), () => {});
    const m = again.members.get(quiet)!;
    assert.equal(m.info.deployLedger, 100);
    assert.equal(m.store.getMeta("cursor"), quietCursor);
    again.close();
  });
});

test("caught-up lockboxes are read together, five to a call, each getting its own events and cursor", async () => {
  await withDir(async (dir) => {
    const boxes = [30, 31, 32, 33, 34, 35, 36].map(cid);
    const pool = boxes.map((b, i) => deployed(b, 100 + i));
    const s = { latest: 1000, oldest: 50 };
    const { server, calls } = fakeRpc(pool, s);
    const fleet = new Fleet(server, cfg(dir), () => {});
    await fleet.discover();
    await fleet.poll(); // first pass: each on its own, to catch up
    assert.ok(boxes.every((b) => fleet.isReady(fleet.members.get(b)!)));
    // New activity, including a transfer between two followed lockboxes.
    s.latest = 1010;
    pool.push(transfer(PAYER, boxes[0]!, 1005, 7n), transfer(boxes[1]!, boxes[6]!, 1006, 2n), transfer(PAYER, cid(99), 1007));
    calls.length = 0;
    await fleet.poll();
    const pass = fleet.stats().lastPass as { calls: number; batched: number };
    assert.equal(pass.batched, 7);
    assert.equal(calls.length, 2, "7 caught-up lockboxes: 2 calls, not 7");
    assert.ok(calls.every((c) => c.filters.length <= 5));
    const ins = (b: string) => fleet.members.get(b)!.store.transfers("in").map((t) => t.amount);
    const outs = (b: string) => fleet.members.get(b)!.store.transfers("out").map((t) => t.amount);
    assert.deepEqual(ins(boxes[0]!), [7n]);
    assert.deepEqual(outs(boxes[1]!), [2n]);
    assert.deepEqual(ins(boxes[6]!), [2n], "the other side, read in another batch");
    assert.deepEqual(ins(boxes[2]!), []);
    for (const b of boxes) assert.equal(Number(BigInt(fleet.members.get(b)!.store.getMeta("cursor")!.split("-")[0]!) >> 32n), 1010);
    // Readiness is by ledger lag: a member whose cursor is far behind the network isn't ready.
    s.latest = 2000;
    await fleet.discover(); // sees the new latest ledger
    assert.ok(!fleet.isReady(fleet.members.get(boxes[0]!)!));
    fleet.close();
  });
});

test("a corrupt registry or an unreadable lockbox file never blocks discovery", async () => {
  await withDir(async (dir) => {
    const good = cid(40), bad = cid(41);
    const { server } = fakeRpc([deployed(bad, 100), deployed(good, 101)], { latest: 500, oldest: 50 });
    // A history file that belongs to another lockbox.
    const wrong = new Store(join(dir, `indexer-${bad}.sqlite`), bad);
    wrong.setMeta("lockbox", cid(77));
    wrong.close();
    const logs: string[] = [];
    const f = new Fleet(server, cfg(dir), (...a) => logs.push(a.join(" ")));
    await f.discover();
    assert.deepEqual([...f.members.keys()], [good]);
    assert.equal((f.stats() as { broken: number }).broken, 1);
    assert.ok(logs.some((l) => l.includes(`can't open ${bad}`)));
    f.close();
    // Unreadable JSON in the registry: scan again from the start.
    const reg = new Store(join(dir, `fleet-${FACTORY}.sqlite`), FACTORY);
    reg.setMeta("members", "{not json");
    reg.close();
    const f2 = new Fleet(server, cfg(dir), (...a) => logs.push(a.join(" ")));
    await f2.discover();
    assert.ok(f2.members.has(good));
    f2.close();
    // A registry file that isn't a database at all: set aside, a new one started.
    for (const ext of ["", "-wal", "-shm"]) rmSync(join(dir, `fleet-${FACTORY}.sqlite${ext}`), { force: true });
    writeFileSync(join(dir, `fleet-${FACTORY}.sqlite`), "this is not sqlite ".repeat(100));
    const f3 = new Fleet(server, cfg(dir), (...a) => logs.push(a.join(" ")));
    await f3.discover();
    assert.ok(f3.members.has(good));
    assert.ok(readdirSync(dir).some((n) => n.includes(".unreadable-")));
    f3.close();
  });
});

test("a member's reads never overlap: a second poll joins the running one", async () => {
  await withDir(async (dir) => {
    const box = cid(50);
    const { server, calls } = fakeRpc([deployed(box, 100)], { latest: 500, oldest: 50 });
    const fleet = new Fleet(server, cfg(dir), () => {});
    await fleet.discover();
    const m = fleet.members.get(box)!;
    calls.length = 0;
    const [a, b] = await Promise.all([m.poll(), m.poll()]);
    assert.equal(a, b);
    assert.equal(calls.length, 1);
    fleet.close();
  });
});
