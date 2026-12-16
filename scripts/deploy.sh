#!/usr/bin/env bash
# Deploys Lockbox to testnet (spec v2, section 7). Testnet only.
#
#   scripts/deploy.sh           set up accounts; deploy only if .env has no deployment
#   scripts/deploy.sh --fresh   always deploy a new factory and lockbox
#
# 1. Creates and friendbot-funds the business, financier, client and keeper
#    identities (in .local/stellar, gitignored).
# 2. Adds USDC trustlines for business, financier and client, and buys them
#    testnet USDC on the DEX. The keeper holds XLM only: it pays sweep fees.
# 3. Builds the contracts, uploads the lockbox wasm, deploys the factory with
#    the USDC SAC, and deploys the business's lockbox through the factory.
# 4. Writes DEPLOYMENTS.md (public, committed) and .env (gitignored).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cd "$ROOT"

FRESH=0
# `pnpm deploy:testnet -- --fresh` passes the "--" through: skip it.
for arg in "$@"; do
  case "$arg" in
    --) ;;
    --fresh) FRESH=1 ;;
    *) die "unknown argument: $arg (the only option is --fresh)" ;;
  esac
done
MAX_ADVANCE_BPS="${MAX_ADVANCE_BPS:-8000}"
# USDC each account is topped up to (stroops). Covers both demo runs twice.
FUND_FINANCIER="${FUND_FINANCIER:-500000000}"   # 50 USDC
FUND_CLIENT="${FUND_CLIENT:-500000000}"         # 50 USDC
FUND_BUSINESS="${FUND_BUSINESS:-100000000}"     # 10 USDC, for repay()

command -v stellar >/dev/null || die "stellar CLI not found (see README: Stellar CLI 30.0.1)"

# ---------------------------------------------------------------- accounts
say "Accounts"
KEEPER="$(ensure_identity keeper)"
USDC_SAC="$(st contract id asset --asset "$USDC_ASSET" --network "$NETWORK")"
BUSINESS="$(ensure_identity business)"
FINANCIER="$(ensure_identity financier)"
CLIENT="$(ensure_identity client)"
for who in business financier client; do ensure_trustline "$who"; done
BAL_F="$(ensure_usdc financier "$FUND_FINANCIER")"
BAL_C="$(ensure_usdc client "$FUND_CLIENT")"
BAL_B="$(ensure_usdc business "$FUND_BUSINESS")"
info "keeper    $KEEPER (XLM only)"
info "business  $BUSINESS  $(usdc "$BAL_B") USDC"
info "financier $FINANCIER  $(usdc "$BAL_F") USDC"
info "client    $CLIENT  $(usdc "$BAL_C") USDC"
info "USDC SAC  $USDC_SAC"

# ---------------------------------------------------------------- contracts
say "Build"
mkdir -p .local
if ! stellar contract build >.local/build.log 2>&1; then
  tail -40 .local/build.log >&2
  die "contract build failed (full log: .local/build.log)"
fi
LOCAL_HASH="$(sha256sum "$WASM_DIR/lockbox.wasm" | cut -d' ' -f1)"
FACTORY_WASM_HASH="$(sha256sum "$WASM_DIR/lockbox_factory.wasm" | cut -d' ' -f1)"
info "lockbox wasm $LOCAL_HASH"
info "factory wasm $FACTORY_WASM_HASH"

if [ "$FRESH" = 0 ] && [ -f .env ] && grep -q '^LOCKBOX_ID=C' .env; then
  ENV_BUSINESS="$(grep '^BUSINESS=' .env | cut -d= -f2)"
  [ "$ENV_BUSINESS" = "$BUSINESS" ] ||
    die ".env was written for business $ENV_BUSINESS but .local/stellar holds $BUSINESS: restore the matching identities or run with --fresh"
  set -a; . <(grep -v '^KEEPER_SECRET=' .env); set +a
  # An RPC error must not look like "no lockbox" and trigger a redeploy.
  OWNER_LOCKBOX="$(view --id "$FACTORY_ID" --source keeper -- lockbox_of --business "$BUSINESS")" ||
    die "could not read the factory $FACTORY_ID (RPC error above); not redeploying. Retry, or run with --fresh"
  if [ "$OWNER_LOCKBOX" = "$LOCKBOX_ID" ]; then
    say "Existing deployment kept (scripts/deploy.sh --fresh to redeploy)"
    info "factory $FACTORY_ID"; info "lockbox $LOCKBOX_ID"
    DEPLOYED_FACTORY_HASH="${FACTORY_WASM_HASH_DEPLOYED:-unknown}"
    if [ "$LOCKBOX_WASM_HASH" != "$LOCAL_HASH" ] || [ "$DEPLOYED_FACTORY_HASH" != "$FACTORY_WASM_HASH" ]; then
      printf '\033[33mWARNING\033[0m the deployed contracts differ from the local build. Run with --fresh to deploy the new code.\n' >&2
    fi
    exit 0
  fi
  info ".env names a lockbox the factory doesn't know; deploying a new one"
