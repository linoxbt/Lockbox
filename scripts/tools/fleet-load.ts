// Fleet load test on testnet (D-080). Deploys a separate factory running the same lockbox code, N business accounts and
// one lockbox each, and optionally one invoice in some of them, so an indexer can be measured following hundreds of
// lockboxes. The hosted demo's factory is not touched: nothing here appears in the app.
//
//   node scripts/tools/fleet-load.ts --count 300 --invoices 100
//   node scripts/tools/fleet-load.ts --resume            continue an interrupted run from .local/fleet-load/state.json
//
// Testnet only (refuses any other passphrase). Keys are kept in .local/fleet-load/ (gitignored); the record written to
// evidence/ holds only public data: the factory, every lockbox, every transaction hash.
import { randomBytes } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Address, Keypair, nativeToScVal, Operation, rpc, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import { inclusionFee, invoke, submit } from "@lockbox/core";

const ROOT = resolve(import.meta.dirname, "../..");
const { values: a } = parseArgs({
  options: {
    count: { type: "string", default: "300" },
    invoices: { type: "string", default: "100" },
    concurrency: { type: "string", default: "12" },
    xlm: { type: "string", default: "5" }, // starting balance of each business account
    resume: { type: "boolean", default: false },
    out: { type: "string" },
  },
});

function env(): Record<string, string> {
  const out: Record<string, string> = {};
  for (const line of readFileSync(resolve(ROOT, ".env"), "utf8").split("\n")) {
    const m = /^([A-Z0-9_]+)=(.*)$/.exec(line.trim());
    if (m?.[1] && m[2] !== undefined) out[m[1]] = m[2].replace(/^"(.*)"$/, "$1");
  }
  return out;
}
const RAW = env();
const PASSPHRASE = RAW.NETWORK_PASSPHRASE;
if (PASSPHRASE !== "Test SDF Network ; September 2015") {
  console.error("fleet-load runs on testnet only (.env NETWORK_PASSPHRASE is not testnet's)");
  process.exit(2);
}
const need = (k: string): string => {
  const v = RAW[k];
  if (!v) { console.error(`.env has no ${k}: run pnpm deploy:testnet first`); process.exit(2); }
  return v;
};
const E = { RPC_URL: need("RPC_URL"), USDC_SAC: need("USDC_SAC"), LOCKBOX_WASM_HASH: need("LOCKBOX_WASM_HASH"), FACTORY_WASM_HASH_DEPLOYED: need("FACTORY_WASM_HASH_DEPLOYED") };
const server = new rpc.Server(E.RPC_URL);
const COUNT = Number(a.count);
const INVOICES = Math.min(Number(a.invoices), COUNT);
const CONC = Number(a.concurrency);
if (![COUNT, INVOICES, CONC].every((n) => Number.isInteger(n) && n >= 0) || COUNT < 1 || CONC < 1) {
  console.error("--count, --invoices and --concurrency must be whole numbers (count and concurrency ≥ 1)");
  process.exit(2);
}

type Box = { business: string; secret: string; lockbox?: string; deployTx?: string; invoiceTx?: string };
type State = { funder: string; factory?: string; factoryTx?: string; fundTxs: string[]; boxes: Box[]; started: string };
const STATE = resolve(ROOT, ".local/fleet-load/state.json");
const save = (s: State) => { mkdirSync(dirname(STATE), { recursive: true, mode: 0o700 }); writeFileSync(STATE, JSON.stringify(s, null, 1), { mode: 0o600 }); };
const log = (m: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);

async function friendbot(pub: string): Promise<void> {
  const r = await fetch(`https://friendbot.stellar.org/?addr=${pub}`);
  if (!r.ok && r.status !== 400) throw new Error(`friendbot: HTTP ${r.status}`); // 400: already funded
}

/** Sends one classic transaction from the funder and waits for it. */
async function classic(src: Keypair, ops: xdr.Operation[]): Promise<string> {
  const [acct, fee] = await Promise.all([server.getAccount(src.publicKey()), inclusionFee(server)]);
  const b = new TransactionBuilder(acct, { fee, networkPassphrase: PASSPHRASE }).setTimeout(120);
  for (const op of ops) b.addOperation(op);
  const tx = b.build();
  tx.sign(src);
  return (await submit(server, tx)).hash;
}

async function pool<T>(items: T[], n: number, f: (t: T, i: number) => Promise<void>): Promise<void> {
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(n, items.length) }, async () => {
    for (;;) { const i = next++; if (i >= items.length) return; await f(items[i] as T, i); }
  }));
}

async function retry<T>(what: string, f: () => Promise<T>, tries = 4): Promise<T> {
  for (let i = 1; ; i++) {
    try { return await f(); } catch (e) {
      if (i >= tries) throw e;
      log(`${what}: ${e instanceof Error ? e.message : e}; retry ${i}`);
      await new Promise((r) => setTimeout(r, 2000 * i));
    }
  }
}

let state: State;
let funder: Keypair;
if (a.resume) {
  if (!existsSync(STATE)) { console.error(`no ${STATE} to resume`); process.exit(2); }
  state = JSON.parse(readFileSync(STATE, "utf8"));
  funder = Keypair.fromSecret((JSON.parse(readFileSync(resolve(ROOT, ".local/fleet-load/funder.json"), "utf8")) as { secret: string }).secret);
} else {
  funder = Keypair.random();
  mkdirSync(resolve(ROOT, ".local/fleet-load"), { recursive: true, mode: 0o700 });
  writeFileSync(resolve(ROOT, ".local/fleet-load/funder.json"), JSON.stringify({ secret: funder.secret() }), { mode: 0o600 });
  state = { funder: funder.publicKey(), fundTxs: [], started: new Date().toISOString(),
    boxes: Array.from({ length: COUNT }, () => { const k = Keypair.random(); return { business: k.publicKey(), secret: k.secret() }; }) };
  save(state);
}
const t0 = Date.now();
const timings: Record<string, number> = {};

