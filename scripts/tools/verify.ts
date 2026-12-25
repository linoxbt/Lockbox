// Re-checks every number in the README's results table against its source.
//
//   pnpm verify           the chain (Horizon, Stellar RPC) and the hosted backends
//   pnpm verify --tests   also re-runs both test suites and counts what passes
//
// The claims and the records they come from are in evidence/ (evidence/README.md).
// Exits 1 if any claim does not hold. Read-only: it signs and sends nothing.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Address, rpc, StrKey, TransactionBuilder } from "@stellar/stellar-sdk";
import { MAINNET, TESTNET, view, type Network } from "@lockbox/core";
import { proofJson } from "./proof-data.ts";
import { unlisted } from "./ledger-complete.ts";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const runTests = process.argv.includes("--tests");

interface Claim {
  id: string;
  claim: string;
  value: number;
  evidence: string;
  check: Record<string, any>;
}
interface Deployment {
  factory: string;
  lockbox: string;
  api: string;
  /** The standby indexer for the same lockbox (D-080). */
  standby?: string;
}
const file = JSON.parse(readFileSync(resolve(ROOT, "evidence/claims.json"), "utf8")) as {
  deployments: { testnet: Deployment; mainnet: Deployment; lockboxWasmSha256: string; maxAdvanceBps: number };
  claims: Claim[];
};
function net(name: string): Network {
  if (name === "testnet") return TESTNET;
  if (name === "mainnet") return MAINNET;
  throw new Error(`unknown network ${name}`);
}
const read = (path: string) => readFileSync(resolve(ROOT, path.split("#")[0] ?? path), "utf8");
const hashes = (text: string, re: RegExp) => [...new Set([...text.matchAll(re)].map((m) => m[1] ?? ""))];

async function getJson(url: string): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (r.status === 404) return null;
      if (r.ok) return await r.json();
      if (attempt >= 4 || (r.status !== 429 && r.status < 500)) throw new Error(`${url}: HTTP ${r.status}`);
    } catch (e) {
      if (attempt >= 4) throw e;
    }
    await new Promise((ok) => setTimeout(ok, 1000 * attempt));
  }
}

/** Horizon's record of each transaction, a few at a time. */
async function transactions(network: Network, list: string[]): Promise<Map<string, any>> {
  const out = new Map<string, any>();
  for (let i = 0; i < list.length; i += 4) {
    const batch = list.slice(i, i + 4);
    const got = await Promise.all(batch.map((h) => getJson(`${network.horizonUrl}/transactions/${h}`)));
    batch.forEach((h, j) => out.set(h, got[j]));
  }
  return out;
}

async function allSucceeded(network: Network, list: string[]): Promise<string[]> {
  const got = await transactions(network, list);
  return list.filter((h) => !got.get(h)?.successful).map((h) => `${h.slice(0, 12)}… not successful on ${network.name}`);
}

/**
 * The contract and function a transaction's (single) invoke-host-function operation calls, from its envelope, or
 * null for any other transaction (a payment, an account change, a wasm upload).
 */
function invocation(envelopeXdr: string, passphrase: string): { contract: string; fn: string } | null {
  let tx = TransactionBuilder.fromXDR(envelopeXdr, passphrase);
  if ("innerTransaction" in tx) tx = tx.innerTransaction;
  for (const op of tx.operations) {
    if (op.type !== "invokeHostFunction") continue;
    // Read through the XDR's JSON form: its accessors differ between SDK versions, the JSON does not.
    const j = (op.func as unknown as { toJSON(): { invoke_contract?: { contract_address?: string; function_name?: string } } }).toJSON();
    const call = j.invoke_contract;
    if (!call?.contract_address || !call.function_name || !StrKey.isValidContract(call.contract_address)) return null;
    return { contract: call.contract_address, fn: call.function_name };
  }
  return null;
}

type Result = { ok: boolean; detail: string };