fi

say "Deploy"
# A run that deployed the factory but failed before the lockbox resumes from
# here instead of deploying a second factory.
PARTIAL=.local/deploy.partial
if [ "$FRESH" = 0 ] && [ -f "$PARTIAL" ]; then
  . "$PARTIAL"
  DEPLOYED_HASH="$(view --id "$FACTORY_ID" --source keeper -- lockbox_wasm_hash)" || die "could not read the partial deploy's factory"
  if [ "$DEPLOYED_HASH" = "$LOCAL_HASH" ]; then
    info "resuming: factory $FACTORY_ID was deployed by an earlier run"
  else
    info "the earlier run's factory runs other code; starting over"; rm -f "$PARTIAL"
  fi
fi
[ "$FRESH" = 1 ] && rm -f "$PARTIAL"
if [ ! -f "$PARTIAL" ]; then
  DEPLOY_LEDGER="$(latest_ledger)"
  tx contract upload --source business --wasm "$WASM_DIR/lockbox.wasm"
  LOCKBOX_WASM_HASH="$(tail -1 <<<"$TX_OUT")"; UPLOAD_TX="$LAST_TX"   # empty when the same wasm was already on the network
  [ "$LOCKBOX_WASM_HASH" = "$LOCAL_HASH" ] || die "uploaded hash $LOCKBOX_WASM_HASH != local $LOCAL_HASH"
  info "lockbox wasm uploaded   tx ${UPLOAD_TX:-none (already on the network)}"
  if [ -n "$UPLOAD_TX" ]; then UPLOAD_ROW="[\`$UPLOAD_TX\`](https://stellar.expert/explorer/testnet/tx/$UPLOAD_TX)"; else UPLOAD_ROW="already on the network"; fi

  tx contract deploy --source business --wasm "$WASM_DIR/lockbox_factory.wasm" \
    -- --lockbox_wasm_hash "$LOCKBOX_WASM_HASH" --usdc "$USDC_SAC"
  FACTORY_ID="$(tail -1 <<<"$TX_OUT")"; FACTORY_TX="$LAST_TX"
  info "factory  $FACTORY_ID   tx $FACTORY_TX"
  printf 'DEPLOY_LEDGER=%q\nLOCKBOX_WASM_HASH=%q\nUPLOAD_ROW=%q\nFACTORY_ID=%q\nFACTORY_TX=%q\n' \
    "$DEPLOY_LEDGER" "$LOCKBOX_WASM_HASH" "$UPLOAD_ROW" "$FACTORY_ID" "$FACTORY_TX" > "$PARTIAL"
fi

# The business signs its own deploy (factory.deploy requires its auth). A
# resumed run whose lockbox was already deployed reuses it: deploying again
# would fail with AlreadyDeployed.
EXISTING="$(view --id "$FACTORY_ID" --source keeper -- lockbox_of --business "$BUSINESS")" ||
  die "could not read lockbox_of from factory $FACTORY_ID (RPC error above); retry"
if [ -n "$EXISTING" ] && [ "$EXISTING" != null ]; then
  LOCKBOX_ID="${EXISTING//\"/}"; LOCKBOX_ROW="deployed by an earlier run"
  info "lockbox  $LOCKBOX_ID   already deployed by an earlier run"
else
  tx contract invoke --id "$FACTORY_ID" --source business \
    -- deploy --business "$BUSINESS" --max_advance_bps "$MAX_ADVANCE_BPS"
  LOCKBOX_ID="$TX_OUT"; LOCKBOX_TX="$LAST_TX"
  LOCKBOX_ROW="[\`$LOCKBOX_TX\`](https://stellar.expert/explorer/testnet/tx/$LOCKBOX_TX)"
  info "lockbox  $LOCKBOX_ID   tx $LOCKBOX_TX"
