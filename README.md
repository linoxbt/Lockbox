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
12. [Scope, limitations and what's mocked](#scope-limitations-and-whats-mocked)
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

**Indexer API** (read-only, JSON, gzipped): `/health`, `/ready` (200 only when the history is complete and current),
`/invoices`, `/invoices/<id>` (with its events), `/events`, `/payments?from=<account>`, `/outflows`, `/flags`
(payments that could not be attributed, or that landed before their invoice existed) and `/keeper` (sweep runs).
Lists take `limit`, `offset` and `order=desc` and report the total in `X-Total-Count`. Each client address may make
300 requests a minute.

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
| `create_invoice(amount, due, debtor, reference)` | Business | Issues the next invoice id. Its payment address is `W(lockbox, id)`. `reference` is the SHA-256 of the invoice document (in the app, of its invoice number); no two live invoices share one. |
| `acknowledge(id, reference)` | Debtor | Records the debtor's notice of the invoice. The debtor must quote the invoice's reference, so they confirm the document they hold, not just an id. Repeating it is a no-op. |
| `cancel_invoice(id)` | Business | Cancels an invoice that was never financed and is not under an open request, and frees its reference for a corrected invoice. |
| `request_advance(id, financier, principal, fee)` | Business | Proposes terms to one financier and locks withdrawals. |
| `revoke_request()` | Business | Withdraws the open request and unlocks withdrawals. |
| `advance(id, principal, fee, seq)` | Named financier | Accepts the request, repeating its terms and request number, and pays the principal to the business. |
| `sweep()` | Anyone | Pays the lockbox balance to the financier, up to what is owed. Returns what it paid. If USDC refuses the payout, the amount is held for the financier instead and still counts as repaid. If the issuer has frozen the lockbox itself, it fails with TransferFailed and records nothing. |
| `repay(amount)` | Business | Sweeps first, then moves up to what is owed from the business's wallet into the lockbox and on to the financier (or holds it for them). The business can always close a financing this way. |
| `release()` | Financier | Sweeps first, then closes the financing: Settled if nothing is owed, Released otherwise. |
| `withdraw(to, amount)` | Business | The only way money leaves to the business. Locked while a request or financing is open; never touches USDC held for a financier. |
| `claim(financier, to)` | That financier | Pays the USDC held for it to `to` (itself, or another account if its own can't receive USDC). Pays at most what the lockbox holds, so a clawback leaves the rest held rather than failing. |
| `extend(id)` | Anyone | Extends the storage lifetime of an invoice and the lockbox. |

Read-only views: `get_invoice`, `get_active`, `get_request`, `owed`, `held(financier)`, `held_total`, `shortfall` (how far an issuer clawback left the balance below what is held), `business`, `usdc`, `max_advance_bps`, `next_id`.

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
| 15 | TransferFailed | The USDC token refused a transfer the caller depends on (the business's repay or withdrawal, the financier's advance or claim), or the issuer froze the lockbox itself during a sweep or release. A payout refused only because of the financier's own account is held instead. | [`token_refusals_surface_as_transfer_failed`](contracts/lockbox/src/test/hardening.rs#L305), [`a_frozen_lockbox_records_no_repayment`](contracts/lockbox/src/test/issuer.rs#L54) |
| 16 | NothingHeld | `claim` by a financier with nothing held for it. | [`only_the_financier_can_claim_what_is_held_for_it`](contracts/lockbox/src/test/hardening.rs#L232) |
| 17 | DuplicateReference | Another live invoice already has this reference. Cancelling an invoice frees it. | [`a_reference_can_be_used_by_one_live_invoice_only`](contracts/lockbox/src/test/references.rs#L8) |
| 18 | ReferenceMismatch | The debtor's acknowledgment quotes a reference other than the invoice's. | [`acknowledge_must_name_the_invoice_s_reference`](contracts/lockbox/src/test/references.rs#L55) |

Factory: **1** `AlreadyDeployed`, the business already has a lockbox ([test](contracts/factory/src/test.rs#L57));
**2** `InvalidMaxAdvance`, the cap is above 10,000 basis points ([test](contracts/factory/src/test.rs#L117)).

Calling as the wrong account is a host authorization error rather than a contract code. The interface disables those
actions and names the wallet that is needed.

### Events

`invoice_created` (amount, due, debtor, reference), `acknowledged`, `invoice_cancelled`, `advance_requested` (with the request number `seq`), `request_revoked` (seq), `advanced`,
`swept` (paid, repaid, owed), `repaid` (amount, repaid, owed), `settled`, `released` (repaid, unpaid), `withdrawn` (to, amount),
`held` (amount, held) and `claimed` (to, amount, held). Invoice events carry the invoice id as their second topic; `withdrawn` carries the
recipient, `held` and `claimed` the financier. Payments themselves are USDC transfer events from the token contract,
with the invoice id in the muxed destination.

## Deployments

Stellar testnet. Accounts, deploy transactions and the deploy ledger are in [DEPLOYMENTS.md](DEPLOYMENTS.md).

| Contract | ID |
|---|---|
| LockboxFactory | [`CBFPPGFZGJMYHXCR2F5NW7ILF6LQQWAPTLZCF4BIKRFCAAKK6LC7UXL7`](https://stellar.expert/explorer/testnet/contract/CBFPPGFZGJMYHXCR2F5NW7ILF6LQQWAPTLZCF4BIKRFCAAKK6LC7UXL7) |
| Lockbox (demo business) | [`CD3AS6T2QOG3HWF6DVBIIRGLPSGJHONLAT6KD3GXX6ADQQCDQP3M2LQ3`](https://stellar.expert/explorer/testnet/contract/CD3AS6T2QOG3HWF6DVBIIRGLPSGJHONLAT6KD3GXX6ADQQCDQP3M2LQ3) |
| USDC (Circle testnet, Stellar Asset Contract) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Lockbox wasm hash | `26625ebe6601476aeb22f2e17ffa6bf8406e78e50868a6cbea2b4dc0de50cdb5` |

**Hosted services** (Railway redeploys on every push to `main`; the Netlify mirror is deployed by upload):

| Service | Host | URL |
|---|---|---|
| Web app | Railway | https://lockbox-app-production.up.railway.app |
| Web app (mirror) | Netlify | https://lockbox-stellar.netlify.app |
| Indexer, keeper and API | Railway | https://lockbox-api-production.up.railway.app/health |

Railway builds both services from `deploy/*.Dockerfile`. The indexer keeps its SQLite history on a persistent
Railway volume mounted at `/data`, so a restart resumes where it left off instead of re-reading the chain. Netlify
builds the same web app with its Next.js runtime from [`netlify.toml`](netlify.toml). If the indexer's history is ever incomplete, the checklist's indexer check fails
rather than passing ([D-034](DECISIONS.md)). See [D-042](DECISIONS.md) for the move from Render and
[D-045](DECISIONS.md) for the current deployment, which replaced the first one when invoices gained references.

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
| Contracts | `pnpm test:contracts` | 110 Rust tests: 99 for the lockbox (unit and property), 9 for the factory, 2 for the spike. |
| TypeScript | `pnpm test:js` | 63 tests: 35 for `packages/core` (event decoding, invoice references, the checklist, RPC paging) and 28 for the indexer (store, payment status, gaps, keeper, API, rate limiting). |
| Types | `pnpm typecheck` | `tsc --noEmit` in every package. |
| Lint | `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check` | Both must be clean. |
| Browser | `pnpm test:web` | 36 steps in headless Chromium against testnet, with `pnpm web` (or a build made with `NEXT_PUBLIC_TEST_WALLET=1`) and `pnpm indexer` running. |

**Property test.** [`fuzz.rs`](contracts/lockbox/src/test/fuzz.rs) runs random sequences of inflows, sweeps,
repayments, withdrawal attempts, releases, issuer freezes and claims. It checks that the financier never receives more than principal plus
fee, receives exactly `min(inflows + repayments, principal + fee)` when nothing is released, that the lockbox never
pays out more than it received, and that a withdrawal never succeeds while a request or financing is open.

**Browser test.** The end-to-end run signs real testnet transactions with injected keys. It confirms that an
acknowledgment quoting the wrong invoice number is refused, that the checklist refuses a partly paid invoice, that a clean advance is repaid by the client's payment through the keeper's
sweep and settles, that a release closes a financing with the unpaid amount, and that a lockbox the factory did not
create is flagged on the pay page.

## Verified on testnet

### Scripted demo (`pnpm demo`)

From [docs/demo-walkthrough.md](docs/demo-walkthrough.md). Rejected calls fail in simulation, so they show the
contract's error code instead of a hash.

| # | Step | Signed by | Tx |
|---|---|---|---|
| 1 | `create_invoice(10 USDC, ref sha256("DEMO-20261216-020759-1"))` → id 1 | business | [`b244d039bda3…`](https://stellar.expert/explorer/testnet/tx/b244d039bda3b957d8eeabd5160166f4e4afc9d4b7198fe58ffafbb3ec372069) |
| | Invoice 1 payment address | | `WD3AS6T2QOG3HWF6DVBIIRGLPSGJHONLAT6KD3GXX6ADQQCDQP3M2AAAAAAAAAAAAHVTE` |
| 2 | `acknowledge(1, ref)` | client | [`2932f5d2452d…`](https://stellar.expert/explorer/testnet/tx/2932f5d2452d89d722f27dc18568a47746b983cb13a4a162386c5a8e67ff3c50) |
| 3 | `request_advance(1, financier, 8, 0.2)` | business | [`4c85ed821d72…`](https://stellar.expert/explorer/testnet/tx/4c85ed821d725ad44db063bb051f15327a526cf20e16e24802117f661cc7f4fa) |
| – | Withdraw while the request is open | – | rejected: `Error(Contract, #12)` RequestPending |
| – | Pre-advance checklist | financier | all green |
| 4 | `advance(1, 8, 0.2, request #1)`: 8 USDC financier → business | financier | [`7789b8d6508b…`](https://stellar.expert/explorer/testnet/tx/7789b8d6508beed680bccfb462d99b2fdc2a48155d259865fd79d8aa25c37c0b) |
| 5 | USDC `transfer(client → W, 10)`: event has `to_muxed_id = 1` | client | [`7313dedd09c7…`](https://stellar.expert/explorer/testnet/tx/7313dedd09c75e205c08b97e8efadb5089249d665ce18b6ba67bc11315e521d5) |
| 6 | `sweep()` by the keeper: 8.2 USDC lockbox → financier | keeper | [`fb1bef61085e…`](https://stellar.expert/explorer/testnet/tx/fb1bef61085e72de07308772af6e99a9c8d9101ab049809d6f1c18ba75136fed) |
| 7 | `withdraw(1.8 USDC)` | business | [`0e20a7929d5d…`](https://stellar.expert/explorer/testnet/tx/0e20a7929d5dd63d3a9e25cf406d5a9dd46407c1c195af2b4caabb5a38d0bcd7) |
| – | Request an advance on invoice 1 again | – | rejected: `Error(Contract, #4)` AlreadyFinanced |
| – | Issue a second invoice with the same reference (DEMO-20261216-020759-1) | – | rejected: `Error(Contract, #17)` DuplicateReference |
| 8 | `create_invoice(5 USDC, ref sha256("DEMO-20261216-020759-2"))` → id 2 | business | [`3ac073eac616…`](https://stellar.expert/explorer/testnet/tx/3ac073eac616cbbd4c0a5ace606b7ce108b76e4d4fea794b2f996b69c786e69d) |
| – | Acknowledge invoice 2 quoting invoice 1's reference | – | rejected: `Error(Contract, #18)` ReferenceMismatch |
| 9 | `acknowledge(2, ref)` | client | [`e6fd9a33ad69…`](https://stellar.expert/explorer/testnet/tx/e6fd9a33ad69297c5db7a2e0035abecaf0e84546bffd44f3d734575470cca362) |
| 10 | `request_advance(2, financier, 4, 0.1)` | business | [`95a595a23ea2…`](https://stellar.expert/explorer/testnet/tx/95a595a23ea2f1c5982e948ea9973b01d075409e1f17f095b2558474866d5494) |
| – | Advance with the earlier request's number (#1) | – | rejected: `Error(Contract, #10)` RequestMismatch |
| 11 | `advance(2, 4, 0.1, request #2)` | financier | [`31e45c44051c…`](https://stellar.expert/explorer/testnet/tx/31e45c44051c547205d8fbf4ad46ab5920f000225722426729597a6acc399e03) |
| – | Withdraw while invoice 2 is financed | – | rejected: `Error(Contract, #5)` FinancingOpen |
| 12 | `repay(4.1)`: business → lockbox → financier, invoice 2 Settled | business | [`fc52c11ba8bb…`](https://stellar.expert/explorer/testnet/tx/fc52c11ba8bbac5c33513c265c459cc76a91d6ec47e86f9334d4fd8f1fc4279c) |
| – | Create an invoice the business owes itself | – | rejected: `Error(Contract, #14)` InvalidDebtor |

### Through the web app (`pnpm test:web`)

| Step | Signed by | Transaction |
|---|---|---|
| Invoice 3 (6 USDC, invoice number `E2E-…-3`) | business | [`503fa12674f3…`](https://stellar.expert/explorer/testnet/tx/503fa12674f3b8df3d29a9997ac14dcbbbaa233a24580736fa8e1dd6ca99f524) |
| The client types the wrong invoice number: Acknowledge stays disabled (ReferenceMismatch) | – | refused before signing |
| The client acknowledges invoice 3 with the right number and pays 2 | client | [`894854d68818…`](https://stellar.expert/explorer/testnet/tx/894854d688189c28dc85517f7988e1f8c4d6f85f757564ce0067f59a6c171120), [`f80688f80170…`](https://stellar.expert/explorer/testnet/tx/f80688f80170b97ac4fa2bf3542a726428fc194f177d83967e40adf6fd2eb97e) |
| The business withdraws the 2, then requests 4 + 0.2 on invoice 3 | business | [`a6b15263067f…`](https://stellar.expert/explorer/testnet/tx/a6b15263067f9eaebdd345faab7a106803af487ca63f5e2344b57de3cdc4c2d4), [`cb629a7a9f7b…`](https://stellar.expert/explorer/testnet/tx/cb629a7a9f7b4feb47e7ab6d44fbef71ed93869348e3a283349bfe39004c39fb) |
| The checklist: 2 already paid, only 4 still expected, less than 4.2; Advance stays disabled | – | refused before signing |
| The business revokes the request | business | [`bcfe82307379…`](https://stellar.expert/explorer/testnet/tx/bcfe82307379e8e504aac83a9dcaa4b2eaa6f69aab52a306dff3847a399dafec) |
| Invoice 4: request, all six checks pass, `advance(4, 4, 0.2, seq)` | business, financier | [`0ecb9b95be31…`](https://stellar.expert/explorer/testnet/tx/0ecb9b95be31012f911aa7f63d39ca3a9e727c95a5b917a08dbd8abe12835bd5), [`84d49355ab72…`](https://stellar.expert/explorer/testnet/tx/84d49355ab7233af1dd5d88737a49893235c1b15e2f69467f3a87e9937048af4) |
| The client pays 6 USDC from the pay page | client | [`763015ccd491…`](https://stellar.expert/explorer/testnet/tx/763015ccd491224a96cf367baa235f64780d4fe8415dd72c1d96edb30d74c27c) |
| The keeper sweeps 4.2 to the financier; invoice 4 Settled | keeper | [`1a897c82fcff…`](https://stellar.expert/explorer/testnet/tx/1a897c82fcff91276330d2157d35576fa770a559cfa664f0d0265a4b9a59319a) |
| The business withdraws the remaining 1.8 | business | [`cedea06e17d0…`](https://stellar.expert/explorer/testnet/tx/cedea06e17d0c7a385c60d3fe10dfb41653cede8dec48010c8e6758f1c1e2e7c) |
| Invoice 5: advance 0.5, then the financier confirms and releases it with 0.55 unpaid | financier | [`872305e89121…`](https://stellar.expert/explorer/testnet/tx/872305e891211d1f8193f29325f0268800d938b00e2707b1e5ddf4f39eece754), [`4eb005dff720…`](https://stellar.expert/explorer/testnet/tx/4eb005dff720784c23831aee73645da2a871126d3fb3fa29929eee413184e550) |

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
  contract and the factory's record for the business. The pay page reads nothing from a contract that fails these
  checks: it shows no address, amount or QR code, only a warning.
- **The debtor confirms the document.** An invoice carries the SHA-256 of its document, unique among live invoices,
  and the debtor's acknowledgment must quote it (D-045).
- **No overflow.** All arithmetic is checked i128, and the property test exercises it.
- **No silent expiry.** Storage TTLs are extended on every write.

**Residual risks:**

- **The client is told to pay elsewhere.** Acknowledgment ties the debtor to the invoice address on-chain, but
  enforcing payment to it is a legal matter.
- **Payments the checklist cannot link.** A payment before financing from an account other than the debtor's, to
  no invoice address, would not be counted (D-021, D-034). The checklist fails, rather than passes, when RPC or
  the indexer does not cover the invoice's whole history.
- **Prepaid invoices.** The checklist refuses an invoice that has already received anything, and USDC sent to an
  invoice's address before the invoice existed is not counted as paid; the indexer lists it under `/flags`.
- **Limited event retention.** Stellar RPC keeps about seven days of events. The indexer keeps its own record from
  the deploy ledger; if it is down for longer than that window its history has a gap, which `/health` and `/status`
  report. Invoices created after the gap are still vouched for; older ones fail the indexer check until an operator
  restores the range from a backup and runs `node indexer/src/main.ts --clear-gap`. Funds are unaffected.
- **Who the parties are.** The factory proves a lockbox runs Lockbox code with real USDC, not who deployed it, and an
  acknowledgment proves the debtor's account signed, not who owns it. Identities are checked off-chain; the pay
  page and `/verify` say so and show the accounts to check (D-040).
- **Requests don't expire.** A financier may accept an open request at any time before the invoice is due; the
  business revokes a request it no longer wants.
- **Issuer controls.** Testnet USDC is `auth_revocable`. If the issuer freezes the lockbox, sweeps fail and record
  nothing until it is unfrozen; if it claws USDC back, `shortfall` reports the gap and `claim` pays what is there
  (D-045). New inflows would refill that gap before a later financier is paid, so the checklist refuses to advance
  while `shortfall` is above zero (D-049). The contract cannot prevent either action.
- **Claiming into the lockbox.** `claim(financier, to)` accepts the lockbox itself as `to`, which would turn the held
  USDC into the business's free balance. Only the financier can do it; the app refuses that destination (D-049).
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

## Scope, limitations and what's mocked

### What's mocked

- **Money.** Circle's testnet USDC, which has no value.
- **Parties.** The business, financier, client and keeper are throwaway testnet accounts.
- **Wallets in automated tests.** The browser test signs with injected keys instead of a wallet extension.
- **The invoice document.** The app hashes the invoice number; a real deployment would hash the document itself.

Everything else is real: the contracts run on testnet, the indexer reads real events, and the keeper signs real
transactions.

### Limitations


- **Testnet USDC.** Circle's testnet USDC has no value. Scripts acquire it on the testnet DEX with Friendbot XLM
  because Circle's faucet requires a captcha (D-003).
- **Small demo amounts.** Invoices of a few USDC rather than the thousands of a real invoice; they are configuration
  (`DEMO_INVOICE`, `DEMO_PRINCIPAL`, `DEMO_FEE`).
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
deploy/               Dockerfiles, the indexer entrypoint and the hosting settings (deploy/README.md)
scripts/              deploy.sh, demo.sh, web-e2e.sh, spike.sh and TypeScript CLIs in scripts/tools
docs/                 the MVP spec (v2) and the demo walkthrough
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
