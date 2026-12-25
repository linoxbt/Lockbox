// Lockbox indexer + keeper.
//
//   node src/main.ts                  poll forever, run the keeper, serve the API
//   node src/main.ts --once           one poll + one keeper pass, print a summary, exit
//   node src/main.ts --backfill-gap   re-read every recorded history gap from an RPC that still keeps it, then exit
//                    [--lockbox C…]   a fleet lockbox's history instead of the primary's
//                    [--archive-rpc URL]   the RPC to read from (default INDEXER_ARCHIVE_RPC_URL, then RPC_URL)
//   node src/main.ts --clear-gap      exit 0 if no gap is open; refuses while one is (backfill it first)
//   node src/main.ts --force-clear-gap  marks every open gap repaired WITHOUT restoring it (the operator vouches)
//   flags: --no-keeper  --no-api  --db <path>  --port <n>  --interval <ms>
//
// Reads ../.env (written by scripts/deploy.sh).

import { existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Keypair, nativeToScVal, rpc, StrKey } from "@stellar/stellar-sdk";
import { cursorLedger, fromStroops, invoke, resolveNetwork, toStroops, view } from "@lockbox/core";
import { Store } from "./db.ts";
import { Ingestor } from "./ingest.ts";
import { ActivityGate, DEFAULT_BUDGET, Keeper, rpcKeeperChain, rpcTxLookup, settlePending, SpendBudget } from "./keeper.ts";
import { PeerWatch } from "./peer.ts";
import { startApi } from "./api.ts";
import { Fleet, type MemberInfo } from "./fleet.ts";
import { Backups, restore, type BackupTarget } from "./backup.ts";
import { reconcile, repayTxs } from "./status.ts";
import { liveUntilFromRpc, retiredInvoices, runUpkeep, type UpkeepResult } from "./upkeep.ts";
import { redactArg, redactUrls } from "./redact.ts";
import { refreshInvoices, resolveMissingInvoices } from "./invoices.ts";

// A crash is reported with every URL cut to its origin (redact.ts), so a key in the RPC's or the backup host's
// URL never reaches the log. Registered before the first network call.
for (const ev of ["uncaughtException", "unhandledRejection"] as const) {
  process.on(ev, (e) => {
    console.error(`fatal (${ev}):`, redactArg(e));
    process.exit(1);
  });
}

const ROOT = resolve(import.meta.dirname, "../..");
const { values: opt } = parseArgs({
  options: {
    once: { type: "boolean", default: false },
    "clear-gap": { type: "boolean", default: false },
    "force-clear-gap": { type: "boolean", default: false },
    "backfill-gap": { type: "boolean", default: false },
    lockbox: { type: "string" }, // with a gap command: a fleet lockbox
    "archive-rpc": { type: "string" },
    "no-keeper": { type: "boolean", default: false },
    "no-api": { type: "boolean", default: false },
    db: { type: "string" }, // default: .local/indexer-<LOCKBOX_ID>.sqlite
    port: { type: "string", default: process.env.PORT ?? process.env.INDEXER_PORT ?? "8787" },
    interval: { type: "string", default: "5000" },
  },
});

