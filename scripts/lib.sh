# shellcheck shell=bash
# The scripts that source this file use its variables; a linter checking it alone cannot see that.
# shellcheck disable=SC2034
# Shared helpers for deploy.sh and demo.sh. Source it; don't run it.
# Testnet by default. LOCKBOX_NETWORK=mainnet switches to Stellar mainnet,
# real money (D-051): its keys, .env and deploy record are kept apart from
# testnet's so neither network can pick up the other's. CLI identities live in
# .local/stellar[-mainnet] (gitignored, D-008).

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
LOCKBOX_NETWORK="${LOCKBOX_NETWORK:-testnet}"
WASM_DIR="$ROOT/target/wasm32v1-none/release"
case "$LOCKBOX_NETWORK" in
  testnet)
    NETWORK=testnet
    RPC_URL="${RPC_URL:-https://soroban-testnet.stellar.org}"
    HORIZON="${HORIZON:-https://horizon-testnet.stellar.org}"
    PASSPHRASE="Test SDF Network ; September 2015"
    USDC_ISSUER="${USDC_ISSUER:-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5}"
    EXPLORER="https://stellar.expert/explorer/testnet"
    CONFIG_DIR="$ROOT/.local/stellar"
    ENV_FILE="$ROOT/.env"
    DEPLOYMENTS_FILE="$ROOT/DEPLOYMENTS.md"
    NET_SUFFIX=""
    NET_LABEL="Stellar testnet"
    ;;
  mainnet)
    # Outside RPC_URL/HORIZON/USDC_ISSUER values are ignored here: a testnet
    # value left in the shell must not leak into a mainnet run.
    NETWORK=lockbox-mainnet
    RPC_URL="${MAINNET_RPC_URL:-https://mainnet.sorobanrpc.com}"
    HORIZON="https://horizon.stellar.org"
    PASSPHRASE="Public Global Stellar Network ; September 2015"
    USDC_ISSUER="GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN"
    EXPLORER="https://stellar.expert/explorer/public"
    CONFIG_DIR="$ROOT/.local/stellar-mainnet"
    ENV_FILE="$ROOT/.env.mainnet"
    DEPLOYMENTS_FILE="$ROOT/DEPLOYMENTS.mainnet.md"
    NET_SUFFIX="-mainnet"
    NET_LABEL="Stellar mainnet"
    ;;
  *) printf 'LOCKBOX_NETWORK must be testnet or mainnet, got %s\n' "$LOCKBOX_NETWORK" >&2; exit 1 ;;
esac
USDC_ASSET="USDC:${USDC_ISSUER}"

st() { stellar --config-dir "$CONFIG_DIR" "$@"; }
if [ "$LOCKBOX_NETWORK" = mainnet ]; then
  # The CLI's default inclusion fee (100 stroops) is under mainnet's going rate
  # (200 when this was written, with bursts far above): such transactions wait
  # in the queue and are dropped. Offer up to 0.01 XLM per transaction (D-051).
  export STELLAR_INCLUSION_FEE="${MAINNET_INCLUSION_FEE:-100000}"
  mkdir -p "$CONFIG_DIR"; chmod 700 "$CONFIG_DIR"
  st network add "$NETWORK" --rpc-url "$RPC_URL" --network-passphrase "$PASSPHRASE" >/dev/null 2>&1 || true
fi

say()  { printf '\n\033[1m== %s\033[0m\n' "$*" >&2; }
info() { printf '   %s\n' "$*" >&2; }
die()  { printf '\033[31mERROR\033[0m %s\n' "$*" >&2; exit 1; }

