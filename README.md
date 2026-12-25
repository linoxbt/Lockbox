# Lockbox

**Get paid today for an invoice your client pays next month, with the lender repaid automatically from that payment.**

[Demo video (3 min)](https://youtu.be/DrtSaxAYw8E) · [Live app](https://lockbox-stellar.netlify.app) · [Proof](https://lockbox-stellar.netlify.app/proof)

## One person

Maya runs a small design studio. She has finished a job and sent the invoice, but her client won't pay for weeks and
her rent is due now. A lender would advance her most of the invoice, except that the client's money will land in
Maya's account, and the lender would have to trust her to pass the repayment on.

With Lockbox, Maya's invoice gets its own payment address, owned by a contract rather than by her. Her client pays
that address with an ordinary USDC transfer. Before lending, the lender checks on-chain that the invoice is real,
acknowledged by the client and not already paid or financed. Once the lender has advanced the money, the contract
sends the client's payment to the lender first, fee included, and only then lets Maya withdraw the rest. Nobody has to
trust Maya to pay anyone back, so a lender can say yes.

## Results

| What was checked | Result | Record |
|---|---|---|
| Contract tests | 118 pass | [tests/contracts.txt](evidence/tests/contracts.txt) |
| TypeScript tests | 115 pass | [tests/js.txt](evidence/tests/js.txt) |
| Browser test on live testnet | 38 steps pass; its 17 transactions all succeeded | [browser-e2e log](evidence/testnet/browser-e2e-2026-12-25.log) |
| The same test with the primary indexer down | 38 steps pass on the standby; its keeper took over in 52 s and made the sweep, then stood down when the primary returned | [failover record](evidence/testnet/failover-2026-12-25/README.md) |
| 600 lockboxes from one factory on testnet | The indexer follows 500 and queues 99; ready 19 s from a cold start; a pass over all 500 takes 1.4 s in 100 RPC calls; 12 of 12 new invoices served within 5.1 s | [fleet load record](evidence/testnet/fleet-load-2026-12-25/README.md) |
| Scripted demo on live testnet | 12 transactions succeeded; 8 wrong moves refused by the contract | [testnet demo](evidence/testnet/demo-2026-12-22.md) |
| Demo on mainnet with real USDC | 13 transactions succeeded; 8 wrong moves refused by the contract | [mainnet demo](evidence/mainnet/demo-2026-12-22.md) |
| Live mainnet runs in a real browser, signing in the Varial (Freighter) wallet extension | 4 runs pass (35 steps); 54 real-USDC transactions succeeded, 49 approved in the wallet's own prompt | [live runs](evidence/mainnet/browser-2026-12-24/README.md) |
| Every mainnet transaction, replayed | 166 transactions signed by Lockbox accounts since the deploy, all successful; the [proof page](https://lockbox-stellar.netlify.app/proof#replay) replays each one | [all-transactions.json](evidence/mainnet/all-transactions.json) |
| Cost of the whole mainnet deploy and demo | 30.78 XLM in network fees, over 28 transactions | [mainnet/fees.json](evidence/mainnet/fees.json) |
| Contract origin, both networks | The factory vouches for the lockbox and refuses another contract | [claims.json](evidence/claims.json) |
| Same code on both networks | Testnet and mainnet lockboxes run byte-identical wasm | [claims.json](evidence/claims.json) |

Check every row yourself. `pnpm verify` re-reads each one from the chain and the hosted backends: every recorded
transaction's success, ledger and fee on Horizon, and for each contract call the contract and function it invoked;
`pnpm verify --tests` also re-runs both test suites. See [evidence/](evidence/README.md).

## Try it in 4 clicks

No wallet needed; this is the live testnet app.

1. Open [invoice 7](https://lockbox-stellar.netlify.app/invoices/7?network=testnet&lockbox=CCRFPF4MEXKQRXNALMLNLJDSALYLZWTDIAE7Q76KIDXZIPP3ON67NG4R).
   Its timeline shows the lender's advance, the client's payment, and the payment going to the lender before anything
   else.
2. Click the transaction next to **Swept**. The explorer shows the lender's repayment moving out of the lockbox
   contract, sent by the contract itself.
3. Back on the invoice, click **Pay page**: what Maya's client sees. It checks that the lockbox really came from the
   Lockbox factory before it shows where to pay.
4. Open the [Proof page's demo lockbox](https://lockbox-stellar.netlify.app/proof?network=testnet#demo): every invoice
   and event of this lockbox, each linked to its transaction.

The same app also runs on mainnet with real USDC: use the **Testnet / Mainnet** switch in its header, or open https://lockbox-stellar.netlify.app/?network=mainnet.

## Architecture

| Component | Path | Responsibility |
|---|---|---|
| Lockbox contract | `contracts/lockbox` | Holds the USDC. Issues invoices, records acknowledgments, runs one financing at a time, routes every outflow. |
| Factory contract | `contracts/factory` | Deploys one lockbox per business with a fixed wasm hash and a fixed USDC contract. Lets anyone verify a lockbox's origin. |
| Core library | `packages/core` | Shared TypeScript: W address encoding, event decoding, RPC helpers, error names and the pre-advance checklist. |
| Indexer and keeper | `indexer` | Reads contract and USDC events through `getEvents` into SQLite, computes payment status, calls `sweep()` after each payment, serves a read-only JSON API. A standby copy in another region serves the same API; its keeper takes over only while the primary's is down (D-080). |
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
caller can only make the correct payment happen sooner. The keeper key holds XLM for fees and nothing else.

**Indexer API** (read-only, JSON, gzipped): `/health`, `/ready` (200 only when the history is complete and current),
`/invoices`, `/invoices/<id>` (with its events), `/events`, `/payments?from=<account>`, `/outflows`, `/flags`
(payments that could not be attributed, or that landed before their invoice existed) and `/keeper` (sweep runs).
The indexer follows every lockbox the factory deploys (D-074): `/lockboxes` lists them, the bare routes serve the demo
lockbox, and `/l/<lockbox>/…` serves any other with the same routes; a lockbox not followed yet answers 404 and is
picked up within a poll. `/book` lists acknowledged, never-financed, unpaid invoices in every lockbox with each
debtor's raw payment history (the lender book), and `/lender/<address>` returns the lockboxes where that address
requested or funded a financing, with their events (D-078).
Lists take `limit`, `offset` and `order=desc` and report the total in `X-Total-Count`. Each client address may make
300 requests a minute.

## The application

| Page | Path | For |
|---|---|---|
| Home | `/` | What Lockbox is, told through one real invoice from this network: an animated payment order of where its money went, then every transaction that moved it, with explorer links. |
| Overview | `/overview` | The connected business's lockbox: totals, charts of collections and financings, latest activity, current lock state, financing history. A wallet without a lockbox gets the start screen: Connect wallet, Create lockbox (one factory call), Issue invoice. |
| Business | `/business` | The connected business's lockbox: balance and withdrawal, issuing invoices, each invoice's address, QR code and pay link, requesting or revoking an advance, repaying. |
| Invoice | `/invoices/<id>` | One of the connected business's invoices, or any lockbox's with `?lockbox=<C…>`: its card, a timeline of every event and payment, how to pay it, its details and its financing. |
| Lender | `/financier` | Requests addressed to the connected wallet in every lockbox, with the pre-advance checklist, Advance, its open financings and their repayment trail, Release, USDC held for it, its history. |
| Activity | `/activity` | The connected business's full on-chain history, filterable by kind and searchable by invoice, address or transaction hash. |
| Verify | `/verify` | Paste a pay link, invoice address, lockbox or business account to check it is a genuine lockbox before paying or lending. |
| Protocol | `/protocol` | The rules both contracts enforce: lifecycle, roles, entry points, error codes, events, the checklist. |
| Proof | `/proof` | Every mainnet transaction replayed and re-checkable on Horizon, each README claim with its record, the live runs step by step, and the demo lockbox: every test and live-run invoice with its activity. |
| Status | `/status` | Live health of Stellar RPC, the indexer, the keeper and the contracts. |
| Pay page | `/pay/<lockbox>/<id>` | What the client opens: checks the lockbox's origin, then acknowledges and pays the invoice with one ordinary USDC transfer. A lockbox the factory did not create gets a "Don't pay this link" warning. |

Every page is listed in the app's sidebar; on phones the same list opens from the round menu button at the top right.

The interface follows the dark finance-dashboard language of the Swiper template on the Framer marketplace: a
near-black ground, panels lit by a hairline along their top edge, Inter at every size with IBM Plex Mono only for
addresses and hashes, and pill buttons. Two colours mean the same thing everywhere: blue for the lender's share and a
locked lockbox, green for the business's share and an unlocked one; amber marks mainnet. The motion is Swiper's
too, measured from the template: the front page opens on a live miniature of the app tilted back in perspective, which
springs up as the page loads and lies flat after the first 300 px of scroll, over a faint drifting star field; headings
rise into place as they are reached; the infrastructure row runs as a ticker; the four steps mark themselves done one
after another, a running timer and then a check, and start again; live dots breathe; and buttons light their ring on
hover. Cards and photographs rise into place row by row, and the proof figures count up. The three people (business,
lender, client) are shown as Swiper-style photo cards; the photographs are generated illustrations, not customers. The
payment order replays the newest repaid invoice from the chain. Screens say *client*
and *lender*; the contract's own names for them, `debtor` and `financier`, appear only where an entry point, event or
error is named. The logo is the Swiper template's own mark: two equal planes leaning right, white in front of grey, with
a dark seam between them, set beside the Lockbox wordmark in Inter. It carries no colour, so blue and green keep
meaning money and state. The mark's files and brand sheet are in [`brand/`](brand). With reduced motion on, nothing moves and everything is shown at once. See [D-067](DECISIONS.md),
[D-069](DECISIONS.md) and [D-070](DECISIONS.md).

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
| `claim(financier, to)` | That financier | Pays the USDC held for it to `to` (itself, or another account if its own can't receive USDC; never the lockbox). Pays at most what the lockbox holds, so a clawback leaves the rest held rather than failing. |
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
| 15 | TransferFailed | The USDC token refused a transfer the caller depends on (the business's repay or withdrawal, the financier's advance or claim), or the issuer froze the lockbox itself during a sweep or release. A payout refused only because of the financier's own account is held instead. | [`token_refusals_surface_as_transfer_failed`](contracts/lockbox/src/test/hardening.rs#L325), [`a_frozen_lockbox_records_no_repayment`](contracts/lockbox/src/test/issuer.rs#L54) |
| 16 | NothingHeld | `claim` by a financier with nothing held for it. | [`only_the_financier_can_claim_what_is_held_for_it`](contracts/lockbox/src/test/hardening.rs#L232) |
| 17 | DuplicateReference | Another live invoice already has this reference. Cancelling an invoice frees it. | [`a_reference_can_be_used_by_one_live_invoice_only`](contracts/lockbox/src/test/references.rs#L8) |
| 18 | ReferenceMismatch | The debtor's acknowledgment quotes a reference other than the invoice's. | [`acknowledge_must_name_the_invoice_s_reference`](contracts/lockbox/src/test/references.rs#L55) |
| 19 | InvalidRecipient | `claim` names the lockbox itself as the recipient, which would hand the financier's USDC to the business. | [`claim_refuses_the_lockbox_itself_as_recipient`](contracts/lockbox/src/test/hardening.rs#L257) |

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

### Testnet

Stellar testnet. Accounts, deploy transactions and the deploy ledger are in [DEPLOYMENTS.md](DEPLOYMENTS.md).

| Contract | ID |
|---|---|
| LockboxFactory | [`CDY26XWWGLHG4YVYI4TDTOZNVYXQCUUQJW4QI4APJYOBGXMVZDAE63IR`](https://stellar.expert/explorer/testnet/contract/CDY26XWWGLHG4YVYI4TDTOZNVYXQCUUQJW4QI4APJYOBGXMVZDAE63IR) |
| Lockbox (demo business) | [`CCRFPF4MEXKQRXNALMLNLJDSALYLZWTDIAE7Q76KIDXZIPP3ON67NG4R`](https://stellar.expert/explorer/testnet/contract/CCRFPF4MEXKQRXNALMLNLJDSALYLZWTDIAE7Q76KIDXZIPP3ON67NG4R) |
| USDC (Circle testnet, Stellar Asset Contract) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Lockbox wasm hash | `4b74ce3a6df3f4c597b281ecf5e64f5068c90c1c20348d89d1d5402e7bcadfc6` |

**Hosted services** (the backend on Railway, which redeploys on every push to `main`; the web app on Netlify, deployed by upload):

| Service | Host | URL |
|---|---|---|
| Web app | Netlify | https://lockbox-stellar.netlify.app |
| Indexer, keeper and API | Railway (US West) | https://lockbox-api-production.up.railway.app/health |
| Standby indexer | Railway (EU West) | https://lockbox-api-standby-production.up.railway.app/health |

Railway builds the backend from `deploy/indexer.Dockerfile`. The indexer keeps its SQLite history on a persistent
Railway volume mounted at `/data`, so a restart resumes where it left off instead of re-reading the chain. Each
network has a standby indexer in another region with its own history: the web app reads from it while the primary
doesn't answer, and its keeper takes over after the primary's has been unhealthy for three minutes (D-080). Netlify
builds the web app with its Next.js runtime from [`netlify.toml`](netlify.toml). If the indexer's history is ever incomplete, the checklist's indexer check fails
rather than passing ([D-034](DECISIONS.md)). See [D-042](DECISIONS.md) for the move from Render and
[D-045](DECISIONS.md) for the current deployment, which replaced the first one when invoices gained references.

### Mainnet

Lockbox also runs on **Stellar mainnet with Circle's real USDC**, next to the testnet deployment, from the same
contract code (identical wasm hashes). **The contracts have not had an outside security audit: use small amounts.**
Accounts, deploy transactions and costs are in [DEPLOYMENTS.mainnet.md](DEPLOYMENTS.mainnet.md); the reasoning and
safeguards are in [D-051](DECISIONS.md).

| Contract | ID |
|---|---|
| LockboxFactory | [`CCLY6WEIJJCNHO4GUGTGGEYW5EX4B2S3OKJ76PKY6VQHSC6AQR6UJ7MJ`](https://stellar.expert/explorer/public/contract/CCLY6WEIJJCNHO4GUGTGGEYW5EX4B2S3OKJ76PKY6VQHSC6AQR6UJ7MJ) |
| Lockbox | [`CCXDOPVKUOMAASLJY3GD4O3SBVHIDL6KNBVFRDCXBXXYTNFTR2HOIQ4V`](https://stellar.expert/explorer/public/contract/CCXDOPVKUOMAASLJY3GD4O3SBVHIDL6KNBVFRDCXBXXYTNFTR2HOIQ4V) |
| USDC (Circle, Stellar Asset Contract) | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` |

| Service | Host | URL |
|---|---|---|
| Web app (mainnet) | Netlify, the same app: switch to **Mainnet** in the header | https://lockbox-stellar.netlify.app/?network=mainnet |
| Indexer, keeper and API (mainnet) | Railway (US West) | https://lockbox-api-mainnet-production.up.railway.app/health |
| Standby indexer (mainnet) | Railway (EU West) | https://lockbox-api-mainnet-standby-production.up.railway.app/health |

Mainnet is opt-in everywhere: `LOCKBOX_NETWORK=mainnet` plus mainnet's passphrase, and `CONFIRM_MAINNET=yes` for the
scripts. A mismatched network, RPC or USDC contract is refused at start-up and at build time.

**Verified on mainnet** ([record](evidence/mainnet/demo-2026-12-22.md), Dec 22, 2026): a 0.50 USDC invoice advanced 0.40 USDC, paid by the client to its W address
and swept to the financier by the keeper, followed by a second 0.20 USDC invoice closed early with `repay`. Every
transaction succeeded and every expected refusal came back with its error code. Full log:
[DEPLOYMENTS.mainnet.md](DEPLOYMENTS.mainnet.md#demo-run).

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
| Contracts | `pnpm test:contracts` | The lockbox (unit and property tests), the factory and the spike. |
| TypeScript | `pnpm test:js` | `packages/core` (event decoding, invoice references, the checklist, RPC paging) and the indexer (store, payment status, gaps, keeper and its fee budget, storage upkeep, the fleet at scale, the standby's takeover, API, rate limiting, log redaction). |
| Types | `pnpm typecheck` | `tsc --noEmit` in every package. |
| Lint | `cargo clippy --workspace --all-targets -- -D warnings`, `cargo fmt --check` | Both must be clean. |
| Browser | `pnpm test:web` | Headless Chromium against testnet, with `pnpm web` (or a build made with `NEXT_PUBLIC_TEST_WALLET=1`) and `pnpm indexer` running. |
| Evidence | `pnpm verify` (`--tests` to re-run the suites) | Every number in the [results table](#results), against the chain, the hosted backends and the test suites. |

**Property tests.** [`fuzz.rs`](contracts/lockbox/src/test/fuzz.rs) runs random sequences of inflows, sweeps,
repayments, withdrawal attempts, releases, issuer freezes and claims. It checks that the financier never receives more
than principal plus fee, receives exactly `min(inflows + repayments, principal + fee)` when nothing is released, that
the lockbox never pays out more than it received, and that a withdrawal never succeeds while a request or financing
is open. A second test runs several financings in a row by two financiers while time passes and the issuer freezes
and unfreezes them, and checks that each is paid at most what it is owed and that every held balance is claimed
exactly once.

**Real accounts.** [`accounts.rs`](contracts/lockbox/src/test/accounts.rs) runs the money paths with Stellar
accounts (G addresses) holding USDC on trustlines, as on the network: a frozen trustline, a claim or withdrawal to
an account without a trustline, and an advance from a frozen financier.

**Browser test.** The end-to-end run signs real testnet transactions with injected keys. It confirms that an
acknowledgment quoting the wrong invoice number is refused, that the checklist refuses a partly paid invoice, that a clean advance is repaid by the client's payment through the keeper's
sweep and settles, that a release closes a financing with the unpaid amount, and that a lockbox the factory did not
create is flagged on the pay page.

## Verified on testnet and mainnet

The runs behind the [results table](#results), with every step, signer and transaction linked:

- [Scripted testnet demo](evidence/testnet/demo-2026-12-22.md) (`pnpm demo`). A call the contract refuses fails in
  simulation, so it shows the contract's error code instead of a transaction.
- [Browser test log](evidence/testnet/browser-e2e-2026-12-25.log) (`pnpm test:web`), signing with injected keys.
- [Failover drill](evidence/testnet/failover-2026-12-25/README.md): the same browser test with the primary indexer
  stopped, served by the standby, whose keeper made the sweep.
- [Fleet load test](evidence/testnet/fleet-load-2026-12-25/README.md) (`scripts/tools/fleet-load.ts`,
  `scripts/tools/fleet-measure.ts`): 600 lockboxes and 200 invoices under a separate testnet factory, then the
  indexer measured following them.
- [Mainnet demo](evidence/mainnet/demo-2026-12-22.md) with real USDC, and [every fee it paid](evidence/mainnet/fees.json).
- [Live mainnet runs in a real browser](evidence/mainnet/browser-2026-12-24/README.md) (`scripts/live-runs.sh`): one
  Chromium profile per wallet with the Varial (formerly Freighter) extension from the Chrome Web Store, real USDC,
  one receipt per transaction read back from the chain, and every wallet prompt and app screen captured. They found two app gaps, now fixed, and two things a real user meets:
  the wallet flags every Lockbox domain as malicious, and address-poisoning payments arrive within minutes.

`pnpm verify` checks each of these against the chain again.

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
  report. While a gap is recorded the indexer check fails for every invoice, since a payment in the gap may belong to
  any of them, even to an invoice's address before it existed, until an operator restores the range from a backup
  and runs `node indexer/src/main.ts --clear-gap` (D-061). Funds are unaffected.
- **Who the parties are.** The factory proves a lockbox runs Lockbox code with real USDC, not who deployed it, and an
  acknowledgment proves the debtor's account signed, not who owns it. Identities are checked off-chain; the pay
  page and `/verify` say so and show the accounts to check (D-040).
- **Requests don't expire.** A financier may accept an open request at any time before the invoice is due; the
  business revokes a request it no longer wants.
- **Issuer controls.** Testnet USDC is `auth_revocable`. If the issuer freezes the lockbox, sweeps fail and record
  nothing until it is unfrozen; if it claws USDC back, `shortfall` reports the gap and `claim` pays what is there
  (D-045). New inflows would refill that gap before a later financier is paid, so the checklist refuses to advance
  while `shortfall` is above zero (D-049). The contract cannot prevent either action.
- **Duplicate invoices across lockboxes.** A reference is unique within one lockbox. The same document financed
  twice, by hashing it differently or from a second business account's lockbox, is stopped only by the debtor
  having to acknowledge each one; the factory keeps no list of lockboxes to search (D-059).
- **Held funds after a clawback are first come, first served.** If the issuer claws USDC back while two financiers
  have money held, the first to `claim` can take more than its share of what remains (D-059).
- **A frozen lockbox can't be released.** `release` sweeps first, and a sweep fails while the issuer has frozen the
  lockbox, so the financier waits for the unfreeze (D-059).
- **Storage upkeep.** Soroban archives idle entries after about 120 days. The hosted keeper renews the lockbox's,
  its invoices' and the factory's entries before that, from a free TTL read every six hours; a held balance's entry
  has no renew call and is restored with `RestoreFootprint` if it was archived (D-059).
- **Other tokens are stuck.** The lockbox moves only its USDC. XLM or any other token sent to it by mistake can't
  be recovered, and the contract can't be upgraded (D-079).
- **The advance cap is the business's own.** `max_advance_bps` is chosen by the business at deploy and limits only
  what it can ask for. What protects the financier is the contract's rule that principal plus fee can't exceed the
  invoice, and the checklist (D-079).
- **Token errors read as one error.** Any failed USDC transfer inside a call, including a missing signature on it,
  surfaces as `TransferFailed` (15) (D-079).
- **One indexer answers at a time, not a cluster.** The standby has its own copy of the history and takes over the
  keeper only after the primary has failed its health check for three minutes; during that window payments still
  land in the lockbox but wait for a sweep. If the two can't reach each other while both are up, both keepers sweep:
  harmless (the second sweep simulates to nothing) but it can double the day's fee spend (D-080).
- **The fleet's limit.** One indexer follows at most `INDEXER_FLEET_MAX` lockboxes (500 by default; measured with
  600 on testnet). Past it, new lockboxes wait in a queue shown on `/health` until the limit is raised (D-078, D-080).
- **Not audited.** No outside security review yet: on mainnet, keep amounts small.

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

- **Money (testnet).** Circle's testnet USDC, which has no value. The [mainnet](#mainnet) deployment uses real USDC.
- **Parties.** On testnet the business, financier, client and keeper are throwaway accounts. On mainnet the business
  is the owner's wallet and the other three are small accounts it created for the demo.
- **Wallets in the testnet browser test.** `pnpm test:web` signs with injected keys; the mainnet live runs sign in
  the real Varial (Freighter) extension.
- **The invoice document.** The app hashes the invoice number; a real deployment would hash the document itself.

Everything else is real: the contracts run on testnet and mainnet, the indexer reads real events, and the keeper
signs real transactions.

### Limitations


- **Testnet USDC.** Circle's testnet USDC has no value. Scripts acquire it on the testnet DEX with Friendbot XLM
  because Circle's faucet requires a captcha (D-003).
- **Small demo amounts.** Invoices of a few USDC rather than the thousands of a real invoice; they are configuration
  (`DEMO_INVOICE`, `DEMO_PRINCIPAL`, `DEMO_FEE`).
- **Pricing is out of scope.** The fee is a number agreed in the request; there is no credit scoring or KYC.
- **No legal assignment** of the receivable beyond the debtor's on-chain acknowledgment.
- **Wallet extensions.** Varial (formerly Freighter) is exercised on mainnet by the live runs; xBull and Albedo are
  not. Varial shows "This site was flagged as malicious" on every Lockbox domain: its scanner, Blockaid, returns that
  verdict with no listed reason ([site-scan.json](evidence/mainnet/browser-2026-12-24/site-scan.json)).

## Repository layout

```
contracts/lockbox/    lockbox contract: entry points, types, storage, errors, events; unit and property tests
contracts/factory/    factory contract: one lockbox per business, fixed wasm and USDC
contracts/spike/      day-one spike contract (MuxedAddress argument); not part of the product
packages/core/        shared TypeScript: W addresses, event decoding, RPC helpers, error names, checklist
indexer/              getEvents to SQLite, payment status, sweep keeper, read-only JSON API
web/                  Next.js app: landing page, overview, business and lender desks, invoices,
                      activity, verify, protocol, status, pay page
deploy/               Dockerfiles, the indexer entrypoint and the hosting settings (deploy/README.md)
scripts/              deploy.sh, demo.sh, web-e2e.sh, live-runs.sh (mainnet, real wallet),
                      netlify-clean-clone.sh, spike.sh; TypeScript CLIs in scripts/tools (verify,
                      fleet-load and fleet-measure for the load test, proof data, the mainnet ledger)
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
| Web | Next.js 16.5, Stellar Wallets Kit 2.8, GSAP, Lenis, Inter, IBM Plex Mono |
| Hosting | Railway (Docker, persistent volume), Netlify (Next.js runtime) |

## License

[MIT](LICENSE)