fi

# ---------------------------------------------------------------- verify
say "Verify"
[ "$(view --id "$FACTORY_ID" --source keeper -- is_lockbox --address "$LOCKBOX_ID")" = true ] || die "factory does not recognise the lockbox"
[ "$(view --id "$LOCKBOX_ID" --source keeper -- usdc)" = "$USDC_SAC" ] || die "lockbox usdc() mismatch"
[ "$(view --id "$LOCKBOX_ID" --source keeper -- business)" = "$BUSINESS" ] || die "lockbox business() mismatch"
[ "$(view --id "$LOCKBOX_ID" --source keeper -- max_advance_bps)" = "$MAX_ADVANCE_BPS" ] || die "max_advance_bps mismatch"
info "is_lockbox, usdc(), business(), max_advance_bps() all match"
rm -f "$PARTIAL"

# ---------------------------------------------------------------- outputs
umask 077
cat > .env <<EOF
# Written by scripts/deploy.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ). Testnet only. Never commit this file.
NETWORK=$NETWORK
RPC_URL=$RPC_URL
HORIZON_URL=$HORIZON
NETWORK_PASSPHRASE="$PASSPHRASE"
USDC_SAC=$USDC_SAC
FACTORY_ID=$FACTORY_ID
LOCKBOX_ID=$LOCKBOX_ID
LOCKBOX_WASM_HASH=$LOCKBOX_WASM_HASH
FACTORY_WASM_HASH_DEPLOYED=$FACTORY_WASM_HASH
DEPLOY_LEDGER=$DEPLOY_LEDGER
BUSINESS=$BUSINESS
FINANCIER=$FINANCIER
CLIENT=$CLIENT
KEEPER=$KEEPER
# The local indexer (pnpm indexer). Hosted builds set their own https URL.
INDEXER_URL=${INDEXER_URL:-http://localhost:8787}
# The indexer signs sweep() with this key. It holds testnet XLM only.
KEEPER_SECRET=$(st keys secret keeper)
EOF
umask 022

cat > DEPLOYMENTS.md <<EOF
# Deployments

Written by \`scripts/deploy.sh\` on $(date -u +%Y-%m-%d). **Testnet only.**
Secrets are never written here; they stay in \`.local/stellar\` and \`.env\` (both gitignored).

| What | Value |
|---|---|
| Network | Stellar testnet (\`$PASSPHRASE\`) |
| RPC | $RPC_URL |
| USDC (Circle testnet) SAC | \`$USDC_SAC\` |
| USDC issuer | \`$USDC_ISSUER\` |
| LockboxFactory | \`$FACTORY_ID\` |
| Lockbox (demo business) | \`$LOCKBOX_ID\` |
| Lockbox wasm hash | \`$LOCKBOX_WASM_HASH\` |
| Factory wasm hash | \`$FACTORY_WASM_HASH\` |
| Max advance | $MAX_ADVANCE_BPS bps |
| Deploy ledger (indexer start) | $DEPLOY_LEDGER |

## Demo accounts (public keys)

| Role | Address |
|---|---|
| Business | \`$BUSINESS\` |
| Financier | \`$FINANCIER\` |
| Client (payer) | \`$CLIENT\` |
| Keeper (pays sweep fees, XLM only) | \`$KEEPER\` |
$(if st keys address keeper-hosted >/dev/null 2>&1; then echo "| Hosted keeper (Railway, XLM only) | \`$(st keys address keeper-hosted)\` |"; fi)

## Deploy transactions

| Step | Tx hash |
|---|---|
| Upload lockbox wasm | $UPLOAD_ROW |
| Deploy factory | [\`$FACTORY_TX\`](https://stellar.expert/explorer/testnet/tx/$FACTORY_TX) |
| \`factory.deploy(business, $MAX_ADVANCE_BPS)\` | $LOCKBOX_ROW |

Explorer: [factory](https://stellar.expert/explorer/testnet/contract/$FACTORY_ID),
[lockbox](https://stellar.expert/explorer/testnet/contract/$LOCKBOX_ID).
EOF

say "Done"
info "DEPLOYMENTS.md written; .env written (gitignored)"