# Runs a stellar command that submits a transaction. Sets TX_OUT to its
# result (stdout, quotes stripped) and LAST_TX to the transaction hash, which
# the CLI logs on stderr. Call it directly, not in $(...), or both are lost.
# On failure prints both streams and returns 1.
LAST_TX=""; TX_OUT=""
tx() {
  local err out
  err="$(mktemp)"; out="$(mktemp)"
  # --network must come before a contract call's "--" separator.
  local args=() a seen=0
  for a in "$@"; do
    if [ "$a" = "--" ] && [ "$seen" = 0 ]; then args+=(--network "$NETWORK"); seen=1; fi
    args+=("$a")
  done
  [ "$seen" = 1 ] || args+=(--network "$NETWORK")
  local attempt=1
  until st "${args[@]}" 2>"$err" >"$out"; do
    # A submission timeout means the network may or may not have the
    # transaction. Ask for it by hash: if it landed, stop (never send twice);
    # if it is unknown, send again. The resend carries the same sequence
    # number, so at most one of the two can ever be applied.
    local h; h="$(grep -oE 'Signing transaction: [0-9a-f]{64}' "$err" | tail -1 | grep -oE '[0-9a-f]{64}' || true)"
    if [ -n "$h" ] && grep -q "submission timeout" "$err" && [ "$attempt" -lt 4 ]; then
      local status=""
      for _ in 1 2 3 4 5 6; do
        sleep 5
        status="$(tx_status "$h")"
        [ "$status" = NOT_FOUND ] || break
      done
      if [ "$status" = SUCCESS ] || [ "$status" = FAILED ]; then
        cat "$err" >&2; rm -f "$err" "$out"
        die "transaction $h landed late ($status) after a submission timeout: check it before rerunning"
      fi
      printf '   \033[33mtimeout\033[0m %s was not included; sending again (attempt %s)\n' "$h" "$((attempt + 1))" >&2
      attempt=$((attempt + 1)); continue
    fi
    cat "$err" "$out" >&2; rm -f "$err" "$out"; return 1
  done
  # Take the hash from the CLI's "Signing transaction: <hash>" line or its
  # explorer link: the log also prints events, whose data (an invoice
  # reference, say) can be 64 hex characters too.
  LAST_TX="$(grep -oE '(Signing transaction: |/tx/)[0-9a-f]{64}' "$err" | tail -1 | grep -oE '[0-9a-f]{64}' || true)"
  TX_OUT="$(tr -d '"' <"$out")"; rm -f "$err" "$out"
  # Mainnet's public RPC is load-balanced: give the other nodes a ledger to
  # catch up before the next read (D-051).
  if [ "$LOCKBOX_NETWORK" = mainnet ]; then sleep "${MAINNET_SETTLE_SECONDS:-6}"; fi
}

# A transaction's status from the RPC: SUCCESS, FAILED or NOT_FOUND.
tx_status() {
  curl -fsS -H 'content-type: application/json' "$RPC_URL" \
    -d "{\"jsonrpc\":\"2.0\",\"id\":1,\"method\":\"getTransaction\",\"params\":{\"hash\":\"$1\"}}" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{try{console.log(JSON.parse(s).result.status)}catch{console.log("UNKNOWN")}})'
}

# Read-only contract call (simulation only, nothing is sent). Fails, with the
# CLI's error on stderr, if the simulation fails: an RPC hiccup must never
# read as "not deployed" or "no request".
view() {
  local out err; err="$(mktemp)"
  if ! out="$(st contract invoke --network "$NETWORK" --send=no "$@" 2>"$err")"; then
    cat "$err" >&2; rm -f "$err"; return 1
  fi
  rm -f "$err"; tr -d '"' <<<"$out"
}

# Simulates a contract call and prints the error code it would fail with
# (e.g. "Error(Contract, #5)"), or nothing if it would succeed.
would_fail() {
  local out
  if out="$(st contract invoke --network "$NETWORK" --send=no "$@" 2>&1)"; then return 0; fi
  grep -oE 'Error\(Contract, #[0-9]+\)' <<<"$out" | head -1 || echo "${out##*$'\n'}"
}

usdc_balance() { view --id "$USDC_SAC" --source "${VIEW_SOURCE:-keeper}" -- balance --id "$1"; }
# An account's XLM balance from Horizon ("12.3456789"), or 0 if it doesn't exist.
xlm_balance() {
  curl -fsS "$HORIZON/accounts/$1" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const b=(JSON.parse(s).balances||[]).find(b=>b.asset_type==="native");console.log(b?b.balance:"0")})' || echo 0
}

account_exists() { curl -fsS -o /dev/null "$HORIZON/accounts/$1" 2>/dev/null; }

# deploy_decision <network> <fresh 0|1> <recorded lockbox> <factory's lockbox_of>: prints "keep" when the recorded
# deployment is live, "redeploy" when a new one may be deployed. On mainnet a recorded lockbox that the factory
# doesn't confirm never redeploys on its own (real XLM, audit): it dies unless --fresh was given. Pure: it reads
# and sends nothing, so it can be tested with made-up values.
deploy_decision() {
  local network="$1" fresh="$2" recorded="$3" onchain="${4//\"/}"
  if [ "$fresh" = 1 ]; then echo redeploy; return 0; fi
  if [ -n "$recorded" ] && [ "$onchain" = "$recorded" ]; then echo keep; return 0; fi
  if [ "$network" = mainnet ]; then
    die "$(basename "${ENV_FILE:-.env.mainnet}") records lockbox ${recorded:-(none)}, but the factory's lockbox_of(business) is ${onchain:-(none)}.
  Not deploying a new one on mainnet without being asked (it spends real XLM). Check the record and the factory;
  to deploy a new factory and lockbox anyway: CONFIRM_MAINNET=yes LOCKBOX_NETWORK=mainnet pnpm deploy:testnet -- --fresh"
  fi
  echo redeploy
}

