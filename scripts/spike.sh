#!/usr/bin/env bash
# Day-one go/no-go spike (spec v2, section 5). Testnet only.
#
# Proves, on the real network, the one protocol behaviour Lockbox depends on:
# a USDC SAC `transfer` to a W address (lockbox C + u64 invoice id) succeeds,
# credits C, and emits an event carrying `to_muxed_id`.
#
# Usage: scripts/spike.sh            (idempotent; re-running reuses accounts)
# Output: spike-out/results.md and spike-out/*.json (gitignored)
#
# Stops at the first failed check. If check 3 or 4 fails the plan is NO-GO:
# report it, do not fall back to a pay(id, amount) function silently.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT"

NETWORK=testnet
USDC_ISSUER="${USDC_ISSUER:-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5}"
USDC_ASSET="USDC:${USDC_ISSUER}"
HORIZON="https://horizon-testnet.stellar.org"
INVOICE_ID=7
TRANSFER_AMOUNT=50000000          # 5 USDC, in stroops (7 decimals)
BROWSER_AMOUNT=10000000           # 1 USDC for check 6
NEED_CLIENT=100000000             # 10 USDC (demo default)
NEED_FINANCIER=120000000          # 12 USDC (demo default)
BUY_TO=1000000000                 # top up to 100 USDC when short

OUT="$ROOT/spike-out"
mkdir -p "$OUT"
RESULTS="$OUT/results.md"
st() { stellar --config-dir "$ROOT/.local/stellar" "$@"; }   # project-local, gitignored identities
ts() { node "$ROOT/scripts/spike/$1.ts" "${@:2}"; }

say()  { printf '\n\033[1m== %s\033[0m\n' "$*"; }
pass() { printf '\033[32mPASS\033[0m %s\n' "$*"; echo "| $1 | PASS | ${*:2} |" >> "$RESULTS"; }
fail() {
  printf '\033[31mFAIL\033[0m %s\n' "$*"
  echo "| $1 | FAIL | ${*:2} |" >> "$RESULTS"
  case "$1" in
    3|4) printf '\n\033[31mNO-GO.\033[0m Check %s failed. Stop and re-pitch (spec v2 section 5).\n' "$1" ;;
  esac
  exit 1
}

# Invokes a contract, sends it, and prints the tx hash (the CLI logs it on stderr).
invoke_tx() {
  local log; log="$(mktemp)"
  if ! st contract invoke --network "$NETWORK" "$@" 2>"$log" >"$log.out"; then
    cat "$log" "$log.out" >&2; return 1
  fi
  grep -oE '(Signing transaction: |/tx/)[0-9a-f]{64}' "$log" | tail -1 | grep -oE '[0-9a-f]{64}'
}
# Read-only invoke (simulation only). Prints the result with quotes stripped.
view() { st contract invoke --network "$NETWORK" --send=no "$@" 2>/dev/null | tr -d '"'; }
usdc_balance() { view --id "$USDC_SAC" --source spike-client -- balance --id "$1"; }

{
  echo "# Spike results ($(date -u +%Y-%m-%dT%H:%M:%SZ))"
  echo
  echo "stellar CLI: $(stellar --version | head -1)  "
  echo "node: $(node --version), rustc: $(rustc --version | cut -d' ' -f2)"
  echo
  echo "| # | Result | Evidence |"
  echo "|---|---|---|"
} > "$RESULTS"

# ---------------------------------------------------------------- check 1
say "Check 1: fund client, business, financier with XLM + USDC"
USDC_SAC="$(st contract id asset --asset "$USDC_ASSET" --network "$NETWORK")"
curl -fsS "$HORIZON/assets?asset_code=USDC&asset_issuer=$USDC_ISSUER" > "$OUT/usdc-asset.json"
FLAGS="$(node -e 'const r=JSON.parse(require("fs").readFileSync(process.argv[1]))._embedded.records[0];console.log(JSON.stringify(r.flags))' "$OUT/usdc-asset.json")"
echo "USDC SAC: $USDC_SAC"
echo "issuer flags: $FLAGS"

for who in client business financier; do
  name="spike-$who"
  if ! st keys address "$name" >/dev/null 2>&1; then
    st keys generate "$name" --network "$NETWORK" --fund >/dev/null
  fi
  addr="$(st keys address "$name")"
  if ! grep -q "\"asset_issuer\": \"$USDC_ISSUER\"" <<<"$(curl -fsS "$HORIZON/accounts/$addr")"; then
    st tx new change-trust --network "$NETWORK" --source "$name" --line "$USDC_ASSET" >/dev/null 2>&1
  fi
  bal="$(usdc_balance "$addr")"
  if [ "$who" != business ] && [ "${bal:-0}" -lt "$BUY_TO" ]; then
    # Testnet USDC via the testnet DEX (XLM -> USDC); the Circle faucet is a captcha web form.
    st tx new path-payment-strict-receive --network "$NETWORK" --source "$name" \
      --send-asset native --send-max 20000000000 \
      --destination "$addr" --dest-asset "$USDC_ASSET" --dest-amount $((BUY_TO - bal)) >/dev/null 2>&1
    bal="$(usdc_balance "$addr")"
  fi
  echo "$name $addr USDC=$bal"
  declare "ADDR_${who^^}=$addr" "BAL_${who^^}=$bal"
