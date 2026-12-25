# AGENTS.md

Guide for coding agents (and people) working in this repo. Testnet by default; mainnet only through the opt-in below (D-051).

## Run

```sh
pnpm i && pnpm demo
```

That is the one command. Without a `.env` it runs `scripts/deploy.sh` first (accounts, testnet USDC, build,
factory + lockbox), then the demo with the indexer and keeper in the background. Every tx hash is printed and
written to `demo-out/walkthrough.md`.

## Toolchain

Rust from `rust-toolchain.toml` with the `wasm32v1-none` target, Stellar CLI 30.0.1, Node ≥ 22.18 (runs `.ts`
directly: keep TypeScript erasable, no enums or parameter properties), pnpm 10. Playwright 1.63.0 for the browser
test (`pnpm --filter @lockbox/tools exec playwright install chromium` once on a new machine).

## Commands

| Command | What |
|---|---|
| `pnpm test:contracts` | build the lockbox wasm, then every Rust test (the factory tests import that wasm) |
| `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check` | lint; both must be clean |
| `pnpm test:js` | TypeScript unit tests (`node --test`) |
| `pnpm typecheck` | `tsc --noEmit` in every package |
| `pnpm deploy:testnet` | idempotent deploy; `-- --fresh` for a new factory and lockbox, `-- --fund` to create and fund the demo accounts (always on testnet) |
| `pnpm indexer` | indexer + keeper + API on :8787 (`pnpm indexer:once` for one pass) |
| `pnpm web` | Next.js dev server on :3000 (`pnpm web:build`, `pnpm web:start`) |
| `pnpm demo` | the scripted testnet demo |
| `pnpm test:web` | headless browser end-to-end on testnet; needs `pnpm indexer` and either `pnpm web` or a production build made with `NEXT_PUBLIC_TEST_WALLET=1` |
| `CONFIRM_MAINNET=yes scripts/live-runs.sh` | live mainnet runs in Chromium with the Varial wallet extension; spends real USDC from throwaway wallets, writes `evidence/runs/` (D-053) |
| `node scripts/tools/mainnet-ledger.ts`, then `node scripts/tools/proof-data.ts` | rebuild `evidence/mainnet/all-transactions.json` from Horizon after new mainnet transactions, then the proof page's data (`pnpm verify` fails until both are current) |
| `pnpm verify` | re-checks every README results number against `evidence/` and the chain (`--tests` re-runs the suites); read-only, reads mainnet, so never in CI |

CI (`.github/workflows/ci.yml`) runs on every push to `main`: secret scan (gitleaks, `.gitleaks.toml`), shellcheck,
`cargo fmt`, the wasm build through a pinned `stellar` CLI, clippy, every Rust test, typecheck, `test:js`, a
production web build for both networks and the backend image build. Keep it green.

## Hosting

The backend runs on Railway, the web app on Netlify (D-055). Railway project `lockbox` holds `lockbox-api` (indexer,
keeper and API, built from `deploy/indexer.Dockerfile` on every push to `main`; SQLite on a persistent volume at
`/data`) and its mainnet twin `lockbox-api-mainnet` (`LOCKBOX_NETWORK=mainnet`, D-051). Each has a standby in EU West (`lockbox-api-standby`, `lockbox-api-mainnet-standby`, `INDEXER_ROLE=standby`) whose keeper takes over only while the primary's is down (D-080). Netlify site `lockbox-stellar`
builds the one web app from `netlify.toml` (public values only): it serves both networks, with a Testnet / Mainnet
switch in the header (D-056); unprefixed values are testnet's, `MAINNET_` ones mainnet's (locally, `.env.mainnet`).
It is deployed by uploading a clean clone, never a working copy (the upload includes dotfiles such as `.local/`):
`scripts/netlify-clean-clone.sh` makes one from `origin/main`, writes `.build-commit` (without it `/status` shows the
commit as unknown and the proof links fall back to `main`), refuses if anything secret or uncommitted is in it, and
prints the directory to upload (D-079).
`lockbox-mainnet` only redirects older links to the app with mainnet picked (`deploy/mainnet-redirect/`). Secrets (the
keeper's key) are set in the Railway dashboard, never in a committed file. The Render account is suspended
(D-042); its blueprint was removed (D-046). `INDEXER_BACKUP_URL` / `INDEXER_BACKUP_AUTHORIZATION` (D-037) are only needed on a
host without a disk.

## Layout

- `contracts/lockbox`: the contract. `src/lib.rs` (entry points), `types.rs`, `storage.rs`, `error.rs` (codes are stable:
  never renumber), `events.rs`, tests in `src/test/` (`harness.rs`, `invoices.rs`, `financing.rs`, `hardening.rs`, `issuer.rs`, `references.rs`,
  `fuzz.rs`, `accounts.rs`).
- `contracts/factory`: deploys one lockbox per business; tests in `src/test.rs`.
- `packages/core`: shared TypeScript used by the indexer, scripts and web (W addresses, event decoding, RPC
  helpers, error names, the pre-advance checklist).
- `indexer`: getEvents → SQLite (`.local/indexer-<LOCKBOX_ID>.sqlite`) → payment status; keeper; read-only API. It also
  follows every lockbox the factory deploys (`src/fleet.ts`, one store each, served at `/l/<lockbox>/…`, D-074). On
  mainnet the keeper doesn't sweep or renew the fleet's lockboxes unless `INDEXER_FLEET_KEEPER=on` (D-077). The fleet
  polls in its own loop, at most `INDEXER_FLEET_MAX` lockboxes (default 500; the rest wait, shown on `/health`), D-078.
- `web`: Next.js app. Config comes from the root `.env` via `web/next.config.ts`, public values only. A build needs
  `INDEXER_URL` (https, or localhost); `web/next.config.ts` also sets the Content-Security-Policy, so a new external
  host the browser must reach goes there.
- `scripts`: `deploy.sh`, `demo.sh`, `web-e2e.sh`, `spike.sh`, shared `lib.sh`; TypeScript CLIs in `scripts/tools`.

## Rules

- **Secrets never enter git.** CLI keys live in `.local/stellar/`, the keeper key in `.env`; both are gitignored.
  `DEPLOYMENTS.md` and `.env.example` hold public values only. Scan staged changes for `S…` secret keys before
  committing.
- **Testnet by default.** Mainnet runs only with `LOCKBOX_NETWORK=mainnet` (and `CONFIRM_MAINNET=yes` for the
  scripts), uses Circle's mainnet USDC, keeps its keys in `.local/stellar-mainnet` and its config in `.env.mainnet`
  (D-051). It holds real money and the contracts are unaudited: never spend on mainnet without the owner's go-ahead,
  and never point a test, CI job or the injected test wallet at it.
- **Evidence before numbers.** A number in the README's results table needs a record in `evidence/` and a claim in
  `evidence/claims.json` first; `pnpm verify` must pass (D-052). Videos and audio renders never go into git.
- **Record decisions.** Anything the spec leaves open, any finding from testnet, any assumption: add a numbered
  entry to `DECISIONS.md` and mark what is unverified.
- **Contract changes:** keep the error codes, event names and check order (D-014) stable; they are in the README,
  the UI and the tests. Add a test for every new error path; keep the property test's invariants passing.
- **The Stellar CLI auto-signs** auth entries for any identity in `.local/stellar` (D-018), so a CLI call can't
  demonstrate an auth rejection. Use unit tests for auth.
- **RPC events:** `getEvents` scans a bounded ledger range per call; page until the cursor's ledger reaches
  `latestLedger`, start scans at `DEPLOY_LEDGER`, and shrink the page on error -32001 (D-022).