# require_min_xlm <have> <min>: dies unless <have> XLM >= <min> XLM. Decimal strings ("61.5", "60").
require_min_xlm() {
  node -e 'const n=(s)=>{if(!/^\d+(\.\d{1,7})?$/.test(s))process.exit(2);const[i,f=""]=s.split(".");return BigInt(i)*10n**7n+BigInt(f.padEnd(7,"0"))};process.exit(n(process.argv[1])>=n(process.argv[2])?0:1)' "$1" "$2" ||
    die "the business needs at least $2 XLM before a mainnet deploy that spends (it has ${1:-unknown}); set MAINNET_MIN_XLM to change the floor"
}

# Creates an identity if it doesn't exist yet and makes sure its account is
# on the network: friendbot funds it on testnet; on mainnet the business pays
# its starting XLM (MAINNET_START_<NAME>: financier 4, client 3, keeper 4). The mainnet
# business itself is never generated: it is the owner's own wallet.
ensure_identity() {
  local name="$1" addr
  if ! st keys address "$name" >/dev/null 2>&1; then
    if [ "$LOCKBOX_NETWORK" = mainnet ] && [ "$name" = business ]; then
      die "no mainnet business key: import the owner's wallet with
  stellar --config-dir $CONFIG_DIR keys add business --secret-key"
    fi
    if [ "$LOCKBOX_NETWORK" = mainnet ]; then
      st keys generate "$name" >/dev/null 2>&1 || die "could not create $name"
    else
      st keys generate "$name" --network "$NETWORK" --fund >/dev/null 2>&1 || die "could not create $name"
    fi
    info "created $name"
  fi
  addr="$(st keys address "$name")"
  if [ "$LOCKBOX_NETWORK" = mainnet ] && ! account_exists "$addr"; then
    [ "$name" = business ] && die "the business account $addr does not exist on mainnet yet: send it XLM first"
    local var; var="MAINNET_START_$(tr '[:lower:]-' '[:upper:]_' <<<"$name")"
    local def=4; [ "$name" = client ] && def=3
    local xlm="${!var:-$def}"
    tx tx new create-account --source business --destination "$addr" --starting-balance "$(stroops "$xlm")" \
      || die "could not create $name's mainnet account"
    info "$name: account created with $xlm XLM from the business"
  fi
  echo "$addr"
}

# Exit status: 0 has the USDC trustline, 1 doesn't, 2 couldn't tell (Horizon
# unreachable or the account doesn't exist yet).
has_trustline() {
  local body
  body="$(curl -fsS "$HORIZON/accounts/$1" 2>/dev/null)" || return 2
  node -e 'const a=JSON.parse(process.argv[1]);process.exit((a.balances||[]).some(b=>b.asset_code==="USDC"&&b.asset_issuer===process.argv[2])?0:1)' "$body" "$USDC_ISSUER"
}

ensure_trustline() {
  local name="$1" addr; addr="$(st keys address "$name")"
  local rc=0; has_trustline "$addr" || rc=$?
  if [ "$rc" = 2 ]; then die "could not read $name's account from Horizon"; fi
  if [ "$rc" = 1 ]; then
    tx tx new change-trust --source "$name" --line "$USDC_ASSET" || die "trustline for $name failed"
    info "$name: USDC trustline added"
  fi
}

# The XLM (in stroops) the DEX's best path asks today for $1 USDC stroops, from Horizon's strict-receive path
# search. Read-only.
dex_quote_xlm() {
  local amount; amount="$(usdc "$1")"
  curl -fsS "$HORIZON/paths/strict-receive?source_assets=native&destination_asset_type=credit_alphanum4&destination_asset_code=USDC&destination_asset_issuer=$USDC_ISSUER&destination_amount=$amount" 2>/dev/null |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>{const r=(JSON.parse(s)._embedded||{}).records||[];const q=r.filter(p=>p.source_asset_type==="native").map(p=>{const[i,f=""]=p.source_amount.split(".");return BigInt(i)*10n**7n+BigInt(f.padEnd(7,"0"))});if(!q.length)process.exit(1);console.log(q.reduce((a,b)=>a<b?a:b).toString())})'
}

