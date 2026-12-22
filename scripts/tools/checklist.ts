// The financier's pre-advance checklist from the command line.
//   node scripts/tools/checklist.ts --id 1 --principal 80000000 --fee 2000000 --seq 3 [--indexer http://localhost:8787]
// Reads .env (or $LOCKBOX_ENV_FILE). Exits 0 only if every check passes.
import { resolve } from "node:path";
import { parseArgs } from "node:util";
import { rpc } from "@stellar/stellar-sdk";
import { preAdvanceChecklist } from "@lockbox/core";

process.loadEnvFile(resolve(import.meta.dirname, "../..", process.env.LOCKBOX_ENV_FILE ?? ".env"));
const { values: a } = parseArgs({
  options: {
    id: { type: "string" }, principal: { type: "string" }, fee: { type: "string" }, seq: { type: "string" },
    indexer: { type: "string", default: process.env.INDEXER_URL ?? "http://localhost:8787" },
  },
});
const digits = (v: string | undefined) => v !== undefined && /^\d{1,39}$/.test(v);
if (![a.id, a.principal, a.fee, a.seq].every(digits)) {
  console.error("usage: checklist.ts --id <n> --principal <stroops> --fee <stroops> --seq <request seq>");
  process.exit(2);
}
const env = (k: string) => process.env[k] ?? (() => { throw new Error(`${k} missing from .env`); })();
const checks = await preAdvanceChecklist({
  server: new rpc.Server(env("RPC_URL")),
  passphrase: env("NETWORK_PASSPHRASE"),
  factory: env("FACTORY_ID"),
  usdcSac: env("USDC_SAC"),
  lockbox: env("LOCKBOX_ID"),
  financier: env("FINANCIER"),
  invoiceId: BigInt(a.id!),
  principal: BigInt(a.principal!),
  fee: BigInt(a.fee!),
  seq: BigInt(a.seq!),
  indexerUrl: a.indexer!,
  fromLedger: Number(env("DEPLOY_LEDGER")),
});
for (const c of checks) console.log(`   ${c.ok ? "\x1b[32m✔\x1b[0m" : "\x1b[31m✘\x1b[0m"} ${c.label.padEnd(64)} ${c.detail}`);
process.exit(checks.every((c) => c.ok) ? 0 : 1);
