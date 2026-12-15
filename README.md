# Lockbox

**The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.**

Lockbox is programmable invoice collection and invoice financing on Stellar. Each business gets one Soroban
contract, its lockbox, and every invoice gets its own payment address. When a financier advances money against an
invoice, the contract itself redirects incoming payments to the financier until the advance and its fee are repaid.
Nobody has to trust the business to pass the money on.

[Live app](https://lockbox-app-production.up.railway.app) · [Protocol reference](https://lockbox-app-production.up.railway.app/protocol) ·
[System status](https://lockbox-app-production.up.railway.app/status) · [Design decisions](DECISIONS.md) ·
[Deployments](DEPLOYMENTS.md)

> Stellar testnet only. Built for Stellar Hacks: Full Orbit. Not audited.

## Contents

1. [The problem](#the-problem)
2. [How Lockbox works](#how-lockbox-works)
3. [Architecture](#architecture)
4. [The application](#the-application)
5. [Smart contracts](#smart-contracts)
6. [Deployments](#deployments)
7. [Getting started](#getting-started)
8. [Testing](#testing)
9. [Verified on testnet](#verified-on-testnet)
10. [Security model](#security-model)
11. [Design decisions](#design-decisions)
12. [Scope and limitations](#scope-and-limitations)
13. [Repository layout](#repository-layout)
14. [Technology](#technology)
15. [License](#license)

## The problem

Small businesses often wait weeks or months to be paid. Invoice financing closes that gap: a financier advances most of an
invoice's value now and is repaid when the client pays. Two things make it hard to offer to small businesses:

- **The money goes through the business.** The client pays the business, and the business is trusted to pass the
  repayment on. If it doesn't, the financier is left chasing it.
- **The invoice may not be what it seems.** It may already be paid, financed twice, or issued against a contract
  that only looks like the real one.

Lockbox moves both checks on-chain. The payment address belongs to a contract, the contract decides who gets paid,
and the financier can verify the invoice's state and payment history before advancing a single unit.

## How Lockbox works

```
client ──USDC transfer──▶ W(lockbox, invoice id) ──credits──▶ lockbox ──sweep()──▶ financier   (while financed)
                                                                 └──withdraw()──▶ business    (otherwise)
```

**One address per invoice.** An invoice's payment address is a muxed contract address (`W…`, CAP-67) made from the
lockbox's address and the invoice id. Any wallet or exchange that can send USDC on Stellar can pay it. The USDC
lands in the lockbox and the transfer event carries the invoice id, so payments are attributed without any memo.

**A financing, step by step:**

1. **Issue.** The business creates an invoice with an amount, a due date and a debtor.
2. **Acknowledge.** The debtor confirms the invoice on-chain from the pay page. This ties their account to the
   invoice's payment address.
3. **Request.** The business requests an advance, naming the financier, the principal and a fixed fee. From this
   moment withdrawals are locked.
4. **Check.** The financier desk runs the pre-advance checklist: the lockbox came from the factory, it uses the known
   USDC contract, the request matches the terms on screen, the invoice is acknowledged, open, never financed and not
   past due, and there is no earlier payment to this invoice or from the debtor, checked against both Stellar RPC
   and the indexer's full history. Advance stays disabled until all six pass.
5. **Advance.** The financier signs `advance` with the same id, principal and fee; any difference fails with
   `RequestMismatch`. The principal moves from the financier to the business in the same transaction.
6. **Repay.** Every payment into the lockbox is now swept to the financier by `sweep()`, which anyone may call; a
   keeper calls it after each payment. The business can also repay early from its own wallet.
7. **Close.** When principal plus fee is reached the financing is **Settled** and withdrawals reopen. The financier
   can instead **release** the financing early, which closes it as **Released** with the unpaid amount recorded.

Every step is a single transaction signed by a single wallet. No party ever signs another party's authorization.

**Invoice lifecycle:**

```
Open ──advance()──▶ Financed ──repaid in full──▶ Settled
 │                     └──────release()───────▶ Released
 └──cancel_invoice()──▶ Cancelled
```

On-chain status tracks financing. Whether an invoice has been paid comes from the indexer, because a paid invoice
that was never financed stays `Open` on-chain. The interface labels the two separately.

## Architecture

| Component | Path | Responsibility |
|---|---|---|
| Lockbox contract | `contracts/lockbox` | Holds the USDC. Issues invoices, records acknowledgments, runs one financing at a time, routes every outflow. |
| Factory contract | `contracts/factory` | Deploys one lockbox per business with a fixed wasm hash and a fixed USDC contract. Lets anyone verify a lockbox's origin. |
| Core library | `packages/core` | Shared TypeScript: W address encoding, event decoding, RPC helpers, error names and the pre-advance checklist. |
| Indexer and keeper | `indexer` | Reads contract and USDC events through `getEvents` into SQLite, computes payment status, calls `sweep()` after each payment, serves a read-only JSON API. |
| Web app | `web` | Next.js app for the business, the financier and the client. Signs with Stellar Wallets Kit (Freighter, xBull, Albedo). |
| Scripts | `scripts` | Deploy, scripted demo, browser end-to-end test, day-one spike. |

```
                 ┌──────────────┐  deploy(business)   ┌──────────────┐
                 │   Factory    │────────────────────▶│   Lockbox    │◀── USDC transfers to W(lockbox, id)
                 └──────────────┘                     └──────┬───────┘
                         ▲                                   │ events
         is_lockbox, usdc│                                   ▼
┌────────────────────────┴───┐  simulate / sign      ┌──────────────┐  sweep()  ┌──────────┐
│ Web app (Next.js, wallets) │◀──────────────────────│ Stellar RPC  │◀──────────│  Keeper  │
└────────────────────────────┘                       └──────┬───────┘           └────▲─────┘
              ▲                                             │ getEvents              │
              │  /invoices /events /payments /health        ▼                        │
              └────────────────────────────────────── Indexer (SQLite) ──────────────┘
```

The indexer and keeper hold no power over funds. `sweep()` pays only the financier recorded in contract state, so a
caller can only make the correct payment happen sooner. The keeper key holds testnet XLM for fees and nothing else.

**Indexer API** (read-only, JSON): `/health`, `/invoices`, `/invoices/<id>` (with its events), `/events`,
`/payments?from=<account>`, `/outflows`, `/flags` (payments that could not be attributed) and `/keeper` (sweep runs).

## The application

| Page | Path | For |
|---|---|---|
| Home | `/` | What Lockbox is, with live data from this deployment in each scene. |
| Overview | `/overview` | Totals, charts of collections and financings, latest activity, current lock state, financing history. |
| Business desk | `/business` | Balance and withdrawal, issuing invoices, each invoice's address, QR code and pay link, requesting or revoking an advance, repaying. |
| Invoice | `/invoices/<id>` | One invoice: its card, a timeline of every event and payment, how to pay it, its details and its financing. |
| Financier desk | `/financier` | The open request with the pre-advance checklist, Advance, the open financing and its repayment trail, Release, financing history. |
| Activity | `/activity` | The lockbox's full on-chain history, filterable by kind and searchable by invoice, address or transaction hash. |
| Verify | `/verify` | Paste a pay link, invoice address, lockbox or business account to check it is a genuine lockbox before paying or lending. |
| Protocol | `/protocol` | The rules both contracts enforce: lifecycle, roles, entry points, error codes, events, the checklist. |
| Status | `/status` | Live health of Stellar RPC, the indexer, the keeper and the contracts. |
| Pay page | `/pay/<lockbox>/<id>` | What the client opens: checks the lockbox's origin, then acknowledges and pays the invoice with one ordinary USDC transfer. A lockbox the factory did not create gets a "Don't pay this link" warning. |

Every page is listed in the menu behind the round button at the top right; on wide screens the app's top bar also
keeps tabs for the overview and the two desks.

The front page uses a motion system of smooth scrolling, scroll-driven three.js scenes and line-by-line text reveals,
built entirely from original assets. The logo is two L-shaped halves, the business's and the financier's, closing
into a box around a coin. Reduced-motion settings are respected. See [D-029](DECISIONS.md) and
[D-030](DECISIONS.md).

## Smart contracts

### Lockbox

| Entry point | Signed by | Effect |
|---|---|---|
| `create_invoice(amount, due, debtor)` | Business | Issues the next invoice id. Its payment address is `W(lockbox, id)`. |
| `acknowledge(id)` | Debtor | Records the debtor's notice of the invoice. Repeating it is a no-op. |
| `cancel_invoice(id)` | Business | Cancels an invoice that was never financed and is not under an open request. |
| `request_advance(id, financier, principal, fee)` | Business | Proposes terms to one financier and locks withdrawals. |
| `revoke_request()` | Business | Withdraws the open request and unlocks withdrawals. |
| `advance(id, principal, fee, seq)` | Named financier | Accepts the request, repeating its terms and request number, and pays the principal to the business. |
| `sweep()` | Anyone | Pays the lockbox balance to the financier, up to what is owed. Returns what it paid. If USDC refuses the payout, the amount is held for the financier instead and still counts as repaid. |
| `repay(amount)` | Business | Sweeps first, then moves up to what is owed from the business's wallet into the lockbox and on to the financier (or holds it for them). The business can always close a financing this way. |
| `release()` | Financier | Sweeps first, then closes the financing: Settled if nothing is owed, Released otherwise. |
| `withdraw(to, amount)` | Business | The only way money leaves to the business. Locked while a request or financing is open; never touches USDC held for a financier. |
| `claim(financier)` | That financier | Collects the USDC held for it after USDC refused a payout (a missing trustline or a frozen account). |
| `extend(id)` | Anyone | Extends the storage lifetime of an invoice and the lockbox. |

Read-only views: `get_invoice`, `get_active`, `get_request`, `owed`, `held(financier)`, `held_total`, `business`, `usdc`, `max_advance_bps`, `next_id`.

### Factory

`deploy(business, max_bps)` requires the business's signature and deploys its lockbox with the factory's fixed wasm
hash and USDC contract. Views: `lockbox_of(business)`, `is_lockbox(address)`, `address_for(business)`, `usdc()`,
`lockbox_wasm_hash()`, and a permissionless `extend(business)` that keeps the registry entries alive. Neither contract has an admin or an upgrade path.

### Error codes

Codes are stable and never renumbered. The interface and `scripts/demo.sh` show them by name, and each is asserted
by a test.

| Code | Name | Raised when | Test |
|---|---|---|---|
| 1 | NotFound | The invoice id was never issued. | [`request_advance_not_found`](contracts/lockbox/src/test/financing.rs#L126) |
| 2 | NotOpen | The invoice is financed, settled, released or cancelled. | [`request_advance_not_open`](contracts/lockbox/src/test/financing.rs#L141) |
| 3 | NotAcknowledged | A request or advance comes before the debtor acknowledged. | [`request_advance_not_acknowledged_beats_past_due`](contracts/lockbox/src/test/financing.rs#L149) |
| 4 | AlreadyFinanced | The invoice was financed once already; an invoice is never financed twice. | [`request_advance_already_financed_beats_not_open`](contracts/lockbox/src/test/financing.rs#L132) |
| 5 | FinancingOpen | A withdrawal or new request while a financing is open. | [`request_advance_financing_open`](contracts/lockbox/src/test/financing.rs#L170) |
| 6 | AdvanceTooLarge | The principal exceeds the lockbox's cap as a share of the invoice, or principal plus fee exceeds the invoice. | [`request_advance_too_large`](contracts/lockbox/src/test/financing.rs#L198) |
| 7 | InvalidAmount | A non-positive amount, a negative fee, an overflowing sum, or a withdrawal above the balance. | [`request_advance_invalid_amounts`](contracts/lockbox/src/test/financing.rs#L186) |
| 8 | NoActiveFinancing | A repay or release with nothing open. | [`repay_without_financing`](contracts/lockbox/src/test/financing.rs#L512) |
| 9 | NoRequest | An advance or revoke with no open request. | [`revoke_request_without_request`](contracts/lockbox/src/test/financing.rs#L227) |
| 10 | RequestMismatch | The advance's id, principal, fee or request number differ from the open request. | [`advance_request_mismatch`](contracts/lockbox/src/test/financing.rs#L356) |
| 11 | PastDue | The due date has passed, or is not in the future when creating. | [`request_advance_past_due_at_and_after_due`](contracts/lockbox/src/test/financing.rs#L158) |
| 12 | RequestPending | A withdrawal, second request, or cancellation of the requested invoice while a request is open. | [`request_advance_request_pending`](contracts/lockbox/src/test/financing.rs#L178) |
| 13 | InvalidFinancier | The named financier is the business, the lockbox, or the invoice's own debtor. | [`request_advance_rejects_business_or_lockbox_as_financier`](contracts/lockbox/src/test/financing.rs#L208), [`request_advance_rejects_the_debtor_as_financier`](contracts/lockbox/src/test/hardening.rs#L117) |
| 14 | InvalidDebtor | An invoice names the business or the lockbox as its debtor. | [`create_invoice_rejects_the_business_or_lockbox_as_debtor`](contracts/lockbox/src/test/hardening.rs#L104) |
| 15 | TransferFailed | The USDC token refused a transfer the caller depends on (the business's repay or the financier's advance or claim). Payouts to the financier never raise it: they are held instead. | [`token_refusals_surface_as_transfer_failed`](contracts/lockbox/src/test/hardening.rs#L304) |
| 16 | NothingHeld | `claim` by a financier with nothing held for it. | [`only_the_financier_can_claim_what_is_held_for_it`](contracts/lockbox/src/test/hardening.rs#L231) |

Factory: **1** `AlreadyDeployed`, the business already has a lockbox ([test](contracts/factory/src/test.rs#L57));
**2** `InvalidMaxAdvance`, the cap is above 10,000 basis points ([test](contracts/factory/src/test.rs#L116)).

Calling as the wrong account is a host authorization error rather than a contract code. The interface disables those
actions and names the wallet that is needed.

### Events

`invoice_created`, `acknowledged`, `invoice_cancelled`, `advance_requested` (with the request number `seq`), `request_revoked` (seq), `advanced`,
`swept` (paid, repaid, owed), `repaid` (amount, repaid, owed), `settled`, `released` (repaid, unpaid), `withdrawn` (to, amount),
`held` (amount, held) and `claimed` (amount). Invoice events carry the invoice id as their second topic; `withdrawn` carries the
recipient, `held` and `claimed` the financier. Payments themselves are USDC transfer events from the token contract,
with the invoice id in the muxed destination.

## Deployments

Stellar testnet. Accounts, deploy transactions and the deploy ledger are in [DEPLOYMENTS.md](DEPLOYMENTS.md).

| Contract | ID |
|---|---|
| LockboxFactory | [`CC7A7W2GUWEAYVXZ3LEX45KDDBBLPLY33SHBAYVTNJTSOTNJWG74VGU5`](https://stellar.expert/explorer/testnet/contract/CC7A7W2GUWEAYVXZ3LEX45KDDBBLPLY33SHBAYVTNJTSOTNJWG74VGU5) |
| Lockbox (demo business) | [`CCNEVGT45O4MN6RLIONUSM3HKISQPQLGYDXYAZX4T3HG4CCJPNDB3Z3T`](https://stellar.expert/explorer/testnet/contract/CCNEVGT45O4MN6RLIONUSM3HKISQPQLGYDXYAZX4T3HG4CCJPNDB3Z3T) |
| USDC (Circle testnet, Stellar Asset Contract) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Lockbox wasm hash | `c5fe2c85551306ee817fee30c3a71e6215006bc50c8a058e57d660788d7871f6` |

**Hosted services** (Railway redeploys on every push to `main`; the Netlify mirror is deployed by upload):

| Service | Host | URL |
|---|---|---|
| Web app | Railway | https://lockbox-app-production.up.railway.app |
| Web app (mirror) | Netlify | https://lockbox-stellar.netlify.app |
| Indexer, keeper and API | Railway | https://lockbox-api-production.up.railway.app/health |

Railway builds both services from `deploy/*.Dockerfile`. The indexer keeps its SQLite history on a persistent
Railway volume mounted at `/data`, so a restart resumes where it left off instead of re-reading the chain. Netlify
builds the same web app with its Next.js runtime from [`netlify.toml`](netlify.toml); its free plan injects a
comment into each page's `<head>`, which React reports as a hydration warning before re-rendering the page, so the
Railway URL is the primary one. If the indexer's history is ever incomplete, the checklist's indexer check fails
rather than passing ([D-034](DECISIONS.md)). See [D-042](DECISIONS.md) for the move from Render.

## Getting started

### Prerequisites

- Rust, pinned in `rust-toolchain.toml`, with the `wasm32v1-none` target
- Stellar CLI 30.0.1
- Node.js 22.18 or later (it runs the TypeScript sources directly), and pnpm 10

### One command

```sh
pnpm i && pnpm demo
```

On a fresh clone this deploys first. It creates and funds testnet accounts (keys stay in the gitignored
`.local/stellar`), acquires testnet USDC on the testnet DEX, builds both contracts, deploys a factory and a lockbox,
and writes `.env` and `DEPLOYMENTS.md`. It then runs the scripted demo with the indexer and keeper in the
background, prints every transaction hash and writes `demo-out/walkthrough.md`. A fresh clone gets its own
contracts; the IDs above are the reference deployment.

If another indexer already holds port 8787, run `INDEXER_URL=http://localhost:8788 pnpm demo`.

### Running the app

```sh
pnpm indexer     # indexer, keeper and API on :8787
pnpm web         # http://localhost:3000
```

The web app reads its public configuration from the root `.env` through `web/next.config.ts`; only public values
are exposed to the browser. Connect Freighter, xBull or Albedo set to **testnet**. To act as one of the demo
accounts, import its key into a test wallet with `stellar --config-dir .local/stellar keys secret business` (or
`financier`, `client`).

### Commands

| Command | Purpose |
|---|---|
| `pnpm deploy:testnet` | Idempotent deploy; `-- --fresh` for a new factory and lockbox. |
| `pnpm demo` | The scripted end-to-end demo on testnet. |
| `pnpm indexer` | Indexer, keeper and API; `pnpm indexer:once` runs a single pass. |
| `pnpm web`, `pnpm web:build`, `pnpm web:start` | Web app in development or production mode. |
| `pnpm spike` | The seven day-one go/no-go checks against testnet. |

## Testing

| Suite | Command | Coverage |
|---|---|---|
| Contracts | `pnpm test:contracts` | 82 Rust tests: 73 for the lockbox (unit and property), 7 for the factory, 2 for the spike. |
| TypeScript | `pnpm test:js` | Event decoding, payment status and the indexer store. |
| Types | `pnpm typecheck` | `tsc --noEmit` in every package. |
| Lint | `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check` | Both must be clean. |
| Browser | `pnpm test:web` | 35 steps in headless Chromium against testnet, with `pnpm web` and `pnpm indexer` running. |

**Property test.** [`fuzz.rs`](contracts/lockbox/src/test/fuzz.rs) runs random sequences of inflows, sweeps,
repayments, withdrawal attempts and releases. It checks that the financier never receives more than principal plus
fee, receives exactly `min(inflows + repayments, principal + fee)` when nothing is released, that the lockbox never
pays out more than it received, and that a withdrawal never succeeds while a request or financing is open.

**Browser test.** The end-to-end run signs real testnet transactions with injected keys. It confirms that the
checklist refuses a partly paid invoice, that a clean advance is repaid by the client's payment through the keeper's
sweep and settles, that a release closes a financing with the unpaid amount, and that a lockbox the factory did not
create is flagged on the pay page.

## Verified on testnet

### Scripted demo (`pnpm demo`)

From [docs/demo-walkthrough.md](docs/demo-walkthrough.md). Rejected calls fail in simulation, so they show the
contract's error code instead of a hash.

| # | Step | Signed by | Tx |
|---|---|---|---|
| 1 | `create_invoice(10 USDC)` → id 1 | business | [`1e5a6ebd2cea…`](https://stellar.expert/explorer/testnet/tx/1e5a6ebd2ceafbbee7fe01f5b3bcc48504799fb9287eb0188a4474b1e0338716) |
| | Invoice 1 payment address | | `WCNEVGT45O4MN6RLIONUSM3HKISQPQLGYDXYAZX4T3HG4CCJPNDB2AAAAAAAAAAAAFIPY` |
| 2 | `acknowledge(1)` | client | [`0196b7c0bab6…`](https://stellar.expert/explorer/testnet/tx/0196b7c0bab69224cba08ed2e7528407f942e85cb03f31cd22de7eb6b78b1566) |
| 3 | `request_advance(1, financier, 8, 0.2)` | business | [`4aa44f3fb524…`](https://stellar.expert/explorer/testnet/tx/4aa44f3fb524764b48b31b9f351a443b7efc5a2844059da05aaa320b3dd7acd5) |
| – | Withdraw while the request is open | – | rejected: `Error(Contract, #12)` RequestPending |
| – | Pre-advance checklist | financier | all green |
| 4 | `advance(1, 8, 0.2, request #1)`: 8 USDC financier → business | financier | [`49d2b93b99e6…`](https://stellar.expert/explorer/testnet/tx/49d2b93b99e64075a4e4041b579e590dde385c7325b6fc2130208930f21053e9) |
| 5 | USDC `transfer(client → W, 10)`: event has `to_muxed_id = 1` | client | [`1432c7b38669…`](https://stellar.expert/explorer/testnet/tx/1432c7b386690f69dd476f74156a2fd8e153c6eb04c73de200b48b22fc075b55) |
| 6 | `sweep()` by the keeper: 8.2 USDC lockbox → financier | keeper | [`6db9fdd4edc3…`](https://stellar.expert/explorer/testnet/tx/6db9fdd4edc3d74bbdbf86db6aa25f797dacb4c0c2e28a048fbf8b4747046a43) |
| 7 | `withdraw(1.8 USDC)` | business | [`8a671eba1ce1…`](https://stellar.expert/explorer/testnet/tx/8a671eba1ce1cc654a3eb532ddf62c7c0cb84a6e599041c08b80fa9439caf0ed) |
| – | Request an advance on invoice 1 again | – | rejected: `Error(Contract, #4)` AlreadyFinanced |
| 8 | `create_invoice(5 USDC)` → id 2 | business | [`bb9e4900cb50…`](https://stellar.expert/explorer/testnet/tx/bb9e4900cb5021fbbda1fbaf2d6c4bf41782716c04204c46041cf89d7b82e9dc) |
| 9 | `acknowledge(2)` | client | [`6d155a0dd1e9…`](https://stellar.expert/explorer/testnet/tx/6d155a0dd1e93a9af71db7f3655efe490218b0c306f845de34d0be89ef1e6c5e) |
| 10 | `request_advance(2, financier, 4, 0.1)` | business | [`ac4a037fb8a9…`](https://stellar.expert/explorer/testnet/tx/ac4a037fb8a949a8549fd17df850cea75bec5515cba59c43ffbf2ebdcb4686c3) |
| – | Advance with the earlier request's number (#1) | – | rejected: `Error(Contract, #10)` RequestMismatch |
| 11 | `advance(2, 4, 0.1, request #2)` | financier | [`63101d1ea1f6…`](https://stellar.expert/explorer/testnet/tx/63101d1ea1f628e6b8f4cea3d2c86bf6d855f3d39a9bb29c48b1a4242a25a832) |
| – | Withdraw while invoice 2 is financed | – | rejected: `Error(Contract, #5)` FinancingOpen |
| 12 | `repay(4.1)`: business → lockbox → financier, invoice 2 Settled | business | [`d4e573c5e5bb…`](https://stellar.expert/explorer/testnet/tx/d4e573c5e5bbe45a42ea2c107fd5b96dc9b41b0617dcfb760ea3f9852df6c976) |
| – | Create an invoice the business owes itself | – | rejected: `Error(Contract, #14)` InvalidDebtor |

### Through the web app (`pnpm test:web`)

| Step | Signed by | Transaction |
|---|---|---|
| Invoice 3 (6 USDC): the client acknowledges it and pays 2 | client | [`127c14b51b93…`](https://stellar.expert/explorer/testnet/tx/127c14b51b931b97f9b35de9eb94a7df2ef2d4612c9f4ed8db3bf2e8df5ac0ff), [`945ebbf867fd…`](https://stellar.expert/explorer/testnet/tx/945ebbf867fd47b3418358d858d92b50529c269adecbea1cbf7ec7de0261f9ee) |
| The business withdraws the 2, then requests 4 + 0.2 on invoice 3 | business | [`40cb9f7303d8…`](https://stellar.expert/explorer/testnet/tx/40cb9f7303d8fca23bd5e30eb82c1714675c94637094a1e0306865833cf2af7e), [`47f72f0d7da3…`](https://stellar.expert/explorer/testnet/tx/47f72f0d7da38ee2ebca6162e125b72db874966104395ae14bec96e246220901) |
| The checklist: 2 already paid, only 4 still expected, less than 4.2; Advance stays disabled | – | refused before signing |
| The business revokes the request | business | [`7c308a616db0…`](https://stellar.expert/explorer/testnet/tx/7c308a616db0f4026c3219f4cfecdc74e4f83e61093196d6abd389c5f66e53cd) |
| Invoice 4: request, all six checks pass, `advance(4, 4, 0.2, seq)` | business, financier | [`a1b8233b4c5d…`](https://stellar.expert/explorer/testnet/tx/a1b8233b4c5d7ca0a448412a74931f6ae6c13ed405d5b6c215909ec851f73af4), [`1b407a4d50b0…`](https://stellar.expert/explorer/testnet/tx/1b407a4d50b08597a107b40fbc887f9756092b0a44ad4c629ac9340002da821d) |
| The client pays 6 USDC from the pay page | client | [`d2e3e4381439…`](https://stellar.expert/explorer/testnet/tx/d2e3e43814391ba86f56bea72ec7390aea725b5f81593593c50430618c92d9a3) |
| The keeper sweeps 4.2 to the financier; invoice 4 Settled | keeper | [`2dde15f65f29…`](https://stellar.expert/explorer/testnet/tx/2dde15f65f29ddcc5d5d5e76d05055662ed4bfd56088f3149a0400a5c4a82daf) |
| The business withdraws the remaining 1.8 | business | [`731737f8254a…`](https://stellar.expert/explorer/testnet/tx/731737f8254aecff9baeabb5617dd7730ca54f106ff894c2df06f5813842596a) |
| Invoice 5: advance 0.5, then the financier releases it with 0.55 unpaid | financier | [`4499716d1013…`](https://stellar.expert/explorer/testnet/tx/4499716d1013c6bbf5f1dedd80f8f0c32db1f82c7b5056e56d1916977328b259), [`d0c93982fa54…`](https://stellar.expert/explorer/testnet/tx/d0c93982fa54d57daecf922c77a986b34cbf4afb86f53d1bc5f3994906ea5eaf) |

## Security model

**Guaranteed by the contracts and covered by tests:**

- **No double financing.** An invoice carries an `ever_financed` flag and a lockbox has at most one open financing.
- **No change of terms, no replayed request.** `advance` must repeat the requested id, principal, fee and the
  request's sequence number, so a financier's signature covers only the request they checked, never a later one
  with the same terms made after a revoke and a withdrawal (D-032).
- **What the wallet signs is checked.** The web app and scripts simulate each call and refuse to send it to the
  wallet if it would authorize anything beyond the call itself and the one expected USDC transfer (D-036).
- **No draining mid-financing.** Withdrawal is locked while a request or financing is open; `sweep`, `repay` and
  `release` pay only the recorded financier.
- **No hostage financing.** A payout USDC refuses (the financier removed its trustline or is frozen) is held in the
  lockbox for the financier and still counts as repaid, and `repay` moves the business's money in through the
  lockbox, so the business can always close a financing. Held USDC is never withdrawable; the financier collects it
  with `claim` (D-039).
- **No look-alike lockboxes.** The pay page, the financier desk and `/verify` check factory origin, the USDC
  contract and the factory's record for the business.
- **No overflow.** All arithmetic is checked i128, and the property test exercises it.
- **No silent expiry.** Storage TTLs are extended on every write.

**Residual risks:**

- **The client is told to pay elsewhere.** Acknowledgment ties the debtor to the invoice address on-chain, but
  enforcing payment to it is a legal matter.
- **Payments the checklist cannot link.** A payment before financing from an account other than the debtor's, to
  no invoice address, would not be counted (D-021, D-034). The checklist fails, rather than passes, when RPC or
  the indexer does not cover the invoice's whole history.
- **Limited event retention.** Stellar RPC keeps about seven days of events. The indexer keeps its own record from
  the deploy ledger; if it is down for longer than that window its history has a gap, which `/health` and `/status`
  report. Funds are unaffected.
- **Who the business is.** The factory proves a lockbox runs Lockbox code with real USDC, not who deployed it. The
  pay page and `/verify` say so and show the business account to check (D-040).
- **Requests don't expire.** A financier may accept an open request at any time before the invoice is due; the
  business revokes a request it no longer wants.
- **Issuer controls.** Testnet USDC is `auth_revocable`; a freeze by the issuer is outside the contract's control.
- **Not audited.** This is hackathon code on testnet.

## Design decisions

- **Payments during a financing go to the financier,** including any balance already in the lockbox when the
  advance is taken. The business desk warns about this before a request.
- **A request locks withdrawals,** so a payment arriving after the financier's checks is still swept to them.
- **One financing and one request per lockbox at a time.** Simple to reason about; a later version could keep
  balances per financier.
- **No liquidation.** After the due date the lock remains, payments keep repaying the financier and the business can
  cure with `repay`. Recourse beyond that is off-chain.
- **A fixed fee agreed at request time.** No interest accrual, oracle or time arithmetic.
- **`repay` and `release` sweep first,** so funds already in the lockbox count before anything else.
- **No admin and no upgrades.** The factory only deploys, with the wasm and token fixed at construction.

Every open question, testnet finding and assumption is recorded in [DECISIONS.md](DECISIONS.md), D-001 onwards,
with unverified points marked.

## Scope and limitations

- **Testnet USDC.** Circle's testnet USDC has no value. Scripts acquire it on the testnet DEX with Friendbot XLM
  because Circle's faucet requires a captcha (D-003).
- **Small demo amounts.** Invoices of a few USDC rather than the thousands of a real invoice; they are configuration
  (`DEMO_INVOICE`, `DEMO_PRINCIPAL`, `DEMO_FEE`).
- **Demo accounts.** The business, financier, client and keeper are throwaway testnet accounts created by
  `scripts/deploy.sh`.
- **Pricing is out of scope.** The fee is a number agreed in the request; there is no credit scoring or KYC.
- **No legal assignment** of the receivable beyond the debtor's on-chain acknowledgment.
- **Wallet extensions.** The browser test signs with injected keys; Freighter, xBull and Albedo have not been
  exercised by automated tests.

## Repository layout

```
contracts/lockbox/    lockbox contract: entry points, types, storage, errors, events; unit and property tests
contracts/factory/    factory contract: one lockbox per business, fixed wasm and USDC
contracts/spike/      day-one spike contract (MuxedAddress argument); not part of the product
packages/core/        shared TypeScript: W addresses, event decoding, RPC helpers, error names, checklist
indexer/              getEvents to SQLite, payment status, sweep keeper, read-only JSON API
web/                  Next.js app: landing page, overview, business and financier desks, invoices,
                      activity, verify, protocol, status, pay page
deploy/               Dockerfiles for the hosted web app and indexer
scripts/              deploy.sh, demo.sh, web-e2e.sh, spike.sh and TypeScript CLIs in scripts/tools
docs/                 demo walkthrough
DECISIONS.md          decision log
DEPLOYMENTS.md        public deployment record
AGENTS.md             contributor guide: toolchain, commands, rules
```

## Technology

| Layer | Stack |
|---|---|
| Contracts | Rust, soroban-sdk 30.0.0, Stellar CLI 30.0.1 |
| Chain access | @stellar/stellar-sdk 17.4.0, Stellar RPC |
| Indexer | Node.js 22, `node:sqlite` |
| Web | Next.js 16.5, Stellar Wallets Kit 2.8, three.js, GSAP, Lenis, Geist |
| Hosting | Railway (Docker, persistent volume), Netlify (Next.js runtime) |

## License

[MIT](LICENSE)