# usdc_send_max <USDC stroops> <quoted XLM stroops> <cap XLM per USDC>: the path payment's --send-max, the quote plus
# 5% slippage but never above the cap. Fails (exit 1) when the quote itself is over the cap.
usdc_send_max() {
  node -e 'const n=BigInt(process.argv[1]),q=BigInt(process.argv[2]);const[ci,cf=""]=process.argv[3].split(".");const cap=n*(BigInt(ci)*10n**7n+BigInt(cf.slice(0,7).padEnd(7,"0")))/10n**7n;if(q>cap)process.exit(1);const m=q*105n/100n;console.log((m<cap?m:cap).toString())' "$1" "$2" "$3"
}

# Tops an account up to at least $2 USDC stroops by buying USDC with XLM on
# the DEX (testnet: the Circle faucet is a captcha web form, D-003). On
# mainnet the purchase is priced from the live order book first: it offers the
# best path's price plus 5%, and stops if that price is over
# MAINNET_MAX_XLM_PER_USDC (default 6, about 1.5-2x the market when written).
ensure_usdc() {
  local name="$1" want="$2" addr bal
  addr="$(st keys address "$name")"
  bal="$(usdc_balance "$addr")"; bal="${bal:-0}"
  if [ "$bal" -lt "$want" ]; then
    local max=50000000000
    if [ "$LOCKBOX_NETWORK" = mainnet ]; then
      local cap="${MAINNET_MAX_XLM_PER_USDC:-6}" quote
      quote="$(dex_quote_xlm $((want - bal)))" || die "could not price $(usdc $((want - bal))) USDC on the mainnet DEX (Horizon path search)"
      max="$(usdc_send_max $((want - bal)) "$quote" "$cap")" ||
        die "the mainnet DEX asks $(usdc "$quote") XLM for $(usdc $((want - bal))) USDC, over $cap XLM per USDC (MAINNET_MAX_XLM_PER_USDC): not buying"
      info "$name: buying $(usdc $((want - bal))) USDC for at most $(usdc "$max") XLM (quote $(usdc "$quote"))"
    fi
    # On mainnet the business buys it: the helper accounts hold only a little XLM.
    local src="$name"; [ "$LOCKBOX_NETWORK" = mainnet ] && src=business
    tx tx new path-payment-strict-receive --source "$src" \
      --send-asset native --send-max "$max" \
      --destination "$addr" --dest-asset "$USDC_ASSET" --dest-amount $((want - bal)) \
      || die "could not buy USDC for $name on the $NET_LABEL DEX"
    bal="$(usdc_balance "$addr")"
  fi
  echo "$bal"
}

latest_ledger() {
  curl -fsS -H 'content-type: application/json' "$RPC_URL" \
    -d '{"jsonrpc":"2.0","id":1,"method":"getLatestLedger"}' |
    node -e 'let s="";process.stdin.on("data",d=>s+=d).on("end",()=>console.log(JSON.parse(s).result.sequence))'
}

# Loads .env into the environment, except the keeper's secret key: the
# scripts never need it, and exporting it would hand it to every child
# process (the indexer reads it from .env itself).
load_env() {
  [ -f "$ENV_FILE" ] || die "$(basename "$ENV_FILE") not found: run scripts/deploy.sh first"
  # the deployment's .env file, written by deploy.sh
  set -a
  # shellcheck disable=SC1090
  . <(grep -v '^KEEPER_SECRET=' "$ENV_FILE")
  set +a
  # The indexer and the CLI tools read the same file.
  LOCKBOX_ENV_FILE="$(basename "$ENV_FILE")"
  export LOCKBOX_ENV_FILE LOCKBOX_NETWORK
}

# "12.5" -> 125000000 (7 decimals)
stroops() { node -e 'const [i,f=""]=process.argv[1].split(".");if(f.length>7)throw 0;console.log((BigInt(i)*10n**7n+BigInt(f.padEnd(7,"0"))).toString())' "$1"; }
# 125000000 -> "12.5"
usdc() { node -e 'const v=BigInt(process.argv[1]),u=10n**7n,f=(v%u).toString().padStart(7,"0").replace(/0+$/,"");console.log(`${v/u}${f?"."+f:""}`)' "$1"; }
