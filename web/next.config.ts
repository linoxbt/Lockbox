import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import { resolve } from "node:path";

// Public values come from the root .env written by scripts/deploy.sh.
// Only public IDs are exposed to the browser: KEEPER_SECRET never is.
const rootEnv = resolve(import.meta.dirname, "../.env");
if (existsSync(rootEnv)) process.loadEnvFile(rootEnv);

const pub = (k: string, fallback = "") => process.env[k] ?? fallback;

const config: NextConfig = {
  transpilePackages: ["@lockbox/core"],
  env: {
    NEXT_PUBLIC_RPC_URL: pub("RPC_URL", "https://soroban-testnet.stellar.org"),
    NEXT_PUBLIC_NETWORK_PASSPHRASE: pub("NETWORK_PASSPHRASE", "Test SDF Network ; September 2015"),
    NEXT_PUBLIC_USDC_SAC: pub("USDC_SAC"),
    NEXT_PUBLIC_FACTORY_ID: pub("FACTORY_ID"),
    NEXT_PUBLIC_LOCKBOX_ID: pub("LOCKBOX_ID"),
    NEXT_PUBLIC_DEPLOY_LEDGER: pub("DEPLOY_LEDGER", "0"),
    NEXT_PUBLIC_INDEXER_URL: pub("INDEXER_URL", "http://localhost:8787"),
    NEXT_PUBLIC_BUSINESS: pub("BUSINESS"),
    NEXT_PUBLIC_FINANCIER: pub("FINANCIER"),
    NEXT_PUBLIC_CLIENT: pub("CLIENT"),
  },
};
export default config;
