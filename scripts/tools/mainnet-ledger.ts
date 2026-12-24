// Every Stellar mainnet transaction a Lockbox account signed, read from Horizon and labelled:
// the deploy, the Dec 22 demo and its closing, the live browser runs and their closing.
//
//   node scripts/tools/mainnet-ledger.ts         writes evidence/mainnet/all-transactions.json
//
// It walks the history of every account the project created (the business, the keeper and the helper and run
// wallets, closed ones included: Horizon keeps their history), keeps the transactions one of them signed, and
// describes each one from its operations: who signed, what it did, and every USDC or XLM movement with each
// party's role. Left out: payments other people sent in (the owner's funding, look-alike spam) and the owner's
// payout to their own address, which is private. Read-only: it signs nothing. `pnpm verify` re-checks the file.
import { readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { MuxedAccount, scValToNative, xdr } from "@stellar/stellar-sdk";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "../..");
const OUT = resolve(ROOT, "evidence/mainnet/all-transactions.json");
const HORIZON = "https://horizon.stellar.org";
const LIVE = "evidence/mainnet/browser-2026-12-24";

const ACCOUNTS: Record<string, string> = {
  GBBTIHTMSPJ6YBDLCHCFNR2H6A2ICXFEGPKU246K3TQWO3VOF67UWOHK: "business",
  GDTXPYVPW3MIO64NVSN2YRRNFMMDYA4NGO7OZ5VKO2VXOJ2XIKAMGJFY: "keeper",
  // The second keeper, funded after the first was closed (D-057).
  GDE4TSB4KJQVURP2BF76IVAPEMOXNKUERUQJ2SKKX4ZXN7HD4OYVZK6L: "keeper-2",
  GA236BSQOS6QEP3GNWZVRV6AV6Z7Y7NJLXJFEZXVD7K22SSPIPW5COG7: "demo-financier",
  GBC5DUSDBFPFPOBWU5EA3UHPW2PI5ECSRVBNBK4CV7Q5XBKTIJ2INRRD: "demo-client",
};
const CONTRACTS: Record<string, string> = {
  CCXDOPVKUOMAASLJY3GD4O3SBVHIDL6KNBVFRDCXBXXYTNFTR2HOIQ4V: "lockbox",
  CCLY6WEIJJCNHO4GUGTGGEYW5EX4B2S3OKJ76PKY6VQHSC6AQR6UJ7MJ: "factory",
  CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75: "USDC",
};
const USDC_ISSUER = "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN";
const PHASES = ["deploy", "demo", "demo-closing", "live-setup", "live-run", "live-closing", "running"] as const;
// Everything after the first keeper was closed (its merge, at 01:50:3x UTC on Dec 24) is the deployment running.
const RUNNING_FROM = "2026-12-24T01:51:00Z";

const json = (p: string): any => JSON.parse(readFileSync(resolve(ROOT, p), "utf8"));
async function get(url: string): Promise<any> {
  for (let i = 0; ; i++) {
    const r = await fetch(url);
    if (r.ok) return r.json();
    if (i === 5) throw new Error(`${url}: HTTP ${r.status}`);
    await new Promise((s) => setTimeout(s, 1500 * (i + 1)));
  }
}
async function pages(url: string): Promise<any[]> {
  const out: any[] = [];
  for (let next = url; ; ) {
    const page = await get(next);
    const recs = page._embedded.records;
    out.push(...recs);
    if (recs.length < 200) return out;
    next = page._links.next.href;
  }
}

