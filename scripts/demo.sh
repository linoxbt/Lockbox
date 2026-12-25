#!/usr/bin/env bash
# The Lockbox demo, headless (spec v2, section 6). Prints every transaction
# hash and writes demo-out/walkthrough.md. Testnet by default;
# LOCKBOX_NETWORK=mainnet CONFIRM_MAINNET=yes runs it on mainnet with real
# USDC at tiny amounts (D-051) and writes demo-out/walkthrough-mainnet.md.
#
#   scripts/demo.sh               run the demo (deploys first if .env is missing)
#   scripts/demo.sh --keep-open   leave the second financing open at the end
#
# Amounts come from .env (DEMO_* keys) and default to the spec's:
#   invoice 10, advance 8, fee 0.20     then     invoice 5, advance 4, fee 0.10
#
# The sweep is done by the real keeper: the script starts the indexer (API +
# keeper) in the background unless one is already serving INDEXER_URL.
set -euo pipefail
. "$(dirname "${BASH_SOURCE[0]}")/lib.sh"
cd "$ROOT"

KEEP_OPEN=0
RESUME=""
while [ $# -gt 0 ]; do
  case "$1" in
    --keep-open) KEEP_OPEN=1 ;;
    # --resume <run>: finish a run that stopped after its advance (step 5), for
    # example on a dropped mainnet transaction. Appends to its walkthrough.
    --resume) RESUME="${2:?--resume needs the run id, e.g. 20261222-113127}"; shift ;;
    *) printf 'unknown argument: %s\n' "$1" >&2; exit 1 ;;
  esac
  shift
done

if [ "$LOCKBOX_NETWORK" = mainnet ]; then
  [ "${CONFIRM_MAINNET:-}" = yes ] || die "this runs the demo on Stellar mainnet with real USDC. Run it again with CONFIRM_MAINNET=yes"
  # Real money: a 0.50 USDC invoice, then a 0.20 one (D-051).
  D=(0.50 0.40 0.01 0.20 0.10 0.01)
else
  D=(10 8 0.20 5 4 0.10)
fi
if [ ! -f "$ENV_FILE" ]; then
  # Mainnet deploys spend real XLM: only ever on the operator's explicit command, never as a demo's side effect.
  [ "$LOCKBOX_NETWORK" = mainnet ] && die "no mainnet deployment ($(basename "$ENV_FILE") not found). The demo does not deploy on mainnet by itself;
  deploy first, explicitly: CONFIRM_MAINNET=yes LOCKBOX_NETWORK=mainnet pnpm deploy:testnet -- --fund"
  say "No deployment yet: running scripts/deploy.sh"; bash scripts/deploy.sh
fi
load_env
INDEXER_URL="${INDEXER_URL:-http://localhost:8787}"
INVOICE="$(stroops "${DEMO_INVOICE:-${D[0]}}")"
PRINCIPAL="$(stroops "${DEMO_PRINCIPAL:-${D[1]}}")"
FEE="$(stroops "${DEMO_FEE:-${D[2]}}")"
INVOICE2="$(stroops "${DEMO2_INVOICE:-${D[3]}}")"
PRINCIPAL2="$(stroops "${DEMO2_PRINCIPAL:-${D[4]}}")"
FEE2="$(stroops "${DEMO2_FEE:-${D[5]}}")"
L="$LOCKBOX_ID"
DUE=$(( $(date +%s) + 30 * 86400 ))

mkdir -p demo-out
WALK="demo-out/walkthrough${NET_SUFFIX}.md"
[ -z "$RESUME" ] && {
  echo "# Demo walkthrough ($(date -u +%Y-%m-%dT%H:%M:%SZ), $NET_LABEL)"
  echo
  echo "Lockbox \`$L\`, factory \`$FACTORY_ID\`, USDC \`$USDC_SAC\`."
  echo
  echo "| # | Step | Signed by | Tx |"
  echo "|---|---|---|---|"
} > "$WALK"
STEP=0
if [ -n "$RESUME" ]; then
  [ -f "$WALK" ] || { echo "no $WALK to resume" >&2; exit 1; }
  STEP="$(grep -cE '^\| [0-9]+ \|' "$WALK")"
