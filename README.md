# Lockbox

**The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.**

Lockbox is programmable invoice collection and invoice financing on Stellar. Each business gets one Soroban
contract, its lockbox, and every invoice gets its own payment address. When a financier advances money against an
invoice, the contract itself redirects incoming payments to the financier until the advance and its fee are repaid.
Nobody has to trust the business to pass the money on.

[Live app](https://lockbox-web.onrender.com) · [Protocol reference](https://lockbox-web.onrender.com/protocol) ·
[System status](https://lockbox-web.onrender.com/status) · [Design decisions](DECISIONS.md) ·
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
| `advance(id, principal, fee)` | Named financier | Accepts the request on identical terms and pays the principal to the business. |
| `sweep()` | Anyone | Pays the lockbox balance to the financier, up to what is owed. Never fails. |
| `repay(amount)` | Business | Sweeps first, then pays the financier from the business's own wallet. |
| `release()` | Financier | Sweeps first, then closes the financing: Settled if nothing is owed, Released otherwise. |
| `withdraw(to, amount)` | Business | The only way money leaves to the business. Locked while a request or financing is open. |

Read-only views: `get_invoice`, `get_active`, `get_request`, `owed`, `business`, `usdc`, `max_advance_bps`, `next_id`.

### Factory

`deploy(business, max_bps)` requires the business's signature and deploys its lockbox with the factory's fixed wasm
hash and USDC contract. Views: `lockbox_of(business)`, `is_lockbox(address)`, `address_for(business)`, `usdc()`,
`lockbox_wasm_hash()`. Neither contract has an admin or an upgrade path.

### Error codes

Codes are stable and never renumbered. The interface and `scripts/demo.sh` show them by name, and each is asserted
by a test.

| Code | Name | Raised when | Test |
|---|---|---|---|
| 1 | NotFound | The invoice id was never issued. | [`request_advance_not_found`](contracts/lockbox/src/test/financing.rs#L121) |
| 2 | NotOpen | The invoice is financed, settled, released or cancelled. | [`request_advance_not_open`](contracts/lockbox/src/test/financing.rs#L136) |
| 3 | NotAcknowledged | A request or advance comes before the debtor acknowledged. | [`request_advance_not_acknowledged_beats_past_due`](contracts/lockbox/src/test/financing.rs#L144) |
| 4 | AlreadyFinanced | The invoice was financed once already; an invoice is never financed twice. | [`request_advance_already_financed_beats_not_open`](contracts/lockbox/src/test/financing.rs#L127) |
| 5 | FinancingOpen | A withdrawal or new request while a financing is open. | [`request_advance_financing_open`](contracts/lockbox/src/test/financing.rs#L165) |
| 6 | AdvanceTooLarge | The principal exceeds the lockbox's cap as a share of the invoice. | [`request_advance_too_large`](contracts/lockbox/src/test/financing.rs#L193) |
| 7 | InvalidAmount | A non-positive amount, a negative fee, an overflowing sum, or a withdrawal above the balance. | [`request_advance_invalid_amounts`](contracts/lockbox/src/test/financing.rs#L181) |
| 8 | NoActiveFinancing | A repay or release with nothing open. | [`repay_without_financing`](contracts/lockbox/src/test/financing.rs#L504) |
| 9 | NoRequest | An advance or revoke with no open request. | [`revoke_request_without_request`](contracts/lockbox/src/test/financing.rs#L222) |
| 10 | RequestMismatch | The advance's id, principal or fee differ from the request. | [`advance_request_mismatch`](contracts/lockbox/src/test/financing.rs#L350) |
| 11 | PastDue | The due date has passed, or is not in the future when creating. | [`request_advance_past_due_at_and_after_due`](contracts/lockbox/src/test/financing.rs#L153) |
| 12 | RequestPending | A withdrawal, second request, or cancellation of the requested invoice while a request is open. | [`request_advance_request_pending`](contracts/lockbox/src/test/financing.rs#L173) |
| 13 | InvalidFinancier | The named financier is the business or the lockbox itself. | [`request_advance_rejects_business_or_lockbox_as_financier`](contracts/lockbox/src/test/financing.rs#L203) |

Factory: **1** `AlreadyDeployed`, the business already has a lockbox ([test](contracts/factory/src/test.rs#L57));
**2** `InvalidMaxAdvance`, the cap is above 10,000 basis points ([test](contracts/factory/src/test.rs#L116)).

Calling as the wrong account is a host authorization error rather than a contract code. The interface disables those
actions and names the wallet that is needed.

### Events

`invoice_created`, `acknowledged`, `invoice_cancelled`, `advance_requested`, `request_revoked`, `advanced`,
`swept` (paid, repaid, owed), `repaid`, `settled`, `released` (repaid, unpaid) and `withdrawn` (to, amount).
Invoice events carry the invoice id as their second topic; `withdrawn` carries the recipient. Payments themselves are USDC transfer events from the token contract,
with the invoice id in the muxed destination.

## Deployments

Stellar testnet. Accounts, deploy transactions and the deploy ledger are in [DEPLOYMENTS.md](DEPLOYMENTS.md).

| Contract | ID |
|---|---|
| LockboxFactory | [`CCAIRW2AKSZ6SCCTTVLV6EXYQVSN4FQGOU2ZSHKCYVAI5JLVBMG77K6O`](https://stellar.expert/explorer/testnet/contract/CCAIRW2AKSZ6SCCTTVLV6EXYQVSN4FQGOU2ZSHKCYVAI5JLVBMG77K6O) |
| Lockbox (demo business) | [`CA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR3ORT`](https://stellar.expert/explorer/testnet/contract/CA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR3ORT) |
| USDC (Circle testnet, Stellar Asset Contract) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Lockbox wasm hash | `44824986e0d51ce2b9ba29ae50581665c077bc3d4c5ad4afed0aa0a589474698` |

**Hosted services** (Render, auto-deployed from `main`):

| Service | URL |
|---|---|
| Web app | https://lockbox-web.onrender.com |
| Indexer, keeper and API | https://lockbox-indexer.onrender.com/health |

Both run on the free plan: after about 15 idle minutes they sleep, and the first request takes about a minute while
they wake. The indexer has no persistent disk and rebuilds its history from the chain on each start. See
[D-027](DECISIONS.md).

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

| # | Step | Signed by | Transaction |
|---|---|---|---|
| 1 | `create_invoice(10 USDC)` → invoice 3 | business | [`8f5b3df6d1d5…`](https://stellar.expert/explorer/testnet/tx/8f5b3df6d1d5f155df26c6f7da28ecd1e8f432c930e470db70e83dc59a5e0b22) |
| | Payment address of invoice 3 | | `WA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR2AAAAAAAAAAAANPSU` |
| 2 | `acknowledge(3)` | client | [`636b2901ffa8…`](https://stellar.expert/explorer/testnet/tx/636b2901ffa878ceb9c11c1878f03b4dc8b0b6447347c83687c694163ed48195) |
| 3 | `request_advance(3, financier, 8, 0.2)` | business | [`018fd27339c9…`](https://stellar.expert/explorer/testnet/tx/018fd27339c9338385ab0d6c5094c2bd31824928145251fdb97d9409a9f5d6f6) |
| – | Withdrawal while the request is open | – | rejected: `RequestPending (12)` |
| – | Pre-advance checklist | financier | all six checks pass |
| 4 | `advance(3, 8, 0.2)`: 8 USDC to the business | financier | [`a91a5ce0fdbd…`](https://stellar.expert/explorer/testnet/tx/a91a5ce0fdbd35033a0c30eceb720d4c194702d4dd11e77854e0a1e970902df5) |
| 5 | USDC `transfer(client → W, 10)`, event carries `to_muxed_id = 3` | client | [`44375ab4972d…`](https://stellar.expert/explorer/testnet/tx/44375ab4972d4412d788ffb1ce313e2484acd12390fb5fdc0d0863be4cd1b370) |
| 6 | `sweep()`: 8.2 USDC to the financier | keeper | [`3a4990b47517…`](https://stellar.expert/explorer/testnet/tx/3a4990b4751774a180691e00b330e84c5e79b1f778c49febdfce04afb8576927) |
| 7 | `withdraw(1.8 USDC)` | business | [`02ce66f46b78…`](https://stellar.expert/explorer/testnet/tx/02ce66f46b78daad3d97b267d04c4baac0c3044c54b447023eb36b2a6dd4e9fe) |
| – | A second advance request on invoice 3 | – | rejected: `AlreadyFinanced (4)` |
| 8 | `create_invoice(5 USDC)` → invoice 4 | business | [`6f6dcb0e9ac8…`](https://stellar.expert/explorer/testnet/tx/6f6dcb0e9ac85e716c9326318767563fe05c5fa78ccd95d50ca3d01f34773763) |
| 9 | `acknowledge(4)` | client | [`0f554e4a2a50…`](https://stellar.expert/explorer/testnet/tx/0f554e4a2a505de6255df3e878030391a3a36062f089e261c74f5d205644b073) |
| 10 | `request_advance(4, financier, 4, 0.1)` | business | [`165d6cdcf7fd…`](https://stellar.expert/explorer/testnet/tx/165d6cdcf7fd04e7066c0a2cb4badc40e170c06cfc52b027805b47f8bfa4e74e) |
| 11 | `advance(4, 4, 0.1)` | financier | [`00322f3964f4…`](https://stellar.expert/explorer/testnet/tx/00322f3964f445f14a0e121578d986d2efb5358503261acf3b549712c54a6a76) |
| – | Withdrawal while invoice 4 is financed | – | rejected: `FinancingOpen (5)` |
| 12 | `repay(4.1)`: invoice 4 Settled | business | [`83347deadc9f…`](https://stellar.expert/explorer/testnet/tx/83347deadc9f4d5bbe223fa594dc18b97b0704a41b7b7850077d57a230ab07fd) |

### Through the web app (`pnpm test:web`)

| Step | Signed by | Transaction |
|---|---|---|
| Invoice 14 (6 USDC): the client acknowledges it and pays 2 | client | [`08c6e1db1ab7…`](https://stellar.expert/explorer/testnet/tx/08c6e1db1ab7e4bb67199d0f4ffb314237c70a71613a3a50fdd5af17dae80fde), [`3c20b24c2187…`](https://stellar.expert/explorer/testnet/tx/3c20b24c2187d2c344bfc5ea7eb5019481f8dc67b138dd29bc9ae033c8a658c0) |
| The business requests 4 + 0.2 on invoice 14 regardless | business | [`3c16580dd405…`](https://stellar.expert/explorer/testnet/tx/3c16580dd405ba7702371b27681fbf7cc1699cd1c48d8fd4d3a463c681ec6392) |
| The checklist finds the earlier payment; Advance stays disabled | – | refused before signing |
| The business revokes the request | business | [`9c07b13f9990…`](https://stellar.expert/explorer/testnet/tx/9c07b13f9990690af0d79a029a1ca03d7f5bf1d56af846ed2db9e22164118097) |
| Invoice 15: request, all six checks pass, `advance(15, 4, 0.2)` | business, financier | [`cb95d1568077…`](https://stellar.expert/explorer/testnet/tx/cb95d156807762610ce9803d9a20361e02b05d9feed067d00581675797ac4eac), [`c92d646ed519…`](https://stellar.expert/explorer/testnet/tx/c92d646ed519dad0665796c364db19fbfadc6bdb71426d903917b5d3ac21889b) |
| The client pays 6 USDC from the pay page | client | [`ca239d6499f3…`](https://stellar.expert/explorer/testnet/tx/ca239d6499f346d497e83d1efb8c06053e91c3ebd4033e259da78b20ac304a36) |
| The keeper sweeps 4.2 to the financier; invoice 15 Settled | keeper | [`c0987fdebe71…`](https://stellar.expert/explorer/testnet/tx/c0987fdebe713d5d2a3a939bb591c69ddc1ac6e39babfdb1d6602395de607238) |
| The business withdraws the remaining 1.8 | business | [`da56a59bfb8c…`](https://stellar.expert/explorer/testnet/tx/da56a59bfb8c877edf4ac0aa7a8dc3b875455bcf19e02b9d83bfee4d76366a46) |
| Invoice 16: advance 0.5, then the financier releases it with 0.55 unpaid | financier | [`7773ba3a6458…`](https://stellar.expert/explorer/testnet/tx/7773ba3a645803ef6c3635d786baaf9a55e9ae21cd79647bb84aef3f82710b98), [`d7638a356353…`](https://stellar.expert/explorer/testnet/tx/d7638a3563537731c31d536329f45b8ef1546db8b6e59a31167fb7da77ccf38d) |

## Security model

**Guaranteed by the contracts and covered by tests:**

- **No double financing.** An invoice carries an `ever_financed` flag and a lockbox has at most one open financing.
- **No change of terms.** `advance` must repeat the requested id, principal and fee exactly.
- **No draining mid-financing.** Withdrawal is locked while a request or financing is open; `sweep`, `repay` and
  `release` pay only the recorded financier.
- **No look-alike lockboxes.** The pay page, the financier desk and `/verify` check factory origin, the USDC
  contract and the factory's record for the business.
- **No overflow.** All arithmetic is checked i128, and the property test exercises it.
- **No silent expiry.** Storage TTLs are extended on every write.

**Residual risks:**

- **The client is told to pay elsewhere.** Acknowledgment ties the debtor to the invoice address on-chain, but
  enforcing payment to it is a legal matter.
- **Payments the checklist cannot link.** A payment before financing from an account other than the debtor's, or
  older than the indexer's history, would not be caught (D-021).
- **Limited event retention.** Stellar RPC keeps about seven days of events. The indexer keeps its own record from
  the deploy ledger; if it is down for longer than that window its history has a gap, which `/health` and `/status`
  report. Funds are unaffected.
- **A financier who cannot receive USDC.** If the financier's trustline is removed or frozen, outflows during the
  financing fail and withdrawals stay locked. Only the financier or the issuer can cause this (D-015).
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
| Hosting | Render (Docker) |

## License

[MIT](LICENSE)
