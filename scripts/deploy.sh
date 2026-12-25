#!/usr/bin/env bash
# Deploys Lockbox (spec v2, section 7). Testnet by default.
#
#   scripts/deploy.sh           set up accounts; deploy only if .env has no deployment
#   scripts/deploy.sh --fresh   always deploy a new factory and lockbox
#   scripts/deploy.sh --fund    mainnet: also create and fund the demo financier and client (real USDC)
#
#   LOCKBOX_NETWORK=mainnet CONFIRM_MAINNET=yes scripts/deploy.sh
#                               the same on Stellar mainnet, with real XLM and USDC
#                               (D-051): writes .env.mainnet and DEPLOYMENTS.mainnet.md
#
# 1. Creates the business, financier, client and keeper identities (in
#    .local/stellar[-mainnet], gitignored). Testnet: friendbot funds them.
#    Mainnet: the business is the owner's imported wallet and pays the others'
#    starting XLM.
# 2. Adds USDC trustlines for business, financier and client, and buys them
#    USDC on the DEX. The keeper holds XLM only: it pays sweep fees.
# 3. Builds the contracts, uploads the lockbox wasm, deploys the factory with
#    the USDC SAC, and deploys the business's lockbox through the factory.
# 4. Writes DEPLOYMENTS[.mainnet].md (public, committed) and .env[.mainnet]
#    (gitignored).
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cd "$ROOT"

FRESH=0
FUND=0
# `pnpm deploy:testnet -- --fresh` passes the "--" through: skip it.
for arg in "$@"; do
  case "$arg" in
    --) ;;
    --fresh) FRESH=1 ;;
    --fund) FUND=1 ;;
    *) die "unknown argument: $arg (options: --fresh, --fund)" ;;
  esac
done
# Testnet accounts are free (friendbot and the testnet DEX); they are always set up.
[ "$LOCKBOX_NETWORK" = mainnet ] || FUND=1
MAX_ADVANCE_BPS="${MAX_ADVANCE_BPS:-8000}"
if [ "$LOCKBOX_NETWORK" = mainnet ]; then
  [ "${CONFIRM_MAINNET:-}" = yes ] || die "this deploys to Stellar mainnet and spends real XLM and USDC.
  Run it again with CONFIRM_MAINNET=yes to go ahead (about 45 XLM for the contracts, see D-051)."
  # Real money: just enough USDC for the tiny demo (demo.sh's mainnet amounts).
  FUND_FINANCIER="${FUND_FINANCIER:-5000000}"   # 0.50 USDC
  FUND_CLIENT="${FUND_CLIENT:-7000000}"         # 0.70 USDC
  FUND_BUSINESS="${FUND_BUSINESS:-0}"           # repay() is paid from the advance
  # Stop before spending anything if the business can't cover the deploy.
  MAINNET_MIN_XLM="${MAINNET_MIN_XLM:-60}"
else
  # USDC each account is topped up to (stroops). Covers both demo runs twice.
  FUND_FINANCIER="${FUND_FINANCIER:-500000000}"   # 50 USDC
  FUND_CLIENT="${FUND_CLIENT:-500000000}"         # 50 USDC
  FUND_BUSINESS="${FUND_BUSINESS:-100000000}"     # 10 USDC, for repay()
fi

command -v stellar >/dev/null || die "stellar CLI not found (see README: Stellar CLI 30.0.1)"

