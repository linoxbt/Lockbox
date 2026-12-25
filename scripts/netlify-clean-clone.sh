#!/usr/bin/env bash
# Makes the clean clone a Netlify upload must come from (AGENTS.md, Hosting; D-055). An upload of a working copy
# would publish everything in it, dotfiles included: .local/ (CLI identities with secret keys and seed phrases),
# .env* files (the keeper's key), indexer databases.
#
#   scripts/netlify-clean-clone.sh [--no-fetch] [ref] [dir]
#
# ref defaults to origin/main (fetched first unless --no-fetch); dir defaults to a new temporary directory and must
# not exist or be empty. The clone holds only committed files, at that commit, plus .build-commit (the commit, for
# /status and the proof links: web/next.config.ts). It then checks the tree for anything secret and exits non-zero
# on any finding. The clone's path is the only line printed on stdout; upload that directory, e.g. with the CLI:
#
#   DIR="$(scripts/netlify-clean-clone.sh)" && (cd "$DIR" && pnpm i --frozen-lockfile && netlify deploy --build --prod --site lockbox-stellar)
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
die() { printf '\033[31mERROR\033[0m %s\n' "$*" >&2; exit 1; }
info() { printf '   %s\n' "$*" >&2; }

FETCH=1
ARGS=()
for a in "$@"; do
  case "$a" in
    --no-fetch) FETCH=0 ;;
    -h|--help) sed -n '2,13p' "$0" >&2; exit 0 ;;
    -*) die "unknown option: $a" ;;
    *) ARGS+=("$a") ;;
  esac
done
[ "${#ARGS[@]}" -le 2 ] || die "usage: scripts/netlify-clean-clone.sh [--no-fetch] [ref] [dir]"
REF="${ARGS[0]:-origin/main}"
DEST="${ARGS[1]:-}"

if [ "$FETCH" = 1 ]; then
  git -C "$ROOT" fetch --quiet origin || die "git fetch origin failed (use --no-fetch to clone what is already fetched)"
fi
SHA="$(git -C "$ROOT" rev-parse --verify --quiet "$REF^{commit}")" || die "no commit named $REF"

if [ -z "$DEST" ]; then
  DEST="$(mktemp -d "${TMPDIR:-/tmp}/lockbox-netlify.XXXXXX")"
elif [ -e "$DEST" ] && [ -n "$(ls -A "$DEST")" ]; then
  die "$DEST exists and is not empty"
fi
mkdir -p "$DEST"
DEST="$(cd "$DEST" && pwd)"
case "$DEST/" in "$ROOT/"*) die "$DEST is inside the working copy $ROOT" ;; esac

# Fetched from the local repository by path, not cloned: only committed objects travel, and the clone's .git/config
# names no remote (so no URL with credentials in it either).
git init --quiet "$DEST"
git -C "$DEST" fetch --quiet --no-tags "$ROOT" \
  "+refs/heads/*:refs/remotes/local/*" "+refs/remotes/origin/*:refs/remotes/origin/*" "+refs/tags/*:refs/tags/*"
git -C "$DEST" -c advice.detachedHead=false checkout --quiet --detach "$SHA"
git -C "$DEST" rev-parse HEAD > "$DEST/.build-commit"
info "clean clone of $REF ($SHA) in $DEST"

# ---------------------------------------------------------------- checks
problems=()
while IFS= read -r -d '' f; do problems+=("${f#"$DEST"/}"); done < <(
  find "$DEST" -path "$DEST/.git" -prune -o \( \
    -name .local -o \
    \( -name '.env*' ! -name .env.example \) -o \
    \( -path '*/identity/*' -name '*.toml' \) -o \
    -name '*.sqlite' -o -name '*.sqlite-*' -o \
    -name '.netlify' \
  \) -print0)
# A Stellar secret key (S + 55 base32 characters) in any file; the lockfile's integrity hashes are not keys.
while IFS= read -r f; do problems+=("${f#"$DEST"/} (holds a Stellar secret key)"); done < <(
  grep -rlE --exclude-dir=.git --exclude=pnpm-lock.yaml '(^|[^A-Za-z0-9])S[A-Z2-7]{55}([^A-Za-z0-9]|$)' "$DEST" || true)
# A remote URL with credentials in the clone's own config.
if grep -qE '://[^/@[:space:]]+@' "$DEST/.git/config"; then problems+=(".git/config (a URL with credentials)"); fi
# Nothing but the commit and .build-commit (gitignored here; untracked in a tree whose .gitignore predates it).
EXTRA="$(git -C "$DEST" status --porcelain --ignored | grep -vE '^(!!|\?\?) \.build-commit$' || true)"
[ -z "$EXTRA" ] || problems+=("files that are not committed: $(head -5 <<<"$EXTRA" | tr '\n' ' ')")

if [ "${#problems[@]}" -gt 0 ]; then
  printf '\033[31mERROR\033[0m the clone at %s must not be uploaded:\n' "$DEST" >&2
  printf '   %s\n' "${problems[@]}" >&2
  exit 1
fi
info "checked: no .local, no .env* but .env.example, no identity files, no *.sqlite*, no .netlify, no secret keys"
echo "$DEST"