fi
# record "<step>" "<signer>": prints and logs LAST_TX
record() {
  STEP=$((STEP + 1))
  printf '   \033[2mtx\033[0m %s\n   \033[2m   %s/tx/%s\033[0m\n' "$LAST_TX" "$EXPLORER" "$LAST_TX" >&2
  echo "| $STEP | $1 | $2 | [\`${LAST_TX:0:12}…\`]($EXPLORER/tx/$LAST_TX) |" >> "$WALK"
}
# reject "<step>" "<expected name>" <invoke args...>: shows a live rejection from simulation
reject() {
  local step="$1" expected="$2"; shift 2
  local got; got="$(would_fail "$@")"
  if [[ "$got" == *"#"* ]]; then
    local code="${got##*#}"; code="${code%)}"
    local name; name="$(node scripts/tools/errname.ts "$code")"
    printf '   \033[31mrejected\033[0m %s %s\n' "$got" "$name" >&2
    echo "| – | $step | – | rejected: \`$got\` $name |" >> "$WALK"
    [ "$name" = "$expected" ] || die "expected $expected, got $name"
  else
    die "$step: expected $expected, but the call would succeed"
  fi
}
bal() { usdc "$(usdc_balance "$1")"; }
# The open request's sequence number (D-032).
# Retried: a load-balanced RPC can answer from a node a ledger behind the
# transaction that opened the request.
request_seq() {
  local seq
  for _ in 1 2 3 4 5 6; do
    seq="$(view --id "$L" --source keeper -- get_request | grep -oE 'seq:[0-9]+' | cut -d: -f2 || true)"
    [ -n "$seq" ] && { echo "$seq"; return 0; }
    sleep 3
  done
  die "could not read the open request's number"
}
inv() { node scripts/tools/w.ts "$L" "$1"; }
# An invoice's reference: the SHA-256 of its invoice number (D-045).
ref() { printf '%s' "$1" | sha256sum | cut -c1-64; }

# ---------------------------------------------------------------- indexer + keeper
STARTED_INDEXER=0
if grep -q "\"$L\"" <<<"$(curl -fsS "$INDEXER_URL/health" 2>/dev/null)"; then
  info "using the indexer already serving $INDEXER_URL"
elif curl -fsS "$INDEXER_URL/health" >/dev/null 2>&1; then
  die "$INDEXER_URL is serving an indexer for another lockbox. Stop it, or run with INDEXER_URL=http://localhost:8788"
else
  say "Starting the indexer and keeper in the background"
  PORT="$(node -e 'const u=new URL(process.argv[1]);if(!/^(localhost|127\.0\.0\.1)$/.test(u.hostname))process.exit(1);console.log(u.port||(u.protocol==="https:"?443:80))' "$INDEXER_URL")" ||
    die "INDEXER_URL=$INDEXER_URL is not a local URL and nothing answers there"

  node --disable-warning=ExperimentalWarning indexer/src/main.ts --port "$PORT" --interval 3000 > "demo-out/indexer${NET_SUFFIX}.log" 2>&1 &
  INDEXER_PID=$!; STARTED_INDEXER=1
  trap '[ "$STARTED_INDEXER" = 1 ] && kill $INDEXER_PID 2>/dev/null || true' EXIT
  for _ in $(seq 30); do grep -q "\"$L\"" <<<"$(curl -fsS "$INDEXER_URL/health" 2>/dev/null)" && break; sleep 1; done
  grep -q "\"$L\"" <<<"$(curl -fsS "$INDEXER_URL/health" 2>/dev/null)" || die "indexer did not start (demo-out/indexer${NET_SUFFIX}.log)"
  info "indexer on $INDEXER_URL (log: demo-out/indexer${NET_SUFFIX}.log)"
fi
# Waits for the first `swept` event on invoice $1 and prints its tx hash and
# amount. It watches the lockbox's own events, not this keeper's run list, so
# it also works when another keeper (the hosted one) sweeps first.
wait_for_sweep() {
  local id="$1"
  for _ in $(seq 60); do
    local found
    found="$(curl -fsS "$INDEXER_URL/invoices/$id" 2>/dev/null |
      node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const e=(JSON.parse(s).events||[]).find(e=>e.name==="swept");if(e)console.log(e.txHash,e.data.paid)})' || true)"
    if [ -n "$found" ]; then echo "$found"; return 0; fi
    sleep 2
  done
  return 1
}

if [ -z "$RESUME" ]; then
# ---------------------------------------------------------------- clean slate
say "Preflight: a clean lockbox"
if [ "$(view --id "$L" --source keeper -- get_request)" != null ]; then
  tx contract invoke --id "$L" --source business -- revoke_request; info "revoked a leftover request"; record "Revoke leftover request" business
fi
if [ "$(view --id "$L" --source keeper -- get_active)" != null ]; then
  OWED="$(view --id "$L" --source keeper -- owed)"
  tx contract invoke --id "$L" --source business -- repay --amount "$OWED"
  info "closed a leftover financing with repay($(usdc "$OWED"))"; record "Close leftover financing (repay)" business
