// History gaps as ledger ranges (audit, Dec 25): recording, migration of the old single-reason gap, the backfill
// from an archive RPC, and the -32001 page shrink.
import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Address, Contract, Keypair, nativeToScVal, StrKey, xdr, type rpc } from "@stellar/stellar-sdk";
import { indexerCoverageProblem } from "@lockbox/core";
import { SCHEMA_VERSION, Store } from "./db.ts";
import { Ingestor } from "./ingest.ts";

const cid = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const USDC = cid();
const LOCKBOX = cid();
const ISSUER = Keypair.random().publicKey();
const PAYER = Keypair.random().publicKey();
const ASSET = `USDC:${ISSUER}`;
const cursorAt = (ledger: number) => `${(BigInt(ledger) << 32n).toString().padStart(19, "0")}-0000000000`;
let n = 0;
function payment(ledger: number, amount: bigint, id: bigint): rpc.Api.EventResponse {
  n++;
  return {
    id: `${cursorAt(ledger)}-${n}`, type: "contract", ledger, ledgerClosedAt: "2026-12-15T00:00:00Z", txHash: `tx${n}`,
    contractId: new Contract(USDC),
    topic: [xdr.ScVal.scvSymbol("transfer"), new Address(PAYER).toScVal(), new Address(LOCKBOX).toScVal(), xdr.ScVal.scvString(ASSET)],
    value: xdr.ScVal.scvMap([
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("amount"), val: nativeToScVal(amount, { type: "i128" }) }),
      new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol("to_muxed_id"), val: xdr.ScVal.scvU64(id) }),
    ]),
    inSuccessfulContractCall: true,
  } as unknown as rpc.Api.EventResponse;
}

/**
 * A fake RPC holding `events` in ledgers [oldest, latest]: pages of `limit` by ledger range or cursor, and -32001 for
 * any page larger than `maxLimit`.
 */
function archive(events: rpc.Api.EventResponse[], oldest: number, latest: number, maxLimit = 1000) {
  const calls: Array<Record<string, unknown>> = [];
  const server = {
    getHealth: async () => ({ status: "healthy", oldestLedger: oldest, latestLedger: latest }),
    getEvents: async (req: { startLedger?: number; endLedger?: number; cursor?: string; limit: number }) => {
      calls.push({ ...req });
      if (req.limit > maxLimit) throw Object.assign(new Error("processing limit exceeded"), { code: -32001 });
      const after = req.cursor ?? null;
      const end = req.endLedger ?? latest + 1;
      const pool = events.filter((e) => (after ? e.id > after : e.ledger >= req.startLedger!) && e.ledger < end).sort((a, b) => (a.id < b.id ? -1 : 1));
      const page = pool.slice(0, req.limit);
      const cursor = page.length === req.limit ? page.at(-1)!.id : cursorAt(Math.min(end, latest));
      return { events: page, cursor, latestLedger: latest, oldestLedger: oldest };
    },
  } as unknown as rpc.Server;
  return { server, calls };
}