// LOCKBOX_ENV_FILE picks another file (e.g. .env.mainnet, written by
// `LOCKBOX_NETWORK=mainnet scripts/deploy.sh`); variables already set win.
const envFile = resolve(ROOT, process.env.LOCKBOX_ENV_FILE ?? ".env");
if (existsSync(envFile)) process.loadEnvFile(envFile);
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} missing: run scripts/deploy.sh first (it writes .env)`);
  return v;
};
const int = (name: string, raw: string, min: number, max: number) => {
  if (!/^\d+$/.test(raw) || Number(raw) < min || Number(raw) > max) throw new Error(`${name} must be an integer in ${min}..${max}, got ${raw}`);
  return Number(raw);
};
/** An XLM amount from the environment (up to 7 decimals), in stroops; a clear startup error otherwise. */
const xlmEnv = (name: string, dflt: bigint, min = 0n): bigint => {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return dflt;
  let v: bigint;
  try { v = toStroops(raw); } catch { throw new Error(`${name} must be an XLM amount such as 5 or 0.25, got ${raw}`); }
  if (v < min) throw new Error(`${name} must be at least ${fromStroops(min)}, got ${raw}`);
  return v;
};
const contractId = (k: string) => {
  const v = need(k);
  if (!StrKey.isValidContract(v)) throw new Error(`${k} is not a contract id: ${v}`);
  return v;
};
const cfg = {
  rpcUrl: need("RPC_URL"),
  passphrase: need("NETWORK_PASSPHRASE"),
  usdcSac: contractId("USDC_SAC"),
  lockbox: contractId("LOCKBOX_ID"),
  deployLedger: int("DEPLOY_LEDGER", need("DEPLOY_LEDGER"), 1, 2 ** 32 - 1),
  // Optional: with it, the keeper also renews the factory's record of this lockbox (upkeep.ts).
  factory: process.env.FACTORY_ID ? contractId("FACTORY_ID") : null,
};
// Testnet unless LOCKBOX_NETWORK=mainnet opts in (D-051).
const net = resolveNetwork(cfg.passphrase, process.env.LOCKBOX_NETWORK);
if (!/^https:\/\//.test(cfg.rpcUrl)) throw new Error(redactUrls(`RPC_URL must be https: ${cfg.rpcUrl}`));
if (net.name === "testnet" && /mainnet|pubnet/i.test(cfg.rpcUrl)) throw new Error(redactUrls(`RPC_URL looks like a mainnet endpoint: ${cfg.rpcUrl}`));
// The lockbox only ever holds Circle's USDC on its network: a SAC from the other network is a config error.
if (cfg.usdcSac !== net.usdc.sac) throw new Error(`USDC_SAC ${cfg.usdcSac} is not ${net.label}'s USDC (${net.usdc.sac})`);
const port = int("--port", opt.port!, 1, 65535);
const interval = int("--interval", opt.interval!, 500, 600_000);
// Validated once, at startup: a typo is an error, not NaN or a negative limit (audit, Dec 25).
const fleetMax = process.env.INDEXER_FLEET_MAX ? int("INDEXER_FLEET_MAX", process.env.INDEXER_FLEET_MAX, 1, 100_000) : undefined;
const minSweep = process.env.KEEPER_MIN_SWEEP ? BigInt(int("KEEPER_MIN_SWEEP", process.env.KEEPER_MIN_SWEEP, 0, 2 ** 53 - 1)) : undefined;
// The keeper's fee budget (keeper.ts): per transaction, per UTC day, per lockbox per day.
const budgetLimits = {
  maxTxFee: xlmEnv("KEEPER_MAX_TX_FEE_XLM", DEFAULT_BUDGET.maxTxFee, 100n),
  daily: xlmEnv("KEEPER_DAILY_BUDGET_XLM", DEFAULT_BUDGET.daily),
  perLockboxDaily: xlmEnv("KEEPER_LOCKBOX_DAILY_XLM", DEFAULT_BUDGET.perLockboxDaily),
  maxRenewFee: xlmEnv("KEEPER_MAX_RENEW_FEE_XLM", DEFAULT_BUDGET.maxRenewFee, 100n),
};
const gapCommand = opt["backfill-gap"] || opt["clear-gap"] || opt["force-clear-gap"];
if (opt.lockbox && !gapCommand) throw new Error("--lockbox goes with --backfill-gap, --clear-gap or --force-clear-gap");
if (opt.lockbox && !StrKey.isValidContract(opt.lockbox)) throw new Error(`--lockbox is not a contract id: ${opt.lockbox}`);

// Every RPC call gives up after 30 s, so a hung request can't stall the loops.
const server = new rpc.Server(cfg.rpcUrl, { timeout: 30_000 });
// The URL check above is a name check; ask the server which network it serves.
const network = await server.getNetwork();
if (network.passphrase !== net.passphrase) throw new Error(`RPC ${redactUrls(cfg.rpcUrl)} serves "${network.passphrase}", not ${net.label}: refusing to run`);
const dbPath = opt.db ?? process.env.INDEXER_DB ??
  resolve(process.env.INDEXER_DATA_DIR ?? resolve(ROOT, ".local"), `indexer-${cfg.lockbox}.sqlite`);
// Every log line goes through redactArg: no URL in a log keeps its path or query, where API keys live.
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a.map(redactArg));