fi
LEFT="$(usdc_balance "$L")"
if [ "${LEFT:-0}" -gt 0 ]; then
  # Rule: everything in the lockbox repays the next financier first. Withdraw it now.
  tx contract invoke --id "$L" --source business -- withdraw --to "$BUSINESS" --amount "$LEFT"
  info "withdrew $(usdc "$LEFT") USDC already in the lockbox (it would go to the financier)"; record "Withdraw leftover balance" business
fi
info "lockbox balance $(bal "$L") USDC; business $(bal "$BUSINESS"), financier $(bal "$FINANCIER"), client $(bal "$CLIENT")"

# ---------------------------------------------------------------- 1. invoice
# An invoice's reference is the SHA-256 of its document; with no file, of its
# invoice number (D-045). The numbers are unique per run.
RUN="$(date -u +%Y%m%d-%H%M%S)"
NUM1="DEMO-$RUN-1"; NUM2="DEMO-$RUN-2"
REF1="$(ref "$NUM1")"; REF2="$(ref "$NUM2")"
say "1. The business creates a $(usdc "$INVOICE") USDC invoice ($NUM1)"
tx contract invoke --id "$L" --source business -- create_invoice --amount "$INVOICE" --due "$DUE" --debtor "$CLIENT" --reference "$REF1"
ID="$TX_OUT"; record "\`create_invoice($(usdc "$INVOICE") USDC, ref sha256(\"$NUM1\"))\` → id $ID" business
W="$(inv "$ID")"
info "invoice $ID pays to $W"
echo "| | Invoice $ID payment address | | \`$W\` |" >> "$WALK"

say "2. The client acknowledges it on-chain"
tx contract invoke --id "$L" --source client -- acknowledge --id "$ID" --reference "$REF1"
record "\`acknowledge($ID, ref)\`" client

say "3. The business requests an advance of $(usdc "$PRINCIPAL") + $(usdc "$FEE") fee"
tx contract invoke --id "$L" --source business -- request_advance --id "$ID" --financier "$FINANCIER" --principal "$PRINCIPAL" --fee "$FEE"
record "\`request_advance($ID, financier, $(usdc "$PRINCIPAL"), $(usdc "$FEE"))\`" business
SEQ="$(request_seq)"; info "request #$SEQ"
reject "Withdraw while the request is open" RequestPending --id "$L" --source business -- withdraw --to "$BUSINESS" --amount 1

say "4. The financier's pre-advance checklist"
sleep 4   # let the indexer catch up to the request
node scripts/tools/checklist.ts --id "$ID" --principal "$PRINCIPAL" --fee "$FEE" --seq "$SEQ" --indexer "$INDEXER_URL" ||
  die "checklist failed: the financier would not advance"
echo "| – | Pre-advance checklist | financier | all green |" >> "$WALK"

say "5. The financier advances $(usdc "$PRINCIPAL") USDC"
B0="$(bal "$BUSINESS")"
tx contract invoke --id "$L" --source financier -- advance --id "$ID" --principal "$PRINCIPAL" --fee "$FEE" --seq "$SEQ"
record "\`advance($ID, $(usdc "$PRINCIPAL"), $(usdc "$FEE"), request #$SEQ)\`: $(usdc "$PRINCIPAL") USDC financier → business" financier
info "business balance $B0 -> $(bal "$BUSINESS") USDC; owed $(usdc "$(view --id "$L" --source keeper -- owed)")"

else
  # Resume: the run's open financing, its invoice and request number.
  RUN="$RESUME"; NUM1="DEMO-$RUN-1"; NUM2="DEMO-$RUN-2"; REF1="$(ref "$NUM1")"; REF2="$(ref "$NUM2")"
  ID="$(view --id "$L" --source keeper -- get_active | grep -oE 'invoice_id:[0-9]+' | cut -d: -f2)" ||
    die "nothing to resume: no open financing"
  SEQ="$(grep -oE 'request #[0-9]+' "$WALK" | tail -1 | grep -oE '[0-9]+')"
  W="$(inv "$ID")"
  say "Resuming run $RUN at step 6: invoice $ID is financed (request #$SEQ)"
  echo "| – | Resumed: the client's payment was dropped by the network (never included) and is sent again | – | – |" >> "$WALK"
fi

say "6. The client pays $(usdc "$INVOICE") USDC to the W address (plain SAC transfer)"
F0="$(bal "$FINANCIER")"
tx contract invoke --id "$USDC_SAC" --source client -- transfer --from client --to "$W" --amount "$INVOICE"
record "USDC \`transfer(client → W, $(usdc "$INVOICE"))\`: event has \`to_muxed_id = $ID\`" client

