// Lockbox indexer + keeper.
//
//   node src/main.ts             poll forever, run the keeper, serve the API
//   node src/main.ts --once      one poll + one keeper pass, print a summary, exit
//   node src/main.ts --clear-gap clear a recorded history gap, then exit (see below)
//   flags: --no-keeper  --no-api  --db <path>  --port <n>  --interval <ms>
//
// Reads ../.env (written by scripts/deploy.sh).

import { existsSync, rmSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { parseArgs } from "node:util";
import { Keypair, nativeToScVal, rpc, StrKey } from "@stellar/stellar-sdk";
import { ContractError, cursorLedger, fromStroops, invoke, resolveNetwork, view } from "@lockbox/core";
import { Store } from "./db.ts";
import { Ingestor } from "./ingest.ts";
import { ActivityGate, Keeper, rpcKeeperChain } from "./keeper.ts";
import { startApi } from "./api.ts";
import { Fleet, type Member } from "./fleet.ts";
import { Backups, restore, type BackupTarget } from "./backup.ts";
import { reconcile, repayTxs } from "./status.ts";
import { liveUntilFromRpc, runUpkeep, type UpkeepResult } from "./upkeep.ts";
import { redactArg, redactUrls } from "./redact.ts";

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

// Every RPC call gives up after 30 s, so a hung request can't stall the loops.
const server = new rpc.Server(cfg.rpcUrl, { timeout: 30_000 });
// The URL check above is a name check; ask the server which network it serves.
const network = await server.getNetwork();
if (network.passphrase !== net.passphrase) throw new Error(`RPC ${redactUrls(cfg.rpcUrl)} serves "${network.passphrase}", not ${net.label}: refusing to run`);
const dbPath = opt.db ?? process.env.INDEXER_DB ??
  resolve(process.env.INDEXER_DATA_DIR ?? resolve(ROOT, ".local"), `indexer-${cfg.lockbox}.sqlite`);
// Every log line goes through redactArg: no URL in a log keeps its path or query, where API keys live.
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a.map(redactArg));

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

// A gap means ledgers the indexer never saw (it was down longer than RPC
// keeps events, ~7 days). Invoices created after it are unaffected; older ones
// stay "history incomplete" until an operator has restored the missing range
// (from a backup of this database) and runs --clear-gap (second audit H2).
if (opt["clear-gap"]) {
  const gap = store.getMeta("history_gap");
  if (!gap) console.log("no history gap recorded");
  else {
    store.deleteMeta("history_gap");
    store.deleteMeta("history_gap_until");
    console.log(`cleared history gap: ${gap}`);
  }
  store.close();
  process.exit(0);
}
const backups = backupTarget && backupsAllowed ? new Backups(backupTarget, store, dbPath) : null;

const ingestor = new Ingestor(server, store, cfg);
// A mainnet keeper spends real XLM on fees: it needs the same explicit opt-in as the mainnet scripts (audit S7).
if (net.name === "mainnet" && !opt["no-keeper"] && !opt["clear-gap"] && process.env.CONFIRM_MAINNET !== "yes") {
  throw new Error("mainnet keeper: set CONFIRM_MAINNET=yes to let it pay fees, or pass --no-keeper");
}
const keeper = opt["no-keeper"]
  ? null
  : new Keeper(rpcKeeperChain(server, cfg.passphrase, Keypair.fromSecret(need("KEEPER_SECRET")), cfg.lockbox), {
    minSweep: process.env.KEEPER_MIN_SWEEP ? BigInt(int("KEEPER_MIN_SWEEP", process.env.KEEPER_MIN_SWEEP, 0, 2 ** 53 - 1)) : undefined,
  });

const STATUS_NAMES = ["Open", "Financed", "Settled", "Released", "Cancelled"];