// 1. A funder from friendbot (10,000 XLM: enough for ~1,900 accounts at 5 XLM).
log(`funder ${state.funder}`);
await retry("friendbot", () => friendbot(state.funder));

// 2. The load factory: the deployed factory's code with the same lockbox wasm and USDC, a new address.
if (!state.factory) {
  const op = Operation.createCustomContract({
    address: Address.fromString(state.funder),
    wasmHash: Buffer.from(E.FACTORY_WASM_HASH_DEPLOYED, "hex"),
    constructorArgs: [nativeToScVal(Buffer.from(E.LOCKBOX_WASM_HASH, "hex")), Address.fromString(E.USDC_SAC).toScVal()],
    salt: randomBytes(32),
  });
  const [acct, fee] = await Promise.all([server.getAccount(state.funder), inclusionFee(server)]);
  const tx = new TransactionBuilder(acct, { fee, networkPassphrase: PASSPHRASE }).addOperation(op).setTimeout(120).build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) throw new Error(`factory deploy: ${sim.error}`);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(funder);
  const sent = await submit(server, prepared);
  state.factory = typeof sent.result === "string" ? sent.result : Address.fromScVal(sim.result!.retval).toString();
  state.factoryTx = sent.hash;
  save(state);
}
log(`factory ${state.factory} (tx ${state.factoryTx})`);

// 3. Business accounts, 100 creations per transaction.
let t = Date.now();
const unfunded: Box[] = [];
for (const b of state.boxes) {
  if (b.lockbox) continue;
  const r = await fetch(`https://horizon-testnet.stellar.org/accounts/${b.business}`);
  if (r.status === 404) unfunded.push(b);
}
for (let i = 0; i < unfunded.length; i += 100) {
  const batch = unfunded.slice(i, i + 100);
  const hash = await retry("create accounts", () => classic(funder, batch.map((b) => Operation.createAccount({ destination: b.business, startingBalance: a.xlm! }))));
  state.fundTxs.push(hash); save(state);
  log(`created ${Math.min(i + 100, unfunded.length)}/${unfunded.length} accounts (tx ${hash})`);
}
timings.accountsMs = Date.now() - t;

// 4. One lockbox per business, each deploy signed by its business (factory.deploy requires it).
t = Date.now();
let done = state.boxes.filter((b) => b.lockbox).length;
await pool(state.boxes.filter((b) => !b.lockbox), CONC, async (b) => {
  const kp = Keypair.fromSecret(b.secret);
  const sent = await retry(`deploy ${b.business.slice(0, 6)}`, () => invoke(server, PASSPHRASE, kp, state.factory!, "deploy",
    [Address.fromString(b.business).toScVal(), nativeToScVal(8000, { type: "u32" })]));
  b.lockbox = String(sent.result);
  b.deployTx = sent.hash;
  if (++done % 25 === 0) { save(state); log(`deployed ${done}/${state.boxes.length} lockboxes`); }
});
save(state);
timings.deploysMs = Date.now() - t;
log(`deployed ${done} lockboxes`);

// 5. One invoice in the first INVOICES lockboxes, so their members have contract events to index.
t = Date.now();
const due = BigInt(Math.floor(Date.now() / 1000) + 30 * 86400);
await pool(state.boxes.slice(0, INVOICES).filter((b) => !b.invoiceTx), CONC, async (b) => {
  const kp = Keypair.fromSecret(b.secret);
  const sent = await retry(`invoice ${b.lockbox!.slice(0, 6)}`, () => invoke(server, PASSPHRASE, kp, b.lockbox!, "create_invoice", [
    nativeToScVal(10_000_000n, { type: "i128" }), nativeToScVal(due, { type: "u64" }),
    Address.fromString(state.funder).toScVal(), nativeToScVal(randomBytes(32)),
  ]));
  b.invoiceTx = sent.hash;
});
save(state);
timings.invoicesMs = Date.now() - t;

// 6. The public record.
const day = new Date().toISOString().slice(0, 10);
const out = resolve(ROOT, a.out ?? `evidence/testnet/fleet-load-${day}/deploy.json`);
mkdirSync(dirname(out), { recursive: true });
writeFileSync(out, JSON.stringify({
  network: "testnet",
  purpose: "Fleet load test (D-080): a separate factory with the demo's lockbox code, one lockbox per business account.",
  factory: state.factory, factoryTx: state.factoryTx, lockboxWasmHash: E.LOCKBOX_WASM_HASH,
  funder: state.funder, fundTxs: state.fundTxs, started: state.started, finished: new Date().toISOString(),
  timings: { ...timings, totalMs: Date.now() - t0 },
  lockboxes: state.boxes.map((b) => ({ business: b.business, lockbox: b.lockbox, deployTx: b.deployTx, invoiceTx: b.invoiceTx })),
}, null, 1) + "\n");
log(`wrote ${out}: ${state.boxes.length} lockboxes, ${state.boxes.filter((b) => b.invoiceTx).length} invoices`);