# ---------------------------------------------------------------- existing deployment
# Checked before anything else, so re-running against a live deployment touches no account and spends nothing
# (audit B2: on mainnet the account setup below creates and funds accounts with real XLM and USDC).
if [ "$FRESH" = 0 ] && [ -f "$ENV_FILE" ] && grep -q '^LOCKBOX_ID=C' "$ENV_FILE"; then
  BUSINESS="$(st keys address business 2>/dev/null)" || die "no business key in $CONFIG_DIR for the deployment in $(basename "$ENV_FILE"): restore it or run with --fresh"
  # Under pipefail a file without the line would end the script here without a word.
  ENV_BUSINESS="$(grep '^BUSINESS=' "$ENV_FILE" | cut -d= -f2 || true)"
  [ -n "$ENV_BUSINESS" ] ||
    die "$(basename "$ENV_FILE") records lockbox $(grep '^LOCKBOX_ID=' "$ENV_FILE" | cut -d= -f2) but has no BUSINESS= line: restore it (the business's G address) or run with --fresh"
  [ "$ENV_BUSINESS" = "$BUSINESS" ] ||
    die "$(basename "$ENV_FILE") was written for business $ENV_BUSINESS but $CONFIG_DIR holds $BUSINESS: restore the matching identities or run with --fresh"
  # the deployment's .env file, written by this script
  set -a
  # shellcheck disable=SC1090
  . <(grep -v '^KEEPER_SECRET=' "$ENV_FILE")
  set +a
  # An RPC error must not look like "no lockbox" and trigger a redeploy.
  OWNER_LOCKBOX="$(VIEW_SOURCE=business view --id "$FACTORY_ID" --source business -- lockbox_of --business "$BUSINESS")" ||
    die "could not read the factory $FACTORY_ID (RPC error above); not redeploying. Retry, or run with --fresh"
  # Mainnet: a mismatch dies here instead of redeploying (deploy_decision, lib.sh).
  DECISION="$(deploy_decision "$LOCKBOX_NETWORK" "$FRESH" "$LOCKBOX_ID" "$OWNER_LOCKBOX")" || exit 1
  if [ "$DECISION" = keep ]; then
    say "Existing deployment kept (scripts/deploy.sh --fresh to redeploy)"
    info "factory $FACTORY_ID"; info "lockbox $LOCKBOX_ID"
    mkdir -p .local
    if stellar contract build >.local/build.log 2>&1; then
      LOCAL_HASH="$(sha256sum "$WASM_DIR/lockbox.wasm" | cut -d' ' -f1)"
      FACTORY_WASM_HASH="$(sha256sum "$WASM_DIR/lockbox_factory.wasm" | cut -d' ' -f1)"
      if [ "$LOCKBOX_WASM_HASH" != "$LOCAL_HASH" ] || [ "${FACTORY_WASM_HASH_DEPLOYED:-unknown}" != "$FACTORY_WASM_HASH" ]; then
        printf '\033[33mWARNING\033[0m the deployed contracts differ from the local build. Run with --fresh to deploy the new code.\n' >&2
      fi
    else
      info "(contract build failed, so the deployed code was not compared with it: .local/build.log)"
    fi
    exit 0
  fi
  info "$(basename "$ENV_FILE") names a lockbox the factory doesn't know; deploying a new one"
elif [ "$FRESH" = 0 ] && [ "$LOCKBOX_NETWORK" = mainnet ] && [ -f "$ENV_FILE" ]; then
  # A mainnet record without a lockbox is not a fresh start: deploying would spend real XLM next to whatever it
  # describes. (An interrupted deploy resumes from .local/deploy-mainnet.partial, written before this file.)
  die "$(basename "$ENV_FILE") exists but records no lockbox (LOCKBOX_ID=C…). Not deploying on mainnet without being asked;
  check it, then: CONFIRM_MAINNET=yes LOCKBOX_NETWORK=mainnet pnpm deploy:testnet -- --fresh"
fi

# ---------------------------------------------------------------- accounts
say "Accounts ($NET_LABEL)"
BUSINESS="$(ensure_identity business)"
if [ "$LOCKBOX_NETWORK" = mainnet ]; then
  # Everything from here on spends (accounts, trustlines, uploads, deploys): check the floor first, whether this is
  # a first deploy, a --fresh one or a resumed one.
  XLM="$(xlm_balance "$BUSINESS")"
  info "business holds $XLM XLM"
  require_min_xlm "$XLM" "$MAINNET_MIN_XLM"
fi
KEEPER="$(ensure_identity keeper)"
USDC_SAC="$(st contract id asset --asset "$USDC_ASSET" --network "$NETWORK")"
ensure_trustline business
BAL_B="$(if [ "$FUND_BUSINESS" -gt 0 ]; then ensure_usdc business "$FUND_BUSINESS"; else usdc_balance "$BUSINESS"; fi)"
if [ "$FUND" = 1 ]; then
  FINANCIER="$(ensure_identity financier)"
  CLIENT="$(ensure_identity client)"
  for who in financier client; do ensure_trustline "$who"; done
  BAL_F="$(ensure_usdc financier "$FUND_FINANCIER")"
  BAL_C="$(ensure_usdc client "$FUND_CLIENT")"
  info "financier $FINANCIER  $(usdc "$BAL_F") USDC"
  info "client    $CLIENT  $(usdc "$BAL_C") USDC"
