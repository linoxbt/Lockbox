// Measures an indexer following a large fleet (D-080), against the load factory fleet-load.ts deployed on testnet.
//
//   node scripts/tools/fleet-measure.ts --api http://localhost:8790 --minutes 15 --probes 12
//
// While it runs: /health every 10 s (fleet followed/ready/waiting, each pass's time and RPC calls, the primary's poll
// cadence), and every so often a latency probe: a new invoice in a followed lockbox (signed with that business's key
// from .local/fleet-load/state.json), timed from the transaction's confirmation to the moment the indexer serves it.
// Testnet only. Writes evidence/testnet/fleet-load-<date>/measure.json.
import { randomBytes } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Address, Keypair, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { invoke } from "@lockbox/core";

const ROOT = resolve(import.meta.dirname, "../..");
const { values: a } = parseArgs({
  options: {
    api: { type: "string", default: "http://localhost:8790" },
    minutes: { type: "string", default: "15" },
    probes: { type: "string", default: "12" },
    started: { type: "string" }, // when the indexer was started (ISO), for time-to-ready
    out: { type: "string" },
  },
});
const API = a.api!.replace(/\/+$/, "");
const PASSPHRASE = "Test SDF Network ; September 2015";
const server = new rpc.Server("https://soroban-testnet.stellar.org");
const state = JSON.parse(readFileSync(resolve(ROOT, ".local/fleet-load/state.json"), "utf8")) as {
  funder: string; factory: string; boxes: { business: string; secret: string; lockbox?: string }[];
};
const log = (m: string) => console.log(`${new Date().toISOString().slice(11, 19)} ${m}`);
const get = async <T>(path: string): Promise<T> => {
  const r = await fetch(API + path, { signal: AbortSignal.timeout(15_000) });
  if (!r.ok) throw new Error(`${path}: HTTP ${r.status}`);
  return r.json() as Promise<T>;
};

type Health = {
  network: string; lockbox: string; ready: boolean; lagLedgers: number | null; lastPoll?: { at: string };
  fleet: { followed: number; ready: number; failing: number; waiting: number; max: number; lastPass: { at: string; ms: number; calls: number; batched: number; solo: number } } | null;
};
const h0 = await get<Health>("/health");
if (h0.network !== "testnet") { console.error("fleet-measure runs against a testnet indexer only"); process.exit(2); }

const t0 = Date.now();
const until = t0 + Number(a.minutes) * 60_000;
const samples: { at: string; followed: number; ready: number; failing: number; waiting: number; primaryLag: number | null; pass: Health["fleet"] extends infer F ? F extends { lastPass: infer P } ? P : never : never }[] = [];
const primaryPolls: number[] = [];
const probes: { lockbox: string; tx: string; confirmedAt: string; servedAfterMs: number | null }[] = [];
let firstAllReadyAt: string | null = null;

async function sample(): Promise<void> {
  try {
    const h = await get<Health>("/health");
    if (!h.fleet) throw new Error("this indexer follows no fleet");
    samples.push({ at: new Date().toISOString(), followed: h.fleet.followed, ready: h.fleet.ready, failing: h.fleet.failing, waiting: h.fleet.waiting, primaryLag: h.lagLedgers, pass: h.fleet.lastPass });
    if (h.lastPoll?.at) { const t = Date.parse(h.lastPoll.at); if (!primaryPolls.includes(t)) primaryPolls.push(t); }
    if (!firstAllReadyAt && h.fleet.followed > 0 && h.fleet.ready === h.fleet.followed) firstAllReadyAt = new Date().toISOString();
    log(`followed ${h.fleet.followed} ready ${h.fleet.ready} waiting ${h.fleet.waiting} failing ${h.fleet.failing} | pass ${h.fleet.lastPass.ms} ms, ${h.fleet.lastPass.calls} calls (${h.fleet.lastPass.batched} batched, ${h.fleet.lastPass.solo} solo) | primary lag ${h.lagLedgers}`);
  } catch (e) { log(`health: ${e instanceof Error ? e.message : e}`); }
}

