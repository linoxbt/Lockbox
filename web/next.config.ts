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
if (problems.length) {
  const msg = `Lockbox web config: ${problems.join("; ")}. Run scripts/deploy.sh or set them in the environment.`;
  if (process.argv.includes("build")) throw new Error(msg);
  console.warn(msg);
}

const config: NextConfig = {
  transpilePackages: ["@lockbox/core"],
  // The Docker image runs Next's traced standalone server (deploy/web.Dockerfile).
  ...(process.env.NEXT_OUTPUT === "standalone" ? { output: "standalone" as const, outputFileTracingRoot: resolve(import.meta.dirname, "..") } : {}),
  env: values,
  poweredByHeader: false,
  async headers() {
    return [{
      source: "/:path*",
      headers: [
        { key: "X-Content-Type-Options", value: "nosniff" },
        { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        { key: "X-Frame-Options", value: "DENY" },
        { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
      ],
    }];
  },
};
export default config;