else
  # Mainnet without --fund: no demo accounts are created or funded (they would hold real USDC).
  FINANCIER="$(st keys address financier 2>/dev/null || true)"
  CLIENT="$(st keys address client 2>/dev/null || true)"
  info "demo financier and client not funded (pass --fund to create them and buy their USDC)"
fi
info "keeper    $KEEPER (XLM only)"
info "business  $BUSINESS  $(usdc "$BAL_B") USDC"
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

say "Deploy"
# A run that deployed the factory but failed before the lockbox resumes from
# here instead of deploying a second factory.
PARTIAL=".local/deploy${NET_SUFFIX}.partial"
if [ "$FRESH" = 0 ] && [ -f "$PARTIAL" ]; then
  # written by an earlier run of this script
  # shellcheck disable=SC1090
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
  if [ -n "$UPLOAD_TX" ]; then UPLOAD_ROW="[\`$UPLOAD_TX\`]($EXPLORER/tx/$UPLOAD_TX)"; else UPLOAD_ROW="already on the network"; fi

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
  LOCKBOX_ROW="[\`$LOCKBOX_TX\`]($EXPLORER/tx/$LOCKBOX_TX)"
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
cat > "$ENV_FILE" <<EOF
# Written by scripts/deploy.sh on $(date -u +%Y-%m-%dT%H:%M:%SZ). $NET_LABEL. Never commit this file.
LOCKBOX_NETWORK=$LOCKBOX_NETWORK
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
# The indexer signs sweep() with this key. It holds XLM only, for fees.
KEEPER_SECRET=$(st keys secret keeper)
EOF
umask 022

# A new deployment replaces the record of the old one, including the sections added to it by hand (hosting, costs,
# closures): the old file is kept in deployments-archive/ rather than lost (audit).
if [ -f "$DEPLOYMENTS_FILE" ] && ! grep -q "$LOCKBOX_ID" "$DEPLOYMENTS_FILE"; then
  mkdir -p deployments-archive
  ARCHIVED="deployments-archive/$(basename "$DEPLOYMENTS_FILE" .md)-until-$(date -u +%Y-%m-%dT%H%M%SZ).md"
  [ -e "$ARCHIVED" ] && die "$ARCHIVED already exists: not overwriting an archived deployment record"
  cp "$DEPLOYMENTS_FILE" "$ARCHIVED"
  info "previous $(basename "$DEPLOYMENTS_FILE") kept as $ARCHIVED (commit it)"
fi
cat > "$DEPLOYMENTS_FILE" <<EOF
# Deployments ($NET_LABEL)

Written by \`scripts/deploy.sh\` on $(date -u +%Y-%m-%d). $(if [ "$LOCKBOX_NETWORK" = mainnet ]; then echo "**Mainnet: real USDC. The contracts have not had an outside security audit.**"; else echo "**Testnet: test money only.**"; fi)
Secrets are never written here; they stay in \`.local/stellar$NET_SUFFIX\` and \`$(basename "$ENV_FILE")\` (both gitignored).

| What | Value |
|---|---|
| Network | $NET_LABEL (\`$PASSPHRASE\`) |
| RPC | $RPC_URL |
| USDC (Circle$([ "$LOCKBOX_NETWORK" = testnet ] && echo " testnet")) SAC | \`$USDC_SAC\` |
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
| Deploy factory | [\`$FACTORY_TX\`]($EXPLORER/tx/$FACTORY_TX) |
| \`factory.deploy(business, $MAX_ADVANCE_BPS)\` | $LOCKBOX_ROW |

Explorer: [factory]($EXPLORER/contract/$FACTORY_ID),
[lockbox]($EXPLORER/contract/$LOCKBOX_ID).
EOF

say "Done"
info "$(basename "$DEPLOYMENTS_FILE") written; $(basename "$ENV_FILE") written (gitignored)"