say "7. The keeper sweeps: the financier is repaid first"
read -r SWEEP_TX SWEEP_PAID < <(wait_for_sweep "$ID") || die "no keeper sweep within 2 minutes (demo-out/indexer${NET_SUFFIX}.log)"
LAST_TX="$SWEEP_TX"; record "\`sweep()\` by the keeper: $(usdc "$SWEEP_PAID") USDC lockbox → financier" keeper
info "financier $F0 -> $(bal "$FINANCIER") USDC; lockbox holds $(bal "$L") USDC"
S="$(view --id "$L" --source keeper -- get_invoice --id "$ID" | grep -oE 'status:[0-9]+' | cut -d: -f2 || true)"
STATUSES=(Open Financed Settled Released Cancelled)
# An unreadable or new status must not end the run here: the sweep already happened.
if [[ "$S" =~ ^[0-9]+$ ]] && [ "$S" -lt "${#STATUSES[@]}" ]; then
  info "invoice $ID financing status: ${STATUSES[$S]}"
else
  info "invoice $ID financing status: unknown (${S:-unreadable})"
fi

say "8. The business withdraws the rest"
REST="$(usdc_balance "$L")"
tx contract invoke --id "$L" --source business -- withdraw --to "$BUSINESS" --amount "$REST"
record "\`withdraw($(usdc "$REST") USDC)\`" business

say "9. Live rejections"
reject "Request an advance on invoice $ID again" AlreadyFinanced \
  --id "$L" --source business -- request_advance --id "$ID" --financier "$FINANCIER" --principal "$PRINCIPAL" --fee "$FEE"
reject "Issue a second invoice with the same reference ($NUM1)" DuplicateReference \
  --id "$L" --source business -- create_invoice --amount "$INVOICE2" --due "$DUE" --debtor "$CLIENT" --reference "$REF1"
tx contract invoke --id "$L" --source business -- create_invoice --amount "$INVOICE2" --due "$DUE" --debtor "$CLIENT" --reference "$REF2"
ID2="$TX_OUT"; record "\`create_invoice($(usdc "$INVOICE2") USDC, ref sha256(\"$NUM2\"))\` → id $ID2" business
reject "Acknowledge invoice $ID2 quoting invoice $ID's reference" ReferenceMismatch \
  --id "$L" --source client -- acknowledge --id "$ID2" --reference "$REF1"
tx contract invoke --id "$L" --source client -- acknowledge --id "$ID2" --reference "$REF2"; record "\`acknowledge($ID2, ref)\`" client
tx contract invoke --id "$L" --source business -- request_advance --id "$ID2" --financier "$FINANCIER" --principal "$PRINCIPAL2" --fee "$FEE2"
record "\`request_advance($ID2, financier, $(usdc "$PRINCIPAL2"), $(usdc "$FEE2"))\`" business
SEQ2="$(request_seq)"
reject "Advance with the earlier request's number (#$SEQ)" RequestMismatch \
  --id "$L" --source financier -- advance --id "$ID2" --principal "$PRINCIPAL2" --fee "$FEE2" --seq "$SEQ"
tx contract invoke --id "$L" --source financier -- advance --id "$ID2" --principal "$PRINCIPAL2" --fee "$FEE2" --seq "$SEQ2"
record "\`advance($ID2, $(usdc "$PRINCIPAL2"), $(usdc "$FEE2"), request #$SEQ2)\`" financier
reject "Withdraw while invoice $ID2 is financed" FinancingOpen --id "$L" --source business -- withdraw --to "$BUSINESS" --amount 1

if [ "$KEEP_OPEN" = 0 ]; then
  say "10. The business closes the second financing early from its own wallet"
  OWED2="$(view --id "$L" --source keeper -- owed)"
  tx contract invoke --id "$L" --source business -- repay --amount "$OWED2"
  record "\`repay($(usdc "$OWED2"))\`: business → lockbox → financier, invoice $ID2 Settled" business
fi
reject "Create an invoice the business owes itself" InvalidDebtor \
  --id "$L" --source business -- create_invoice --amount "$INVOICE2" --due "$DUE" --debtor "$BUSINESS" --reference "$(ref "DEMO-$RUN-3")"
reject "Claim held USDC into the lockbox itself" InvalidRecipient \
  --id "$L" --source financier -- claim --financier "$FINANCIER" --to "$L"

say "Indexer view"
sleep 4
node scripts/tools/status.ts "$INDEXER_URL" | sed 's/^/   /' >&2 || true

say "Done: $WALK"
cat "$WALK"
