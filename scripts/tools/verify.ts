// Re-checks every number in the README's results table against its source.
//
//   pnpm verify           the chain (Horizon, Stellar RPC) and the hosted backends
//   pnpm verify --tests   also re-runs both test suites and counts what passes
//
// The claims and the records they come from are in evidence/ (evidence/README.md).
// Exits 1 if any claim does not hold. Read-only: it signs and sends nothing.

import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Address, rpc } from "@stellar/stellar-sdk";
import { MAINNET, TESTNET, view, type Network } from "@lockbox/core";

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
      for (const [name, d] of Object.entries({ testnet: file.deployments.testnet, mainnet: file.deployments.mainnet })) {
        const r = await fetch(`${d.api}/ready`, { signal: AbortSignal.timeout(30_000) }).catch(() => null);
        const h = await getJson(`${d.api}/health`).catch(() => null);
        if (r?.status !== 200) problems.push(`${name}: /ready answered ${r?.status ?? "nothing"}`);
        else if (h?.network !== name || h?.lockbox !== d.lockbox) problems.push(`${name}: /health serves another deployment`);
      }
      return problems.length ? { ok: false, detail: problems.join("; ") } : { ok: true, detail: "both /ready 200, each on its own network and lockbox" };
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