async function check(c: Claim): Promise<Result> {
  const k = c.check;
  switch (k.kind) {
    case "tests": {
      const re = new RegExp(k.pattern, "g");
      const sum = (text: string) => [...text.matchAll(re)].reduce((n, m) => n + Number(m[1]), 0);
      const recorded = sum(read(c.evidence));
      if (recorded !== c.value) return { ok: false, detail: `evidence records ${recorded}` };
      if (!runTests) return { ok: true, detail: `recorded in ${c.evidence}; --tests re-runs \`${k.command}\`` };
      // `pnpm -s verify` passes its silence on to the suites it starts, which then print nothing to count.
      const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !["npm_config_loglevel", "npm_config_reporter"].includes(key.toLowerCase())));
      const run = spawnSync(k.command, { cwd: ROOT, shell: true, encoding: "utf8", maxBuffer: 64 << 20, env });
      const passed = sum(`${run.stdout}${run.stderr}`);
      return run.status === 0 && passed === c.value
        ? { ok: true, detail: `re-ran \`${k.command}\`: ${passed} passed` }
        : { ok: false, detail: `re-ran \`${k.command}\`: exit ${run.status}, ${passed} passed` };
    }
    case "log": {
      const text = read(c.evidence);
      const steps = text.split("\n").filter((l) => /^\[\d+\]/.test(l)).length;
      const txs = hashes(text, /\b([0-9a-f]{64})\b/g);
      const problems = [
        ...(text.includes(k.passLine) ? [] : [`no "${k.passLine}" line`]),
        ...(steps === k.steps ? [] : [`${steps} steps, not ${k.steps}`]),
        ...(txs.length === k.transactions ? [] : [`${txs.length} transactions, not ${k.transactions}`]),
        ...(await allSucceeded(net(k.network), txs)),
      ];
      return problems.length ? { ok: false, detail: problems.join("; ") } : { ok: true, detail: `${steps} steps; ${txs.length}/${txs.length} transactions successful on ${k.network}` };
    }
    case "walkthrough": {
      const text = read(c.evidence);
      const txs = hashes(text, /\/tx\/([0-9a-f]{64})/g);
      const refusals = text.split("\n").filter((l) => l.includes("rejected:")).length;
      const problems = [
        ...(txs.length === k.transactions ? [] : [`${txs.length} transactions, not ${k.transactions}`]),
        ...(refusals === k.refusals ? [] : [`${refusals} refusals, not ${k.refusals}`]),
        ...(await allSucceeded(net(k.network), txs)),
      ];
      return problems.length ? { ok: false, detail: problems.join("; ") } : { ok: true, detail: `${txs.length}/${txs.length} successful on ${k.network}; ${refusals} refusals recorded` };
    }
    case "mainnet-ledger": {
      // evidence/mainnet/all-transactions.json: every transaction a project account signed on mainnet.
      const all = JSON.parse(read(c.evidence)) as { accounts: Record<string, string>; leftOut?: Record<string, number | string[]>; transactions: { hash: string; ledger: number; feeStroops: number; phase: string }[]; totalFeeStroops: number };
      const inFile = new Set(all.transactions.map((t) => t.hash));
      const problems: string[] = [];
      // Every transaction the other records name is in it.
      const named = [
        ...(JSON.parse(read("evidence/mainnet/fees.json")).transactions as { hash: string }[]).map((t) => t.hash),
        ...(JSON.parse(read("evidence/mainnet/browser-2026-12-24/transactions.json")).transactions as { hash: string }[]).map((t) => t.hash),
        ...hashes(read("evidence/mainnet/demo-2026-12-22.md"), /\/tx\/([0-9a-f]{64})/g),
      ];
      for (const h of named) if (!inFile.has(h)) problems.push(`${h.slice(0, 12)}… is in a record but not in ${c.evidence}`);
      const got = await transactions(net(k.network), all.transactions.map((t) => t.hash));
      let fees = 0;
      let calls = 0;
      // A recorded call ("lockbox advance()") must be what the transaction actually invoked (audit: verify depth).
      const d = file.deployments.mainnet;
      const ids: Record<string, string> = { lockbox: d.lockbox, factory: d.factory, USDC: net(k.network).usdc.sac };
      for (const t of all.transactions as unknown as { hash: string; ledger: number; feeStroops: number; contract: string | null; function: string | null }[]) {
        const h = got.get(t.hash);
        if (!h?.successful) { problems.push(`${t.hash.slice(0, 12)}… not successful`); continue; }
        if (h.ledger !== t.ledger || Number(h.fee_charged) !== t.feeStroops) { problems.push(`${t.hash.slice(0, 12)}… differs from Horizon`); continue; }
        fees += Number(h.fee_charged);
        if (t.function && t.contract && ids[t.contract]) {
          const call = invocation(h.envelope_xdr, net(k.network).passphrase);
          if (!call || call.contract !== ids[t.contract] || call.fn !== t.function) {
            problems.push(`${t.hash.slice(0, 12)}… recorded as ${t.contract}.${t.function}() but called ${call ? `${call.contract.slice(0, 6)}….${call.fn}()` : "no contract"}`);
          } else calls++;
        }
      }
      if (all.transactions.length !== c.value) problems.push(`${all.transactions.length} transactions, not ${c.value}`);
      if (fees !== all.totalFeeStroops) problems.push(`Horizon fees ${fees}, recorded ${all.totalFeeStroops}`);
      // And nothing a project account signed is missing from it.
      const complete = await unlisted(net(k.network), all);
      problems.push(...complete.problems);
      return problems.length ? { ok: false, detail: problems.join("; ") } : { ok: true, detail: `Horizon: ${all.transactions.length}/${all.transactions.length} successful at their recorded ledgers, ${calls} contract calls match the contract and function recorded, ${(fees / 1e7).toFixed(7)} XLM in fees; complete: ${complete.scanned} transactions signed by its ${Object.keys(all.accounts).length} accounts, all listed but ${complete.leftOut} declared left out` };
    }
    case "proof-page": {
      const want = proofJson();
      const have = read(c.evidence);
      return have === want ? { ok: true, detail: `${c.evidence} matches evidence/ (scripts/tools/proof-data.ts)` }
        : { ok: false, detail: `${c.evidence} is stale: run node scripts/tools/proof-data.ts` };
    }
    case "browser-runs": {
      // evidence/<ledger>: every transaction of the live runs, from Horizon; evidence/runs/: one record per run.
      const ledger = JSON.parse(read(c.evidence)) as { transactions: { hash: string; phase: string; signedWith: string; feeStroops: number; record?: string }[] };
      const runTx = ledger.transactions.filter((t) => t.phase === "run");
      const problems: string[] = [];
      const passed: string[] = [];
      const recorded = new Set<string>();
      let steps = 0;
      const records = readdirSync(resolve(ROOT, "evidence/runs")).filter((f) => f.includes(k.pattern)).sort();
      for (const name of k.runs as string[]) {
        const pass = records.filter((f) => f.includes(`-${name}-PASS.json`)).at(-1);
        if (!pass) { problems.push(`no PASS record for the ${name} run`); continue; }
        const r = JSON.parse(read(`evidence/runs/${pass}`)) as { result: string; passed: number; total: number };
        if (r.result !== "PASS" || r.passed !== r.total) problems.push(`${pass}: ${r.passed}/${r.total}`);
        passed.push(name);
        steps += r.passed;
      }
      for (const f of records) {
        const r = JSON.parse(read(`evidence/runs/${f}`)) as { steps: { tx?: string; alsoTx?: string[] }[] };
        for (const s of r.steps) for (const h of [s.tx, ...(s.alsoTx ?? [])]) if (h && /^[0-9a-f]{64}$/.test(h)) recorded.add(h);
      }
      const inLedger = new Set(runTx.map((t) => t.hash));
      for (const h of recorded) if (!inLedger.has(h)) problems.push(`${h.slice(0, 12)}… is in a run record but not in ${c.evidence}`);
      const got = await transactions(net(k.network), ledger.transactions.map((t) => t.hash));
      let fees = 0;
      for (const t of ledger.transactions) {
        const h = got.get(t.hash);
        if (!h?.successful) problems.push(`${t.hash.slice(0, 12)}… not successful on ${k.network}`);
        else if (Number(h.fee_charged) !== t.feeStroops) problems.push(`${t.hash.slice(0, 12)}… charged ${h.fee_charged}, recorded ${t.feeStroops}`);
        else fees += Number(h.fee_charged);
      }
      // One receipt per run transaction (evidence/<live>/receipts/<run>/NN-<function>.json), each matching Horizon.
      const dir = resolve(ROOT, dirname(c.evidence), "receipts");
      const receipts = readdirSync(dir).flatMap((r) => readdirSync(resolve(dir, r)).map((f) => JSON.parse(readFileSync(resolve(dir, r, f), "utf8"))));
      const byReceipt = new Map(receipts.map((r: any) => [r.hash, r]));
      for (const t of runTx) {
        const r: any = byReceipt.get(t.hash);
        const h = got.get(t.hash);
        if (!r) problems.push(`${t.hash.slice(0, 12)}… has no receipt`);
        else if (h && (r.ledger !== h.ledger || r.status !== "success" || r.signedBy !== h.source_account || r.feeXlm !== (Number(h.fee_charged) / 1e7).toFixed(7)))
          problems.push(`receipt for ${t.hash.slice(0, 12)}… differs from Horizon`);
      }
      if (receipts.length !== runTx.length) problems.push(`${receipts.length} receipts, not ${runTx.length}`);
      const varial = runTx.filter((t) => t.signedWith === "Varial").length;
      if (passed.length !== c.value) problems.push(`${passed.length} runs pass, not ${c.value}`);
      if (steps !== k.steps) problems.push(`${steps} steps pass, not ${k.steps}`);
      if (runTx.length !== k.transactions) problems.push(`${runTx.length} run transactions, not ${k.transactions}`);
      if (varial !== k.signedInWallet) problems.push(`${varial} signed in the wallet, not ${k.signedInWallet}`);
      if (fees !== k.feesStroops) problems.push(`Horizon total ${fees / 1e7} XLM, claimed ${k.feesStroops / 1e7}`);
      return problems.length ? { ok: false, detail: problems.join("; ") } : {
        ok: true,
        detail: `${passed.join(", ")} pass (${steps} steps); ${runTx.length} run transactions (${varial} signed in Varial, each with a receipt) and ${ledger.transactions.length - runTx.length} setup, all successful; ${(fees / 1e7).toFixed(7)} XLM`,
      };
    }
    case "fees": {
      const rec = JSON.parse(read(c.evidence)) as { transactions: { hash: string; feeStroops: number }[]; totalFeeStroops: number };
      const got = await transactions(net(k.network), rec.transactions.map((t) => t.hash));
      let total = 0;
      const problems: string[] = [];
      for (const t of rec.transactions) {
        const h = got.get(t.hash);
        if (!h) problems.push(`${t.hash.slice(0, 12)}… not found`);
        else if (Number(h.fee_charged) !== t.feeStroops) problems.push(`${t.hash.slice(0, 12)}… charged ${h.fee_charged}, recorded ${t.feeStroops}`);
        else total += Number(h.fee_charged);
      }
      if (rec.transactions.length !== k.transactions) problems.push(`${rec.transactions.length} transactions, not ${k.transactions}`);
      if (total !== c.value) problems.push(`Horizon total ${total / 1e7} XLM, claimed ${c.value / 1e7}`);
      return problems.length ? { ok: false, detail: problems.join("; ") } : { ok: true, detail: `Horizon: ${rec.transactions.length} transactions, ${(total / 1e7).toFixed(7)} XLM charged` };
    }
    case "contracts": {
      const problems: string[] = [];
      for (const [name, d] of Object.entries({ testnet: file.deployments.testnet, mainnet: file.deployments.mainnet })) {
        const n = net(name);
        const server = new rpc.Server(n.rpcUrl);
        const v = <T>(id: string, fn: string, args: any[] = []) => view<T>(server, n.passphrase, id, fn, args);
        if ((await v<boolean>(d.factory, "is_lockbox", [new Address(d.lockbox).toScVal()])) !== true) problems.push(`${name}: factory does not vouch for the lockbox`);
        if ((await v<boolean>(d.factory, "is_lockbox", [new Address(n.usdc.sac).toScVal()])) !== false) problems.push(`${name}: factory vouches for the USDC contract`);
        if ((await v<string>(d.lockbox, "usdc")) !== n.usdc.sac) problems.push(`${name}: lockbox pays in another token`);
        if (Number(await v<number>(d.lockbox, "max_advance_bps")) !== file.deployments.maxAdvanceBps) problems.push(`${name}: advance cap is not ${file.deployments.maxAdvanceBps} bps`);
      }
      return problems.length ? { ok: false, detail: problems.join("; ") } : { ok: true, detail: `RPC: is_lockbox true for the lockbox, false for USDC; usdc() is Circle's; cap ${file.deployments.maxAdvanceBps / 100}%` };
    }
    case "wasm": {
      const seen: string[] = [];
      for (const [name, d] of Object.entries({ testnet: file.deployments.testnet, mainnet: file.deployments.mainnet })) {
        const wasm = await new rpc.Server(net(name).rpcUrl).getContractWasmByContractId(d.lockbox);
        seen.push(createHash("sha256").update(wasm).digest("hex"));
      }
      const want = file.deployments.lockboxWasmSha256;
      return seen.every((h) => h === want)
        ? { ok: true, detail: `RPC: both lockboxes run wasm ${want.slice(0, 12)}…` }
        : { ok: false, detail: `wasm hashes ${seen.map((h) => h.slice(0, 12)).join(", ")}, expected ${want.slice(0, 12)}` };
    }
    case "hosted": {
      const problems: string[] = [];
      let standbys = 0;
      for (const [name, d] of Object.entries({ testnet: file.deployments.testnet, mainnet: file.deployments.mainnet })) {
        for (const [role, url] of [["primary", d.api], ["standby", d.standby]] as const) {
          if (!url) continue;
          const r = await fetch(`${url}/ready`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
          const h = await getJson(`${url}/health`).catch(() => null);
          if (r?.status !== 200) problems.push(`${name} ${role}: /ready answered ${r?.status ?? "nothing"}`);
          else if (h?.network !== name || h?.lockbox !== d.lockbox) problems.push(`${name} ${role}: /health serves another deployment`);
          else if ((h?.role ?? "primary") !== role) problems.push(`${name} ${role}: /health says it is the ${h?.role}`);
          else if (role === "standby" && (h?.peer?.url !== d.api.replace(/\/+$/, "") || h?.peer?.healthy !== true)) {
            problems.push(`${name} standby: watches ${h?.peer?.url ?? "nothing"} (healthy: ${h?.peer?.healthy}), not its primary ${d.api}`);
          } else if (role === "standby") standbys++;
        }
      }
      return problems.length
        ? { ok: false, detail: problems.join("; ") }
        : { ok: true, detail: `both primaries${standbys ? ` and ${standbys} standby${standbys === 1 ? "" : "s"}` : ""} /ready 200, each on its own network and lockbox` };
    }
    case "fleet-load": {
      // evidence: the deploy record; k.measure: the measurement. Spot-checks a sample on the chain, not all 600.
      const dep = JSON.parse(read(c.evidence)) as { network: string; factory: string; lockboxes: { lockbox: string; deployTx: string; invoiceTx?: string }[] };
      const m = JSON.parse(read(k.measure)) as { factory: string; summary: Record<string, any> };
      const n = net(dep.network);
      const s = m.summary;
      const problems: string[] = [];
      if (dep.lockboxes.length !== c.value) problems.push(`${dep.lockboxes.length} lockboxes recorded, not ${c.value}`);
      const distinct = new Set(dep.lockboxes.map((b) => b.lockbox)).size;
      if (distinct !== dep.lockboxes.length) problems.push(`only ${distinct} distinct lockboxes recorded`);
      if (m.factory !== dep.factory) problems.push("the measurement is of another factory");
      if (s.followed !== k.followed || s.waiting !== k.waiting) problems.push(`followed ${s.followed} / waiting ${s.waiting}, not ${k.followed} / ${k.waiting}`);
      if (s.probes !== s.probesServed || s.probes < k.probes) problems.push(`${s.probesServed} of ${s.probes} probes served`);
      if (s.servedAfterSeconds.max > k.maxServedSeconds) problems.push(`slowest probe ${s.servedAfterSeconds.max} s, over ${k.maxServedSeconds}`);
      if (s.passMs.p50 > k.maxPassMs) problems.push(`median pass ${s.passMs.p50} ms, over ${k.maxPassMs}`);
      const sample = Array.from({ length: 10 }, (_, i) => dep.lockboxes[Math.floor((i * dep.lockboxes.length) / 10)]!);
      const server = new rpc.Server(n.rpcUrl);
      for (const b of sample) {
        if ((await view<boolean>(server, n.passphrase, dep.factory, "is_lockbox", [new Address(b.lockbox).toScVal()])) !== true) problems.push(`factory does not vouch for ${b.lockbox.slice(0, 8)}…`);
      }
      problems.push(...(await allSucceeded(n, sample.map((b) => b.deployTx))));
      return problems.length
        ? { ok: false, detail: problems.join("; ") }
        : { ok: true, detail: `${dep.lockboxes.length} recorded; RPC: the factory vouches for 10 sampled, their deploys successful; ${s.followed} followed, ${s.waiting} waiting, median pass ${s.passMs.p50} ms, ${s.probesServed}/${s.probes} probes served in ≤ ${s.servedAfterSeconds.max} s` };
    }
    case "failover": {
      // evidence: the browser run made with the primary down; k.events: the standby's takeover log.
      const text = read(c.evidence);
      const events = read(k.events);
      const steps = text.split("\n").filter((l) => /^\[\d+\]/.test(l)).length;
      const txs = hashes(text, /\b([0-9a-f]{64})\b/g);
      const sweeps = hashes(events, /sweep\(\) paid .* tx ([0-9a-f]{64})/g);
      const problems = [
        ...(text.includes("web e2e: PASS") ? [] : ["the run did not pass"]),
        ...(steps === c.value ? [] : [`${steps} steps, not ${c.value}`]),
        ...(/this keeper takes over/.test(events) ? [] : ["no takeover recorded"]),
        ...(/this keeper stands down/.test(events) ? [] : ["no stand-down recorded"]),
        // In order: the takeover, then the standby's sweep, then the stand-down.
        ...(events.search(/takes over/) < events.search(/sweep\(\) paid/) && events.search(/sweep\(\) paid/) < events.search(/stands down/) ? [] : ["takeover, sweep and stand-down are out of order"]),
        ...(sweeps.length ? [] : ["no sweep by the standby recorded"]),
        ...(await allSucceeded(net(k.network), [...txs, ...sweeps])),
      ];
      return problems.length
        ? { ok: false, detail: problems.join("; ") }
        : { ok: true, detail: `${steps} steps; ${txs.length} transactions and the standby's ${sweeps.length} sweep successful on ${k.network}; takeover and stand-down recorded` };
    }
    default:
      return { ok: false, detail: `unknown check kind ${k.kind}` };
  }
}

let failed = 0;
for (const c of file.claims) {
  const r = await check(c).catch((e: Error) => ({ ok: false, detail: e.message }));
  if (!r.ok) failed++;
  console.log(`${r.ok ? "✔" : "✘"} ${c.claim}\n    ${r.detail}`);
}
console.log(failed ? `\n${failed} of ${file.claims.length} claims do not hold.` : `\nAll ${file.claims.length} claims hold.`);
process.exit(failed ? 1 : 0);
