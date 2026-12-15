# Lockbox

**The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.**

Lockbox is programmable invoice collection on Stellar (testnet), built for Stellar Hacks: Full Orbit.

A business gets one Soroban contract, its **lockbox**. Each invoice has its own payment address: a muxed
contract address `W…` made from the lockbox address and the invoice id (CAP-67). Any wallet or exchange that sends
USDC on Stellar can pay it. The USDC lands in the lockbox, and the transfer event carries the invoice id.

When a financier advances money against an invoice, the lockbox changes who gets paid. Until the advance plus its
fee is repaid, every USDC that arrives is swept to the financier by anyone who calls `sweep()`, and the business
cannot withdraw. Once the financing is repaid, the business withdraws as normal.

```
client ──USDC transfer──▶ W(lockbox, invoice id) ──credits──▶ lockbox ──sweep()──▶ financier (until repaid)
                                                                 └──withdraw()──▶ business (when no financing is open)
```

## Contracts (Stellar testnet)

| What | ID |
|---|---|
| LockboxFactory | [`CCAIRW2AKSZ6SCCTTVLV6EXYQVSN4FQGOU2ZSHKCYVAI5JLVBMG77K6O`](https://stellar.expert/explorer/testnet/contract/CCAIRW2AKSZ6SCCTTVLV6EXYQVSN4FQGOU2ZSHKCYVAI5JLVBMG77K6O) |
| Lockbox of the demo business | [`CA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR3ORT`](https://stellar.expert/explorer/testnet/contract/CA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR3ORT) |
| USDC (Circle testnet, Stellar Asset Contract) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Lockbox wasm hash | `44824986e0d51ce2b9ba29ae50581665c077bc3d4c5ad4afed0aa0a589474698` |

Demo accounts, deploy transactions and the deploy ledger are in [DEPLOYMENTS.md](DEPLOYMENTS.md).

## Hash walkthrough

### `pnpm demo` (command line, every step on testnet)

From [docs/demo-walkthrough.md](docs/demo-walkthrough.md). Rejections fail in simulation, so they have the
contract's error code instead of a hash.

| # | Step | Signed by | Tx |
|---|---|---|---|
| 1 | `create_invoice(10 USDC)` → id 3 | business | [`8f5b3df6d1d5…`](https://stellar.expert/explorer/testnet/tx/8f5b3df6d1d5f155df26c6f7da28ecd1e8f432c930e470db70e83dc59a5e0b22) |
| | Invoice 3 payment address | | `WA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR2AAAAAAAAAAAANPSU` |
| 2 | `acknowledge(3)` | client | [`636b2901ffa8…`](https://stellar.expert/explorer/testnet/tx/636b2901ffa878ceb9c11c1878f03b4dc8b0b6447347c83687c694163ed48195) |
| 3 | `request_advance(3, financier, 8, 0.2)` | business | [`018fd27339c9…`](https://stellar.expert/explorer/testnet/tx/018fd27339c9338385ab0d6c5094c2bd31824928145251fdb97d9409a9f5d6f6) |
| – | Withdraw while the request is open | – | rejected: `Error(Contract, #12)` RequestPending (12) |
| – | Pre-advance checklist | financier | all green |
| 4 | `advance(3, 8, 0.2)`: 8 USDC financier → business | financier | [`a91a5ce0fdbd…`](https://stellar.expert/explorer/testnet/tx/a91a5ce0fdbd35033a0c30eceb720d4c194702d4dd11e77854e0a1e970902df5) |
| 5 | USDC `transfer(client → W, 10)`: event has `to_muxed_id = 3` | client | [`44375ab4972d…`](https://stellar.expert/explorer/testnet/tx/44375ab4972d4412d788ffb1ce313e2484acd12390fb5fdc0d0863be4cd1b370) |
| 6 | `sweep()` by the keeper: 8.2 USDC lockbox → financier | keeper | [`3a4990b47517…`](https://stellar.expert/explorer/testnet/tx/3a4990b4751774a180691e00b330e84c5e79b1f778c49febdfce04afb8576927) |
| 7 | `withdraw(1.8 USDC)` | business | [`02ce66f46b78…`](https://stellar.expert/explorer/testnet/tx/02ce66f46b78daad3d97b267d04c4baac0c3044c54b447023eb36b2a6dd4e9fe) |
| – | Request an advance on invoice 3 again | – | rejected: `Error(Contract, #4)` AlreadyFinanced (4) |
| 8 | `create_invoice(5 USDC)` → id 4 | business | [`6f6dcb0e9ac8…`](https://stellar.expert/explorer/testnet/tx/6f6dcb0e9ac85e716c9326318767563fe05c5fa78ccd95d50ca3d01f34773763) |
| 9 | `acknowledge(4)` | client | [`0f554e4a2a50…`](https://stellar.expert/explorer/testnet/tx/0f554e4a2a505de6255df3e878030391a3a36062f089e261c74f5d205644b073) |
| 10 | `request_advance(4, financier, 4, 0.1)` | business | [`165d6cdcf7fd…`](https://stellar.expert/explorer/testnet/tx/165d6cdcf7fd04e7066c0a2cb4badc40e170c06cfc52b027805b47f8bfa4e74e) |
| 11 | `advance(4, 4, 0.1)` | financier | [`00322f3964f4…`](https://stellar.expert/explorer/testnet/tx/00322f3964f445f14a0e121578d986d2efb5358503261acf3b549712c54a6a76) |
| – | Withdraw while invoice 4 is financed | – | rejected: `Error(Contract, #5)` FinancingOpen (5) |
| 12 | `repay(4.1)`: business → financier, invoice 4 Settled | business | [`83347deadc9f…`](https://stellar.expert/explorer/testnet/tx/83347deadc9f4d5bbe223fa594dc18b97b0704a41b7b7850077d57a230ab07fd) |

### `pnpm test:web` (the three screens in headless Chromium)

The same flow through the web app, signed in the browser. Note the first case: a financing the checklist refuses.

| Step | Signed by | Tx |
|---|---|---|
| Invoice 14 (6 USDC): client acknowledges and pays 2 of it | client | [`08c6e1db1ab7…`](https://stellar.expert/explorer/testnet/tx/08c6e1db1ab7e4bb67199d0f4ffb314237c70a71613a3a50fdd5af17dae80fde), [`3c20b24c2187…`](https://stellar.expert/explorer/testnet/tx/3c20b24c2187d2c344bfc5ea7eb5019481f8dc67b138dd29bc9ae033c8a658c0) |
| Business requests 4 + 0.2 on invoice 14 anyway | business | [`3c16580dd405…`](https://stellar.expert/explorer/testnet/tx/3c16580dd405ba7702371b27681fbf7cc1699cd1c48d8fd4d3a463c681ec6392) |
| Financier screen: RPC and indexer history checks fail (1 payment to this invoice); Advance stays disabled | – | no transaction (refused before signing) |
| Business revokes | business | [`9c07b13f9990…`](https://stellar.expert/explorer/testnet/tx/9c07b13f9990690af0d79a029a1ca03d7f5bf1d56af846ed2db9e22164118097) |
| Invoice 15 created, acknowledged | business, client | [`a7926dcdf77a…`](https://stellar.expert/explorer/testnet/tx/a7926dcdf77aad04ebd3b95d40a9e99196d29fd9e4e27f9b29fc85a1f52c353a), [`ea543b3a0629…`](https://stellar.expert/explorer/testnet/tx/ea543b3a06290c9fa35c9b35e4eff2c58c71763a2a9980ebdb55ee3fe27869e0) |
| `request_advance(15, financier, 4, 0.2)` | business | [`cb95d1568077…`](https://stellar.expert/explorer/testnet/tx/cb95d156807762610ce9803d9a20361e02b05d9feed067d00581675797ac4eac) |
| All six checks pass; `advance(15, 4, 0.2)` | financier | [`c92d646ed519…`](https://stellar.expert/explorer/testnet/tx/c92d646ed519dad0665796c364db19fbfadc6bdb71426d903917b5d3ac21889b) |
| Client pays 6 USDC to invoice 15's W address from the pay page | client | [`ca239d6499f3…`](https://stellar.expert/explorer/testnet/tx/ca239d6499f346d497e83d1efb8c06053e91c3ebd4033e259da78b20ac304a36) |
| Keeper `sweep()`: 4.2 to the financier, invoice 15 Settled | keeper | [`c0987fdebe71…`](https://stellar.expert/explorer/testnet/tx/c0987fdebe713d5d2a3a939bb591c69ddc1ac6e39babfdb1d6602395de607238) |
| Business withdraws the remaining 1.8 | business | [`da56a59bfb8c…`](https://stellar.expert/explorer/testnet/tx/da56a59bfb8c877edf4ac0aa7a8dc3b875455bcf19e02b9d83bfee4d76366a46) |
| Invoice 16: advance 0.5, then the financier releases it (0.55 unpaid) | financier | [`7773ba3a6458…`](https://stellar.expert/explorer/testnet/tx/7773ba3a645803ef6c3635d786baaf9a55e9ae21cd79647bb84aef3f82710b98), [`d7638a356353…`](https://stellar.expert/explorer/testnet/tx/d7638a3563537731c31d536329f45b8ef1546db8b6e59a31167fb7da77ccf38d) |

## Run it

Needs Rust (pinned in `rust-toolchain.toml`, with the `wasm32v1-none` target), Stellar CLI 30.0.1, Node ≥ 22.12 and
pnpm 10.

```sh
pnpm i && pnpm demo
```

On a fresh clone this deploys first: it creates and funds testnet accounts (keys stay in `.local/stellar`,
gitignored), buys testnet USDC on the testnet DEX, builds the contracts, deploys the factory and a lockbox, writes
`.env` and `DEPLOYMENTS.md`, then runs the demo with the indexer and keeper in the background. It prints every
transaction hash and writes `demo-out/walkthrough.md`. A fresh clone gets its own factory and lockbox, so it rewrites `DEPLOYMENTS.md`; the IDs
above are the reference deployment. If another indexer already holds port 8787, run with
`INDEXER_URL=http://localhost:8788 pnpm demo`.

### Hosted

The app runs on testnet at **https://lockbox-web.onrender.com** (indexer API: https://lockbox-indexer.onrender.com/health).
It is on a free plan: after a quiet spell the first load takes about a minute while the services wake. See
[D-027](DECISIONS.md).

### The web app

```sh
pnpm indexer            # payment status, the sweep keeper, JSON API on :8787 (keep it running)
pnpm web                # http://localhost:3000
```

- **`/`**: what Lockbox is, with a live panel reading this deployment's lockbox from the chain and its recent events from
  the indexer.
- **`/business`**: balance and withdraw, create invoices, each invoice's W address, QR code and pay link, request or
  revoke an advance, repay. Before a request it warns if the lockbox already holds USDC.
- **`/pay/<lockbox>/<id>`**: what the client opens. It checks that the lockbox came from the factory and uses the known
  USDC, then lets the client acknowledge the invoice and pay it with one ordinary USDC transfer.
- **`/financier`**: the open request with the pre-advance checklist, Advance, the open financing with its repayment
  trail, Release, the financeable invoices and the financing history.

The front page follows the motion and graphics system of Moto Finance, an Awwwards Site of the Day: smooth
scrolling, scroll-scrubbed three.js scenes and line-by-line text reveals, built with original assets only. Each scene
shows one Lockbox idea using live data: the mark's two halves closing around a coin on a plinth, a globe with the
lockbox's recent events, a tunnel of its real invoices around a metal invoice card, and the vault lit amber while a
financing is open. The logo is two L-shaped halves, business and financier, closing into a box around a coin. Type is
Geist, self-hosted. See [D-029](DECISIONS.md).

Connect Freighter, xBull or Albedo on **testnet**. To act as the demo accounts, import their keys into a test wallet:
`stellar --config-dir .local/stellar keys secret business` (or `financier`, `client`).

### Tests

```sh
pnpm test:contracts     # 82 Rust tests: 73 lockbox (unit + property), 7 factory, 2 spike
pnpm test:js            # event decoding, payment status, indexer store
pnpm typecheck          # every TypeScript package
pnpm test:web           # browser end-to-end on testnet; needs pnpm web and pnpm indexer running
```

The property test ([`fuzz.rs`](contracts/lockbox/src/test/fuzz.rs)) runs random sequences of inflows, sweeps,
repays, withdraw attempts and a release, and checks that the financier never gets more than principal + fee, gets
exactly `min(inflows + repays, principal + fee)` without a release, that the lockbox never pays out more than it
received, and that withdraw never succeeds while a financing or request is open.

## Error codes

Stable codes, shown by name in the UI and by `scripts/demo.sh`. Each links to a test that asserts it.

| Code | Name | Raised by | Test |
|---|---|---|---|
| 1 | NotFound | any call with an id never issued | [`request_advance_not_found`](contracts/lockbox/src/test/financing.rs#L121) |
| 2 | NotOpen | acknowledge, cancel, request, advance on an invoice that isn't Open | [`request_advance_not_open`](contracts/lockbox/src/test/financing.rs#L136) |
| 3 | NotAcknowledged | request_advance / advance before the debtor acknowledged | [`request_advance_not_acknowledged_beats_past_due`](contracts/lockbox/src/test/financing.rs#L144) |
| 4 | AlreadyFinanced | request / advance / cancel on an invoice that was ever financed | [`request_advance_already_financed_beats_not_open`](contracts/lockbox/src/test/financing.rs#L127) |
| 5 | FinancingOpen | request_advance or withdraw while a financing is open | [`request_advance_financing_open`](contracts/lockbox/src/test/financing.rs#L165) |
| 6 | AdvanceTooLarge | principal above amount × max_advance_bps (checked math) | [`request_advance_too_large`](contracts/lockbox/src/test/financing.rs#L193) |
| 7 | InvalidAmount | amount ≤ 0, fee < 0, principal + fee overflow, withdraw above balance | [`request_advance_invalid_amounts`](contracts/lockbox/src/test/financing.rs#L181) |
| 8 | NoActiveFinancing | repay / release with nothing open | [`repay_without_financing`](contracts/lockbox/src/test/financing.rs#L504) |
| 9 | NoRequest | advance / revoke_request with no open request | [`revoke_request_without_request`](contracts/lockbox/src/test/financing.rs#L222) |
| 10 | RequestMismatch | advance with an id, principal or fee different from the request | [`advance_request_mismatch`](contracts/lockbox/src/test/financing.rs#L350) |
| 11 | PastDue | create_invoice with due ≤ now; request / advance at or after due | [`request_advance_past_due_at_and_after_due`](contracts/lockbox/src/test/financing.rs#L153) |
| 12 | RequestPending | withdraw, a second request, or cancelling the requested invoice while a request is open | [`request_advance_request_pending`](contracts/lockbox/src/test/financing.rs#L173) |
| 13 | InvalidFinancier | request_advance naming the business or the lockbox itself as financier (added, D-013) | [`request_advance_rejects_business_or_lockbox_as_financier`](contracts/lockbox/src/test/financing.rs#L203) |

Factory errors: **1** `AlreadyDeployed`, this business already has a lockbox
([test](contracts/factory/src/test.rs#L57)); **2** `InvalidMaxAdvance`, max advance above 10,000 bps
([test](contracts/factory/src/test.rs#L116)).

Calling as the wrong account is a host auth error, not a contract code. The UI disables those buttons and says
whose wallet is needed.

## How a financing works

1. The business creates an invoice: amount, due date, debtor. The debtor **acknowledges** it on-chain from the pay
   page, which ties their account to that invoice's W address.
2. The business **requests an advance** naming the financier, the principal and the fee. From this moment
   withdrawals are locked.
3. The financier's screen runs the **pre-advance checklist**: the lockbox came from the factory, it uses the known
   USDC, the request matches the terms on screen, the invoice is acknowledged, open, never financed and not past due,
   and there is no earlier payment to this invoice or unexplained payment from the debtor, checked both against RPC
   and against the indexer. Advance stays disabled until all six pass.
4. **`advance`** repeats the invoice id, principal and fee. It fails with RequestMismatch unless they equal the
   request, then pays the principal from the financier to the business.
5. Every inflow is now swept to the financier (`sweep()` is permissionless; the keeper calls it). The business can
   also `repay` from its own wallet. When principal + fee is reached the financing is **Settled** and withdrawals
   reopen. The financier can **release** early (forgiveness or an off-chain settlement).

Every step is one transaction signed by one wallet, so no wallet ever signs another party's auth entry.

## Design choices

- **Unrelated payments during a financing go to the financier**, including anything already in the lockbox when the
  advance is taken. The business screen shows the balance and says "withdraw it first, or it goes to the financier"
  before a request.
- **Requesting an advance locks withdrawals** until the request is revoked or the financing closes. That's what makes
  the financier's checklist hold: a payment that arrives after the check is swept to the financier.
- **One financing and one request at a time per lockbox.** Other invoices can't be financed until the current
  financing closes. A later version could split balances per financier.
- **No liquidation.** Past the due date the lock stays, inflows keep repaying the financier, and the business can
  cure with `repay()`. Recourse beyond that is off-chain.
- **The fee is fixed at advance time.** No interest accrual, no oracle, no time math.
- **On-chain status tracks the financing; payment status comes from the indexer.** A paid invoice that was never
  financed stays `Open` on-chain. The screens label both.
- **Not upgradeable, no admin key over funds.** The factory only deploys, with the lockbox wasm and USDC fixed at
  construction, one lockbox per business, and the business's signature required.
- **`repay` and `release` sweep first**, so money already in the lockbox counts before anything else and the
  financier is never paid twice. More in [DECISIONS.md](DECISIONS.md) (D-014).

## Security: what is covered and what isn't

Covered and tested: double financing (`ever_financed` plus one active financing), terms changed between request and
advance (RequestMismatch), draining the lockbox mid-financing (withdraw locked; sweep, repay and release only pay the
financier), fake or squatted lockboxes (factory origin and USDC checks on the pay page and the financier screen),
overflow (checked i128 math, property-tested), storage expiry (TTL extended on every write). The indexer and keeper
have no power over funds: `sweep()` is balance-based and the keeper key holds only XLM for fees.

**Residual risks:**

- **The client is told to pay somewhere else.** Acknowledgment ties the debtor to the invoice's W address on-chain,
  but enforcing it beyond that is legal and off-chain.
- **An invoice paid before financing, from an account the checklist can't link to the debtor**, or longer ago than
  the indexer's history, would not be caught. The checklist only sees payments from the debtor's acknowledged
  account; a repeat customer's payments to other issued invoices don't block (D-021).
- **Event history is limited.** RPC keeps about 7 days of events (120,960 ledgers). The indexer reads from the deploy
  ledger and keeps its own record in SQLite; if it is down for longer than that window, its history has a gap
  (shown on `/health`). Funds are not affected.
- **A financier who can't receive USDC freezes the lockbox.** Every outflow during a financing is a transfer to the
  financier; if their trustline is removed or frozen, sweep, repay and release all fail and withdraw stays locked.
  Only the financier or the issuer can cause it (D-015).
- **The USDC issuer can freeze trustlines.** Testnet USDC has `auth_revocable` set (clawback is off). A freeze of the
  lockbox's or a party's balance is outside the contract's control.
- **Not audited.** Hackathon code on testnet.

## What's mocked

- **Testnet USDC.** Circle's testnet USDC is real on testnet but has no value. Scripts buy it on the testnet DEX with
  friendbot XLM, because the Circle faucet is a captcha form (D-003).
- **Demo amounts are small**: invoices of 10, 5 and 6 USDC with advances of 8, 4 and 4, not the $5,000 of the pitch.
  They are config (`DEMO_INVOICE`, `DEMO_PRINCIPAL`, `DEMO_FEE`).
- **Demo accounts.** Business, financier, client and keeper are throwaway testnet accounts created by
  `scripts/deploy.sh`, all with keys on one machine.
- **The fee is a fixed number** agreed in the request; no pricing model, credit scoring or KYC.
- **No legal assignment** of the receivable beyond the debtor's on-chain acknowledgment.
- **Browser tests use an injected keypair** instead of a wallet extension. Connecting a real Freighter, xBull or
  Albedo wallet was not tested here.

## Repository

```
contracts/lockbox/   the lockbox contract (one per business), unit + property tests
contracts/factory/   LockboxFactory: one lockbox per business, fixed wasm and USDC
contracts/spike/     spike contract (MuxedAddress argument); not part of the product
packages/core/       shared TypeScript: W addresses, event decoding, RPC calls, error names, the checklist
indexer/             getEvents -> SQLite -> payment status; keeper calls sweep(); JSON API on :8787
web/                 Next.js app: /business, /pay/<lockbox>/<id>, /financier
scripts/deploy.sh    accounts, trustlines, testnet USDC, factory + lockbox; writes DEPLOYMENTS.md and .env
scripts/demo.sh      the demo: indexer + keeper in the background, every tx hash, live rejections
scripts/web-e2e.sh   browser end-to-end check of the web app on testnet
scripts/tools/       small CLIs (W encoding, checklist, status, error names) and the browser test
scripts/spike.sh     the 7 day-one go/no-go checks against testnet
DECISIONS.md         every assumption and finding, D-001 onwards
AGENTS.md            how to build, test and run this repo
```

## Status

| Phase | What | State |
|---|---|---|
| 0 | Day-one spike: a USDC transfer to a W address on testnet | **GO**: all 7 checks pass (`pnpm spike`) |
| 1–2 | Lockbox contract: invoices, financing, every error code tested | done |
| 3 | Factory, property tests, testnet deploy | done |
| 4 | Indexer and sweep keeper, read-only JSON API | done, checked live on testnet |
| 5 | `pnpm demo` on testnet | done |
| 6 | Web app: business screen and pay page | done, browser-tested on testnet |
| 7 | Financier screen, docs, fresh-clone run | done |

Built with soroban-sdk 30.0.0, Stellar CLI 30.0.1, @stellar/stellar-sdk 17.4.0, Next.js 16.5, Stellar Wallets Kit 2.8.
