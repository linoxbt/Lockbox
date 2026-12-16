import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Public values come from the root .env written by scripts/deploy.sh (or the
// host's environment). Only the keys below reach the browser: KEEPER_SECRET
// and anything else in .env never do.
const rootEnv = resolve(import.meta.dirname, "../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const TESTNET = "Test SDF Network ; September 2015";
// An empty value counts as unset.
const pub = (k: string, fallback = "") => process.env[k] || fallback;

const values = {
  NEXT_PUBLIC_RPC_URL: pub("RPC_URL", "https://soroban-testnet.stellar.org"),
  NEXT_PUBLIC_NETWORK_PASSPHRASE: pub("NETWORK_PASSPHRASE", TESTNET),
  NEXT_PUBLIC_USDC_SAC: pub("USDC_SAC"),
  NEXT_PUBLIC_FACTORY_ID: pub("FACTORY_ID"),
  NEXT_PUBLIC_LOCKBOX_ID: pub("LOCKBOX_ID"),
  NEXT_PUBLIC_DEPLOY_LEDGER: pub("DEPLOY_LEDGER", "0"),
  NEXT_PUBLIC_INDEXER_URL: pub("INDEXER_URL", "http://localhost:8787"),
  NEXT_PUBLIC_BUSINESS: pub("BUSINESS"),
  NEXT_PUBLIC_FINANCIER: pub("FINANCIER"),
  NEXT_PUBLIC_CLIENT: pub("CLIENT"),
  NEXT_PUBLIC_TEST_WALLET: pub("NEXT_PUBLIC_TEST_WALLET", "0"),
};

// Fail the build, not the visitor: a missing id or a non-testnet network is a
// configuration error (audit S11). Dev servers only warn, so `pnpm web` still
// starts before the first deploy.
const problems: string[] = [];
for (const k of ["NEXT_PUBLIC_USDC_SAC", "NEXT_PUBLIC_FACTORY_ID", "NEXT_PUBLIC_LOCKBOX_ID"] as const) {
  if (!/^C[A-Z2-7]{55}$/.test(values[k])) problems.push(`${k.replace("NEXT_PUBLIC_", "")} is missing or not a contract id`);
}
if (values.NEXT_PUBLIC_NETWORK_PASSPHRASE !== TESTNET) problems.push("NETWORK_PASSPHRASE is not the testnet passphrase");
if (!/^https:\/\//.test(values.NEXT_PUBLIC_RPC_URL) || /mainnet|pubnet/i.test(values.NEXT_PUBLIC_RPC_URL)) {
  problems.push("RPC_URL must be an https testnet endpoint");
}
if (!/^\d+$/.test(values.NEXT_PUBLIC_DEPLOY_LEDGER)) problems.push("DEPLOY_LEDGER must be a ledger number");
// A production build pointing at localhost would ship a site whose payment
// history never loads (second audit): require a real https indexer there.
if (!process.env.INDEXER_URL && process.argv.includes("build") && process.env.ALLOW_LOCAL_INDEXER !== "1") {
  problems.push("INDEXER_URL is not set (set ALLOW_LOCAL_INDEXER=1 to build against http://localhost:8787)");
} else if (process.env.INDEXER_URL && !/^https:\/\//.test(values.NEXT_PUBLIC_INDEXER_URL) && !/^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(values.NEXT_PUBLIC_INDEXER_URL)) {
  problems.push("INDEXER_URL must be https (or http://localhost for local runs)");
}
if (problems.length) {
  const msg = `Lockbox web config: ${problems.join("; ")}. Run scripts/deploy.sh or set them in the environment.`;
  if (process.argv.includes("build")) throw new Error(msg);
  console.warn(msg);
}

const dev = !process.argv.includes("build") && !process.argv.includes("start") && process.env.NODE_ENV !== "production";
// Content-Security-Policy. Next inlines its own bootstrap scripts, so scripts
// need 'unsafe-inline' (nonces would make every page dynamic); the policy
// still refuses scripts from any other origin, plugins, framing and form posts
// elsewhere. Network calls are limited to https/wss (the RPC, the indexer,
// wallet bridges); http only for a local indexer in development.
const indexerOrigin = (() => { try { return new URL(values.NEXT_PUBLIC_INDEXER_URL).origin; } catch { return ""; } })();
const csp = [
  "default-src 'self'",
  `script-src 'self' 'unsafe-inline'${dev ? " 'unsafe-eval'" : ""}`,
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob: https:",
  "font-src 'self' data:",
  `connect-src 'self' https: wss:${indexerOrigin.startsWith("http:") ? ` ${indexerOrigin}` : ""}${dev ? " ws:" : ""}`,
  "frame-src https:",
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