// Every other lockbox the factory deploys, each in its own file beside the primary's (fleet.ts, D-074).
// INDEXER_FLEET=off follows the primary only.
// The keeper pays fees for whatever lockboxes it sweeps and renews, and anyone can deploy one. On mainnet that is real
// XLM spent for strangers, so the fleet's sweeps and upkeep are off there unless INDEXER_FLEET_KEEPER=on; sweep() is
// open to anyone, so a lender can still trigger their own (audit, Dec 25).
const fleetKeeper = process.env.INDEXER_FLEET_KEEPER ? process.env.INDEXER_FLEET_KEEPER === "on" : net.name !== "mainnet";
const fleet = cfg.factory && process.env.INDEXER_FLEET !== "off" && !opt["clear-gap"]
  ? new Fleet(server, {
    passphrase: cfg.passphrase, usdcSac: cfg.usdcSac, factory: cfg.factory, primary: cfg.lockbox, dataDir: dirname(dbPath),
    startLedger: cfg.deployLedger, keeperSecret: keeper && fleetKeeper ? need("KEEPER_SECRET") : null,
    minSweep: process.env.KEEPER_MIN_SWEEP ? BigInt(process.env.KEEPER_MIN_SWEEP) : undefined,
    max: process.env.INDEXER_FLEET_MAX ? Number(process.env.INDEXER_FLEET_MAX) : undefined,
  }, log)
  : null;
let primaryBusiness: string | null = null;
try { primaryBusiness = String(await view<string>(server, cfg.passphrase, cfg.lockbox, "business")); } catch { /* listed without it */ }
const memberReady = (m: Member) => m.ready && Date.now() - m.lastSuccessMs < 3 * interval + 30_000;

/** Finds new lockboxes and polls every one; never fails the primary's tick. */
async function fleetTick(): Promise<void> {
  if (!fleet) return;
  try {
    const added = await fleet.discover();
    if (added) log(`fleet: ${added} new lockbox${added === 1 ? "" : "es"}, ${fleet.members.size} followed`);
  } catch (e) {
    log("fleet: factory scan failed, retrying:", publicError(e instanceof Error ? e.message : String(e)));
  }
  await fleet.poll(3 * interval + 30_000);
}
/**
 * Below this the keeper can't pay many more fees: shown on /health and logged. A sweep costs about 0.001 XLM and an
 * account must keep 1 XLM, so on mainnet 1.5 XLM still pays for hundreds of sweeps (D-057); a testnet keeper is
 * funded with thousands by Friendbot, so 5 XLM there means something has drained it.
 */
const KEEPER_LOW_XLM = net.name === "mainnet" ? 15_000_000n : 50_000_000n;

/**
 * Ids seen in payments or lockbox events with no invoice row: either created
 * before the indexed history (load them from the contract) or never issued
 * (remember that, and look again only when something new mentions them).
 */
async function resolveMissingInvoices(): Promise<void> {
  // At most 20 lookups per tick, so dust payments to many made-up ids can't stall the loop; one grouped query finds
  // them (audit S3). An id whose lookup fails is skipped this tick, not the ones after it (audit L4).
  for (const { id, mentions } of store.unresolvedIds(20)) {
    try {
      const inv = await view<Record<string, unknown>>(server, cfg.passphrase, cfg.lockbox, "get_invoice", [
        nativeToScVal(id, { type: "u64" }),
      ]);
      store.upsertInvoice({
        id, amount: BigInt(inv.amount as bigint), due: Number(inv.due), debtor: String(inv.debtor),
        acknowledged: Boolean(inv.acknowledged), status: STATUS_NAMES[Number(inv.status)] ?? String(inv.status),
      }, "rpc");
      log(`invoice ${id}: created before indexed history, loaded from the contract`);
    } catch (e) {
      if (e instanceof ContractError && e.code === 1) {
        store.setMeta(`checked:${id}`, String(mentions)); // 1 = NotFound: really unknown, until it is mentioned again
      } else {
        log(`invoice ${id}: lookup failed, will retry: ${publicError(e instanceof Error ? e.message : String(e))}`);
      }
    }
  }
}