test("a fresh database is at the newest schema; an old gap record migrates to a range (fail-closed)", () => {
  const dir = mkdtempSync(join(tmpdir(), "gaps-"));
  try {
    assert.equal(new Store(":memory:", LOCKBOX).schemaVersion(), SCHEMA_VERSION);
    // A database written by the previous indexer: meta only, no schema_migrations, no history_gaps.
    const path = join(dir, "old.sqlite");
    const old = new DatabaseSync(path);
    old.exec("CREATE TABLE meta (key TEXT PRIMARY KEY, value TEXT NOT NULL)");
    old.prepare("INSERT INTO meta VALUES (?, ?)").run("history_gap", "deploy ledger 40 is older than RPC retention; started at 100");
    old.prepare("INSERT INTO meta VALUES (?, ?)").run("history_gap_until", "100");
    old.prepare("INSERT INTO meta VALUES (?, ?)").run("start_ledger", "100");
    old.close();
    const st = new Store(path, LOCKBOX);
    assert.equal(st.schemaVersion(), SCHEMA_VERSION);
    const [g] = st.gaps({ open: true });
    assert.deepEqual([g!.from, g!.to, g!.kind], [40, 100, "start"]);
    assert.match(st.getMeta("history_gap")!, /older than RPC retention/);
    st.close();
    // Reopening runs nothing twice.
    const again = new Store(path, LOCKBOX);
    assert.equal(again.gaps().length, 1);
    again.close();
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("open gaps keep history_gap set (and the checklist failing) until every one is repaired", () => {
  const st = new Store(":memory:", LOCKBOX);
  st.setMeta("start_ledger", "100");
  st.addGap(40, 100, "deploy ledger 40 is older than RPC retention", "start");
  st.addGap(500, 700, "cursor expired", "cursor");
  assert.match(st.getMeta("history_gap")!, /2 gaps: ledgers 40-100 .*; ledgers 500-700/);
  assert.equal(st.getMeta("history_gap_until"), "700");
  const health = (gaps: boolean) => ({
    lockbox: LOCKBOX, ready: true, cursorLedger: 1000, startLedger: Number(st.getMeta("start_ledger")),
    historyGaps: gaps ? st.gaps({ open: true }) : [],
  });
  assert.match(indexerCoverageProblem(health(true), LOCKBOX, 800, 1000, 24)!, /ledgers 40-100.*ledgers 500-700/);
  const [first, second] = st.gaps({ open: true });
  st.repairGap(second!.id, "test");
  assert.equal(st.getMeta("history_gap"), "deploy ledger 40 is older than RPC retention");
  assert.equal(st.getMeta("history_gap_until"), "100");
  st.repairGap(first!.id, "test");
  assert.equal(st.getMeta("history_gap"), null);
  assert.equal(st.getMeta("start_ledger"), "40", "a repaired start gap moves the history's start back");
  assert.equal(indexerCoverageProblem(health(true), LOCKBOX, 800, 1000, 24), null);
});

test("an expired cursor records the missing range, which a backfill from an archive RPC fills idempotently", async () => {
  const st = new Store(":memory:", LOCKBOX);
  st.setMeta("cursor", cursorAt(150));
  const missed = [payment(160, 5n, 1n), payment(170, 7n, 2n), payment(199, 1n, 1n)];
  const later = payment(210, 3n, 1n);
  // The live RPC lost ledgers before 200.
  const live = {
    getHealth: async () => ({ oldestLedger: 200, latestLedger: 220 }),
    getEvents: async (req: { cursor?: string }) => {
      if (req.cursor) throw new Error("cursor out of range");
      return { events: [later], cursor: cursorAt(220), latestLedger: 220 };
    },
  } as unknown as rpc.Server;
  const ing = new Ingestor(live, st, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 90 });
  await ing.poll();
  const [gap] = st.gaps({ open: true });
  assert.deepEqual([gap!.from, gap!.to, gap!.kind], [150, 200, "cursor"]);
  assert.equal(st.transfers("in").length, 1);

  // An archive that doesn't reach back far enough changes nothing.
  await assert.rejects(ing.backfill(archive(missed, 155, 220).server, gap!), /keeps ledgers from 155/);

  // One that does (the first page of 40 is refused with -32001, then it shrinks to 10).
  const a = archive([...missed, later], 1, 220, 10);
  const r = await ing.backfill(a.server, gap!, { pageSize: 40 });
  assert.equal(r.inflows, 3);
  assert.equal(st.transfers("in").length, 4, "the event past the gap was already there; nothing is doubled");
  assert.equal(a.calls[0]!.limit, 40);
  assert.ok(a.calls.slice(1).every((c) => c.limit === 10), "the page shrank after -32001");
  assert.equal(a.calls[1]!.endLedger, 200, "reads only the gap's range");
  // Paged by cursor when the range holds more than a page.
  const paged = archive([...missed, later], 1, 220, 2);
  const st2 = new Store(":memory:", LOCKBOX);
  const r2 = await new Ingestor(live, st2, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 90 }).backfill(paged.server, gap!, { pageSize: 2 });
  assert.equal(r2.inflows, 3);
  assert.ok(paged.calls.some((c) => c.cursor), "the second page follows the cursor");
  const again = await ing.backfill(a.server, gap!, { pageSize: 10 });
  assert.equal(again.inflows, 0, "idempotent");
  // The ingestor never repairs the gap itself: the caller does, once the invoices are refreshed.
  assert.equal(st.gaps({ open: true }).length, 1);
});

test("poll shrinks its page on -32001 and keeps paging until the cursor reaches the latest ledger", async () => {
  const st = new Store(":memory:", LOCKBOX);
  const evs = [payment(100, 1n, 1n), payment(101, 1n, 1n), payment(102, 1n, 1n)];
  const a = archive(evs, 1, 300, 12);
  const r = await new Ingestor(a.server, st, { usdcSac: USDC, lockbox: LOCKBOX, deployLedger: 90, pageSize: 200 }).poll();
  assert.equal(r.inflows, 3);
  assert.deepEqual(a.calls.map((c) => c.limit).slice(0, 3), [200, 50, 12]);
});