done
if [ "$BAL_CLIENT" -ge "$NEED_CLIENT" ] && [ "$BAL_FINANCIER" -ge "$NEED_FINANCIER" ]; then
  pass 1 "USDC SAC \`$USDC_SAC\`, issuer flags \`$FLAGS\`; client $BAL_CLIENT, financier $BAL_FINANCIER stroops (bought on the testnet DEX)"
else
  fail 1 "client $BAL_CLIENT / financier $BAL_FINANCIER stroops, below demo needs"
fi

# ---------------------------------------------------------------- check 2
say "Check 2: deploy a contract, encode W(C, $INVOICE_ID), decode it back"
(cd "$ROOT" && stellar contract build --package lockbox-spike >/dev/null 2>&1)
WASM="$ROOT/target/wasm32v1-none/release/lockbox_spike.wasm"
C="$(st contract deploy --network "$NETWORK" --source spike-business --wasm "$WASM" 2>/dev/null | tail -1)"
W="$(ts w encode "$C" "$INVOICE_ID")"
DECODED="$(ts w decode "$W")"
# Cross-check against the Rust side: the deployed contract decodes the same W.
ONCHAIN_ID="$(view --id "$C" --source spike-client -- muxed_id --to "$W")"
echo "C=$C"; echo "W=$W"; echo "decoded=$DECODED; contract sees id=$ONCHAIN_ID"
if [ "$DECODED" = "$C $INVOICE_ID" ] && [ "$ONCHAIN_ID" = "$INVOICE_ID" ]; then
  pass 2 "C \`$C\` -> W \`$W\` -> (C, $INVOICE_ID); the deployed contract's \`muxed_id(W)\` also returns $INVOICE_ID"
else
  fail 2 "decoded '$DECODED', contract muxed_id '$ONCHAIN_ID'"
fi

# ---------------------------------------------------------------- check 3
say "Check 3: CLI USDC SAC transfer client -> W"
BEFORE="$(usdc_balance "$C")"
if TX3="$(invoke_tx --id "$USDC_SAC" --source spike-client -- transfer --from spike-client --to "$W" --amount "$TRANSFER_AMOUNT")" && [ -n "$TX3" ]; then
  pass 3 "transfer to W succeeded, tx \`$TX3\`"
else
  fail 3 "CLI transfer to W failed (see output above)"
fi

# ---------------------------------------------------------------- check 4
say "Check 4: RPC getEvents shows to_muxed_id"
if ts events --tx "$TX3" --sac "$USDC_SAC" --from "$ADDR_CLIENT" --to "$C" --id "$INVOICE_ID" --amount "$TRANSFER_AMOUNT" > "$OUT/check4-event.json"; then
  RETENTION="$(node -e 'console.log(JSON.parse(require("fs").readFileSync(process.argv[1])).rpc.ledgerRetentionWindow)' "$OUT/check4-event.json")"
  pass 4 "topics [transfer, client, C, USDC], data {amount: $TRANSFER_AMOUNT, to_muxed_id: $INVOICE_ID u64}; RPC retention window $RETENTION ledgers (spike-out/check4-event.json)"
else
  cat "$OUT/check4-event.json" >&2 || true
  fail 4 "event missing or wrong shape (spike-out/check4-event.json)"
fi

# ---------------------------------------------------------------- check 5
say "Check 5: SAC balance(C)"
AFTER="$(usdc_balance "$C")"
if [ $((AFTER - BEFORE)) -eq "$TRANSFER_AMOUNT" ]; then
  pass 5 "balance(C) $BEFORE -> $AFTER (+$TRANSFER_AMOUNT)"
else
  fail 5 "balance(C) $BEFORE -> $AFTER, expected +$TRANSFER_AMOUNT"
fi

# ---------------------------------------------------------------- check 6
say "Check 6: same transfer built and signed in a browser via Stellar Wallets Kit"
SECRET="$(st keys secret spike-client)"
if TX6="$(SPIKE_SECRET="$SECRET" ts browser --sac "$USDC_SAC" --w "$W" --amount "$BROWSER_AMOUNT")"; then
  pass 6 "headless Chromium, Wallets Kit with an injected testnet keypair module, tx \`$TX6\`. Manual run with a real wallet extension still to do."
else
  # Not a NO-GO (spec v2 section 5): ship the CLI/SDK path and document the wallet gap.
  echo "| 6 | FAIL | browser path failed; continue with CLI/SDK path and record the gap |" >> "$RESULTS"
  printf '\033[33mFAIL (non-blocking)\033[0m check 6\n'
fi

# ---------------------------------------------------------------- check 7
say "Check 7: Rust contract with fn f(to: MuxedAddress), soroban-sdk 30.0.0"
if cargo test -q -p lockbox-spike >"$OUT/check7.log" 2>&1; then
  pass 7 "\`cargo test -p lockbox-spike\`: a MuxedAddress argument accepts W(C, 7) and a SAC transfer to it credits C"
else
  fail 7 "see spike-out/check7.log"
fi

say "GO: all blocking checks passed. Results in spike-out/results.md"
cat "$RESULTS"
