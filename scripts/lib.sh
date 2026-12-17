# Shared helpers for deploy.sh and demo.sh. Source it; don't run it.
# Testnet only. CLI identities live in .local/stellar (gitignored, D-008).

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
NETWORK=testnet
RPC_URL="${RPC_URL:-https://soroban-testnet.stellar.org}"
HORIZON="${HORIZON:-https://horizon-testnet.stellar.org}"
PASSPHRASE="Test SDF Network ; September 2015"
USDC_ISSUER="${USDC_ISSUER:-GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5}"
USDC_ASSET="USDC:${USDC_ISSUER}"
WASM_DIR="$ROOT/target/wasm32v1-none/release"

st() { stellar --config-dir "$ROOT/.local/stellar" "$@"; }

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
  if ! st "${args[@]}" 2>"$err" >"$out"; then
    cat "$err" "$out" >&2; rm -f "$err" "$out"; return 1
  fi
  # Take the hash from the CLI's "Signing transaction: <hash>" line or its
  # explorer link: the log also prints events, whose data (an invoice
  # reference, say) can be 64 hex characters too.
  LAST_TX="$(grep -oE '(Signing transaction: |/tx/)[0-9a-f]{64}' "$err" | tail -1 | grep -oE '[0-9a-f]{64}' || true)"
  TX_OUT="$(tr -d '"' <"$out")"; rm -f "$err" "$out"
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

usdc_balance() { view --id "$USDC_SAC" --source keeper -- balance --id "$1"; }

# Creates (and friendbot-funds) an identity if it doesn't exist yet.
ensure_identity() {
  local name="$1"
  if ! st keys address "$name" >/dev/null 2>&1; then
    st keys generate "$name" --network "$NETWORK" --fund >/dev/null 2>&1 || die "could not create $name"
    info "created $name"
  fi
  st keys address "$name"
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

# Tops an account up to at least $2 USDC stroops by buying USDC with XLM on
# the testnet DEX (the Circle faucet is a captcha web form, D-003).
ensure_usdc() {
  local name="$1" want="$2" addr bal
  addr="$(st keys address "$name")"
  bal="$(usdc_balance "$addr")"; bal="${bal:-0}"
  if [ "$bal" -lt "$want" ]; then
    tx tx new path-payment-strict-receive --source "$name" \
      --send-asset native --send-max 50000000000 \
      --destination "$addr" --dest-asset "$USDC_ASSET" --dest-amount $((want - bal)) \
      || die "could not buy USDC for $name on the testnet DEX"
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
  [ -f "$ROOT/.env" ] || die ".env not found: run scripts/deploy.sh first"
  set -a; . <(grep -v '^KEEPER_SECRET=' "$ROOT/.env"); set +a
}

# "12.5" -> 125000000 (7 decimals)
stroops() { node -e 'const [i,f=""]=process.argv[1].split(".");if(f.length>7)throw 0;console.log((BigInt(i)*10n**7n+BigInt(f.padEnd(7,"0"))).toString())' "$1"; }
# 125000000 -> "12.5"
usdc() { node -e 'const v=BigInt(process.argv[1]),u=10n**7n,f=(v%u).toString().padStart(7,"0").replace(/0+$/,"");console.log(`${v/u}${f?"."+f:""}`)' "$1"; }
