// preAdvanceChecklist end to end against a fake RPC (views by simulation, getEvents) and a fake indexer (fetch):
// the orchestration around the rule, which checklist.test.ts tests on its own.
import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, nativeToScVal, scValToNative, StrKey, xdr, type Transaction } from "@stellar/stellar-sdk";
import { preAdvanceChecklist, type ChecklistInput } from "./checklist.ts";

const cid = (n: number) => StrKey.encodeContract(Buffer.alloc(32, n));
const FACTORY = cid(1);
const LOCKBOX = cid(2);
const USDC = cid(3);
const DEBTOR = Keypair.random().publicKey();
const LENDER = Keypair.random().publicKey();
const ISSUER = Keypair.random().publicKey();
const U = 10_000_000n;
const DUE = Math.floor(Date.now() / 1000) + 86_400 * 30;

const sym = (s: string) => xdr.ScVal.scvSymbol(s);
const struct = (fields: Record<string, xdr.ScVal>) =>
  xdr.ScVal.scvMap(Object.keys(fields).sort().map((k) => new xdr.ScMapEntry({ key: sym(k), val: fields[k]! })));
const u64 = (n: bigint | number) => nativeToScVal(BigInt(n), { type: "u64" });
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const addr = (a: string) => new Address(a).toScVal();
const invoice = (o: { amount?: bigint; ack?: boolean; status?: number } = {}) => struct({
  amount: i128(o.amount ?? 10n * U), due: u64(DUE), debtor: addr(DEBTOR),
  acknowledged: xdr.ScVal.scvBool(o.ack ?? true), ever_financed: xdr.ScVal.scvBool(false), status: xdr.ScVal.scvU32(o.status ?? 0),
});

/** Event ids sort like RPC's: TOID of the ledger, then an index. */
const evId = (ledger: number, k: number) => `${((BigInt(ledger) << 32n) + BigInt(k)).toString().padStart(19, "0")}-0000000000`;
function rpcEvent(contract: string, topic: xdr.ScVal[], value: xdr.ScVal, ledger: number, k: number) {
  return {
    id: evId(ledger, k), type: "contract", ledger, ledgerClosedAt: "", txHash: `t${ledger}${k}`,
    contractId: { contractId: () => contract }, topic, value,
  };
}

function fakeServer(over: { invoices?: Record<string, xdr.ScVal> } = {}) {
  const invoices: Record<string, xdr.ScVal> = { "3": invoice(), ...over.invoices };
  const views: Record<string, (args: xdr.ScVal[]) => xdr.ScVal | { error: string }> = {
    [`${FACTORY}.is_lockbox`]: (a) => xdr.ScVal.scvBool(scValToNative(a[0]!) === LOCKBOX),
    [`${LOCKBOX}.usdc`]: () => addr(USDC),
    [`${LOCKBOX}.shortfall`]: () => i128(0n),
    [`${LOCKBOX}.get_request`]: () => struct({ invoice_id: u64(3), financier: addr(LENDER), principal: i128(5n * U), fee: i128(U / 10n), seq: u64(1) }),
    [`${LOCKBOX}.get_invoice`]: (a) => invoices[String(scValToNative(a[0]!))] ?? { error: "HostError: Error(Contract, #1)" },
  };
  const events = [
    rpcEvent(LOCKBOX, [sym("invoice_created"), u64(3)], struct({ amount: i128(10n * U) }), 100, 0),
    rpcEvent(LOCKBOX, [sym("acknowledged"), u64(3)], struct({}), 110, 0),
    // 2 USDC from the debtor to W(lockbox, 3), and 1 USDC minted by the issuer to W(lockbox, 3).
    rpcEvent(USDC, [sym("transfer"), addr(DEBTOR), addr(LOCKBOX), xdr.ScVal.scvString("USDC")],
      xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: sym("amount"), val: i128(2n * U) }), new xdr.ScMapEntry({ key: sym("to_muxed_id"), val: u64(3) })]), 120, 0),
    rpcEvent(USDC, [sym("mint"), addr(LOCKBOX), xdr.ScVal.scvString(`USDC:${ISSUER}`)],
      xdr.ScVal.scvMap([new xdr.ScMapEntry({ key: sym("amount"), val: i128(U) }), new xdr.ScMapEntry({ key: sym("to_muxed_id"), val: u64(3) })]), 130, 0),
  ];
  return {
    simulateTransaction: async (tx: Transaction) => {
      const c = (tx.operations[0] as unknown as { func: { value: { contractAddress: xdr.ScAddress; functionName: unknown; args: xdr.ScVal[] } } }).func.value;
      const key = `${Address.fromScAddress(c.contractAddress).toString()}.${String(c.functionName)}`;
      const out = views[key]?.(c.args);
      if (!out) return { error: `no view ${key}` };
      return "error" in out ? out : { result: { retval: out, auth: [] } };
    },
    getHealth: async () => ({ oldestLedger: 50, latestLedger: 1000 }),
    getLatestLedger: async () => ({ sequence: 1000 }),
    getEvents: async () => ({ events, cursor: evId(1000, 0), latestLedger: 1000 }),
  };
}