const state = {
  ready: false,
  lastPoll: { at: "", latestLedger: 0 },
  lastSuccessMs: 0,
  lastError: null as string | null,
  keeperXlm: null as string | null,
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
    store.settleKeeperRuns();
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
      const xlm = await keeper.xlmBalance();
      state.keeperXlm = fromStroops(xlm);
      if (xlm < KEEPER_LOW_XLM) log(`keeper: low balance, ${fromStroops(xlm)} XLM left for fees`);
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
    // Every issued invoice, settled ones too: the desks read the newest invoices whatever their state, and the
    // lockbox instance is renewed through any one that is still live (final review).
    const invoiceIds = store.invoices().map((i) => i.id);
    const signer = Keypair.fromSecret(need("KEEPER_SECRET"));
    const r = await runUpkeep({
      latestLedger: async () => (await server.getLatestLedger()).sequence,
      liveUntil: (t) => liveUntilFromRpc(server, t, ids),
      extendInvoice: async (id) => (await invoke(server, cfg.passphrase, signer, cfg.lockbox, "extend", [nativeToScVal(id, { type: "u64" })])).hash,
      extendFactory: async () => (await invoke(server, cfg.passphrase, signer, cfg.factory!, "extend", [nativeToScVal(businessAddr, { type: "address" })])).hash,
    }, { lockbox: cfg.lockbox, invoiceIds, factory: cfg.factory !== null });
    for (const x of r.extended) log(`upkeep: extended ${x.what}, tx ${x.tx}`);
    if (r.archived.length) log(`upkeep: archived, needs a restore: ${r.archived.join(", ")}`);
    state.upkeep = { at: new Date().toISOString(), checked: r.checked, minLedgersLeft: r.minLedgersLeft, extended: r.extended.length, archived: r.archived, lastError: null };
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
  await resolveMissingInvoices();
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
    // The other lockboxes, in their own loop (D-078): how many are current, failing, or waiting for room.
    fleet: fleet ? fleet.stats(memberReady) : null,
    ready: isReady(),
    startLedger: Number(store.getMeta("start_ledger") ?? cfg.deployLedger),
    // Where the event cursor really is, not RPC's latest ledger (audit S2).
    cursorLedger: cursorAt,
    rpcLatestLedger: rpcLatest,
    lagLedgers: rpcLatest && cursorAt ? Math.max(0, rpcLatest - cursorAt) : null,
    lastEventLedger: Number(store.getMeta("last_event_ledger") ?? 0),
    historyGap: store.getMeta("history_gap"),
    historyGapUntil: store.getMeta("history_gap_until") ? Number(store.getMeta("history_gap_until")) : null,
    keeper: keeper ? "on" : "off",
    keeperLastRunAt: state.keeperLastRunAt,
    keeperLastError: state.keeperLastError,
    keeperFailingSince: state.keeperFailingSince,
    // The commit this backend runs (Railway sets it), so anyone can match the service to the source.
    build: process.env.RAILWAY_GIT_COMMIT_SHA ?? process.env.GIT_COMMIT ?? null,
    keeperXlm: state.keeperXlm,
    keeperLowBalance: state.keeperXlm !== null && Number(state.keeperXlm) < Number(KEEPER_LOW_XLM) / 1e7,
    lastPoll: state.lastPoll,
    lastError: state.lastError === null ? null : publicError(state.lastError),
    upkeep: state.upkeep,
    backup: backups ? { lastSaved: state.lastBackup } : null,
  };
}

function summary(): void {
  const r = reconcile(store.invoices(), store.transfers("in"), repayTxs(store.events()));
  console.log(`\nlockbox ${cfg.lockbox}  cursor ledger ${cursorLedger(store.getMeta("cursor") ?? "")}`);
  if (store.getMeta("history_gap")) console.log(`history gap: ${store.getMeta("history_gap")}`);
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
  if (fleet) console.log(`fleet: ${fleet.members.size} other lockbox(es): ${[...fleet.members.keys()].join(", ") || "none"}`);
  store.close();
  fleet?.close();
} else {
  if (!opt["no-api"]) {
    // Railway's edge sets X-Real-IP to the client's address (docs: public networking specs).
    const clientIpHeader = process.env.INDEXER_CLIENT_IP_HEADER || (process.env.RAILWAY_ENVIRONMENT ? "x-real-ip" : undefined);
    startApi(store, port, {
      health, ready: isReady, log, clientIpHeader,
      members: fleet ? {
        get: (id) => {
          const m = fleet.members.get(id);
          return m ? { store: m.store, health: () => m.health(net.name, memberReady(m), state.keeperXlm), ready: () => memberReady(m) } : undefined;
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
        if (!state.ready) continue; // sweep only on a current history
        try {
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
        if (fleet) {
          await fleet.keep();
          await fleet.upkeep();
        }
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
