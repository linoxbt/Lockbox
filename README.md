# Lockbox

**The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.**

Programmable invoice collection on Stellar (testnet), built for Stellar Hacks: Full Orbit.

> Work in progress. This README will hold the contract IDs, the transaction hash walkthrough, the error table, the design choices and the "What's mocked" list once those parts exist.

## Status

| Phase | What | State |
|---|---|---|
| 0 | Day-one spike: prove a USDC transfer to a W address on testnet | **GO**: all 7 checks pass (`pnpm spike`) |
| 1 | Lockbox contract: invoices (create, acknowledge, cancel), views, TTL | done, unit-tested |
| 2 | Financing: request, advance, sweep, repay, release, withdraw; every error code tested | done, unit-tested (`pnpm test:contracts`) |
| 3 | Factory (one lockbox per business), property tests, testnet deploy | done: 82 contract tests; deployed, see [DEPLOYMENTS.md](DEPLOYMENTS.md) |
| 4 | Indexer (getEvents → SQLite → payment status) and sweep keeper, read-only JSON API | done; checked live on testnet (see DECISIONS D-020) |
| 5 | `pnpm demo`: the whole flow headless on testnet, every tx hash printed, live rejections | done; latest run in [docs/demo-walkthrough.md](docs/demo-walkthrough.md) |
| 6–7 | Web app (business, pay, financier screens), final docs | not started |

## Repository

```
contracts/lockbox/   the lockbox contract (one per business), unit + property tests
contracts/factory/   LockboxFactory: deploys one lockbox per business, fixed wasm and USDC
contracts/spike/     spike contract (MuxedAddress argument); not part of the product
packages/core/       shared helpers: W addresses, event decoding (SAC + lockbox), RPC view/invoke, error names
indexer/             getEvents -> SQLite -> payment status; keeper calls sweep(); JSON API on :8787
scripts/deploy.sh    accounts, trustlines, testnet USDC, factory + lockbox; writes DEPLOYMENTS.md and .env
scripts/demo.sh      the demo: indexer + keeper in the background, 12 txs, 3 live rejections
scripts/tools/       small CLIs: W encoding, pre-advance checklist, status, error names
scripts/lib.sh       shell helpers shared by the scripts
scripts/spike.sh     the 7 go/no-go checks against testnet
scripts/spike/       spike helpers (W encode/decode, getEvents check, browser signing)
DECISIONS.md         every assumption and finding, so nothing is decided silently
```

## Run the demo

```sh
pnpm i && pnpm demo     # deploys to testnet first if there is no .env yet
```

## Test and deploy

```sh
pnpm test:contracts     # builds the lockbox wasm, then all Rust tests (unit, factory, proptest)
pnpm deploy:testnet     # idempotent; add -- --fresh to deploy a new factory and lockbox
pnpm indexer            # index the lockbox, run the keeper, serve http://localhost:8787
pnpm indexer:once       # one pass, print payment status per invoice
```

## Run the spike

Needs Rust (pinned in `rust-toolchain.toml`), Stellar CLI 30.0.1, Node ≥ 22.12 and pnpm.

```sh
pnpm install
pnpm spike          # creates testnet accounts in .local/stellar (gitignored)
```

Results go to `spike-out/results.md`.