export async function buildLedger() {
  const live = json(`${LIVE}/transactions.json`);
  for (const [name, a] of Object.entries(live.wallets as Record<string, string>)) ACCOUNTS[a] ??= name;
  const liveBy = new Map<string, any>(live.transactions.map((t: any) => [t.hash, t]));
  // Labels the records already give: the demo's steps, the deploy's contract steps, the run steps.
  const label = new Map<string, string>();
  for (const line of readFileSync(resolve(ROOT, "evidence/mainnet/demo-2026-12-22.md"), "utf8").split("\n")) {
    const m = line.match(/^\|\s*\d+\s*\|\s*([^|]+?)\s*\|.*?\/tx\/([0-9a-f]{64})/);
    if (m) label.set(m[2]!, m[1]!.replace(/`/g, ""));
  }
  // The deployment record's table of contract steps (its other tables are per-account closings).
  for (const line of readFileSync(resolve(ROOT, "DEPLOYMENTS.mainnet.md"), "utf8").split("\n")) {
    const m = line.match(/^\|\s*([^|]+?)\s*\|\s*\[`([0-9a-f]{64})`\]/);
    if (m) label.set(m[2]!, m[1]!.replace(/`/g, ""));
  }
  const demo = new Set([...readFileSync(resolve(ROOT, "evidence/mainnet/demo-2026-12-22.md"), "utf8").matchAll(/\/tx\/([0-9a-f]{64})/g)].map((m) => m[1]!));
  const deployFees = new Set((json("evidence/mainnet/fees.json").transactions as any[]).map((t) => t.hash));

  const name = (a: string): string => {
    if (ACCOUNTS[a]) return ACCOUNTS[a]!;
    if (CONTRACTS[a]) return CONTRACTS[a]!;
    if (a.startsWith("M")) {
      try {
        const m = MuxedAccount.fromAddress(a, "0");
        return `invoice ${m.id()} address (${ACCOUNTS[m.baseAccount().accountId()] ?? "muxed"})`;
      } catch { return "muxed address"; }
    }
    return a === USDC_ISSUER ? "Circle (USDC issuer)" : "outside account";
  };
  const asset = (o: any, p = "") => (o[`${p}asset_type`] === "native" ? "XLM" : o[`${p}asset_code`]);

  // Every transaction any project account took part in, kept if a project account signed it.
  const seen = new Map<string, any>();
  for (const a of Object.keys(ACCOUNTS)) {
    for (const t of await pages(`${HORIZON}/accounts/${a}/transactions?limit=200&order=asc&include_failed=true`)) {
      if (ACCOUNTS[t.source_account]) seen.set(t.hash, t);
    }
  }
  const txs = [...seen.values()].sort((x, y) => x.ledger - y.ledger || x.paging_token.localeCompare(y.paging_token));
  const out: any[] = [];
  let skippedPayout = 0;
  for (const t of txs) {
    const ops = (await get(`${HORIZON}/transactions/${t.hash}/operations?limit=200`))._embedded.records as any[];
    const moves: any[] = [];
    const did: string[] = [];
    let fn: string | null = null;
    let contract: string | null = null;
    for (const op of ops) {
      switch (op.type) {
        case "create_account":
          did.push(`create ${name(op.account)} with ${Number(op.starting_balance)} XLM`);
          moves.push({ asset: "XLM", amount: op.starting_balance, from: op.funder, to: op.account });
          break;
        case "change_trust":
          did.push(`${Number(op.limit) === 0 ? "remove" : "add"} ${name(op.source_account ?? op.trustor)}'s ${op.asset_code} trustline`);
          break;
        case "payment":
          did.push(`send ${Number(op.amount)} ${asset(op)} from ${name(op.from)} to ${name(op.to)}`);
          moves.push({ asset: asset(op), amount: op.amount, from: op.from, to: op.to });
          break;
        case "path_payment_strict_receive":
        case "path_payment_strict_send":
          did.push(`${name(op.from)} buys ${Number(op.amount)} ${asset(op)} for ${Number(op.source_amount)} ${asset(op, "source_")} on the Stellar DEX${op.to === op.from ? "" : `, paid to ${name(op.to)}`}`);
          moves.push({ asset: asset(op, "source_"), amount: op.source_amount, from: op.from, to: "DEX" }, { asset: asset(op), amount: op.amount, from: "DEX", to: op.to });
          break;
        case "account_merge": {
          const fx = (await get(`${HORIZON}/operations/${op.id}/effects?limit=50`))._embedded.records as any[];
          const xlm = fx.find((e) => e.type === "account_credited" && e.account === op.into)?.amount ?? null;
          did.push(`close ${name(op.account)} into ${name(op.into)}${xlm ? `, returning ${Number(xlm)} XLM` : ""}`);
          moves.push({ asset: "XLM", amount: xlm, from: op.account, to: op.into, merge: true });
          break;
        }
        case "invoke_host_function": {
          if (op.function?.includes("Upload")) { did.push("upload contract code (wasm)"); break; }
          if (op.function?.includes("CreateContract")) { did.push(`create the ${name(op.address) || "factory"} contract`); contract = op.address || null; break; }
          const params = (op.parameters ?? []).map((p: any) => scValToNative(xdr.ScVal.fromXDR(p.value, "base64")));
          contract = params[0] as string;
          fn = params[1] as string;
          const shown = (op.parameters as any[]).slice(2).map((p: any, i: number) => {
            const v = params[i + 2];
            if (p.type === "I128") return `${Number(v) / 1e7} USDC`;
            if (p.type === "Address" || p.type === "MuxedAddress") return name(String(v));
            if (p.type === "Bytes") return "reference";
            return String(v);
          });
          did.push(`${name(contract)}.${fn}(${shown.join(", ")})`);
          for (const c of op.asset_balance_changes ?? []) moves.push({ asset: c.asset_code ?? "XLM", amount: c.amount, from: c.from, to: c.to });
          break;
        }
        default:
          did.push(op.type.replace(/_/g, " "));
      }
    }
    // The owner's payout to their own address (not a project account) stays private.
    if (moves.some((m) => m.to && !m.merge && m.to !== "DEX" && name(m.to) === "outside account")) { skippedPayout++; continue; }
    const l = liveBy.get(t.hash);
    const phase = l ? (l.phase === "run" ? "live-run" : "live-setup")
      : demo.has(t.hash) ? "demo"
      : deployFees.has(t.hash) && !(contract && name(contract) === "lockbox") ? "deploy"
      : deployFees.has(t.hash) ? "demo"
      : t.created_at < "2026-12-23" ? "demo-closing"
      // A run wallet's own transaction that is neither setup nor a run step is it being closed, whenever it ran.
      : name(t.source_account).startsWith("live-") ? "live-closing"
      : t.created_at >= RUNNING_FROM ? "running"
      : "live-closing";
    out.push({
      hash: t.hash,
      ledger: t.ledger,
      at: t.created_at,
      phase,
      run: l?.run ?? null,
      label: l?.what ?? label.get(t.hash) ?? (phase === "demo" ? `first demo attempt: ${did.join("; ")}` : did.join("; ")),
      did,
      signedBy: name(t.source_account),
      signedWith: l?.signedWith ?? (name(t.source_account).startsWith("keeper") ? "keeper" : "Stellar CLI"),
      contract: contract ? name(contract) : null,
      function: fn,
      moves: moves.map((m) => ({ ...m, fromName: m.from === "DEX" ? "Stellar DEX" : name(m.from), toName: m.to === "DEX" ? "Stellar DEX" : name(m.to) })),
      feeStroops: Number(t.fee_charged),
      successful: t.successful,
    });
  }
  const count = Object.fromEntries(PHASES.map((p) => [p, out.filter((t) => t.phase === p).length]));
  return {
    network: "Stellar mainnet",
    note: "Generated by scripts/tools/mainnet-ledger.ts from Horizon. Every transaction a Lockbox account signed, except the owner's payout to their own address.",
    accounts: Object.fromEntries(Object.entries(ACCOUNTS).map(([a, n]) => [n, a])),
    contracts: Object.fromEntries(Object.entries(CONTRACTS).map(([a, n]) => [n, a])),
    count,
    total: out.length,
    totalFeeStroops: out.reduce((n, t) => n + t.feeStroops, 0),
    leftOut: { ownerPayouts: skippedPayout },
    transactions: out,
  };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const ledger = await buildLedger();
  writeFileSync(OUT, JSON.stringify(ledger, null, 2) + "\n");
  console.log(`wrote ${OUT}: ${ledger.total} transactions`, ledger.count, ledger.leftOut);
}