/** An https RPC on this network, or a startup error. */
async function rpcOn(url: string, what: string): Promise<rpc.Server> {
  if (!/^https:\/\//.test(url)) throw new Error(redactUrls(`${what} must be https: ${url}`));
  const s = new rpc.Server(url, { timeout: 30_000 });
  const n = await s.getNetwork();
  if (n.passphrase !== net.passphrase) throw new Error(`${what} ${redactUrls(url)} serves "${n.passphrase}", not ${net.label}`);
  return s;
}

// ------------------------------------------------------------ history gaps (D-022, audit Dec 25)
//
// A gap means ledgers the indexer never saw (it was down longer than RPC keeps events, ~7 days, or the lockbox is
// older than that). The checklist refuses every invoice while one is open. Repair: --backfill-gap re-reads each
// gap's range from an RPC that still keeps it (an archive RPC), stores what it finds, brings the invoices it touched
// up to the contract's state, and only then marks that gap repaired. --clear-gap refuses while any gap is open;
// --force-clear-gap marks them repaired without reading anything, for an operator who restored the range another way.
if (gapCommand) {
  const dataDir = dirname(dbPath);
  let path = dbPath;
  let lockbox = cfg.lockbox;
  let deployLedger = cfg.deployLedger;
  if (opt.lockbox && opt.lockbox !== cfg.lockbox) {
    lockbox = opt.lockbox;
    path = resolve(dataDir, `indexer-${lockbox}.sqlite`);
    // Its deploy ledger, from the fleet's list when it is there (else the primary's, the earliest possible).
    const registry = cfg.factory ? resolve(dataDir, `fleet-${cfg.factory}.sqlite`) : null;
    if (registry && existsSync(registry)) {
      const reg = new Store(registry, cfg.factory!);
      for (const k of ["members", "waiting", "broken"]) {
        try {
          const found = (JSON.parse(reg.getMeta(k) ?? "[]") as MemberInfo[]).find((m) => m.lockbox === lockbox);
          if (found) deployLedger = found.deployLedger;
        } catch { /* unreadable list: keep the default */ }
      }
      reg.close();
    }
  }
  if (!existsSync(path)) {
    console.error(`no history for ${lockbox} at ${path}`);
    process.exit(1);
  }
  const target = new Store(path, lockbox);
  if (target.getMeta("lockbox") && target.getMeta("lockbox") !== lockbox) throw new Error(`${path} indexes ${target.getMeta("lockbox")}, not ${lockbox}`);
  const open = target.gaps({ open: true });
  const show = (g: { from: number; to: number; why: string }) => `ledgers ${g.from}-${g.to} (${g.why})`;
  let code = 0;
  if (!open.length) {
    console.log(`${lockbox}: no open history gap`);
  } else if (opt["force-clear-gap"]) {
    const by = `forced by operator at ${new Date().toISOString()}: history NOT restored by the indexer`;
    console.error("!".repeat(100));
    console.error(`!! FORCE-CLEARING ${open.length} HISTORY GAP(S) OF ${lockbox} WITHOUT RESTORING THEM.`);
    console.error("!! The pre-advance checklist will vouch for invoices whose payments in these ledgers were never read.");
    console.error("!! Only do this if the ranges were restored another way (a backup of this database that covers them).");
    for (const g of open) {
      target.repairGap(g.id, by);
      console.error(`!! cleared: ${show(g)}`);
    }
    console.error("!".repeat(100));
  } else if (opt["clear-gap"]) {
    console.error(`${lockbox}: refusing to clear ${open.length} open history gap(s); nothing has restored them:`);
    for (const g of open) console.error(`  ${show(g)}`);
    console.error("Run --backfill-gap with an RPC that keeps these ledgers (--archive-rpc or INDEXER_ARCHIVE_RPC_URL),");
    console.error("or, if you restored them another way, --force-clear-gap.");
    code = 1;
  } else {
    const archiveUrl = opt["archive-rpc"] ?? process.env.INDEXER_ARCHIVE_RPC_URL ?? cfg.rpcUrl;
    const archive = await rpcOn(archiveUrl, "the archive RPC");
    const origin = redactUrls(archiveUrl);
    const ingestor = new Ingestor(server, target, { usdcSac: cfg.usdcSac, lockbox, deployLedger });
    for (const g of open) {
      try {
        const r = await ingestor.backfill(archive, g);
        const n = await refreshInvoices({ server, passphrase: cfg.passphrase, lockbox }, target, r.touched);
        target.repairGap(g.id, `backfill from ${origin}`);
        console.log(`repaired ${show(g)}: ${r.pages} page(s), +${r.inflows} inflows, +${r.outflows} outflows, +${r.events} lockbox events, ${n} invoice(s) refreshed`);
      } catch (e) {
        code = 1;
        console.error(`not repaired, ${show(g)}: ${redactUrls(e instanceof Error ? e.message : String(e))}`);
      }
    }
    const left = target.gaps({ open: true }).length;
    console.log(left ? `${left} gap(s) still open` : `${lockbox}: every history gap is repaired`);
    if (left) console.log("A running indexer shows the change on its next poll; restart it to be sure.");
  }
  target.close();
  process.exit(code);
}

// Optional off-box copy of the history (backup.ts), for hosts without a disk.
const backupTarget: BackupTarget | null = process.env.INDEXER_BACKUP_URL
  ? { url: process.env.INDEXER_BACKUP_URL, authorization: process.env.INDEXER_BACKUP_AUTHORIZATION || undefined }
  : null;
if (backupTarget) {
  if (!/^https:\/\//.test(backupTarget.url)) throw new Error("INDEXER_BACKUP_URL must be https");
  if (await restore(backupTarget, dbPath)) log(`restored the history from the backup into ${dbPath}`);
}

let store = new Store(dbPath, cfg.lockbox);
// A new deployment starts a new history: never mix two lockboxes' (or tokens') cursors.
const mismatch = (store.getMeta("lockbox") && store.getMeta("lockbox") !== cfg.lockbox)
  ? `indexes lockbox ${store.getMeta("lockbox")}, not ${cfg.lockbox}`
  : (store.getMeta("usdcSac") && store.getMeta("usdcSac") !== cfg.usdcSac)
    ? `follows token ${store.getMeta("usdcSac")}, not ${cfg.usdcSac}`
    : null;
let backupsAllowed = !!backupTarget;
if (mismatch) {
  if (!backupTarget) throw new Error(`${dbPath} ${mismatch}: delete it or pass --db`);
  // A backup from another deployment: index this one from scratch, but never
  // overwrite that backup (it may be the only copy of its history). Point
  // INDEXER_BACKUP_URL at a new object to back this deployment up.
  log(`the backup ${mismatch}: starting a new history; backups are OFF until INDEXER_BACKUP_URL names a new object`);
  backupsAllowed = false;
  store.close();
  for (const f of [dbPath, `${dbPath}-wal`, `${dbPath}-shm`]) rmSync(f, { force: true });
  store = new Store(dbPath, cfg.lockbox);
}
store.setMeta("lockbox", cfg.lockbox);
store.setMeta("usdcSac", cfg.usdcSac);

const backups = backupTarget && backupsAllowed ? new Backups(backupTarget, store, dbPath) : null;

const ingestor = new Ingestor(server, store, cfg);
// A mainnet keeper spends real XLM on fees: it needs the same explicit opt-in as the mainnet scripts (audit S7).
if (net.name === "mainnet" && !opt["no-keeper"] && process.env.CONFIRM_MAINNET !== "yes") {
  throw new Error("mainnet keeper: set CONFIRM_MAINNET=yes to let it pay fees, or pass --no-keeper");
}
// A standby (INDEXER_ROLE=standby) serves the same API as its peer and keeps its keeper idle while the peer's is
// healthy, taking over after INDEXER_TAKEOVER_SECONDS (default 180) of the peer failing (D-080).
const role = process.env.INDEXER_ROLE || "primary";
if (role !== "primary" && role !== "standby") throw new Error(`INDEXER_ROLE must be primary or standby, got ${role}`);
const peerUrl = process.env.INDEXER_PEER_URL || "";
if (role === "standby") {
  if (!peerUrl) throw new Error("INDEXER_ROLE=standby needs INDEXER_PEER_URL, the primary indexer's URL");
  if (!/^https:\/\//.test(peerUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(peerUrl)) throw new Error("INDEXER_PEER_URL must be https (or http://localhost)");
}
const peer = role === "standby"
  ? new PeerWatch(peerUrl, { expect: { network: net.name, lockbox: cfg.lockbox }, takeoverMs: int("INDEXER_TAKEOVER_SECONDS", process.env.INDEXER_TAKEOVER_SECONDS || "180", 30, 86_400) * 1000 })
  : null;
let peerCheckedMs = 0;
/** Whether this indexer's keeper may work now: always on a primary; on a standby, only while the peer is down. */
async function keeperOnDuty(): Promise<boolean> {
  if (!peer) return true;
  if (Date.now() - peerCheckedMs >= 30_000) {
    peerCheckedMs = Date.now();
    const was = peer.keeperActive();
    await peer.check();
    if (peer.keeperActive() !== was) log(peer.keeperActive() ? `standby: peer ${peerUrl} is down (${peer.status().lastError}); this keeper takes over` : `standby: peer ${peerUrl} is back; this keeper stands down`);
  }
  return peer.keeperActive();
}

// One budget for every fee the keeper key pays, kept in the primary's database so a restart doesn't reset the day.
const budget = new SpendBudget(store, budgetLimits, Date.now, log);
const keeper = opt["no-keeper"]
  ? null
  : new Keeper(rpcKeeperChain(server, cfg.passphrase, Keypair.fromSecret(need("KEEPER_SECRET")), cfg.lockbox, { maxFee: budgetLimits.maxTxFee }), {
    minSweep, budget, lockbox: cfg.lockbox,
  });

// Every other lockbox the factory deploys, each in its own file beside the primary's (fleet.ts, D-074).
// INDEXER_FLEET=off follows the primary only.
// The keeper pays fees for whatever lockboxes it sweeps and renews, and anyone can deploy one. On mainnet that is real
// XLM spent for strangers, so the fleet's sweeps and upkeep are off there unless INDEXER_FLEET_KEEPER=on; sweep() is
// open to anyone, so a lender can still trigger their own (audit, Dec 25).
const fleetKeeper = process.env.INDEXER_FLEET_KEEPER ? process.env.INDEXER_FLEET_KEEPER === "on" : net.name !== "mainnet";
// An RPC that keeps older ledgers: the fleet repairs gaps in its factory scan from it (the CLI's --backfill-gap uses
// it for lockbox histories).
const archive = process.env.INDEXER_ARCHIVE_RPC_URL ? await rpcOn(process.env.INDEXER_ARCHIVE_RPC_URL, "INDEXER_ARCHIVE_RPC_URL") : null;
const fleet = cfg.factory && process.env.INDEXER_FLEET !== "off"
  ? new Fleet(server, {
    passphrase: cfg.passphrase, usdcSac: cfg.usdcSac, factory: cfg.factory, primary: cfg.lockbox, dataDir: dirname(dbPath),
    startLedger: cfg.deployLedger, keeperSecret: keeper && fleetKeeper ? need("KEEPER_SECRET") : null,
    minSweep, max: fleetMax, budget, archive, keeperState: peer ? () => (peer.keeperActive() ? "on" : "standby") : undefined,
  }, log)
  : null;
let primaryBusiness: string | null = null;
try { primaryBusiness = String(await view<string>(server, cfg.passphrase, cfg.lockbox, "business")); } catch { /* listed without it */ }
if (backups && fleet) {
  // One backup URL holds one file: the fleet's histories (one file per lockbox) and its registry are not in it. On a
  // host without a disk they are rebuilt after a restart: the factory scan finds the lockboxes again and each history
  // is re-read from its deploy ledger, with a recorded gap (checklist refuses) where RPC no longer keeps it.
  log("backup: only the primary lockbox's history is backed up; the fleet's are rebuilt from RPC after a restart (gaps recorded)");
}
// Behind a proxy every request comes from the proxy's address unless the header naming the client is read: one
// shared bucket for everyone. Railway is detected (it sets X-Real-IP); other hosts must say which header to read.
const clientIpHeader = process.env.INDEXER_CLIENT_IP_HEADER || (process.env.RAILWAY_ENVIRONMENT ? "x-real-ip" : undefined);
if (process.env.PORT && !clientIpHeader && !opt["no-api"]) {
  log("warning: PORT is set (a hosted service?) but INDEXER_CLIENT_IP_HEADER is not: behind a proxy every client shares one rate-limit bucket; set it to the header your proxy writes (e.g. x-real-ip)");
}

/** Finds new lockboxes and polls every one; never fails the primary's tick. */
async function fleetTick(): Promise<void> {
  if (!fleet) return;
  try {
    const added = await fleet.discover();
    if (added) log(`fleet: ${added} new lockbox${added === 1 ? "" : "es"}, ${fleet.members.size} followed`);
  } catch (e) {
    log("fleet: factory scan failed, retrying:", publicError(e instanceof Error ? e.message : String(e)));
  }
  await fleet.poll();
}
/**
 * Below this much spendable XLM (the balance less the reserves the network locks) the keeper can't pay many more
 * fees: shown on /health and logged. A sweep costs about 0.001 XLM, so on mainnet 0.5 XLM spendable still pays for
 * hundreds of sweeps (D-057: 1.5 XLM in all, 1 XLM of it locked); a testnet keeper is funded with thousands by
 * Friendbot, so 4 XLM there means something has drained it.
 */
const KEEPER_LOW_XLM = net.name === "mainnet" ? 5_000_000n : 40_000_000n;
const chainCtx = { server, passphrase: cfg.passphrase, lockbox: cfg.lockbox };
const txLookup = rpcTxLookup(server);

const state = {
  ready: false,
  lastPoll: { at: "", latestLedger: 0 },
  lastSuccessMs: 0,
  lastError: null as string | null,
  keeperXlm: null as string | null,
  keeperXlmSpendable: null as string | null,
  keeperLastRunAt: null as string | null,
  keeperLastError: null as string | null,
  keeperFailingSince: null as string | null,
  upkeepCheckedMs: 0,
  upkeep: null as (Omit<UpkeepResult, "extended"> & { at: string; extended: number; lastError: string | null }) | null,
  lastBackup: null as string | null,
};

/**
 * One keeper pass. Returns false when it was skipped (nothing changed in the last minute), so the caller doesn't
 * report a skipped pass as a healthy run. A pass that throws leaves the activity marker unset, so the next pass runs
 * again instead of being skipped as "nothing changed" (audit B1). The XLM balance is read either way, so a keeper
 * that fails because it ran out of fees shows the low balance.
 */
const keeperGate = new ActivityGate();
async function runKeeper(): Promise<boolean> {
  if (!keeper) return false;
  // Only simulate when something changed, or once a minute as a backstop.
  if (!keeperGate.start(store.version)) return false;
  try {
    // Pending sweeps: landed (paid or not), failed, or never applied (audit, Dec 25).
    await settlePending(store, txLookup);
    const out = await keeper.run();
    if (out.kind === "swept" && out.paid === 0n) {
      // Landed, but another account swept first: the fee bought nothing (audit B8).
      store.addKeeperRun(out.hash, out.ledger, 0n, "noop");
      log(`keeper: sweep() landed but paid nothing (someone else swept first), tx ${out.hash}`);
    } else if (out.kind === "swept") {
      store.addKeeperRun(out.hash, out.ledger, out.paid);
      log(`keeper: sweep() paid ${fromStroops(out.paid)} USDC to the financier, tx ${out.hash}`);
      await poll(); // pick up the sweep's own events now
    } else if (out.kind === "pending") {
      store.addKeeperRun(out.hash, 0, out.paid, "pending");
      log(`keeper: sweep() sent but not confirmed yet, tx ${out.hash}`);
    } else if (out.wouldPay > 0n) {
      log(`keeper: not sweeping ${fromStroops(out.wouldPay)} USDC: ${out.reason}`);
    }
    keeperGate.done(store.version);
  } finally {
    try {
      const [xlm, spendable] = await Promise.all([keeper.xlmBalance(), keeper.xlmSpendable()]);
      state.keeperXlm = fromStroops(xlm);
      state.keeperXlmSpendable = fromStroops(spendable);
      if (spendable < KEEPER_LOW_XLM) log(`keeper: low balance, ${fromStroops(spendable)} XLM spendable for fees (${fromStroops(xlm)} in all)`);
    } catch {
      // balance is informational only
    }
  }
  return true;
}

/** Checks storage TTLs every 6 hours and renews what is about to be archived (audit G3). Errors are reported, not thrown. */
const UPKEEP_EVERY_MS = 6 * 3600_000;
let businessAddr: string | null = null;
async function runUpkeepIfDue(): Promise<void> {
  if (!keeper || Date.now() - state.upkeepCheckedMs < UPKEEP_EVERY_MS) return;
  state.upkeepCheckedMs = Date.now();
  try {
    businessAddr ??= String(await view<string>(server, cfg.passphrase, cfg.lockbox, "business"));
    const ids = { lockbox: cfg.lockbox, factory: cfg.factory, business: businessAddr };
    // Every issued invoice is read: the desks read the newest invoices whatever their state, and the lockbox instance
    // is renewed through any one that is still live (final review). One final for more than 30 days is no longer
    // renewed for its own sake (audit, Dec 25). Every renewal draws on the fee budget.
    const invoiceIds = store.invoices().map((i) => i.id);
    const signer = Keypair.fromSecret(need("KEEPER_SECRET"));
    const latest = (await server.getLatestLedger()).sequence;
    const retired = retiredInvoices(store.terminalInvoices(), latest, Number(store.getMeta("start_ledger") ?? cfg.deployLedger));
    const paid = async (contract: string, arg: ReturnType<typeof nativeToScVal>) =>
      (await budget.renew(cfg.lockbox, () => invoke(server, cfg.passphrase, signer, contract, "extend", [arg], [], { maxFee: budgetLimits.maxRenewFee }))).hash;
    const r = await runUpkeep({
      latestLedger: async () => latest,
      liveUntil: (t) => liveUntilFromRpc(server, t, ids),
      extendInvoice: (id) => paid(cfg.lockbox, nativeToScVal(id, { type: "u64" })),
      extendFactory: () => paid(cfg.factory!, nativeToScVal(businessAddr, { type: "address" })),
    }, { lockbox: cfg.lockbox, invoiceIds, factory: cfg.factory !== null, retired });
    for (const x of r.extended) log(`upkeep: extended ${x.what}, tx ${x.tx}`);
    if (r.archived.length) log(`upkeep: archived, needs a restore: ${r.archived.join(", ")}`);
    state.upkeep = {
      at: new Date().toISOString(), checked: r.checked, minLedgersLeft: r.minLedgersLeft, extended: r.extended.length, archived: r.archived,
      retired: r.retired, lastError: null,
    };
  } catch (e) {
    const msg = publicError(e instanceof Error ? e.message : String(e));
    log("upkeep failed, retrying in an hour:", msg);
    state.upkeepCheckedMs = Date.now() - UPKEEP_EVERY_MS + 3600_000;
    state.upkeep = { ...(state.upkeep ?? { checked: 0, minLedgersLeft: null, archived: [], extended: 0 }), at: new Date().toISOString(), lastError: msg };
  }
}

/** One poll at a time: the ingest loop and the keeper share the cursor. */
let polling: ReturnType<Ingestor["poll"]> | null = null;
function poll(): ReturnType<Ingestor["poll"]> {
  polling ??= ingestor.poll().finally(() => { polling = null; });
  return polling;
}

async function tick(): Promise<void> {
  const r = await poll();
  state.lastPoll = { at: new Date().toISOString(), latestLedger: r.latestLedger };
  if (r.inflows || r.outflows || r.events) {
    log(`ledger ${r.latestLedger}: +${r.inflows} inflows, +${r.outflows} outflows, +${r.events} lockbox events`);
  }
  // The history is current as soon as the poll succeeds: readiness doesn't
  // wait for the keeper or invoice lookups (final review M3).
  state.ready = true;
  state.lastSuccessMs = Date.now();
  state.lastError = null;
  await resolveMissingInvoices(chainCtx, store, log);
  if (backups) {
    try {
      const n = await backups.maybeSave();
      if (n) { state.lastBackup = new Date().toISOString(); log(`backup: saved ${n} bytes`); }
    } catch (e) {
      log("backup failed (will retry):", e instanceof Error ? e.message : String(e));
    }
  }
}

/** Caught up, and the last successful poll is recent. */
function isReady(): boolean {
  return state.ready && Date.now() - state.lastSuccessMs < 3 * interval + 30_000;
}

/** An error message fit for a public endpoint: no URLs (they may carry tokens), one line, bounded. */
function publicError(msg: string): string {
  return redactUrls(msg).replace(/\s+/g, " ").slice(0, 200);
}

function health(): Record<string, unknown> {
  const cursor = store.getMeta("cursor");
  const cursorAt = cursor ? cursorLedger(cursor) : 0;
  const rpcLatest = Number(store.getMeta("latest_ledger") ?? 0);
  return {
    network: net.name,
    lockbox: cfg.lockbox,
    business: primaryBusiness,
    usdcSac: cfg.usdcSac,
    lockboxes: fleet ? fleet.members.size + 1 : 1,
    // The other lockboxes, in their own loop (D-078): how many are current, failing, waiting for room, displaced, and
    // any range of ledgers whose factory deploys the scan missed.
    fleet: fleet ? fleet.stats() : null,
    ready: isReady(),
    startLedger: Number(store.getMeta("start_ledger") ?? cfg.deployLedger),
    // Where the event cursor really is, not RPC's latest ledger (audit S2).
    cursorLedger: cursorAt,
    rpcLatestLedger: rpcLatest,
    lagLedgers: rpcLatest && cursorAt ? Math.max(0, rpcLatest - cursorAt) : null,
    lastEventLedger: Number(store.getMeta("last_event_ledger") ?? 0),
    historyGap: store.getMeta("history_gap"),
    historyGapUntil: store.getMeta("history_gap_until") ? Number(store.getMeta("history_gap_until")) : null,
    // Every open gap as a ledger range; empty once each is backfilled (--backfill-gap).
    historyGaps: store.gaps({ open: true }).map((g) => ({ from: g.from, to: g.to, why: g.why })),
    // A standby's keeper reads "standby" while the primary's does the work: the status page must not show it as on.
    keeper: !keeper ? "off" : peer && !peer.keeperActive() ? "standby" : "on",
    role,
    // A standby's view of its primary, and whether this keeper is doing the primary's work (D-080).
    peer: peer ? peer.status() : null,
    keeperLastRunAt: state.keeperLastRunAt,
    keeperLastError: state.keeperLastError,
    keeperFailingSince: state.keeperFailingSince,
    // The commit this backend runs (Railway sets it), so anyone can match the service to the source.
    build: process.env.RAILWAY_GIT_COMMIT_SHA ?? process.env.GIT_COMMIT ?? null,
    keeperXlm: state.keeperXlm,
    keeperXlmSpendable: state.keeperXlmSpendable,
    keeperLowBalance: state.keeperXlmSpendable !== null && Number(state.keeperXlmSpendable) < Number(KEEPER_LOW_XLM) / 1e7,
    // Fees spent today (UTC) against the daily caps; past one the keeper stops sending until tomorrow.
    keeperBudget: keeper ? budget.status() : null,
    lastPoll: state.lastPoll,
    lastError: state.lastError === null ? null : publicError(state.lastError),
    upkeep: state.upkeep,
    backup: backups ? { lastSaved: state.lastBackup } : null,
  };
}

function summary(): void {
  const r = reconcile(store.invoices(), store.transfers("in"), repayTxs(store.events()));
  console.log(`\nlockbox ${cfg.lockbox}  cursor ledger ${cursorLedger(store.getMeta("cursor") ?? "")}`);
  for (const g of store.gaps({ open: true })) console.log(`history gap: ledgers ${g.from}-${g.to}: ${g.why} (repair: --backfill-gap)`);
  for (const i of r.invoices) {
    console.log(
      `  #${i.id}  ${fromStroops(i.amount).padStart(8)} USDC  financing ${i.status.padEnd(9)}  payment ${i.paymentStatus.padEnd(8)}` +
        `  paid ${fromStroops(i.paid)}${i.acknowledged ? "  acknowledged" : ""}`,
    );
  }
  if (r.unknownId.length) console.log(`  unknown id: ${r.unknownId.map((p) => `#${p.muxedId} ${fromStroops(p.amount)}`).join(", ")}`);
  if (r.unattributed.length) console.log(`  unattributed: ${r.unattributed.map((p) => fromStroops(p.amount)).join(", ")} USDC`);
  for (const k of store.keeperRuns()) console.log(`  keeper sweep ${fromStroops(BigInt(k.paid))} USDC  tx ${k.txHash}  ${k.status}`);
}

if (opt.once) {
  await tick();
  await fleetTick();
  await runKeeper();
  summary();
  if (fleet) {
    console.log(`fleet: ${fleet.members.size} other lockbox(es): ${[...fleet.members.keys()].join(", ") || "none"}`);
    for (const g of fleet.discoveryGaps()) console.log(`fleet: factory deploys in ledgers ${g.from}-${g.to} not seen: ${g.why}`);
  }
  store.close();
  fleet?.close();
} else {
  if (!opt["no-api"]) {
    // Railway's edge sets X-Real-IP to the client's address (docs: public networking specs); see clientIpHeader above.
    startApi(store, port, {
      health, ready: isReady, log, clientIpHeader,
      members: fleet ? {
        get: (id) => {
          const m = fleet.members.get(id);
          return m ? { store: m.store, health: () => m.health(net.name, fleet.isReady(m), state.keeperXlm), ready: () => fleet.isReady(m) } : undefined;
        },
        list: () => fleet.list({ lockbox: cfg.lockbox, business: primaryBusiness ?? "", deployLedger: cfg.deployLedger }),
        all: () => [{ lockbox: cfg.lockbox, business: primaryBusiness ?? "", deployLedger: cfg.deployLedger, store }, ...fleet.entries()],
        request: (id) => fleet.request(id),
      } : undefined,
    });
    log(`API on http://localhost:${port}`);
  }
  log(`indexing ${cfg.lockbox} from ledger ${cfg.deployLedger}${keeper ? ", keeper on" : ""}${backups ? ", backups on" : ""}`);
  // Platforms stop a service with SIGTERM: save the latest history first.
  for (const sig of ["SIGTERM", "SIGINT"] as const) {
    process.once(sig, async () => {
      if (backups) {
        try { await backups.maybeSave(true); log("backup: saved before shutdown"); } catch (e) { log("backup on shutdown failed:", String(e)); }
      }
      store.close();
      fleet?.close();
      process.exit(0);
    });
  }
  // The keeper runs in its own loop: a slow or failing sweep never delays
  // indexing or turns /ready false (second audit M2), and its errors are
  // reported on /health instead of reading as poll failures.
  if (keeper) {
    void (async () => {
      let wait = interval;
      for (;;) {
        await new Promise((r) => setTimeout(r, wait));
        // Sweep only on a current history: caught up and polled recently, not merely once since start (audit, Dec 25).
        if (!isReady()) continue;
        try {
          if (!(await keeperOnDuty())) continue;
          if (await runKeeper()) {
            // Only a pass that really ran clears the error (audit B1).
            state.keeperLastRunAt = new Date().toISOString();
            state.keeperLastError = null;
            state.keeperFailingSince = null;
            wait = interval;
          }
        } catch (e) {
          state.keeperLastError = publicError(e instanceof Error ? e.message : String(e));
          state.keeperFailingSince ??= new Date().toISOString();
          log("keeper failed, retrying:", state.keeperLastError);
          wait = Math.min(wait * 2, 60_000);
        }
        await runUpkeepIfDue();
      }
    })();
  }
  // The fleet's keeper and upkeep have a loop of their own, so the primary's sweep cadence doesn't depend on how many
  // lockboxes the fleet follows (audit, Dec 25).
  if (keeper && fleet && fleetKeeper) {
    void (async () => {
      for (;;) {
        const started = Date.now();
        try {
          if (await keeperOnDuty()) {
            await fleet.keep();
            await fleet.upkeep();
          }
        } catch (e) {
          log("fleet keeper failed, retrying:", publicError(e instanceof Error ? e.message : String(e)));
        }
        await new Promise((r) => setTimeout(r, Math.max(1000, interval - (Date.now() - started))));
      }
    })();
  }
  // The other lockboxes have their own loop (D-078): a large or slow fleet never delays the primary's poll or /ready,
  // and a failing primary poll doesn't stop them.
  if (fleet) {
    void (async () => {
      for (;;) {
        const started = Date.now();
        try {
          await fleetTick();
        } catch (e) {
          log("fleet tick failed, retrying:", publicError(e instanceof Error ? e.message : String(e)));
        }
        await new Promise((r) => setTimeout(r, Math.max(1000, interval - (Date.now() - started))));
      }
    })();
  }
  let backoff = interval;
  for (;;) {
    try {
      await tick();
      backoff = interval;
    } catch (e) {
      state.lastError = e instanceof Error ? e.message : String(e);
      log("poll failed, retrying:", publicError(state.lastError));
      backoff = Math.min(backoff * 2, 60_000);
    }
    await new Promise((r) => setTimeout(r, backoff));
  }
}
