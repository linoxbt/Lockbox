// Lockbox indexer + keeper.
//
//   node src/main.ts             poll forever, run the keeper, serve the API
//   node src/main.ts --once      one poll + one keeper pass, print a summary, exit
//   flags: --no-keeper  --no-api  --db <path>  --port <n>  --interval <ms>
//
// Reads ../.env (written by scripts/deploy.sh).

import { existsSync } from "node:fs";
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { Keypair, nativeToScVal, rpc } from "@stellar/stellar-sdk";
import { ContractError, fromStroops, view } from "@lockbox/core";
import { Store } from "./db.ts";
import { Ingestor } from "./ingest.ts";
import { Keeper } from "./keeper.ts";
import { startApi } from "./api.ts";
import { reconcile } from "./status.ts";

const ROOT = resolve(import.meta.dirname, "../..");
const { values: opt } = parseArgs({
  options: {
    once: { type: "boolean", default: false },
    "no-keeper": { type: "boolean", default: false },
    "no-api": { type: "boolean", default: false },
    db: { type: "string" }, // default: .local/indexer-<LOCKBOX_ID>.sqlite
    port: { type: "string", default: process.env.INDEXER_PORT ?? "8787" },
    interval: { type: "string", default: "5000" },
  },
});

if (existsSync(resolve(ROOT, ".env"))) process.loadEnvFile(resolve(ROOT, ".env"));
const need = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} missing: run scripts/deploy.sh first (it writes .env)`);
  return v;
};
const cfg = {
  rpcUrl: need("RPC_URL"),
  passphrase: need("NETWORK_PASSPHRASE"),
  usdcSac: need("USDC_SAC"),
  lockbox: need("LOCKBOX_ID"),
  deployLedger: Number(need("DEPLOY_LEDGER")),
};

const server = new rpc.Server(cfg.rpcUrl);
const dbPath = opt.db ?? resolve(ROOT, `.local/indexer-${cfg.lockbox}.sqlite`);
const store = new Store(dbPath, cfg.lockbox);
// A new deployment starts a new history: never mix two lockboxes' cursors.
if (store.getMeta("lockbox") && store.getMeta("lockbox") !== cfg.lockbox) {
  throw new Error(`${dbPath} indexes ${store.getMeta("lockbox")}, not ${cfg.lockbox}: delete it or pass --db`);
}
store.setMeta("lockbox", cfg.lockbox);

const ingestor = new Ingestor(server, store, cfg);
const keeper = opt["no-keeper"] ? null : new Keeper(server, cfg.passphrase, Keypair.fromSecret(need("KEEPER_SECRET")), cfg.lockbox);
const log = (...a: unknown[]) => console.log(new Date().toISOString().slice(11, 19), ...a);

const STATUS_NAMES = ["Open", "Financed", "Settled", "Released", "Cancelled"];

/** Payments to ids we have no creation event for: ask the contract (history gap) before calling them unknown. */
async function resolveMissingInvoices(): Promise<void> {
  const known = new Set(store.invoices().map((i) => i.id));
  const ids = new Set(store.transfers("in").map((t) => t.muxedId).filter((id): id is bigint => id !== null && !known.has(id)));
  for (const id of ids) {
    const checked = store.getMeta(`checked:${id}`);
    if (checked) continue;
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
      if (!(e instanceof ContractError && e.code === 1)) throw e; // 1 = NotFound: really unknown
      store.setMeta(`checked:${id}`, "not_found");
    }
  }
}

let lastPoll = { at: "", latestLedger: 0 };
async function tick(): Promise<void> {
  const r = await ingestor.poll();
  lastPoll = { at: new Date().toISOString(), latestLedger: r.latestLedger };
  if (r.inflows || r.outflows || r.events) {
    log(`ledger ${r.latestLedger}: +${r.inflows} inflows, +${r.outflows} outflows, +${r.events} lockbox events`);
  }
  if (r.inflows) await resolveMissingInvoices();
  if (keeper) {
    const s = await keeper.run();
    if (s) {
      store.addKeeperRun(s.hash, s.ledger, s.paid);
      log(`keeper: sweep() paid ${fromStroops(s.paid)} USDC to the financier, tx ${s.hash}`);
      await ingestor.poll(); // pick up the sweep's own events now
    }
  }
}

function summary(): void {
  const r = reconcile(store.invoices(), store.transfers("in"));
  console.log(`\nlockbox ${cfg.lockbox}  cursor ledger ${store.getMeta("latest_ledger")}`);
  if (store.getMeta("history_gap")) console.log(`history gap: ${store.getMeta("history_gap")}`);
  for (const i of r.invoices) {
    console.log(
      `  #${i.id}  ${fromStroops(i.amount).padStart(8)} USDC  financing ${i.status.padEnd(9)}  payment ${i.paymentStatus.padEnd(8)}` +
        `  paid ${fromStroops(i.paid)}${i.acknowledged ? "  acknowledged" : ""}`,
    );
  }
  if (r.unknownId.length) console.log(`  unknown id: ${r.unknownId.map((p) => `#${p.muxedId} ${fromStroops(p.amount)}`).join(", ")}`);
  if (r.unattributed.length) console.log(`  unattributed: ${r.unattributed.map((p) => fromStroops(p.amount)).join(", ")} USDC`);
  for (const k of store.keeperRuns()) console.log(`  keeper sweep ${fromStroops(BigInt(k.paid))} USDC  tx ${k.txHash}`);
}

if (opt.once) {
  await tick();
  summary();
  store.close();
} else {
  if (!opt["no-api"]) {
    startApi(store, Number(opt.port), () => ({
      lockbox: cfg.lockbox,
      usdcSac: cfg.usdcSac,
      startLedger: Number(store.getMeta("start_ledger") ?? cfg.deployLedger),
      cursorLedger: Number(store.getMeta("latest_ledger") ?? 0),
      lastEventLedger: Number(store.getMeta("last_event_ledger") ?? 0),
      historyGap: store.getMeta("history_gap"),
      keeper: keeper ? "on" : "off",
      lastPoll,
    }));
    log(`API on http://localhost:${opt.port}`);
  }
  log(`indexing ${cfg.lockbox} from ledger ${cfg.deployLedger}${keeper ? ", keeper on" : ""}`);
  const interval = Number(opt.interval);
  for (;;) {
    try {
      await tick();
    } catch (e) {
      log("poll failed, retrying:", e instanceof Error ? e.message : e);
    }
    await new Promise((r) => setTimeout(r, interval));
  }
}