async function probe(): Promise<void> {
  const followed = new Set((await get<{ lockbox: string }[]>("/lockboxes")).map((x) => x.lockbox));
  const pool = state.boxes.filter((b) => b.lockbox && followed.has(b.lockbox) && b.lockbox !== h0.lockbox);
  const b = pool[Math.floor(Math.random() * pool.length)];
  if (!b?.lockbox) { log("probe: no followed lockbox"); return; }
  const before = (await get<unknown[]>(`/l/${b.lockbox}/invoices`)).length;
  const due = BigInt(Math.floor(Date.now() / 1000) + 30 * 86400);
  const sent = await invoke(server, PASSPHRASE, Keypair.fromSecret(b.secret), b.lockbox, "create_invoice", [
    nativeToScVal(10_000_000n, { type: "i128" }), nativeToScVal(due, { type: "u64" }),
    Address.fromString(state.funder).toScVal(), nativeToScVal(randomBytes(32)),
  ]);
  const confirmed = Date.now();
  let served: number | null = null;
  while (Date.now() - confirmed < 120_000) {
    const now = (await get<unknown[]>(`/l/${b.lockbox}/invoices`)).length;
    if (now > before) { served = Date.now() - confirmed; break; }
    await new Promise((r) => setTimeout(r, 1000));
  }
  probes.push({ lockbox: b.lockbox, tx: sent.hash, confirmedAt: new Date(confirmed).toISOString(), servedAfterMs: served });
  log(`probe ${b.lockbox.slice(0, 8)}: invoice ${sent.hash.slice(0, 10)} served ${served === null ? "NOT within 120 s" : `${(served / 1000).toFixed(1)} s`} after confirmation`);
}

const probeEvery = Math.max(30_000, (until - t0) / Math.max(1, Number(a.probes)));
let nextProbe = t0 + 60_000;
while (Date.now() < until) {
  await sample();
  if (Date.now() >= nextProbe) {
    nextProbe += probeEvery;
    try { await probe(); } catch (e) { log(`probe failed: ${e instanceof Error ? e.message : e}`); }
  }
  await new Promise((r) => setTimeout(r, 10_000));
}

const pct = (xs: number[], p: number) => { if (!xs.length) return null; const s = [...xs].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(p * (s.length - 1)))]; };
const steady = samples.filter((s) => s.ready === s.followed && s.followed > 0);
const passMs = steady.map((s) => s.pass.ms), calls = steady.map((s) => s.pass.calls);
const served = probes.map((p) => p.servedAfterMs).filter((x): x is number => x !== null);
const gaps = primaryPolls.slice(1).map((t, i) => t - (primaryPolls[i] as number));
const last = samples.at(-1);
const summary = {
  followed: last?.followed ?? null, waiting: last?.waiting ?? null, max: (await get<Health>("/health")).fleet?.max ?? null,
  indexerStarted: a.started ?? null, allReadyFirstSeenAt: firstAllReadyAt,
  secondsToAllReady: a.started && firstAllReadyAt ? Math.round((Date.parse(firstAllReadyAt) - Date.parse(a.started)) / 1000) : null,
  steadySamples: steady.length,
  passMs: { p50: pct(passMs, 0.5), p95: pct(passMs, 0.95), max: pct(passMs, 1) },
  rpcCallsPerPass: { p50: pct(calls, 0.5), max: pct(calls, 1) },
  probes: probes.length, probesServed: served.length,
  servedAfterSeconds: { p50: (pct(served, 0.5) ?? 0) / 1000, p95: (pct(served, 0.95) ?? 0) / 1000, max: (pct(served, 1) ?? 0) / 1000 },
  primaryPollGapSeconds: { p50: (pct(gaps, 0.5) ?? 0) / 1000, max: (pct(gaps, 1) ?? 0) / 1000 },
  failingAtEnd: last?.failing ?? null,
};
const day = new Date().toISOString().slice(0, 10);
const out = resolve(ROOT, a.out ?? `evidence/testnet/fleet-load-${day}/measure.json`);
mkdirSync(resolve(out, ".."), { recursive: true });
writeFileSync(out, JSON.stringify({ network: "testnet", api: API.startsWith("http://localhost") ? "local indexer" : API, factory: state.factory, primary: h0.lockbox, from: new Date(t0).toISOString(), to: new Date().toISOString(), summary, probes, samples }, null, 1) + "\n");
log(`wrote ${out}`);
console.log(JSON.stringify(summary, null, 1));
