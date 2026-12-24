// Writes one receipt per transaction of the live mainnet runs, read back from Horizon:
// evidence/mainnet/browser-2026-12-24/receipts/<run>/<NN>-<function>.json
//
//   node scripts/tools/live-receipts.ts
//
// Each receipt says what the transaction was, what it proves, who signed it, the contract function and its
// arguments, every USDC transfer it made, and the screens of that step. `pnpm verify` checks every receipt
// against Horizon. Read-only: it reads mainnet and signs nothing.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { scValToNative, xdr } from "@stellar/stellar-sdk";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const LIVE = "evidence/mainnet/browser-2026-12-24";
const HORIZON = "https://horizon.stellar.org";
const LOCKBOX = "CCXDOPVKUOMAASLJY3GD4O3SBVHIDL6KNBVFRDCXBXXYTNFTR2HOIQ4V";
const USDC_SAC = "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75";
const ORDER = ["stranger", "advance", "release", "refused"];

const PROVES: Record<string, string> = {
  create_invoice: "The business registered the invoice on chain. Payments to the invoice's own address now count toward it.",
  acknowledge: "The client confirmed on chain, quoting the invoice's reference, that it will pay this invoice to its Lockbox address.",
  request_advance: "The business named this lender and these terms. Withdrawals stay locked until the request is revoked or the financing closes.",
  revoke_request: "The business withdrew its open request, so a lender can no longer accept those terms.",
  advance: "The lender's USDC went straight to the business, and the invoice is Financed: the lockbox now repays the lender before the business.",
  transfer: "The client paid the invoice with one ordinary USDC transfer to the invoice's address, from a real wallet.",
  sweep: "The lockbox paid the lender out of the client's payment before the business could touch it.",
  release: "The lender closed the financing, so later payments for the invoice belong to the business again.",
  withdraw: "The business took out only what belongs to it: USDC the lockbox holds for nobody else, with no financing open.",
};

// The word the live-run script puts in a wallet prompt's screenshot name for each contract function.
const VERB: Record<string, string> = {
  create_invoice: "create", acknowledge: "ack", request_advance: "request", revoke_request: "revoke",
  advance: "advance", transfer: "pay", release: "release", withdraw: "withdraw",
};
const json = (p: string): any => JSON.parse(readFileSync(resolve(ROOT, p), "utf8"));
const get = async (url: string): Promise<any> => {
  for (let i = 0; ; i++) {
    const r = await fetch(url);
    if (r.ok) return r.json();
    if (i === 4) throw new Error(`${url}: HTTP ${r.status}`);
    await new Promise((s) => setTimeout(s, 1500 * (i + 1)));
  }
};
const native = (v: unknown): unknown =>
  typeof v === "bigint" ? v.toString() : Array.isArray(v) ? v.map(native) : v instanceof Uint8Array ? Buffer.from(v).toString("hex")
  : v && typeof v === "object" ? Object.fromEntries(Object.entries(v).map(([k, x]) => [k, native(x)])) : v;

export function receiptPath(run: string, n: number, fn: string): string {
  return `${LIVE}/receipts/${run}/${String(n).padStart(2, "0")}-${fn.replace(/_/g, "-")}.json`;
}

async function main() {
  const ledger = json(`${LIVE}/transactions.json`);
  const roles: Record<string, string> = Object.fromEntries(Object.entries(ledger.wallets as Record<string, string>).map(([n, a]) => [a, n]));
  roles[LOCKBOX] = "lockbox contract";
  const role = (a: string) => roles[a] ?? (a.startsWith("M") ? "invoice address (muxed lockbox account)" : "unknown");
  const run = (ledger.transactions as any[]).filter((t) => t.phase === "run").sort((a, b) => a.ledger - b.ledger);
  const count: Record<string, number> = {};
  const written: string[] = [];
  for (const t of run) {
    const [tx, ops] = await Promise.all([get(`${HORIZON}/transactions/${t.hash}`), get(`${HORIZON}/transactions/${t.hash}/operations`)]);
    const op = ops._embedded.records[0];
    const params = (op.parameters ?? []).map((p: any) => scValToNative(xdr.ScVal.fromXDR(p.value, "base64")));
    const [contract, fn, ...args] = params as [string, string, ...unknown[]];
    const rec = json(t.record);
    const step = (rec.steps as any[]).find((s) => s.n === t.step);
    const n = (count[t.run] = (count[t.run] ?? 0) + 1);
    const receipt = {
      what: `${t.run} run: ${t.what}`,
      proves: PROVES[fn] ?? "",
      network: "Stellar mainnet",
      hash: t.hash,
      explorer: `https://stellar.expert/explorer/public/tx/${t.hash}`,
      ledger: tx.ledger,
      time: tx.created_at,
      status: tx.successful ? "success" : "failed",
      feeXlm: (Number(tx.fee_charged) / 1e7).toFixed(7),
      signedBy: tx.source_account,
      signedByRole: role(tx.source_account),
      signedWith: t.signedWith === "Varial" ? "Varial 5.55.0 browser extension (formerly Freighter), approved in its own prompt" : t.signedWith,
      contract,
      contractRole: contract === LOCKBOX ? "the business's lockbox" : contract === USDC_SAC ? "Circle's USDC on Stellar (token contract)" : "unknown",
      function: fn,
      arguments: native(args.map((x) => (typeof x === "string" && x.length === 56 ? `${x} (${role(x)})` : x))),
      usdcTransfers: (op.asset_balance_changes ?? []).filter((c: any) => c.asset_code === "USDC").map((c: any) => ({
        from: c.from, fromRole: role(c.from), to: c.to, toRole: role(c.to), amount: `${c.amount} USDC`,
      })),
      runRecord: t.record,
      step: t.step,
      // The prompt a step's record names is that step's last one; keep it only if it shows this transaction.
      screens: { app: step?.shot ?? null, walletPrompt: t.signedWith === "Varial" && step?.wallet?.includes(`-varial-${VERB[fn]}`) ? step.wallet : null },
    };
    const path = receiptPath(t.run, n, fn);
    mkdirSync(dirname(resolve(ROOT, path)), { recursive: true });
    writeFileSync(resolve(ROOT, path), JSON.stringify(receipt, null, 2) + "\n");
    written.push(path);
  }
  console.log(`${written.length} receipts in ${join(LIVE, "receipts")} (${ORDER.filter((r) => count[r]).map((r) => `${r} ${count[r]}`).join(", ")})`);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) await main();
