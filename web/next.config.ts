import type { NextConfig } from "next";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { parseEnv } from "node:util";
import { resolve } from "node:path";

// Public values only reach the browser through the keys below: KEEPER_SECRET and anything else never do.
// One build serves both networks (D-056). Testnet values come from the root .env written by scripts/deploy.sh, or the
// host's environment (RPC_URL, FACTORY_ID, ...). Mainnet values come from .env.mainnet, or the same names prefixed
// MAINNET_ on a host (MAINNET_FACTORY_ID, ...); without them the build serves testnet only and shows no switch.
// LOCKBOX_ENV_FILE picks another testnet file. LOCKBOX_NETWORK=mainnet makes mainnet the default (D-051).
const rootEnv = resolve(import.meta.dirname, "..", process.env.LOCKBOX_ENV_FILE ?? ".env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);
const mainnetFile = resolve(import.meta.dirname, "..", ".env.mainnet");
const mainnetEnv: Record<string, string | undefined> = existsSync(mainnetFile) ? parseEnv(readFileSync(mainnetFile, "utf8")) : {};

// Kept in step with packages/core/src/config.ts (this file can't import it
// before transpilePackages applies).
const NETWORKS = {
  testnet: { passphrase: "Test SDF Network ; September 2015", rpc: "https://soroban-testnet.stellar.org", usdcSac: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA" },
  mainnet: { passphrase: "Public Global Stellar Network ; September 2015", rpc: "https://mainnet.sorobanrpc.com", usdcSac: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75" },
} as const;
type Net = keyof typeof NETWORKS;
const building = process.argv.includes("build");
const testWallet = process.env.NEXT_PUBLIC_TEST_WALLET === "1";
const problems: string[] = [];

/** One network's values: `get` reads a key (an empty value counts as unset). */
function network(name: Net, get: (k: string) => string) {
  const NET = NETWORKS[name];
  const v = {
    rpcUrl: get("RPC_URL") || NET.rpc,
    passphrase: get("NETWORK_PASSPHRASE") || NET.passphrase,
    usdcSac: get("USDC_SAC"),
    factory: get("FACTORY_ID"),
    lockbox: get("LOCKBOX_ID"),
    deployLedger: Number(get("DEPLOY_LEDGER") || "0"),
    indexerUrl: get("INDEXER_URL") || "http://localhost:8787",
    // A second indexer for the same network, with its keeper off unless the first is down (D-080). Optional.
    indexerStandbyUrl: get("INDEXER_STANDBY_URL"),
    demo: { business: get("BUSINESS"), financier: get("FINANCIER"), client: get("CLIENT") },
  };
  // Fail the build, not the visitor: a missing id or a mismatched network is a configuration error (audit S11).
  const bad = (m: string) => problems.push(`${name}: ${m}`);
  for (const [k, id] of [["USDC_SAC", v.usdcSac], ["FACTORY_ID", v.factory], ["LOCKBOX_ID", v.lockbox]] as const) {
    if (!/^C[A-Z2-7]{55}$/.test(id)) bad(`${k} is missing or not a contract id`);
  }
  if (v.passphrase !== NET.passphrase) bad(`NETWORK_PASSPHRASE is not ${name}'s`);
  if (v.usdcSac && v.usdcSac !== NET.usdcSac) bad(`USDC_SAC is not ${name}'s USDC`);
  // A host named for the other network is refused both ways: testnet values pointing at a mainnet RPC or indexer, or
  // MAINNET_ values pointing at a testnet one (audit).
  const otherNet = name === "testnet" ? /mainnet|pubnet/i : /testnet|futurenet/i;
  if (!/^https:\/\//.test(v.rpcUrl) || otherNet.test(v.rpcUrl)) bad(`RPC_URL must be an https ${name} endpoint`);
  if (otherNet.test(v.indexerUrl)) bad(`INDEXER_URL names another network than ${name}`);
  if (v.indexerStandbyUrl) {
    if (!/^https:\/\//.test(v.indexerStandbyUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(v.indexerStandbyUrl)) bad("INDEXER_STANDBY_URL must be https (or http://localhost for local runs)");
    if (otherNet.test(v.indexerStandbyUrl)) bad(`INDEXER_STANDBY_URL names another network than ${name}`);
    if (v.indexerStandbyUrl === v.indexerUrl) bad("INDEXER_STANDBY_URL is the same as INDEXER_URL");
  }
  if (!Number.isSafeInteger(v.deployLedger) || v.deployLedger < 0) bad("DEPLOY_LEDGER must be a ledger number");
  // A production build pointing at localhost would ship a site whose payment history never loads (second audit).
  if (!get("INDEXER_URL") && building && process.env.ALLOW_LOCAL_INDEXER !== "1") bad("INDEXER_URL is not set (set ALLOW_LOCAL_INDEXER=1 to build against http://localhost:8787)");
  else if (!/^https:\/\//.test(v.indexerUrl) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(v.indexerUrl)) bad("INDEXER_URL must be https (or http://localhost for local runs)");
  return v;
}

const env = (k: string) => process.env[k] || "";
const testnet = network("testnet", env);
// Mainnet joins the build when its ids are given. Never with the injected test key, which signs whatever it is
// given (D-051): such a build serves testnet only.
const mainnetGet = (k: string) => process.env[`MAINNET_${k}`] || mainnetEnv[k] || "";
const wantsMainnet = !!mainnetGet("LOCKBOX_ID");
if (wantsMainnet && testWallet) console.warn("Lockbox web config: NEXT_PUBLIC_TEST_WALLET=1, so this build leaves mainnet out.");
const mainnet = wantsMainnet && !testWallet ? network("mainnet", mainnetGet) : null;
// One indexer follows one network: the two networks can't share a hosted one (a local one is two processes on one
// machine, so http://localhost is let through).
if (mainnet && /^https:/.test(mainnet.indexerUrl) && new URL(mainnet.indexerUrl).origin === new URL(testnet.indexerUrl || "http://x").origin) {
  problems.push("MAINNET_INDEXER_URL is the testnet INDEXER_URL: each network needs its own indexer");
}
if (mainnet && [mainnet.indexerUrl, mainnet.indexerStandbyUrl].some((u) => /^https:/.test(u) && [testnet.indexerUrl, testnet.indexerStandbyUrl].includes(u))) {
  problems.push("a mainnet indexer URL is also a testnet one: each network needs its own indexers");
}
if (mainnet && mainnet.rpcUrl === testnet.rpcUrl) problems.push("MAINNET_RPC_URL is the testnet RPC_URL");
const defaultNetwork = process.env.LOCKBOX_NETWORK || "testnet";
if (defaultNetwork !== "testnet" && defaultNetwork !== "mainnet") problems.push(`LOCKBOX_NETWORK must be testnet or mainnet, got ${defaultNetwork}`);
if (defaultNetwork === "mainnet" && !mainnet) problems.push("LOCKBOX_NETWORK=mainnet, but no mainnet values were given (MAINNET_LOCKBOX_ID, ...)");

/**
 * The commit this build is made from, shown on /status and used to pin the proof page's links. A Netlify upload
 * builds in a temporary repository whose HEAD and COMMIT_REF name no real commit, so the deploy step writes the real
 * one to .build-commit in the clean clone it uploads (AGENTS.md, Hosting). git is asked only outside Netlify. With
 * neither, the commit is unknown and the proof links point at main: never a commit that may not exist.
 */
const buildCommit = (() => {
  const ok = (s: string) => (/^[0-9a-f]{40}$/.test(s) ? s : "");
  const file = resolve(import.meta.dirname, "..", ".build-commit");
  if (existsSync(file)) return ok(readFileSync(file, "utf8").trim());
  if (process.env.NETLIFY) return "";
  try { return ok(execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim()); } catch { return ""; }
})();

/**
 * The few proof figures the front page and the status page show, taken from lib/proof-data.json here so those pages
 * don't ship the whole file (~250 KB, every mainnet transaction); only the proof page imports it (audit). The same
 * file, so the figures can't drift from the proof page's.
 */
const proofSummary = (() => {
  const d = JSON.parse(readFileSync(resolve(import.meta.dirname, "lib", "proof-data.json"), "utf8")) as {
    repo: string; ledger: { total: number }; live: { summary: { signedInVarial: number } }; claims: { id: string; claim: string }[];
  };
  // The first number in each claim ("1,234 tests pass" gives "1,234").
  const leads = Object.fromEntries(d.claims.map((c) => [c.id, /\d[\d,]*/.exec(c.claim)?.[0] ?? null]));
  return { repo: d.repo, transactions: d.ledger.total, liveRuns: d.live.summary.signedInVarial, leads };
})();

const values = {
  NEXT_PUBLIC_BUILD_COMMIT: buildCommit,
  NEXT_PUBLIC_PROOF_SUMMARY: JSON.stringify(proofSummary),
  NEXT_PUBLIC_NETWORKS: JSON.stringify(mainnet ? { testnet, mainnet } : { testnet }),
  NEXT_PUBLIC_DEFAULT_NETWORK: defaultNetwork,
  NEXT_PUBLIC_TEST_WALLET: testWallet ? "1" : "0",
};

// Dev servers only warn, so `pnpm web` still starts before the first deploy.
if (problems.length) {
  const msg = `Lockbox web config: ${problems.join("; ")}. Run scripts/deploy.sh or set them in the environment.`;
  if (building) throw new Error(msg);
  console.warn(msg);
}

const dev = !process.argv.includes("build") && !process.argv.includes("start") && process.env.NODE_ENV !== "production";
// Content-Security-Policy. Next inlines its own bootstrap scripts, and the
// layout's boot script picks the network before paint, so scripts need
// 'unsafe-inline' (nonces would make every page dynamic). Styles need it too:
// components set style={...} attributes and the wallet kit's dialog injects its
// own <style>. The policy still refuses scripts from any other origin, plugins,
// framing and form posts elsewhere. Network calls go only to the hosts this app
// uses (audit S5): each network's RPC and indexer, mainnet Horizon for the
// proof page's check, and friendbot. Images come from this site, data:/blob:
// URLs (the QR codes), the proof page's screenshots on GitHub and the wallet
// kit's wallet icons. Wallets reach the page through their extension or a
// popup, not a fetch. http is allowed only for a local indexer in development.
const origin = (u: string | undefined) => { try { return new URL(u ?? "").origin; } catch { return null; } };
const connectHosts = [...new Set([testnet, mainnet].flatMap((n) => [origin(n?.rpcUrl), origin(n?.indexerUrl), n?.indexerStandbyUrl ? origin(n.indexerStandbyUrl) : null])
  .concat("https://horizon.stellar.org", "https://friendbot.stellar.org")
  .filter((o): o is string => !!o && o !== "null"))];

const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https://raw.githubusercontent.com https://stellar.creit.tech",
  "font-src 'self' data:",
  `connect-src 'self' ${connectHosts.join(" ")}${dev ? " ws:" : ""}`,
  // Albedo signs in its own window or frame; nothing else is framed.
  "frame-src https://albedo.link",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join("; ");

const config: NextConfig = {
  transpilePackages: ["@lockbox/core"],
  // The Docker image runs Next's traced standalone server (deploy/web.Dockerfile).
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const, outputFileTracingRoot: resolve(import.meta.dirname, "..") } : {}),
  env: values,
  poweredByHeader: false,
  // Pages revalidate every 60 s (app/layout.tsx); a cache may serve a stale page for at
  // most 5 minutes more, not the default year, so a redeploy is never long hidden.
  expireTime: 360,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        { key: "Content-Security-Policy", value: csp },
        // Browsers ignore HSTS over plain http, so this is safe for local runs.
        { key: "Strict-Transport-Security", value: "max-age=31536000; includeSubDomains" },
      ],
    }];
  },
};
export default config;
