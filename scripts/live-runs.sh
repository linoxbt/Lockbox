#!/usr/bin/env bash
# Live mainnet runs in a real browser with the Varial wallet extension (scripts/tools/live-mainnet.ts).
# Spends real USDC and XLM from throwaway wallets in .local/stellar-mainnet: needs CONFIRM_MAINNET=yes.
#   CONFIRM_MAINNET=yes scripts/live-runs.sh [advance,release,refused,stranger]
set -euo pipefail
cd "$(dirname "$0")/.."
[ "${CONFIRM_MAINNET:-}" = yes ] || { echo "mainnet: set CONFIRM_MAINNET=yes" >&2; exit 2; }
EXT_DIR=.local/varial
# The extension that signs real-money transactions is pinned (audit S8): the Web Store always serves its newest
# version, so the download must match the file the recorded runs used (Varial 5.55.0), or the run stops. To accept
# a new version, check it and set VARIAL_SHA256 to its hash.
VARIAL_SHA256="${VARIAL_SHA256:-67ade74e525b5ced4f5e2189167e0aeab55df1902691efbc20721f401cce337c}"
if [ ! -f "$EXT_DIR.crx" ]; then
  # Varial (formerly Freighter) as the Chrome Web Store serves it: a CRX3 file, a header and then a zip.
  curl -fsSL -o "$EXT_DIR.crx" "https://clients2.google.com/service/update2/crx?response=redirect&prodversion=130.0&acceptformat=crx2,crx3&x=id%3Dbcacfldlkkdogcmkkibnjlakofdplcbk%26uc"
fi
GOT="$(sha256sum "$EXT_DIR.crx" | cut -d' ' -f1)"
if [ "$GOT" != "$VARIAL_SHA256" ]; then
  echo "the Varial extension download ($GOT) is not the pinned one ($VARIAL_SHA256): check it, then set VARIAL_SHA256" >&2
  exit 1
fi
if [ ! -f "$EXT_DIR/manifest.json" ]; then
  mkdir -p "$EXT_DIR"
  node -e 'const fs=require("fs");const b=fs.readFileSync(process.argv[1]);if(b.toString("latin1",0,4)!=="Cr24")throw new Error("not a CRX");fs.writeFileSync(process.argv[2],b.subarray(12+b.readUInt32LE(8)))' "$EXT_DIR.crx" "$EXT_DIR.zip"
  (cd "$EXT_DIR" && unzip -q -o ../varial.zip)
fi
node -e 'const m=require("./'"$EXT_DIR"'/manifest.json");console.log(`wallet extension: ${m.name} ${m.version}`)'
exec node --disable-warning=ExperimentalWarning scripts/tools/live-mainnet.ts --ext "$EXT_DIR" --runs "${1:-advance,release,refused,stranger}"
