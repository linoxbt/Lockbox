#!/usr/bin/env bash
# Live mainnet runs in a real browser with the Varial wallet extension (scripts/tools/live-mainnet.ts).
# Spends real USDC and XLM from throwaway wallets in .local/stellar-mainnet: needs CONFIRM_MAINNET=yes.
#   CONFIRM_MAINNET=yes scripts/live-runs.sh [advance,release,refused,stranger]
set -euo pipefail
cd "$(dirname "$0")/.."
[ "${CONFIRM_MAINNET:-}" = yes ] || { echo "mainnet: set CONFIRM_MAINNET=yes" >&2; exit 2; }
CRX=.local/varial.crx
# The extension that signs real-money transactions is pinned (audit S8): the Web Store always serves its newest
# version, so the download must match the file the recorded runs used (Varial 5.55.0), or the run stops. To accept
# a new version, check it and set VARIAL_SHA256 to its hash.
VARIAL_SHA256="${VARIAL_SHA256:-67ade74e525b5ced4f5e2189167e0aeab55df1902691efbc20721f401cce337c}"
if [ ! -f "$CRX" ]; then
  mkdir -p .local
  # Varial (formerly Freighter) as the Chrome Web Store serves it: a CRX3 file, a header and then a zip.
  curl -fsSL -o "$CRX" "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=130.0&acceptformat=crx2,crx3&x=id%3Dbcacfldlkkdogcmkkibnjlakofdplcbk%26uc"
fi
# Unpacked afresh on every run from a copy whose hash is checked here, so neither an edited .crx nor an edited
# unpacked tree from an earlier run is ever loaded (audit: the pin was checked only on download).
WORK="$(mktemp -d "$PWD/.local/varial-run.XXXXXX")"
trap 'rm -rf "$WORK"' EXIT
cp "$CRX" "$WORK/varial.crx"
GOT="$(sha256sum "$WORK/varial.crx" | cut -d' ' -f1)"
if [ "$GOT" != "$VARIAL_SHA256" ]; then
  echo "the Varial extension ($CRX, $GOT) is not the pinned one ($VARIAL_SHA256): check it, then set VARIAL_SHA256" >&2
  exit 1
fi
EXT_DIR="$WORK/ext"
mkdir -p "$EXT_DIR"
node -e 'const fs=require("fs");const b=fs.readFileSync(process.argv[1]);if(b.toString("latin1",0,4)!=="Cr24")throw new Error("not a CRX");fs.writeFileSync(process.argv[2],b.subarray(12+b.readUInt32LE(8)))' "$WORK/varial.crx" "$WORK/varial.zip"
unzip -q "$WORK/varial.zip" -d "$EXT_DIR"
node -e 'const m=require(process.argv[1]);console.log(`wallet extension: ${m.name} ${m.version}`)' "$EXT_DIR/manifest.json"
# Not exec: the trap removes the unpacked extension when the runs end.
node --disable-warning=ExperimentalWarning scripts/tools/live-mainnet.ts --ext "$EXT_DIR" --runs "${1:-advance,release,refused,stranger}"
