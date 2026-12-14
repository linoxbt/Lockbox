#!/usr/bin/env bash
# Runs the browser end-to-end check (scripts/tools/web-e2e.ts) against testnet.
# Needs the web app (pnpm web) and the indexer (pnpm indexer) running.
# Secrets are read from the local Stellar CLI config and passed only through
# the environment of this one process.
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
# shellcheck source=lib.sh
source "$ROOT/scripts/lib.sh"
load_env
export BUSINESS_SECRET CLIENT_SECRET FINANCIER_SECRET
BUSINESS_SECRET="$(st keys secret business)"
CLIENT_SECRET="$(st keys secret client)"
FINANCIER_SECRET="$(st keys secret financier)"
exec node --disable-warning=ExperimentalWarning "$ROOT/scripts/tools/web-e2e.ts" "$@"
