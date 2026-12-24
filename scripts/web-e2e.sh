#!/usr/bin/env bash
# Runs the browser end-to-end check (scripts/tools/web-e2e.ts) against testnet.
# Needs the web app (pnpm web) and the indexer (pnpm indexer) running.
# Secrets are read from the local Stellar CLI config and passed only through
# the environment of this one process.
set -euo pipefail
# Testnet only: it signs with the injected test wallet, which must never meet real money (AGENTS.md, audit S6).
if [ "${LOCKBOX_NETWORK:-testnet}" != testnet ]; then
  echo "web-e2e runs on testnet only (LOCKBOX_NETWORK=${LOCKBOX_NETWORK})" >&2
  exit 1
fi
export LOCKBOX_NETWORK=testnet
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib.sh
source "$ROOT/scripts/lib.sh"
load_env
# A run spends testnet USDC from the client and the financier; top both up from the testnet DEX first, so a run never
# fails on what an earlier one left behind.
ensure_usdc client 400000000 >/dev/null   # 40 USDC
ensure_usdc financier 200000000 >/dev/null  # 20 USDC
export BUSINESS_SECRET CLIENT_SECRET FINANCIER_SECRET
BUSINESS_SECRET="$(st keys secret business)"
CLIENT_SECRET="$(st keys secret client)"
FINANCIER_SECRET="$(st keys secret financier)"
exec node --disable-warning=ExperimentalWarning "$ROOT/scripts/tools/web-e2e.ts" "$@"