const pay = (amount: bigint, ledger: number, from = DEBTOR, muxedId: string | null = "3") =>
  ({ from, amount: String(amount), muxedId, ledger, eventId: evId(ledger, 0) });

/** A fake indexer: `routes` answers a path (without offset=) with a body and, for lists, a total. */
function fakeIndexer(over: { health?: Record<string, unknown>; invoicesTotal?: number } = {}) {
  const asked: string[] = [];
  const health = { lockbox: LOCKBOX, usdcSac: USDC, ready: true, startLedger: 50, cursorLedger: 1000, historyGap: null, ...over.health };
  const one = {
    id: "3", events: [{ name: "invoice_created", ledger: 100, eventId: evId(100, 0) }, { name: "acknowledged", ledger: 110, eventId: evId(110, 0) }],
    payments: [pay(2n * U, 120), pay(U, 130, ISSUER)], beforeCreation: [],
  };
  const rows = [{ id: "3", debtor: DEBTOR, status: "Open", amount: String(10n * U), acknowledged: true, createdLedger: 100, createdEventId: evId(100, 0) }];
  const fetchImpl = (async (url: string) => {
    const u = new URL(url);
    asked.push(u.pathname);
    const list = (body: unknown[], total = body.length) => new Response(JSON.stringify(body), { headers: { "x-total-count": String(total) } });
    if (u.pathname === "/health") return Response.json(health);
    if (u.pathname === "/invoices/3") return Response.json(one);
    if (u.pathname.startsWith("/invoices/")) return new Response("{}", { status: 404 });
    if (u.pathname === "/invoices") return list(Number(u.searchParams.get("offset")) ? [] : rows, over.invoicesTotal);
    if (u.pathname === "/payments") return list(u.searchParams.get("from") === DEBTOR ? [pay(2n * U, 120)] : []);
    return new Response("{}", { status: 404 });
  }) as typeof fetch;
  return { fetchImpl, asked };
}

const input = (server: unknown, fetchImpl: typeof fetch): ChecklistInput => ({
  server: server as never, passphrase: "Test SDF Network ; September 2015", factory: FACTORY, usdcSac: USDC, lockbox: LOCKBOX,
  invoiceId: 3n, financier: LENDER, principal: 5n * U, fee: U / 10n, seq: 1n, indexerUrl: "http://indexer", fromLedger: 60, fetchImpl,
});

test("every check passes when the chain and the indexer agree; both see the debtor's payment and the issuer's mint", async () => {
  const idx = fakeIndexer();
  const checks = await preAdvanceChecklist(input(fakeServer(), idx.fetchImpl));
  assert.deepEqual(checks.map((c) => [c.key, c.ok]), [["factory", true], ["usdc", true], ["terms", true], ["invoice", true], ["rpc", true], ["indexer", true]]);
  for (const k of ["rpc", "indexer"]) assert.match(checks.find((c) => c.key === k)!.detail, /3 USDC already paid to this invoice/);
  assert.ok(idx.asked.includes("/payments"), "the debtor's history was read");
});

test("an indexer with a history gap fails only the indexer check, closed", async () => {
  const idx = fakeIndexer({ health: { historyGap: null, historyGaps: [{ from: 60, to: 90, why: "cursor expired" }] } });
  const checks = await preAdvanceChecklist(input(fakeServer(), idx.fetchImpl));
  const indexer = checks.find((c) => c.key === "indexer")!;
  assert.equal(indexer.ok, false);
  assert.match(indexer.detail, /gap.*ledgers 60-90/);
  assert.equal(checks.find((c) => c.key === "rpc")!.ok, true);
});

test("a truncated indexer list fails rather than pass on part of the history", async () => {
  const idx = fakeIndexer({ invoicesTotal: 7 });
  const indexer = (await preAdvanceChecklist(input(fakeServer(), idx.fetchImpl))).find((c) => c.key === "indexer")!;
  assert.equal(indexer.ok, false);
  assert.match(indexer.detail, /ended at 1 of 7 rows/);
});

test("an unacknowledged invoice, a wrong lockbox and an unreachable indexer each fail closed", async () => {
  const checks = await preAdvanceChecklist(input(fakeServer({ invoices: { "3": invoice({ ack: false }) } }), (async () => { throw new Error("ECONNREFUSED"); }) as typeof fetch));
  assert.match(checks.find((c) => c.key === "invoice")!.detail, /not acknowledged/);
  assert.match(checks.find((c) => c.key === "indexer")!.detail, /could not check: ECONNREFUSED/);
  const other = await preAdvanceChecklist({ ...input(fakeServer(), fakeIndexer().fetchImpl), lockbox: cid(9) });
  assert.equal(other.find((c) => c.key === "factory")!.ok, false);
});
