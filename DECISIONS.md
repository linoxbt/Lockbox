# Decisions

Assumptions and facts the build depends on, so nothing is decided silently.
The spec is *Lockbox MVP spec v2* (Dec 11, 2026). Entries are dated and
numbered; a later entry can supersede an earlier one but never edits it away.
Anything marked **[unverified]** has not been proven yet.

## D-001 Toolchain, pinned (Dec 14)

| Tool | Version | Where pinned |
|---|---|---|
| Rust | 1.97.0, target `wasm32v1-none` | `rust-toolchain.toml` |
| soroban-sdk | `=30.0.0` | `Cargo.toml` (workspace) |
| Stellar CLI | 30.0.1 (`f2a7b74`) | installed from the GitHub release tarball; no checksum file is published for it, so the sha256 we got is recorded: `48c70074020e09af0a3ebbd2bf62d53c9aec47935e49a112d3cd90fb4e37658f` |
| @stellar/stellar-sdk | 17.4.0 (needs Node ≥ 22.12) | `package.json` |
| @creit.tech/stellar-wallets-kit | 2.8.0 | `scripts/spike/package.json` |
| Node / pnpm | 22.23.5 / 10.28.0 | `engines`, `packageManager` |
| TypeScript / esbuild | 5.9.3 / 0.28.2 | dev dependencies |

Node runs `.ts` files directly (type stripping), so TypeScript sources use
erasable syntax only (`erasableSyntaxOnly`): no enums, no parameter properties.

## D-002 W address helpers (Dec 14, spike check 2)

- **JS:** `encodeMuxedContractAddress(contractId, id)` (top-level export of
  `@stellar/stellar-sdk` 17.4.0) encodes `W(C, id)`. Decoding uses
  `StrKey.decodeMuxedContract(w)`, which returns 40 bytes: the 32-byte contract
  id, then the id as 8 bytes big-endian. `@lockbox/core` wraps both as
  `toW()` / `fromW()`.
- **Rust:** a contract function takes a W address only if the argument is
  declared `MuxedAddress`; `.address()` and `.id()` read its parts. In tests,
  `testutils::MuxedAddress::new(contract_address, id)` builds one.
- The JS and Rust encodings agree: the spike deploys a contract and its
  `muxed_id(W)` returns the id the JS side encoded.

## D-003 Testnet USDC and how scripts get it (Dec 14, spike check 1)

- Asset `USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`,
  SAC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.
- Issuer flags: `auth_required: false`, **`auth_revocable: true`** (the issuer
  can freeze a trustline), `auth_clawback_enabled: false`. The README must
  disclose the freeze power (spec v2 section 4).
- **Circle's faucet is a captcha web form**, so scripts cannot use it. Instead
  they buy testnet USDC on the **testnet DEX** with a path payment from XLM
  (friendbot gives 10,000 XLM). At spike time the rate was about 2.4 USDC per
  XLM, and 6,000 USDC cost about 2,528 XLM.
- Consequence: the faucet limit behind spec v2 gap 3 does not bind. Demo
  amounts stay configurable; whether to go back to the $5,000 story is decided
  in Phase 5. Testnet DEX prices and depth can change, so funding scripts check
  balances and fail loudly instead of assuming. The self-issued-asset fallback
  is not needed.

## D-004 SAC transfer event shape (Dec 14, spike check 4)

Confirmed on testnet for a transfer to `W(C, 7)`:

- topics: `[Symbol "transfer", Address from, Address C, String "USDC:GBBD…"]`.
  The `to` topic is the **base** C address.
- data: `Map { amount: i128, to_muxed_id: u64 }`. A plain transfer has a bare
  `i128` as data.
- `decodeSacTransfer()` in `@lockbox/core` handles both. A non-u64
  `to_muxed_id` (a classic text or hash memo) is kept as `memo` and is never
  treated as an invoice id.

## D-005 RPC event retention (Dec 14, spike check 4)

`getHealth().ledgerRetentionWindow` = **120,960 ledgers**, about 7 days at
~5 s per ledger. The indexer must persist events and its cursor in SQLite and
run continuously. History older than the window cannot be backfilled from RPC.

## D-006 Browser signing check (Dec 14, spike check 6)

- A headless browser has no wallet extension. So the automated check registers
  a small **testnet-only keypair module** with Stellar Wallets Kit, alongside
  the Freighter, xBull and Albedo modules. Everything else is the real browser
  path: the page builds `transfer(from, W, amount)` itself, the kit's
  `signTransaction` signs it, and the transaction is submitted and confirmed.
  The event carries `to_muxed_id` like the CLI transfer.
- Wallets Kit 2.8 API notes for the web app:
  - `authModal()` connects a wallet and returns `{ address }`.
  - Choosing a module in code (`setWallet(id)`) needs `fetchAddress()` before
    `getAddress()` works.
  - The kit rejects with plain `{ code, message }` objects, not `Error`s.
- **[unverified]** Signing with a real Freighter extension. This happens by
  hand in Phase 6 with the real pay page.

## D-007 SDK 17 XDR API (Dec 14)

`@stellar/stellar-sdk` 17 ships a new XDR layer. `xdr.ScVal` is a union
discriminated by `.type` (`"scvU64"`, `"scvMap"`, …), and variants expose
properties (`.u64`, `.map`, `.value`), not the older `.switch()` and accessor
methods. Older code samples need porting.

## D-008 CLI identities live in `.local/stellar/` (Dec 14)

Stellar CLI 30 warns that a project-local `.stellar/` folder is deprecated.
Scripts therefore pass `--config-dir .local/stellar`, which is gitignored.
Generated secret keys never leave that folder or a gitignored `.env`.

## D-009 The spike contract stays in the workspace (Dec 14)

`contracts/spike` is not part of the product. It is kept, with
`scripts/spike.sh`, so the go/no-go checks can be re-run from a fresh clone.

## D-010 Invoice ids start at 1 (Dec 14, Phase 1)

The spec only says ids are never reused. Starting at 1 means `W(lockbox, 0)`
is never a valid invoice address, so a payment with `to_muxed_id = 0` is
always flagged as an unknown id. `next_id()` is an extra view, not in the
spec's list: ids in `1..next_id()` are issued, and the indexer uses it to tell
"unknown id" from "not yet indexed".

## D-011 Storage TTL: extend to 120 days below a 30-day threshold (Dec 14, Phase 1)

Every write extends the touched entries (the instance, and the invoice
entry) to 2,073,600 ledgers (~120 days) once they fall under ~30 days.
Testnet's `max_entry_ttl` is **3,110,400** ledgers (~180 days;
`stellar network settings`), so the extension is always valid.
`min_persistent_ttl` is 120,960 ledgers. Entries that are archived anyway are
restored automatically when a transaction touches them (Protocol 23), so a
long-dormant invoice costs a restore fee but is never lost.

## D-012 Event names (Dec 14, Phase 1)

Lockbox events use `#[contractevent]`: the first topic is the struct name in
snake_case (`invoice_created`, `acknowledged`, `invoice_cancelled`,
`advance_requested`, `request_revoked`, `advanced`, `swept`, `repaid`,
`settled`, `released`, `withdrawn`). The invoice id is the second topic.
`withdrawn` has the recipient as its topic. The other fields are the data
map. `acknowledged` also carries the debtor, so the event shows who
acknowledged without a second lookup.

## D-013 New error 13 `InvalidFinancier` (Dec 14, Phase 2)

The spec's error table stops at 12. `request_advance` now rejects a financier
that is the business itself or the lockbox contract. Either one would make
`sweep()` pay lockbox money back to the business (or to the lockbox), which
gets around the withdraw lock that protects real financiers. Codes 1–12 keep
their spec meaning; 13 is added at the end so nothing is renumbered.

## D-014 Financing semantics the spec left open (Dec 14, Phase 2)

- **Check order in `request_advance`:** 1 NotFound → 4 AlreadyFinanced →
  2 NotOpen → 3 NotAcknowledged → 11 PastDue → 5 FinancingOpen →
  12 RequestPending → 7 InvalidAmount → 6 AdvanceTooLarge → 13 InvalidFinancier.
  Invoice state first, then lockbox state, then the terms. Tests pin the
  order where two checks can both apply.
- **`advance` re-checks the invoice** (4, 2, 3, 11), because time passes
  between request and advance. If the due date passes first, `advance` fails
  with 11 and the business revokes the stale request.
- **Overflow never wraps.** `principal + fee` overflowing is InvalidAmount;
  `principal × 10,000` overflowing is AdvanceTooLarge.
- **`repay` and `release` sweep first**, so money already in the lockbox is
  counted before anything else happens and the financier is never paid twice.
  `repay(amount)` then pulls `min(amount, owed)` from the business and returns
  what it pulled (0 if the sweep already settled the financing).
- **`release` outcome:** `Released` when something is still unpaid, `Settled`
  when the sweep inside it covered everything. The `released` event carries
  `repaid` and `unpaid`.
- **Event order:** `settled` is emitted after the `swept` or `repaid` event
  that closed the financing.
- **`sweep()` with nothing to do returns 0 and emits nothing.** It needs no
  auth: the payee comes from contract state.
- **`withdraw` checks** 5 FinancingOpen, then 12 RequestPending, then
  7 InvalidAmount (≤ 0 or more than the balance).

## D-015 Residual risk: a financier who can't receive USDC freezes the lockbox (Dec 14, Phase 2)

Every outflow while a financing is open goes through a transfer to the
financier (`sweep`, and the sweep inside `repay` and `release`). If that
transfer fails, all of them fail and `withdraw` stays locked. This happens if
the financier's USDC trustline is removed or deauthorized (testnet USDC has
`auth_revocable` set). Only the financier or the issuer can cause it, and a
financier who does it also stops being repaid. The MVP accepts this and lists
it under residual risks in the README. A fix for later is a `redirect(to)`
call by the financier, or crediting a claimable balance instead of a direct
transfer.

## D-016 Repo hygiene: rustfmt width and test snapshots (Dec 14, Phase 2)

`rustfmt.toml` sets `max_width = 120`. Soroban writes a JSON snapshot per test
under `test_snapshots/` (1.5 MB and changing on every run); these are
gitignored, not committed.

## D-017 Factory details (Dec 14, Phase 3)

- **Salt** = `sha256(business address XDR)`. The lockbox address is
  deterministic; `address_for(business)` returns it before or after deploy.
- **New factory error 2 `InvalidMaxAdvance`** for `max_advance_bps` > 10,000.
  The lockbox constructor already rejects it, but a panic inside a deploy
  reaches the caller as an unnamed `Error(Context, InvalidAction)`; checked
  first in the factory, it has a name. Factory error 1 is unchanged.
- **`lockbox_deployed(business; lockbox, max_advance_bps)` event**, so an
  indexer can find every lockbox without a list in storage.
- `is_lockbox` is a stored flag per deployed address. A lockbox registered
  outside the factory, even with identical code, reads `false`.
- Factory tests import the real lockbox wasm (`contractimport!`), so
  `pnpm test:contracts` builds it before `cargo test`.

## D-018 The Stellar CLI signs auth for any local identity (Dec 14, Phase 3)

Found while checking the squat protection on testnet: with `--source
financier`, `factory.deploy(business = client)` **succeeded**, because the
CLI found the client's key in `.local/stellar` and signed the client's auth
entry by itself. With an address whose key isn't stored, the same call fails
("Missing signing key"), and the unit tests show `deploy` requires the
business's auth. So the contract is right. The consequence is for scripts:
a demo step that is meant to be rejected for lack of auth can't be shown
with the CLI while all identities live in one config dir. `demo.sh` shows its
rejections with contract errors instead (e.g. 5 FinancingOpen). That test
left one extra lockbox on testnet for the client account; it is unused.

## D-019 deploy.sh behaviour (Dec 14, Phase 3)

- Idempotent: without `--fresh` it keeps the deployment in `.env` if the
  factory still maps the business to that lockbox, and warns when the local
  wasm differs from what is deployed. `--fresh` deploys a new factory and
  lockbox (needed after any contract change: lockboxes are not upgradeable).
- Funding: financier and client are topped up to 50 USDC, business to 10
  (for `repay`), bought with friendbot XLM on the testnet DEX (D-003). The
  keeper holds XLM only.
- `DEPLOY_LEDGER` is read just before the deploy transactions; the indexer
  starts there.
- `.env` (mode 600, gitignored) holds public IDs plus `KEEPER_SECRET`, the
  only secret the indexer needs. Business, financier and client keys stay in
  `.local/stellar`. `DEPLOYMENTS.md` holds public values only.

## D-020 Indexer design and live check (Dec 14, Phase 4)

- **SQLite is Node's built-in `node:sqlite`** (Node ≥ 22.13), not a native
  npm module, so `pnpm i` compiles nothing. It prints an ExperimentalWarning,
  silenced with `--disable-warning=ExperimentalWarning`.
- **One lockbox per indexer instance** (`LOCKBOX_ID` from `.env`); tables
  carry a `lockbox` column so more can be added later. The DB refuses to run
  against a different lockbox than the one it started with.
- **Three getEvents filters:** USDC `transfer` with the lockbox as `to`
  (inflows), with the lockbox as `from` (outflows: sweeps and withdrawals),
  and all lockbox contract events. A page of events and the RPC cursor are
  committed in one SQLite transaction; inserts are idempotent by event id.
- **History gaps are recorded, not hidden.** If `DEPLOY_LEDGER` is older than
  RPC retention, or a stored cursor has expired, the indexer starts at the
  oldest available ledger and writes the gap to `meta.history_gap` (shown by
  `/health`). A payment to an id whose `invoice_created` event is missing is
  checked against `get_invoice` before being called "unknown id".
- **Keeper:** simulates `sweep()` every poll (5 s) and submits only if the
  payout is > 0. It passes no arguments, so it can't choose a recipient or
  amount. Sequential loop, so no concurrent submissions.
- **API is GET-only** with open CORS for the local web app.

Live check on testnet (lockbox `CAOWBIPI…FIR6Z`): invoice 1 for 3 USDC,
acknowledged; 1 USDC to `W(lockbox, 1)` (`e9914b86…a1e6`), 0.2 USDC plain to
C (`58971e9f…8bd5`), 0.3 USDC to `W(lockbox, 99)` (`bcb53e2c…8f1a`). The
indexer reported #1 Partial 1/3, unknown id #99, unattributed 0.2. Withdraw
during the request failed with 12. After `advance`, the keeper swept 1.5 USDC
(all three inflows; `568152ba…3e76`). The client paid 2 USDC more; the keeper
swept the last 1 USDC (`16ca65a6…96d5`); #1 became Settled / Paid; the
business withdrew the remaining 1 USDC (`8fda80ec…c546`).

## D-021 Pre-advance check: which debtor payments block an advance (Dec 14, Phase 5)

The spec says "no inflow from this debtor". Taken literally, that blocks
every repeat customer: the demo's second run failed because the client had
paid invoice 1 earlier. The risk the check exists for is debtor money that
could be **for this invoice**. So a debtor payment blocks Advance when it
went to this invoice's id, had no muxed id, went to an id that was never
issued, or (indexer side) overpaid another invoice. Payments to other issued
invoices within their amount are shown ("N debtor payment(s) to other
invoices") but don't block. Any payment to this invoice's id, from anyone,
still blocks. Implemented once in `@lockbox/core` (`suspiciousFromDebtor`),
used by the demo and the financier screen.

## D-022 RPC getEvents limits (Dec 14, Phase 5)

Two findings from live runs:
- **A short page is not the end.** RPC scans a bounded ledger range per
  `getEvents` call, so a page with fewer events than `limit` can be followed
  by more. Both the checklist and the indexer now page until the cursor's
  ledger (`toid >> 32`) reaches `latestLedger`. The first demo run caught
  this: the RPC check saw none of the debtor's payments while the indexer saw
  four, so the checklist failed closed.
- **Filtering all USDC transfers over 7 days exceeds RPC's processing limit**
  (`-32001 request exceeded processing limit threshold`). The RPC check now
  starts at the lockbox's deploy ledger (nothing earlier can be a payment it
  depends on), and both callers retry with a smaller page on -32001.

## D-023 demo.sh design (Dec 14, Phase 5)

- The sweep is done by the **real keeper**: the script starts the indexer
  (API + keeper) in the background, or reuses one already serving the same
  lockbox, and waits for the keeper's sweep. Nothing in the script calls
  `sweep()` itself.
- **Re-runnable on the same lockbox.** A preflight revokes a leftover request,
  closes a leftover financing with `repay`, and withdraws any balance before
  the first request ("withdraw this first or it goes to the financier").
- **Ends with `repay`** on the second financing (business closes early from
  its own wallet), so the lockbox is clean for the next run and the repay path
  appears in the walkthrough. `--keep-open` skips it.
- Rejections come from simulation with the contract's error code and name;
  there is no ledger hash for them (spec section 6). The CLI's auto-signing
  (D-018) is why none of them is an auth rejection.
- Each lockbox gets its own indexer DB (`.local/indexer-<LOCKBOX_ID>.sqlite`).
- The demo lockbox was redeployed (`--fresh`) because the Phase 4 live check
  had deliberately left an unattributed and an unknown-id payment from the
  client in the old one. The checklist correctly refused to finance against
  it (2 suspicious debtor payments).
- Latest run: 12 transactions plus 3 rejections in about 75 s;
  `docs/demo-walkthrough.md`.

## D-024 Web app, part 1: business screen and pay page (Dec 14, Phase 6)

- **Next.js 16.5.1 (App Router, Turbopack), React 19.3.1, Stellar Wallets Kit
  2.8.0.** Every page is a client component that reads the chain directly
  through Soroban RPC simulation (`packages/core` `view`), so the app has no
  backend of its own. Payment status comes from the indexer API (:8787), and
  the UI labels it as such: a paid invoice that was never financed stays
  `Open` on-chain (spec gap 6).
- **One signer per transaction, always `signTransaction`.** The page builds
  and simulates the call (`prepareCall`), the wallet signs the envelope, the
  page submits (`submitXdr`). No wallet ever has to sign another party's auth
  entry, which avoids the `signAuthEntry` support gap noted in the spec review.
  The pay page builds the USDC `transfer` to the W address itself, so the
  wallet doesn't need to understand muxed contract addresses.
- **Configuration** comes from the root `.env` written by `deploy.sh`.
  `web/next.config.ts` maps an explicit list of public values (contract IDs,
  public demo addresses, RPC URL) to `NEXT_PUBLIC_*`. `KEEPER_SECRET` is never
  read.
- **Pay-page safety check:** before enabling Pay, the page checks
  `factory.is_lockbox(lockbox)` and that the lockbox's `usdc()` is the known
  USDC SAC; otherwise it shows "Don't pay this link". The address in a pay
  link is attacker-controlled, so this is the client's only protection
  against a look-alike contract.
- **Every button explains itself.** `TxButton` takes a `disabledReason` that
  mirrors the contract's checks and names the error it would hit (e.g.
  "Above the 80% cap of 4.80 USDC (AdvanceTooLarge)"). The contract remains
  the authority; the UI only avoids sending a transaction that would fail.
- **Session activity log.** The first browser run found that cards which
  disappear on success (acknowledge, revoke, repay) took the tx hash with
  them. Every successful transaction is now also listed under "Your
  transactions this session".
- **Balance warning before a request:** if the lockbox holds USDC when the
  business opens the request form, the page says it will go to the financier
  and suggests withdrawing first (spec gap 8).
- **Browser test wallet.** A headless browser has no wallet extension. If
  `window.__lockboxTestSecret` is set before the page loads, `lib/wallet.tsx`
  adds a local keypair module to Wallets Kit and connects with it. Nothing in
  the app sets that value; only `scripts/tools/web-e2e.ts` injects it, with
  secrets read from the local Stellar CLI config by `scripts/web-e2e.sh`.
- **`pnpm test:web`** (headless Chromium, testnet, about 40 s): withdraw,
  create invoice, the NotAcknowledged reason, client acknowledge, partial
  payment shown as Partial on both screens, balance warning, the over-cap
  reason, request advance, the RequestPending withdraw lock, revoke, and the
  "don't pay" banner for a lockbox from an older factory. Passed on testnet
  (invoices 7 and 8). Playwright is pinned to 1.63.0 as a dev dependency of
  `scripts/tools`; on a fresh machine run
  `pnpm --filter @lockbox/tools exec playwright install chromium` once.
- **[unverified]** Connecting with a real Freighter, xBull or Albedo wallet.
  Only the injected keypair module was exercised; the kit modules are
  configured as documented for 2.8.0.

## D-025 Financier screen and delivery (Dec 14, Phase 7)

- **The checklist runs in the browser**, from the same `preAdvanceChecklist`
  the demo uses (`packages/core`), against RPC directly and the indexer API.
  It re-runs whenever the request or the connected wallet changes, and on
  demand. Advance is enabled only when all six checks pass, the request names
  the connected wallet, and that wallet holds the principal.
- **The financier screen lists "financeable" invoices** (acknowledged, Open,
  never financed) with the debtor's record and payment status. Invoices that
  already received a payment are shown with "the checklist will refuse it"
  rather than hidden, so the financier sees why.
- **Release** is offered only to the financier of the open financing, with the
  amount they give up if nothing else arrives.
- **Browser findings fixed in this phase:** an invoice's detail opened before
  the chain snapshot contained it, so the advance form started at 0.00; the
  pay page showed a just-created, not-yet-indexed invoice as an error.
- **demo.sh** now refuses to run when `INDEXER_URL` answers for a different
  lockbox (it used to talk to the wrong indexer). Use another port, e.g.
  `INDEXER_URL=http://localhost:8788 pnpm demo`.
- **Fresh-clone check (passed):** cloned the pushed branch into an empty
  folder and ran `pnpm i && pnpm demo` with nothing else set up but the
  toolchain. It created and funded four new accounts, bought testnet USDC,
  built both contracts, deployed a new factory and lockbox, and ran the demo:
  12 transactions, 3 live rejections, exit 0, 2 min 53 s. The only change to
  tracked files was `DEPLOYMENTS.md`, rewritten with the new IDs, as designed.
- **Install scripts:** pnpm 10 skips dependency build scripts unless approved.
  `@reown/appkit` (telemetry), `bufferutil`, `utf-8-validate`, `secp256k1`
  (optional native speedups) and `esbuild` (its binary comes as an optional
  dependency) are listed under `ignoredBuiltDependencies`: everything above ran
  without them, and the install no longer prints a warning.
- **No `docker compose up`.** The spec lists it as an alternative to
  `pnpm i && pnpm demo`; the toolchain (Rust, the wasm target, Stellar CLI) is
  pinned and documented instead.
- **The demo lockbox keeps its history.** Test runs left invoices 5–16 on it.
  They are evidence for the walkthroughs, so it was not redeployed for the
  README.

## D-026 UI redesign: design language from Tessel Finance (Dec 14, superseded by D-028)

- **Asked for:** rebuild the web UI after a Framer marketplace template that
  fits what the app is about.
- **Pick: Tessel Finance** (Framer, Fintech category). It is a light B2B
  finance product whose whole pitch is money that is *approved before it is
  spent*, which mirrors Lockbox's *repaid before the business can touch it*.
  Its pieces map onto ours: approval cards → advance requests with the
  pre-advance checklist; spend controls → the withdraw lock; activity tables
  with status pills → invoice ledger and financing history; a "synced" chip →
  the indexer's last poll. Runner-up: Fluxo (dark "control room"), rejected
  because a client's pay page should feel like a calm invoice, not a terminal.
- **Inspiration only.** Tessel is a paid template. Nothing was copied: no
  code, copy, images, logo or name. Only the design language was measured from
  its public preview (palette, type scale, radii, layout patterns) and rebuilt
  by hand in `web/app/globals.css`. The Framer project was not opened or
  exported.
- **Tokens:** paper `#f6f4ee`, ink `#14130f`, brand green `#0d6b47`, deep
  green `#0b2a1e` (the dark stat card), mint, a lime highlighter `#c9f27a`,
  amber for "waiting" and testnet. Inter for text, IBM Plex Mono for labels,
  addresses and ledger numbers; every amount uses tabular figures.
- **Fonts are self-hosted** through `@fontsource-variable/inter` and
  `@fontsource/ibm-plex-mono` (pinned): no request to Google Fonts.
- **Three frames** (`web/components/shell.tsx`): the front page draws its
  own; `/business` and `/financier` share an app frame (sidebar with the
  lockbox as the workspace, invoice count, a badge when a request waits, a
  mono breadcrumb and the sync chip); `/pay/...` gets a checkout frame, so a
  client never sees the business's back office.
- **The front page's preview panel is live**, not a mock: it reads the
  deployment's lockbox balance, invoice count and financing state from the
  chain and the last six events from the indexer.
- **Behaviour unchanged.** Every `data-testid` and every reason text the
  browser test relies on was kept. `pnpm test:web` passed all 35 steps on
  testnet against the new UI (invoices 19–21).
- **Testnet top-up:** the first run stopped at step 23 because the demo client
  had spent its testnet USDC. `pnpm deploy:testnet` (no `--fresh`) bought it
  back to 50 USDC on the testnet DEX and kept the deployment; the financing it
  left open (invoice 18) was settled by paying the invoice address from the
  CLI and letting the keeper sweep it.

## D-027 Hosted deployment on Render (Dec 14)

- **Asked for:** run the servers, or deploy them on Railway. The connected
  Railway account's trial had expired (`create-project` refused), so with the
  user's choice the two services run on **Render** instead, free plan,
  Frankfurt, auto-deploying from `main`:
  - `lockbox-indexer` → https://lockbox-indexer.onrender.com
    (`deploy/indexer.Dockerfile`: indexer, keeper and read-only API)
  - `lockbox-web` → https://lockbox-web.onrender.com
    (`deploy/web.Dockerfile`: Next.js; the public IDs are build arguments)
- **A separate keeper account** (`keeper-hosted`, testnet XLM only, key in
  `.local/stellar`, secret only in the Render service's environment). `sweep()`
  is permissionless, so any funded account can call it; a second account keeps
  the hosted keeper from colliding with a local `pnpm indexer` on sequence
  numbers. Two keepers running at once is harmless: the second sweep finds
  nothing to pay.
- **Free-plan limits (accepted for the demo):** a service sleeps after about
  15 minutes without requests and takes roughly a minute to wake. The web app
  polls the indexer, so the indexer wakes whenever someone has the app open,
  and the keeper sweeps on its first pass. There is no persistent disk: on
  each start the indexer rebuilds its SQLite history from `DEPLOY_LEDGER`.
  **Unverified:** testnet RPC keeps events for a limited window (about a week
  on SDF's endpoint); once `DEPLOY_LEDGER` falls outside it, a rebuild after a
  restart reports a history gap and payment status for older invoices goes
  missing. A paid instance with a disk mounted at `/data` avoids both.
- **Images checked before deploying:** both built and ran locally against
  testnet; the indexer image indexed the full history with the keeper on, and
  the web bundle was scanned for every project secret key (none present).

## D-028 UI redesign: a security-printing identity (Dec 14, replaces D-026; superseded by D-029)

- **Asked for:** the user rejected the D-026 look ("rubbish frontend") and
  pointed at awwwards.com for a better standard.
- **Research.** awwwards.com refuses connections from the build container, so
  its finance category was read through a fetch agent, and the shortlisted
  sites were opened in a browser here. The ones that shaped this: Moto
  Finance (Site of the Day and Developer award: the product shown as a
  physical object, one bold idea per screen) and Possible Finance (Honorable
  Mention: saturated cobalt, large confident type). Contiant's payment-flow
  drawing suggested showing the money's route.
- **Direction.** Lockbox is about money that can't be diverted, which is what
  security printing has always signalled. Cobalt intaglio ink on cool banknote
  paper; brass only for "locked"; a guilloche rosette generated from sine
  terms (no images) as the seal, with the contract ID microprinted around it;
  a guilloche border on the pay page, which is laid out as a cheque with a
  tear-off stub.
- **Live, not decorative.** The front page's seal shows the lockbox's real
  state, and "Where the next payment goes" draws the route (client, invoice
  address, lockbox, then financier or business) from chain data, lighting the
  leg the next payment will take. The app frame has a state band that turns
  brass while a financing is open.
- **Type.** One family, Archivo Variable, using its width axis: expanded for
  headings, condensed for figures. IBM Plex Mono only for addresses and
  hashes. Both are self-hosted (fontsource), so no font CDN is contacted.
- **Nothing copied.** No code, text, images or branding from any site; the
  references set a quality bar and a few ideas, listed above.
- **Checked:** typecheck, production build, screenshots at 1440px and 390px
  with no console errors, and the browser end-to-end test on testnet (35
  steps, PASS; invoices 22 to 24).

## D-029 UI redesign: Moto Finance's motion and graphics system, and a new logo (Dec 15, replaces D-028)

- **Asked for:** take direct inspiration from the chosen reference, with
  every bit of its graphics and motion; smooth and sleek; and a world-class
  logo.
- **Reference: Moto Finance** (moto-card.com; Awwwards Site of the Day and
  Developer award), the strongest of the D-028 shortlist. Its system was
  measured from the live site in a browser: Lenis smooth scroll (duration
  1.6, wheel multiplier 1.25), GSAP ScrollTrigger scrubbed scenes, SplitText
  line reveals (masked lines, power3.out, about 1 s, 0.09 s stagger),
  three.js scenes with ACES tone mapping, a near-black ground (#080808) with
  cool off-white text (#e1e5e5), one grotesk at weight 500 with uppercase
  display headings, pill buttons, a preloader, and light sections between
  dark ones.
- **What Lockbox mirrors, scene by scene,** each about one Lockbox idea and
  fed by this deployment's real data:
  preloader (the mark assembling, the live ledger) → hero (a light panel
  descends onto a plinth, the two halves of the mark close around the coin)
  → a night globe rising, with chips from the indexer's recent events →
  a tunnel of the lockbox's real invoices with a metal invoice card that
  flips from its pay address to "Repaid first. By design." → drifting columns
  of real payment amounts → the vault: the mark lit amber while a financing
  is open, with a live ticker → the five steps of an advance → the two desks
  → questions → footer. The app screens and the pay page use the same tokens,
  pill controls and entrance motion; the pay page's invoice card tilts under
  the pointer.
- **Original assets only.** No Moto code, video, images, logo, copy or name.
  The globe is generated in the browser from Natural Earth's public-domain
  110m land outlines (via the world-atlas package) with procedural city
  lights, because NASA's and Wikimedia's textures were unreachable from the
  build container and a three.js example texture had an unclear licence.
- **Logo.** Two L-shaped halves, the business's and the financier's, close
  into a box around a coin, separated by a thin seam; it also reads as a vault
  door with its dial. It is drawn from one path function so the SVG mark, the
  favicon and the extruded 3D mark in the scenes are the same geometry
  (`web/components/logo.tsx`, `web/components/three/mark3d.ts`).
- **Type.** Geist and Geist Mono (SIL OFL), self-hosted through fontsource.
- **Cost and limits.** three.js is loaded only by the front page's scenes
  (dynamic imports); GSAP and Lenis run on every page. Each WebGL scene
  renders only while on screen. `prefers-reduced-motion` turns off smooth
  scroll, the preloader, the hero intro and the text reveals; the 3D scenes
  still follow the scroll position and keep their slow idle movement.
  *Unverified:* the frame rate on a low-end phone; screenshots
  were taken with a software renderer.
- **Checked:** typecheck, production build, screenshots of every scene at
  1440×900 and 390×844 with no console errors, and the browser end-to-end
  test on testnet (35 steps, PASS; invoices 25 to 27).

## D-030 More app pages: overview, invoice detail, activity, verify, protocol, status (Dec 15)

- **Asked for:** more pages; the app read as one screen plus the landing page.
- **Added, all inside the shared app frame and nav:**
  - `/overview`: totals (invoiced, collected, advanced, repaid), four charts
    (USDC received over time, owed against repaid per financing, invoices by
    financing state, invoices by payment status), the latest activity, the
    current lock state and the full financing history.
  - `/invoices/<id>`: one invoice's card, a merged timeline of its contract
    events and payments, the pay address and QR code, details and financing.
    Linked from every row of the business ledger.
  - `/activity`: the lockbox's whole history (contract events and USDC
    payments) with filters by kind, search by invoice, address or tx hash, and
    a warning when the indexer holds payments it could not attribute.
  - `/verify`: paste a pay link, a W invoice address, a lockbox or a business
    account; it checks factory origin, the USDC contract, that the factory
    lists the lockbox for its business, and that the invoice exists and is not
    cancelled. The pay page's "Verify" badge opens it pre-filled.
  - `/protocol`: the rules both contracts enforce: lifecycle diagram, roles,
    every entry point with who signs and the errors in check order, all error
    codes, events, the pre-advance checklist and this deployment's IDs.
  - `/status`: live checks of Stellar RPC (latest ledger, retention window,
    latency), the indexer (lag behind RPC, last poll, history gaps), the
    keeper and the contracts (factory origin, token, lockbox wasm hash). The
    sync chip in the header links here.
- **Charts:** two series colours (#338ced, #e76624) checked with the dataviz
  palette validator against the dark surface #0d0f10 (all checks pass); one
  axis per chart, a hover tooltip on every mark and a table view on every chart.
- **Everything is derived, nothing new is stored.** The pages read the
  contracts through RPC simulation and the existing indexer API; no contract,
  indexer or API change.
- **Checked:** typecheck, production build, screenshots of every new page at
  1440 and 390 wide with no horizontal overflow, and the browser end-to-end
  test on testnet (35 steps, PASS; invoices 28 to 30).
  *Unverified:* the hosted indexer runs without a disk (D-027), so after a
  restart its keeper history is empty and `/status` shows no past sweeps
  until the next one.

## D-031 Site menu behind a hamburger button (Dec 15)

- **Asked for:** put the pages behind a hamburger button.
- **What it does:** a round menu button sits at the right of the app's top bar
  and of the front page's header. It opens a panel with every page in two
  groups: Work (Overview, Business desk, Financier desk, Activity) and Check
  (Verify a link, Protocol, Status), each with a one-line description, plus
  Home. The app's top bar keeps three tabs (Overview, Invoices, Financier) on
  wide screens; under 860px the tabs are hidden and the menu fills the screen.
- **Behaviour:** Esc, a click outside, or following a link closes it; focus
  moves into the panel on open and back to the button on Esc; the page does
  not scroll under the phone layout. Opening is animated once (the links
  settle in order); reduced motion skips it.
- **Checked:** desktop and phone screenshots, Esc and link navigation in a
  browser, and the end-to-end test on testnet (35 steps, PASS).

## D-032 Advance requests carry a sequence number (Dec 15, audit fix, Critical)

- **The hole:** the financier checks request *R* (payment history, balance),
  then signs `advance(id, principal, fee)`. Between the check and the
  signature, the business could revoke *R*, withdraw a payment that arrived
  after the check, and ask again with identical terms. The signed
  `advance` still matched, so the financier advanced against an invoice whose
  money had already left. A proof-of-concept unit test showed it.
- **Fix:** every `request_advance` takes the next number from an instance
  counter (`RequestSeq`, starting at 1, never reused). `AdvanceRequest.seq`
  holds it, `advance_requested` and `request_revoked` emit it, and
  `advance(id, principal, fee, seq)` fails with 10 RequestMismatch unless
  `seq` names the open request. A financier's signature therefore covers the
  exact request they checked. The UI keys its checklist on the seq and runs
  it again immediately before signing.
- **Interface change:** `advance` takes a fourth argument; both events have
  a new `seq` field. Error codes and event names are unchanged. This needs a
  fresh factory and lockbox on testnet (deployed in D-038).
- **Tests:** `hardening::revoke_withdraw_rerequest_cannot_reuse_a_checked_request`
  reproduces the attack and shows it now fails; a second property test
  (`fuzz::request_lifecycle_invariants`) interleaves requests, revokes,
  withdraws, payments, checks and advances and asserts that an advance only
  opens the request that was checked and that nothing left the lockbox
  since the check.

## D-033 Contract hardening from the audit (Dec 15)

- **New error 14 InvalidDebtor:** `create_invoice` rejects the business or
  the lockbox itself as debtor (checked after InvalidAmount and PastDue).
  Either would let the business "acknowledge" and "pay" its own invoice.
- **InvalidFinancier (13) also covers the debtor:** the client who owes the
  invoice can't be the one financing it.
- **AdvanceTooLarge (6) also caps principal + fee at the invoice amount.** The
  financier can never be owed more than the client was billed.
- **New error 15 TransferFailed:** every USDC transfer goes through
  `try_transfer`. A refused transfer (balance too low, no trustline, frozen
  account) now fails with the lockbox's own code. Before, the token's error
  escaped and its numbers collide with ours: the SAC's #10 BalanceError read
  as our #10 RequestMismatch, its #13 TrustlineMissing as our #13.
  `sweep` now returns `Result<i128, Error>`.
- **A frozen financier can still release.** If the token refuses the sweep
  inside `release` (Circle can freeze an account), `release` skips the sweep
  and closes the financing as Released with the whole amount unpaid. Before,
  the lockbox stayed locked forever. **Residual risk:** a frozen financier who
  never calls `release` still keeps the lockbox locked; that is the lock
  working as designed, and only the financier can lift it.
- **`repaid` event:** now carries `repaid` (running total) and `owed`, like
  `swept`, so the indexer doesn't have to reconstruct them.
- **TTL upkeep:** every sweep extends the financed invoice's entry; a new
  permissionless `extend(id)` on the lockbox and `extend(business)` on the
  factory refresh the instance and the entries the origin check reads, so a
  keeper (or anyone) can keep them from being archived.
- **Tests:** 15 new (`src/test/hardening.rs`, factory tests), wrong-caller
  tests now assert the host's auth rejection specifically instead of any
  error, and a factory test calls the newest entry points through the
  imported wasm so a stale build fails loudly.

## D-034 The pre-advance checklist fails closed and is amount-based (Dec 15, audit fix)

- **Fails closed (audit S2, High):** the indexer check used to pass on an
  empty or incomplete history. It now fails when the indexer follows another
  lockbox, hasn't finished its first full poll (`ready: false`), has a
  recorded history gap, is more than 24 ledgers (about 2 minutes) behind RPC,
  hasn't seen the invoice, or started indexing after the invoice was created.
  The RPC scan throws instead of stopping quietly if it can't reach the
  latest ledger. Any error is a failed check.
- **Amount-based (S5, Medium):** before, any earlier payment to the invoice
  blocked financing forever, so a 0.0000001 USDC "dust" payment from anyone
  could block it. Now the rule is: the money the client is still expected
  to pay to this invoice must cover principal + fee, where
  *still expected = amount − paid to this invoice − unexplained debtor money*.
  A partly paid invoice can still be financed, for what is left on it. The
  browser test's partly paid case (6 USDC invoice, 2 paid, 4 + 0.2 asked)
  still fails: 4 < 4.2.
- **Unexplained debtor money (S6, Medium):** a payment from the debtor is
  explained only if it went to another issued invoice that names the same
  debtor, isn't cancelled and isn't overpaid. Payments with no id, to an
  unknown id, to a cancelled invoice, to another debtor's invoice, or beyond
  another invoice's amount all count against this one.
- **Request number:** the terms check also compares the request's `seq`
  (D-032), and the financier signs `advance` with that number.
- **[unverified]** RPC keeps about 7 days of events, so the RPC check covers
  only that window; its detail says which ledgers it covered. Older history
  rests on the indexer check, which must have full coverage to pass.

## D-035 Indexer and keeper hardening (Dec 15, audit fixes)

- **`/health` tells the truth:** `cursorLedger` is where the event cursor
  really is (it used to report RPC's latest ledger), plus `rpcLatestLedger`,
  `lagLedgers`, `ready` and `lastError`. `GET /ready` answers 503 until the
  first full poll and whenever the last good poll is stale, for platform
  health checks.
- **Invoices the indexer hasn't seen created** are looked up on-chain every
  poll, for ids mentioned by payments *or* lockbox events, after the keeper.
- **Expired cursor:** only a cursor older than RPC's oldest ledger restarts
  the scan (recorded as a history gap); every other RPC error is retried
  with backoff. Before, any message containing "range" or "cursor" did it.
- **Mint and clawback** to/from the lockbox are indexed as inflow/outflow,
  and every event's contract id is checked, not just the RPC filter.
- **Keeper (S7):** skips payouts under 0.1 USDC unless they settle the
  financing (`KEEPER_MIN_SWEEP`), submits at most once per 30 s, only
  simulates when something changed (or once a minute), and reports its XLM
  balance on `/health` with a low-balance flag under 5 XLM. A sweep sent but
  not confirmed is recorded as `pending` and settled by its `swept` event.
- **Transactions:** `submit` polls until the transaction's own time bound
  has passed, then reports expired (safe to retry) or pending (check first);
  it used to give up after 30 s on a 120 s transaction. Every call checks
  the authorization entries it would sign (`checkAuthEntries`).
- **API:** `limit`/`offset` with `X-Total-Count` on lists, derived views
  cached per store version, input validated (400s), internal errors never
  echoed, SQLite `busy_timeout`, a server `error` handler, and refusing to
  start with a non-testnet passphrase or RPC URL.
- **Scripts:** `deploy.sh` no longer redeploys when an RPC read fails, stops
  if `.env` and the CLI identities disagree, resumes a half-finished deploy,
  and shows build errors; `demo.sh` waits for the invoice's `swept` event
  (whichever keeper sends it) instead of counting this keeper's runs;
  `load_env` no longer exports the keeper's secret to child processes.

## D-036 Web app hardening (Dec 15, audit fixes)

- **What the wallet signs (S3):** every write is simulated first and its
  authorization entries checked before the wallet sees it. The root must be
  the call the page meant to make, and the only nested call allowed is the
  one expected USDC transfer: financier to business for exactly the
  principal on `advance`, business to financier for at most the amount on
  `repay`. A contract asking for anything else is refused with a message.
- **After signing:** the signed transaction must be byte-for-byte the one
  prepared and carry a valid signature from the connected account for the
  testnet passphrase, so a wallet set to another account or network gets a
  clear message instead of a network rejection.
- **Advance:** passes the request's `seq` (D-032), and the checklist runs
  again against that exact request immediately before signing.
- **Pay page:** the link is validated (contract id, invoice id 1 to u64 max);
  Acknowledge and Pay both need the lockbox to pass the factory, token and
  `lockbox_of` checks; Pay is refused for a fully paid invoice, above the
  amount still due, and with no explicit amount when payment history is
  unavailable; after a payment it stays off until the indexer shows that
  transaction (up to 90 s), so a slow update can't invite a second payment.
- **Errors:** codes are named from the contract that raised them (lockbox,
  factory or the USDC token), with plain hints for the token's balance,
  trustline and frozen-account errors. Submission distinguishes failed
  on-chain, expired (safe to retry) and unconfirmed (check the hash first).
- **Polling:** one load at a time per view, stale answers dropped, data reset
  when the subject changes, paused in hidden tabs, backing off on errors.
  The lock state and identical indexer requests are shared between views.
- **Paging:** the desks read the newest 25 invoices with "Load older"
  (they stopped at 50 before), always including the invoice behind an open
  request or financing.
- **Config:** a production build fails on missing contract ids or a
  non-testnet passphrase or RPC URL; empty values count as unset; only the
  listed public keys reach the browser. Security headers are set.
- **Test wallet hook:** `window.__lockboxTestSecret` works only in a dev
  build or a build made with `NEXT_PUBLIC_TEST_WALLET=1`; production builds
  compile it out (checked: absent from `.next/static`).
- **Also:** error and not-found pages, `aria-live` transaction results,
  `aria-describedby` on disabled buttons, a focus trap in the open menu,
  stricter form checks (due days, client and financier rules matching
  errors 13 and 14, principal plus fee within the invoice), the swept amount
  shown from `paid` (it showed the running total), WebGL environment
  textures disposed and contexts released on unmount, unused exports removed.
- **Unverified:** real browser wallets (Freighter, xBull, Albedo) are still
  untested; the signature check is tested with the SDK directly.

## D-037 Build, images and CI (Dec 15, audit fixes)

- **Node ≥ 22.18** in `engines`, enforced by `.npmrc` (`engine-strict`):
  22.18 is the first 22.x that strips TypeScript types without a flag, which
  the indexer and scripts rely on. Docs updated.
- **Images** (`deploy/*.Dockerfile`): base pinned to `node:22.23-slim` by
  digest; dependencies installed from the manifests before the sources are
  copied, so a code change doesn't reinstall; both run as the `node` user and
  have a `HEALTHCHECK` (`/ready` for the indexer). The indexer image is two
  stages and holds only the indexer, `packages/core` and their production
  dependencies (403 MB, was 3.1 GB in a first attempt and 482 MB before).
  The web image runs Next's traced standalone server (412 MB, was 1.76 GB).
  `.dockerignore` excludes `.env` files at any depth. Both images were built
  and run locally against testnet: indexer `/ready` 200 as user `node`, web
  pages 200 with the security headers.
- **Durable history without a disk:** with `INDEXER_BACKUP_URL` set, the
  indexer restores its SQLite file from that URL at start (when it has none)
  and uploads a consistent snapshot (`VACUUM INTO`) when the history changed,
  at most every 10 minutes and on SIGTERM. Any HTTPS store that accepts PUT
  and serves GET works (S3/R2 presigned URL, Supabase Storage with
  `INDEXER_BACKUP_AUTHORIZATION`). A backup from another lockbox is
  discarded. Tested with an in-memory store (`backup.test.ts`); not yet
  tested against a real bucket.
- **CI** (`.github/workflows/ci.yml`): secret-key scan, `cargo fmt`, wasm
  build, clippy `-D warnings`, `cargo test`, typecheck, JS tests, the web
  production build, and a check that the test wallet hook is not in the
  production bundle. Testnet runs stay manual.

## D-038 Fresh testnet deployment and hosting from main (Dec 15)

- **Contracts redeployed** with `pnpm deploy:testnet -- --fresh` because the
  contract interface changed (D-032, D-033): factory
  `CA5YFURKR2QQKYV7J35JT3VJPGGNFAL6DSCHMOPM5BYBMOG4VJ4MWA5G`, lockbox
  `CBZTW5TNFVCUH7TDJHDLGMBT2QNB3PO7S4WDB7MDE4VQY3DVEBOFF6RY`, deploy ledger
  6265635, lockbox wasm `9999b3e4…6245023`. The previous deployment
  (`CA3ZVPR2…`) still exists on testnet and is no longer used.
- **Found on the way:** `pnpm deploy:testnet -- --fresh` (the documented
  command) passed a literal `--` to `deploy.sh`, which then ignored
  `--fresh`. The script now skips `--` and rejects unknown arguments.
- **Verified on the new deployment:** `pnpm demo` (12 transactions and 5
  live rejections, including RequestMismatch for an advance quoting the
  previous request's number and InvalidDebtor) and `pnpm test:web` (35
  steps, PASS). Hashes are in the README and docs/demo-walkthrough.md.
- **Hosting:** two new Render services build from `main` with
  `deploy/*.Dockerfile`: `lockbox-app` (https://lockbox-app-d5e9.onrender.com)
  and `lockbox-api` (https://lockbox-api.onrender.com, health check `/ready`).
  `render.yaml` describes both. The hosted keeper keeps its own testnet
  account (`keeper-hosted`). The older services `lockbox-web` and
  `lockbox-indexer` still build from the old `claude/…` branch and the old
  contracts; the tools available here can't change a service's branch, so
  they were left as they are for the owner to delete.
- **Unverified:** no backup bucket is configured on the hosted indexer yet,
  so it still rebuilds its history on restart (D-037).

## D-039 A financier can't hold the business hostage: refused payouts are held (Dec 15)

- **Finding (final review, High, proved with a test):** while a financing was
  open, every outflow went to the financier. A financier who removed its USDC
  trustline, hit its trustline limit, merged its account or was frozen made
  `sweep` and `repay` fail with TransferFailed. `withdraw` stayed locked and
  only the financier's own `release` could close the financing, so it could
  demand payment off-chain, or restore its account later and collect. D-015
  and D-033 had called this an accepted risk; it is now fixed in the contract.
- **Fix:** every payout to the financier goes through one helper. If USDC
  refuses it, the amount stays in the lockbox, recorded as held for that
  financier (`Held(financier)` and `HeldTotal`), and still counts as repaid.
  `repay` now moves the business's money into the lockbox first and pays it
  on through the same helper, so the business can always close a financing.
  `withdraw` is limited to the balance minus `HeldTotal`. The financier
  collects with `claim(financier)`; if USDC still refuses, the claim fails and
  the funds stay held. New error **16 NothingHeld**, new events `held` and
  `claimed`, new views `held(financier)` and `held_total()`. Codes 1-15 and
  the existing events are unchanged.
- `release` no longer needs the "tolerant sweep" of D-033: a sweep can't fail
  on the financier's account any more.
- **Changed for clients of the contract:** `repay` now asks the business to
  authorize a USDC transfer to the lockbox, not to the financier. The web app
  checks for exactly that.
- The indexer counts `repay`'s inflow (no invoice id, same transaction as a
  `repaid` event) as a repayment, not as an unattributed client payment.
- **Tests:** `a_financier_refusing_usdc_cannot_hold_the_business_hostage`,
  `a_frozen_financier_can_still_release_and_its_balance_is_held`,
  `only_the_financier_can_claim_what_is_held_for_it`.

## D-040 Final review: fail-closed fixes outside the contract (Dec 15)

A second review, by reviewers given only the code, found these:

- **Checklist (High):** a debtor's payment to another invoice counted as
  "explained" if that invoice named the same debtor. The business can create
  invoices naming anyone, so it could make money paid for the financed
  invoice disappear into a dummy one, or create the dummy after the payment.
  Now a payment is explained only by an invoice the debtor acknowledged that
  existed when the payment landed. The RPC path reads creation ledgers from
  `invoice_created` events in the same scan; the indexer now returns
  `createdLedger` for every invoice.
- **Checklist (Medium):** indexer lists are paged to the end using
  `X-Total-Count`, and the check fails rather than use a truncated list. The
  indexer must also follow the configured USDC contract.
- **Pay page (High):** the double-payment guard re-enabled Pay after 90 s on a
  timer and trusted stale payment history. Now Pay is offered only while the
  history is provably current (the indexer follows this lockbox, is ready, has
  no gap, is within 12 ledgers of the network, has seen the invoice, and the
  latest poll succeeded). A signed payment is remembered in localStorage and
  keeps Pay off until the history shows it; it's only forgotten if the
  transaction certainly failed, or ten minutes later with a current history
  that still doesn't show it (transactions expire after two minutes).
- **Unknown outcomes (Medium):** if submitting a signed transaction throws, it
  may already be on the network, so it is reported as pending with its own
  hash instead of as a failure. `send` tells callers which case happened.
- **Overpayment cap (Medium):** a payment can never exceed the invoice amount.
- **Business identity (Medium):** the factory proves the code and the token,
  not who deployed the lockbox. "Verified by the Lockbox factory" and "Safe to
  pay" are reworded, and the pay page and `/verify` tell the client to check
  the business account.
- **Indexer (Medium):** readiness no longer waits for the keeper or for looking
  up unknown invoice ids, which are capped at 20 per tick and retried instead
  of failing the tick. A backup that belongs to another lockbox or token is
  never overwritten (backups switch off until a new object is configured). A
  restored file must pass `PRAGMA integrity_check`, and an HTTP 400 is "no
  backup" only if its body says "not found". The backup object must be private.
- **Kept as Low:** requests have no expiry; no Content-Security-Policy (the
  wallet kit is untested under one); simulation fees are not capped by the
  app (the wallet shows them); a third party's payments to another invoice
  aren't counted when judging whether the debtor overpaid it.

## D-041 Testnet redeployment for D-039 (Dec 15)

- Factory `CC7A7W2GUWEAYVXZ3LEX45KDDBBLPLY33SHBAYVTNJTSOTNJWG74VGU5`, lockbox
  `CCNEVGT45O4MN6RLIONUSM3HKISQPQLGYDXYAZX4T3HG4CCJPNDB3Z3T`, deploy ledger
  6265933, lockbox wasm `c5fe2c85…7871f6`. The D-038 deployment is unused.
- **Verified:** `pnpm demo` (12 transactions, 5 live rejections; `repay` now
  goes business → lockbox → financier) and `pnpm test:web` (35 steps, PASS).
  With the indexer stopped, the pay page showed the history as unknown and
  kept Pay disabled.
- **Unverified:** the held/claim path on testnet itself. It needs a financier
  without a USDC trustline, which the demo accounts don't have; it is covered
  by the unit tests against the real Stellar Asset Contract in the test host.

## D-042 Hosting moves to Railway and Netlify; live end-to-end run (Dec 15)

- **Why:** the Render account was suspended, taking all four Render services
  offline (each answered "This service has been suspended by its owner").
- **Railway** (project `lockbox`, built from `main`):
  - `lockbox-api` → https://lockbox-api-production.up.railway.app, from
    `deploy/indexer.Dockerfile`, health check `/ready`. The SQLite history
    lives on a **persistent volume at `/data`**, which closes the "no durable
    hosted storage" gap of D-027/D-037. `RAILWAY_RUN_UID=0` lets the
    container write to the root-owned volume. The keeper signs with the same
    XLM-only `keeper-hosted` account; its secret is set only in Railway.
  - `lockbox-app` → https://lockbox-app-production.up.railway.app, from
    `deploy/web.Dockerfile` (build args from the service variables). Primary
    URL.
- **Netlify** (site `lockbox-stellar`) → https://lockbox-stellar.netlify.app,
  built by Netlify's Next.js runtime from the root `netlify.toml` (public
  values only; the runtime plugin is named explicitly because `next` isn't a
  root dependency). Uploaded from a clean clone: the upload tool zips every
  dotfile except `.env`, so running it in a working copy would have sent
  `.local/stellar`. **Known issue:** the free plan injects an HTML comment into
  `<head>`; React logs hydration error #418 and re-renders the page in the
  browser. Pages work and show live data; Railway's web app has no such error.
- **Verified live (testnet):** `pnpm demo` with `INDEXER_URL` set to the
  Railway API and no local indexer: 12 transactions, 5 live rejections, and
  the sweep signed by `keeper-hosted` (tx `334bbada…`). The 35-step browser
  test against the Railway API: PASS. Every page of both hosted web apps
  loads with live data.
- **Verified live (testnet), closing D-041's open item:** the held/claim path.
  A fresh financier advanced its whole 1 USDC, removed its USDC trustline, and
  the client paid: the keeper's sweep succeeded, held 1.1 USDC for the
  financier and closed the financing; the business withdrew its free 0.9 USDC
  but not more (InvalidAmount); after restoring the trustline the financier
  claimed the 1.1 USDC (tx `760ac6b2…`); a claim with nothing held fails with
  NothingHeld.
- **Found and fixed in the live run:** opening a brand-new invoice's pay link
  before the indexer has seen it showed the hard "can't check what's been
  paid" warning for a few seconds. Pay stays disabled exactly as before, but
  the page now says the payment history is catching up (D-040 unchanged).
- **Unverified:** signing with a real wallet extension. Loading Freighter
  into the headless test browser was blocked in this environment.

## D-043 Host-injected markup in `<head>` no longer breaks hydration (Dec 15)

- **Problem:** Netlify's free plan injects an HTML comment, wrapped in line
  breaks, after `<meta charset>` on every page. The parser keeps the comment
  and the line breaks as nodes in `<head>`, React hydration finds nodes it
  didn't render, logs error #418 and re-renders the whole page in the browser.
- **Fix:** the inline script that already runs first in `<head>`
  (`web/app/layout.tsx`) removes comment and text nodes that are direct
  children of `<head>` before React hydrates. React never renders either
  there (titles and scripts keep their text inside their own elements), so
  nothing React owns is removed. The HUD script Netlify appends after `</html>`
  was tested separately and is harmless.
- **Verified:** reproduced locally by injecting Netlify's exact comment into
  the production build's HTML: #418 before the fix, none after, with and
  without the HUD script; then on the live Netlify site (below).

## D-044 The front page no longer waits on its 3D scenes (Dec 16)

- **Finding:** the opening screen lifted only once the 3D hero had been built,
  with no time limit. In a browser without WebGL (hardware acceleration off,
  some in-app and privacy browsers) three.js throws, the hero never reports
  ready and the page stayed on the opening screen for good; verified on the
  live site with WebGL disabled. With software rendering the page took about
  7.6 s, because all four scenes compiled their shaders at load and froze the
  main thread for 3.3 s.
- **Fix:**
  - Each scene starts inside a guard (`boot` in
    `web/components/landing/scenes.tsx`). A scene that fails is hidden and the
    section keeps its plain backdrop; a failed hero lifts the opening screen
    at once.
  - The opening screen lifts after at most 3 s (`HERO_WAIT_MS` in
    `web/app/page.tsx`). A hero that arrives later still plays its intro.
  - The globe, invoice field and vault start only when the page scrolls within
    a screen of them (`bootNear`), not at load.
  - The opening screen's exit is shorter (about 1.2 s instead of 2.4 s).
- **Verified** (production build, headless Chromium, software rendering):
  without WebGL the page appears at 1.9 s with every 3D scene hidden and no
  errors; with WebGL it appears at 4.1 s on desktop and phone sizes (was 7.6 s)
  and the worst main-thread stall is 1.3 s (was 3.3 s). Scrolling the whole
  page starts all five scenes with no errors. A device with a real GPU builds
  the scenes faster; not measured here.

## D-045 Invoice references, issuer actions and claim-to (Dec 16)

Found by the second audit. Each change has unit tests in
`contracts/lockbox/src/test/references.rs` and `issuer.rs`; the property test
now also freezes, unfreezes and claims.

- **Invoice reference.** `create_invoice(amount, due, debtor, reference)` takes
  the SHA-256 of the invoice document (the web app hashes the PDF, or the
  invoice number when there is no file). Two live invoices in one lockbox can't
  share a reference (`DuplicateReference = 17`); cancelling frees it, settling
  or releasing does not. `acknowledge(id, reference)` must quote it
  (`ReferenceMismatch = 18`), so the client confirms the document they hold,
  not just an id. This stops the same receivable being issued, acknowledged and
  financed twice in one lockbox. **Not covered:** a business that issues the
  same receivable from two lockboxes (one per business account, so it would need
  a second business account) or invents a debtor it controls. Identity of the
  business and its client is still checked off-chain (D-033).
- **A frozen lockbox.** USDC on testnet is revocable (D-003). If the issuer
  freezes the lockbox itself, a payout fails for the lockbox's sake, not the
  financier's; holding the amount would wrongly count it as repaid. `sweep`,
  `repay` and `release` now fail with `TransferFailed` and change nothing when
  the lockbox is not authorized (`authorized(lockbox)` on the SAC). A payout
  refused because of the financier's account is still held for them (D-039).
- **Clawback.** If the issuer claws USDC out of the lockbox, held money may no
  longer be there. `claim` pays what the lockbox has and keeps the rest held;
  `shortfall()` reports `held_total - balance`, and the free balance never goes
  negative. Clawback is off for the testnet USDC we use (D-003); this is
  defensive.
- **Claim to another address.** `claim(financier, to)`: a financier whose own
  account can't receive USDC can collect to another account. `claimed` now
  carries `to` and the amount still `held`.
- **Breaking:** the ABI changed, so the factory and lockbox were redeployed
  (new IDs in `DEPLOYMENTS.md`).

## D-046 Checklist and indexer fixes from the second audit (Dec 16)

- **Repeat customers (H1).** A debtor's payment to another of their own
  invoices that they never acknowledged used to count against every later
  invoice, so a client who pays without acknowledging could never be financed
  again. It is now explained (up to that invoice's amount) when it landed
  before the debtor acknowledged *this* invoice: they confirmed owing this one
  knowing about that payment. One paid after acknowledging this invoice still
  counts against it; the check tells the financier to ask for an
  acknowledgement. `assessHistory` takes `acknowledgedAt`.
- **Same-ledger order.** "Created before the payment" and "paid before the
  acknowledgement" compare RPC event ids (TOID-based) inside one ledger, and
  are false when that can't be told (`happenedBefore`).
- **RPC scan (M1).** `rpcInflows` stopped on a full page that ended in the
  latest ledger and missed the rest. It now stops only on a short page that
  reached it, as the indexer does; a test serves 250 events in one ledger.
- **History gaps (H2).** A gap used to fail every invoice forever. The indexer
  now records where history resumed (`historyGapUntil` on `/health`); invoices
  created from there on are vouched for, older ones are not.
  `node indexer/src/main.ts --clear-gap` clears it once an operator has
  restored the missing range from a backup. **Not covered:** a debtor's
  payments without an invoice id during the gap can't be seen; the gap only
  happens if the indexer is down for longer than RPC keeps events (~7 days).
- **Payments before an invoice existed** are no longer counted as paid; they
  are listed under `beforeCreation` on `/flags` and the Activity page.
- **Keeper (M2).** It runs in its own loop: a slow or failing sweep no longer
  delays indexing or turns `/ready` false, and its last run and error are on
  `/health`. Transactions offer the network's recent 90th-percentile inclusion
  fee (capped at 0.01 XLM) instead of the fixed base fee. Pending sweeps
  expire after 10 minutes; `GET /keeper` no longer writes.
- **API.** Event and transfer lists page in SQL and take `?order=desc`;
  responses are gzipped; each client address gets 300 requests a minute; HEAD
  works; `/health` errors have URLs removed. Every RPC call times out after
  30 s, and the indexer refuses to start unless the RPC server reports the
  testnet passphrase.
- **Ops.** The indexer image starts as root only to hand a root-owned volume to
  the `node` user, then drops privileges (`deploy/indexer-entrypoint.sh`), so
  Railway no longer needs `RAILWAY_RUN_UID=0`. Each lockbox's history is its
  own file in `/data`. A resumed `deploy.sh` reuses a lockbox an earlier run
  already deployed.

## D-047 Web fixes from the second audit (Dec 16)

- **Dates (M3).** The business screen's "this month" figure is computed only in
  the browser (`useClientValue`), so a server in one time zone or locale can no
  longer disagree with the browser and trigger a hydration error. Checked with
  a German-locale, Berlin-time browser.
- **Release needs a confirmation.** Releasing a financing writes off what the
  business still owes, so the button stays disabled until the financier ticks
  "I understand this writes off …".
- **Waiting requests** on the financier screen count only requests that name
  the connected financier.
- **Polling.** Event, payment and invoice lists are fetched in pages, and the
  event list is cached in the browser and topped up with `?offset=` instead of
  being downloaded in full every few seconds. The pay page asks the indexer
  about an invoice only after the chain has confirmed it exists.
- **Headers.** A Content-Security-Policy (scripts and styles from this site
  only, no plugins, no framing; images, RPC and indexer over https) and HSTS.
  Inline scripts are still allowed because Next.js needs them for hydration.
  HTML is cached for 60 s at most instead of a year, so a redeploy can't leave
  a proxy serving pages that point to deleted scripts.
- **Builds** need `INDEXER_URL` (https, or localhost for development);
  `ALLOW_LOCAL_INDEXER=1` overrides it. A production build can no longer ship
  pointing at `localhost:8787` by accident.
- **Front page.** If the loading screen's script never runs it fades out by
  itself after 8 s, and it is hidden entirely without JavaScript. On a device
  whose WebGL is software-only (SwiftShader, llvmpipe) the 3D scenes don't
  start and the still backdrop shows; `?3d=1` forces them on. Measured in a
  GPU-less browser: page shown after 1.9 s instead of 4.3 s.
- **Phones** show a short "Testnet" label where the full network chip doesn't fit.

## D-048 Docs, CI and hosting record from the second audit (Dec 16)

- **Spec in the repo.** The v2 build spec is `docs/SPEC.md`, unchanged, with a note at the top listing where the
  build goes beyond it. The spec already had `due` in seconds and `deploy(business, max_bps)`, so nothing in it is
  contradicted; the differences are additions (request numbers, errors 13–18, held payouts, invoice references).
- **README** describes the current contracts (D-045), the new deployment, the API's paging and `/ready`, today's
  testnet runs, a "What's mocked" section, and residual risks for prepaid invoices, party identity and issuer
  actions. Every test link in the error table was checked against its function's line.
- **CI** pins each third-party action to the commit GitHub resolved for its `v4` tag, and the secret scan now reads
  every commit in the history as well as the tree.
- **Hosting settings** are in `deploy/README.md`. Railway's `railway.toml` is deprecated and not available to these
  services, so the health checks, restart policy and variables are recorded there and set through the dashboard or
  API. `RAILWAY_RUN_UID=0` remains on the API service (no tool here removes a variable); it has no effect since the
  image's entrypoint drops privileges itself.

## D-049 Fixes from the final independent review (Dec 16)

Three reviewers re-read the contracts, the indexer and checklist, and the web app and hosting after D-045 to D-048.
None found a Critical or High issue. Each Medium was proven with a test and is fixed; the Lows are fixed or recorded.

- **Checklist: another invoice paid by someone else (M).** A debtor payment to another invoice was explained if the
  debtor's own payments to it stayed within its amount, ignoring what other accounts had already paid it. Now both
  history checks see every payment to each other invoice the debtor paid, from anyone, in ledger order, and a debtor
  payment counts as paying that invoice only up to what it still had to receive. The indexer check fetches each such
  invoice's payments. The RPC check sees only the last ~7 days, so for older invoices the indexer check, which has the
  whole history, is the one that decides.
- **Checklist: stale state after a history gap (M).** The indexer check took other invoices' status from the indexer,
  which may have missed a cancellation during a gap. It now reads their live state from the contract, as the RPC
  check does, and an invoice created before a recorded gap vouches for no payment.
- **Rate limiter (M).** It keyed on the first `X-Forwarded-For` hop, which the client chooses: a flood could dodge the
  limit or spend a financier's quota. It now reads only the header the operator names (`INDEXER_CLIENT_IP_HEADER`;
  `x-real-ip` by default on Railway, whose edge sets it), else the socket address, and tracks at most 20,000 clients
  per minute. Verified on the live API: 310 requests that all sent the same made-up `X-Real-IP` were all served
  (Railway's edge replaces the header, so they were counted against the real addresses), while a burst of 4,400
  plain requests from about 14 addresses got 189 refusals once each address passed 300.
- **`/verify` on a forged contract (M).** It still read and showed the contract's own business, invoice and payment
  address beside the "do not pay" verdict. It now stops at the first failed identity check and shows nothing the
  contract reports, like the pay page.
- **Clawback shortfall (L).** After an issuer clawback, new inflows refill what is held for an earlier financier
  before a new financier is paid. The checklist's token check now fails while `shortfall()` is above zero.
- **`claim` to the lockbox itself (L).** It would turn held USDC into the business's balance. Only the financier can
  do it, so it is not theft; the app already refuses that destination. The contract is unchanged, so the deployed
  contracts and the recorded testnet runs stay valid; a later version should reject it on-chain.
- **Fully paid invoice (L).** The pay page said "Pay 0.00 USDC"; it now says "Paid in full".
- **Stale pages (L).** A cache may serve a page for at most 6 minutes (`expireTime`), not a year.

## D-050 `claim` refuses the lockbox itself as recipient (Dec 21)

- **Finding.** The final review's L-1 (D-049): `claim(financier, to)` accepted the lockbox's own address as `to`. The
  USDC would stay in the lockbox but stop being held, so it became the business's free balance. Only the financier
  could do it, and the app already refused it, but the contract should not rely on the app.
- **Change.** New error **19 InvalidRecipient**, appended (codes 1–18 unchanged). `claim` checks, in order: the
  financier's auth, then `to` is not the lockbox (19), then something is held (16), then the transfer (15). The
  recipient check comes before NothingHeld so the lockbox is refused whatever is held. Test:
  `claim_refuses_the_lockbox_itself_as_recipient`.
- **Redeploy.** The lockbox is not upgradeable (no admin), so this needs a new factory and lockbox on testnet:
  factory `CDY26XWWGLHG4YVYI4TDTOZNVYXQCUUQJW4QI4APJYOBGXMVZDAE63IR`, lockbox
  `CCRFPF4MEXKQRXNALMLNLJDSALYLZWTDIAE7Q76KIDXZIPP3ON67NG4R`, deploy ledger 6373105. The
  previous deployment (D-045) stays on chain but the app, indexer and docs move to the new one; the README's hash
  tables are re-recorded on it.


## D-051 Mainnet, beside testnet, behind an explicit opt-in (Dec 22)

- **Request.** The owner asked for a mainnet deployment, overriding the earlier "testnet only" rule. Their choices:
  mainnet is **added alongside** testnet (the hosted testnet demo is unchanged), the business is their own wallet
  (`GBBTIHTMSPJ6YBDLCHCFNR2H6A2ICXFEGPKU246K3TQWO3VOF67UWOHK`, created in this session and funded by them), and the
  contracts are deployed, verified and run once through a **tiny demo with real USDC** (a 0.50 USDC invoice).
- **Risk, stated plainly.** The contracts have had no outside security audit. Mainnet holds real money; the app says
  so on every page (a "Mainnet · real USDC" chip, the FAQ, the footer). Use small amounts. The owner's wallet key was
  generated in a cloud sandbox and shown in chat, so it suits small amounts only.
- **One code base, two networks.** `packages/core` has a `TESTNET` and a `MAINNET` table (passphrase, RPC, Horizon,
  explorer, Circle USDC issuer and SAC). Testnet is the default everywhere. Mainnet needs `LOCKBOX_NETWORK=mainnet`
  *and* mainnet's passphrase: `resolveNetwork` refuses a mainnet passphrase without the opt-in, an opt-in with
  another network's passphrase, and unknown networks (tested). The indexer also refuses a `USDC_SAC` that is not
  Circle's USDC on its network and an RPC that serves another network; the web build refuses the same mismatches
  and the injected test wallet on mainnet.
- **Kept apart.** Mainnet keys live in `.local/stellar-mainnet`, its config in `.env.mainnet`, its record in
  `DEPLOYMENTS.mainnet.md` and `demo-out/walkthrough-mainnet.md`; a testnet RPC, Horizon or issuer left in the shell
  is ignored by a mainnet run. `deploy.sh` and `demo.sh` stop unless `CONFIRM_MAINNET=yes`, and the deploy stops
  before spending anything if the business holds under 60 XLM.
- **Accounts.** The business is the owner's imported wallet (never generated). It creates the financier (4 XLM),
  client (3 XLM) and keeper (4 XLM) accounts; the keeper holds XLM only. The business also buys the helpers' demo USDC
  on the DEX (path payment, at most 12 XLM per USDC), because the helpers hold too little XLM to buy it themselves.
- **Costs, measured by simulation before any spend.** Mainnet rents every new contract entry for at least 120 days
  (`min_persistent_ttl` 2,073,600 ledgers; testnet: 7 days), so uploads cost far more than on testnet: lockbox wasm
  28.12 XLM, factory wasm 6.61 XLM. The contracts' 120-day TTL extension equals mainnet's minimum and stays under
  its maximum (3,110,400 ledgers). **Actual (Dec 22):** lockbox wasm upload 24.455 XLM; every fee of the deploy,
  trustlines, accounts and demo together 30.779 XLM, below the ~49 XLM estimated. Breakdown in `DEPLOYMENTS.mainnet.md`.
- **Mainnet findings, fixed in the scripts.** (1) The CLI's default inclusion fee (100 stroops) is under mainnet's going
  rate (200): such transactions sat in the queue and timed out. Mainnet runs now offer up to 100,000 stroops (0.01 XLM;
  `MAINNET_INCLUSION_FEE`); only the going rate is charged. (2) Even then one transaction was dropped from the queue
  without being included. On a submission timeout `lib.sh` now asks the RPC for the transaction by hash: if it landed it
  stops (never sending twice); if it is unknown it sends again, which is safe because a resend carries the same
  sequence number. (3) `mainnet.sorobanrpc.com` is load-balanced and a read right after a transaction can come from a
  node a ledger behind: mainnet runs wait `MAINNET_SETTLE_SECONDS` (6) after each transaction, and the demo retries
  reading the open request. (4) `demo.sh --resume <run>` finishes a run that stopped after its advance.
- **Hosting.** Railway services `lockbox-api-mainnet` (volume at `/data`) and `lockbox-app-mainnet`, beside the testnet
  ones. The API first ran with `--no-keeper` (a start-command override) until the keeper's key was set on the service
  with the owner's approval; the keeper has run since Dec 22. Its 4 XLM is under the 5 XLM low-balance warning, so
  `/health` flags it, though at ~0.001 XLM a sweep it covers thousands of sweeps. A real browser wallet paying on mainnet was unverified here; D-053 covers it.
- **Same code as testnet.** The mainnet deploy uses the same lockbox and factory wasm as the testnet deployment of
  D-050 (`4b74ce3a…dfc6`, `a18a6d2b…8a44`).

## D-052 Evidence before numbers; one reader for the README (Dec 23)

- **Request.** The owner set the submission's shape: a one-sentence GitHub description with no jargon; `main` as the
  default branch, with the demo video on YouTube rather than in git; a fixed README order (one sentence, one person,
  a results table, a four-click tour, then architecture); an `evidence/` folder and a verify command before any
  number goes into the README; and one audience.
- **Evidence.** `evidence/claims.json` lists every number in the README's results table, the record behind it and
  how to check it. The records are the test suites' result lines, the testnet demo, the browser test log, the mainnet
  demo and every mainnet fee (`evidence/mainnet/fees.json`, read from Horizon). `pnpm verify` re-checks each claim
  against Horizon, Stellar RPC (factory origin, USDC, advance cap, wasm hash on both networks) and the hosted
  backends; `--tests` re-runs both suites and counts the passes. Planting a wrong number makes it exit 1 (tested).
  It is read-only, but it reads mainnet, so it is not part of CI (AGENTS.md: no CI job points at mainnet).
- **Finding.** Writing the evidence first caught a stale README number: it said 63 TypeScript tests; there are 64.
- **One audience.** The README is written to the business owner waiting to be paid (Maya). The lender and the client
  appear only as people in her story. The old "problem" section, the hackathon line and the duplicated Dec 21
  transaction tables were removed; the runs behind the results now live in `evidence/`.
- **Not done here.** The GitHub description is a repository setting that this environment cannot write; the owner
  sets it. The leftover `claude/…` branch is left for the owner to delete.

## D-053 Live mainnet runs in a real browser with a real wallet extension (Dec 24)

- **Request.** The owner asked for live tests with a few XLM, many wallets whose recovery phrases go to the owner,
  recorded browser runs, the results in `evidence/` and the README, and a proof page, following the owner's other
  repositories: one append-only record per run, pass or fail, receipts per step, screenshots.
- **How.** `scripts/live-runs.sh` fetches Varial (formerly Freighter) from the Chrome Web Store, unpacks it, and runs
  `scripts/tools/live-mainnet.ts`: one Chromium profile per wallet, each imported from its recovery phrase through
  Varial's own onboarding, driving the hosted mainnet app. Every transaction is approved in Varial's prompt; nothing
  is injected (the app's test-key hook is off in mainnet builds). Each run writes `evidence/runs/<time>-mainnet-browser-
  <run>-PASS|FAIL.json`; every run transaction gets a receipt read back from Horizon (`scripts/tools/live-receipts.ts`,
  `evidence/mainnet/browser-2026-12-24/receipts/<run>/NN-<function>.json`: signer, contract function and arguments,
  USDC transfers, what it proves); screenshots go to `evidence/mainnet/browser-2026-12-24/screens/`. The first runs
  also recorded each browser as video; that was dropped (the owner asked for transactions as the proof, as in the
  owner's other repositories), the recordings were deleted, and none was ever committed. Six throwaway wallets (`live-fin-1/2`, `live-client-1/2/3`, `live-stranger`)
  were created and funded from the owner's wallet; their keys were given to the
  owner. After the runs, at the owner's request, all six were merged into the owner's wallet and the owner's spare
  XLM was sent to an address the owner gave (`DEPLOYMENTS.mainnet.md`).
- **Runs.** `stranger` (read-only screens, no-USDC wallet, forged pay link), `advance` (advance, payment, keeper
  repayment, withdrawal), `release`, `refused` (a request larger than what is still due fails both history checks).
  All pass; `advance` and `refused` finished on resumed attempts on the same invoice, and every attempt is kept.
  26 run transactions plus 16 setup transactions, all successful, 0.468 XLM in fees (`transactions.json`; `pnpm verify`).
- **Findings.**
  1. The pay page offered Pay to a wallet with no USDC trustline: the USDC contract refuses that balance read
     (`Error(Contract, #13)`), so the check was skipped. That read now counts as zero (`web/lib/chain.ts`).
  2. The mainnet app's prefilled financier and client were the demo accounts closed on Dec 22 (D-051). The checklist
     refused the request naming the closed financier. The hosted app's `FINANCIER` and `CLIENT` then named
     `live-fin-1` and `live-client-1`; once those wallets were closed they were cleared (below).
  3. Varial shows "This site was flagged as malicious" on every connect and signature, on all three Lockbox domains.
     Its backend's Blockaid scan answers `is_malicious: true`, attack type `other`, with no feature listed; for a
     known dapp it answers false (`site-scan.json`). **Unverified:** the cause. The likely remedies are a false-positive
     report to Blockaid and a custom domain; both are the owner's to do.
  4. Within two minutes of the wallets' creation, look-alike vanity addresses sent 0.0001 USDC to each of them and to
     the owner's wallet (`address-poisoning.json`). Addresses must never be copied from a history view.
- **Recorder gap.** One step of a failed `refused` attempt sent a withdrawal before its request and kept only the
  request's hash; `transactions.json`, built from Horizon, has both, and the script now keeps every hash of a step.

## D-054 Every mainnet transaction, listed from the chain and replayed (Dec 24)

- **Request.** The owner asked for a proof page with all the real transactions and a replay of them, with transactions,
  not recordings, as the proof (videos of the live runs were dropped, D-053).
- **Source.** `scripts/tools/mainnet-ledger.ts` walks the Horizon history of every account the project created,
  closed ones included, and keeps each transaction one of them signed: 90, from the first account funding on Dec 22
  to closing the keeper on Dec 24, 31.25 XLM in fees. Each is described from its own operations (contract calls with
  their arguments, payments, DEX purchases, trustlines, merges with the XLM they returned) and labelled from the demo
  and run records where those exist. Left out on purpose: payments strangers sent in (the owner's funding, look-alike
  spam) and the owner's payout to their own address, which is private.
- **Finding.** The list showed three Dec 22 calls before the scripted demo's first step: a first demo attempt that
  created invoice 1 (0.50 USDC, never paid; its client was closed on Dec 22), acknowledged it and requested an advance.
  The demo's own first step revoked that request. They are filed under the demo as its first attempt.
- **Replay.** The proof page plays the list in ledger order: the signer lights up, the contract call is drawn, and
  every USDC and XLM movement travels between the parties, with the lockbox's USDC replayed from the transfers. Each
  step links to stellar.expert and, for the live runs, to its receipt; the in-page check confirms all 90 on Horizon.
  With reduced motion, steps change without travel.
- **Verified.** `pnpm verify` checks that the list contains every transaction the other mainnet records name and that
  each is successful at its recorded ledger and fee; the proof page's data must match it.
- **Keeper closed.** At the owner's request the keeper was merged into the business (it is the list's last entry). The
  hosted mainnet API still holds its key until the owner chooses to run without a keeper or with a new one.

## D-055 The web app moves to Netlify; Railway keeps only the backends (Dec 24)

- **Request.** The owner asked for the web app on Netlify and the backend on Railway, to stop paying Railway for the
  frontends.
- **Change.** The mainnet web app now runs on a second Netlify site, `lockbox-mainnet`
  (https://lockbox-mainnet.netlify.app), built from `deploy/netlify.mainnet.toml`; the testnet one stays on
  `lockbox-stellar`, which was the mirror and is now the only testnet web host. The Railway services `lockbox-app`
  and `lockbox-app-mainnet` were deleted. `lockbox-api` and `lockbox-api-mainnet` stay on Railway unchanged.
- **Why a second config file.** Netlify reads build values from the root `netlify.toml` before the site's own
  settings, so one file can't serve both networks. The mainnet values live in git beside the testnet ones, and a
  mainnet deploy copies its file over `netlify.toml` in a clean clone before uploading.
- **Checked.** Both backends answer cross-origin requests (`access-control-allow-origin: *`). The Netlify mainnet site
  shows "Stellar mainnet", loads invoice 6 as paid from the mainnet backend, and serves the proof page with all 90
  transactions. Links in the README and deployment records now point at Netlify. Older evidence records keep the
  Railway URLs they were made against, since they record what happened then.

## D-056 One web app for both networks, with a switch (Dec 24)

- **Request.** The owner wanted one app with a Testnet / Mainnet switch, not a separate site per network.
- **Change.** One build carries both networks' public values (`NEXT_PUBLIC_NETWORKS`, built by `web/next.config.ts`
  from `.env` and `.env.mainnet`, or unprefixed and `MAINNET_` variables on a host; each network is checked on its
  own). The header, the menu and the front page have a Testnet / Mainnet switch. The choice is kept in the browser,
  and a `?network=` in an address sets it. Pay links carry their network, and a pay link names its lockbox, so it opens
  on the right network even without one. Testnet stays the default for a new visitor. Switching loads the page
  again, so clients, caches and the wallet start clean. An invoice or pay page goes to the invoice list or the front
  page, since its number means another invoice on the other network.
- **How a load picks the network.** Pages are prerendered on the default network. When a visitor wants the other one,
  a script in `<head>` hides the page before it paints. A layout effect at the root then switches the configuration
  before any other effect runs, and mounts the app again, all before the first paint. So there is no hydration
  mismatch, no flash of the other network, and no request to the other network's backend; checked in a browser on
  both networks. If scripts never run, the page shows after 4 s.
- **Safety.** A build with the injected test wallet (`NEXT_PUBLIC_TEST_WALLET=1`) leaves mainnet out entirely; the hook
  is also off whenever mainnet is active. `LOCKBOX_NETWORK=mainnet` still makes mainnet the default and needs the
  mainnet values.
- **Hosting.** `lockbox-stellar.netlify.app` is the one app. `lockbox-mainnet.netlify.app` (D-055) now redirects every
  address to it with `?network=mainnet`. `deploy/netlify.mainnet.toml` is gone.

## D-057 A new mainnet keeper (Dec 24)

- **Request.** After the first keeper was closed into the business, the owner chose a new keeper wallet over running
  without one, so repayments to lenders stay automatic.
- **Done.** A new key, `GDE4TSB4KJQVURP2BF76IVAPEMOXNKUERUQJ2SKKX4ZXN7HD4OYVZK6L`, generated into
  `.local/stellar-mainnet` (the closed one is kept there as `keeper-closed-2026-12-24`), funded with 2.5 XLM by the
  business (`e4f9d2654f1a…`). Its secret was set as `KEEPER_SECRET` on `lockbox-api-mainnet` and in the gitignored
  `.env.mainnet`, nowhere else. The backend's `/health` reports the keeper on, holding 2.5 XLM, with no error.
- **Low-balance line.** The warning on `/health` and the status page was 5 XLM for every network. On mainnet it is
  now 1.5 XLM: a sweep costs about 0.001 XLM and the account must keep 1 XLM, so 2.5 XLM pays for well over a
  thousand sweeps. Testnet keeps 5 XLM.
- **Records.** The transaction list now has a "running" phase for everything after the first keeper's closing, and
  holds 91 transactions; the replay shows both keepers in its keeper box.

## D-058 Live end-to-end on both networks, and what it found (Dec 24)

The owner asked for a full live end-to-end run on both networks; the record is `evidence/e2e-2026-12-24.md`.
- **Fixed: browser test.** Pay links now end in `?network=…` (D-056), and `scripts/tools/web-e2e.ts` took the invoice
  number from the end of the whole link, so step 8 waited for invoice "14?network=testnet". It now reads the path.
- **Fixed: testnet pay page.** Its identity note said "paying in real USDC" on every network. It now says testnet USDC
  has no value on testnet. This was older than the switch.
- **Fixed: Verify a link.** A link made on the other network was checked against this network's factory and reported
  as not genuine. It now says which network the link is for and asks to switch.
- **Menu.** At the owner's request the one-line description under each menu entry is gone.
- **Seen, not changed: public RPCs.** Both public RPCs (`soroban-testnet.stellar.org`, `mainnet.sorobanrpc.com`) now
  and then answer a browser request without CORS headers, which the browser reports as blocked. The app's polling
  retries and every flow passed, but the mainnet status page showed "Something is down" for one check while it
  happened. A second RPC to fall back to would remove the blip. Unverified which status code the RPC sent.
- **Not run: mainnet financing runs**, for want of XLM to reopen their wallets (about 10 XLM; the owner's wallet has
  3.10). The stranger run, which needs one wallet with 1.2 XLM and sends nothing, ran and passed; the wallet was closed
  back into the business right after.


## D-059 Audit fixes stay off-chain: no contract redeploy (Dec 24)

The Dec 24 audit listed contract findings (S1, G3, G7, G8 and smaller limits). A new contract means a new mainnet
deployment: about 15 XLM in fees (D-051 costs) against the business wallet's 3.10 XLM, new ids in every record, and
the end of the claim that testnet and mainnet run the same code (hash `4b74ce3a…`, unchanged by this round). So each
finding is handled off-chain or recorded as a limit, and the contracts are unchanged.
- **G3, storage archival: fixed off-chain.** The keeper reads every entry's TTL every six hours (free) and calls the
  contracts' own `extend` only when an entry has under 29 days left (`indexer/src/upkeep.ts`). `/health` reports it
  under `upkeep`. Verified read-only on both networks; it has not needed to extend anything yet.
- **G7, tests with real accounts: added.** `src/test/accounts.rs` runs the money paths with G accounts holding USDC
  on trustlines (6 tests), including a claim or withdrawal to an account without a trustline.
- **G8, narrow property test: added.** `sequential_financings` runs up to four financings in a row by two financiers
  while time passes and the issuer freezes and unfreezes them (passes 2,000 cases).
- **Accepted limits**, now in the README's security model:
  - **S1, duplicate invoices.** References are unique within one lockbox only. The factory keeps no list of
    lockboxes and RPC keeps its deploy events for about 7 days, so the checklist can't search them all reliably.
    A registry in the factory would fix it and needs a redeploy. The debtor's acknowledgment of each invoice is the
    defence meanwhile.
  - **Claims after a clawback are first come.** `claim` pays `min(held, balance)`, so with two financiers held for and
    a clawback, the first claimant can take the other's share. Pro-rata payout needs a contract change.
  - **No release while the issuer has frozen the lockbox:** `release` sweeps first and the sweep fails. The financier
    waits for the unfreeze.
  - **Held entries have no extend call.** They exist only while a frozen financier's payout waits. Any account can
    renew one with `ExtendFootprintTTL`, or restore it with `RestoreFootprint` before claiming; held money is never
    lost.
  - **A factory deploy with 0 bps is accepted.** That lockbox can never take an advance (every request exceeds 0% of
    the invoice), so it is harmless.
  - **Self-dealing.** Nothing on-chain stops a business from acting as its own financier with a second account; that
    harms no one but itself.

## D-060 The rest of the Dec 24 audit (Dec 24)

What changed outside the contracts, and what was left as a known limit.
- **Backend.** A failing keeper is reported (`keeperFailingSince` on `/health`), and a mainnet keeper refuses to start
  without `CONFIRM_MAINNET=yes` (S7). Pre-creation payments are returned with their invoice and the checklist counts
  them as paid (S2, fails closed). `/flags` is paged and the invoice scan grouped (S3). Rate-limit keys group IPv6 by
  /64 (S9). Unknown lockbox events are stored as "unrecognized" rather than dropped. Every URL in a log line, a crash
  report or `/health` is cut to its origin, so an API key in an RPC or backup URL never reaches a log (S10). A test
  with a key-like RPC path showed the first version still printed it on a crash; the handler now runs before the
  first network call.
- **Web.** Desks read contract state in one `getLedgerEntries` call instead of hundreds of simulations (P1: 6 RPC
  requests in 15 s, from 205 in 35 s), with simulation as fallback. Every request has a timeout. A pay link opens on
  its own network whatever the visitor's saved choice, and a link for the other network says so (B5). The wallet's
  network is checked at connect. The CSP lists only the hosts the app uses (S5).
- **Ops.** `deploy.sh` checks for an existing deployment before touching any account and creates demo accounts on
  mainnet only with `--fund`; a new deployment keeps the old record under `deployments-archive/`. `pnpm verify` also
  checks the contract and function of each recorded call. CI adds gitleaks, shellcheck, the backend image build and a
  two-network web build, with timeouts. The browser test refuses mainnet (S6). The wallet extension for live runs is
  pinned by checksum (S8). `/status` shows the commit the app and the backend run, and proof links point at it.
- **Known limits, unchanged:**
  - **P2.** The Stellar SDK is in every page's bundle, because the shell reads chain state on every page.
  - **G5.** A pay page for another factory lockbox can't be vouched for by this backend, which indexes one lockbox,
    so its indexer check fails closed.
  - **CSP `script-src 'unsafe-inline'`.** Next.js writes inline scripts that differ per page and build, and a
    static export has no per-request nonce. Unverified whether a hash list could be generated at build time.
- **Owner actions, outside the code:** report the Blockaid verdict, rotate the mainnet keeper key to one entered by
  hand, protect `main` and turn on Railway's "wait for CI" (S4), back up the Railway volumes, delete the stray
  pre-rewrite branch.

## D-061 Final review of the Dec 24 fixes (Dec 24)

An independent review of the round's changes (`1efbd1f..b47beea`) found six problems; all are fixed.
- **A history gap could still hide a pre-creation payment (Medium).** The gap rule (second audit H2) only failed
  invoices created before the history resumed. Since D-060 counts payments made to an invoice's address before it
  existed, a payment inside the gap can belong to an invoice created after it. Now any recorded gap fails the indexer
  check for every invoice until it is cleared. This supersedes H2's narrower rule; neither hosted backend has a gap.
- **An older backend passed the early-payment check silently (Low).** A response without `beforeCreation` was read
  as "no early payments". The checklist now fails the indexer check when the field is missing.
- **Upkeep missed idle lockboxes and settled invoices (Medium).** It renewed only open and financed invoices, and the
  instance only through the first of them. A lockbox with only closed invoices was never renewed, and an archived
  settled invoice made the desks fail as a whole. The upkeep now covers every issued invoice, renews the instance
  through one that is still live, and reads TTLs in batches of 200. The desks list an archived invoice as archived
  instead of failing; only the invoice behind an open request or financing is still required.
- **The desks could show stale state for up to 5 s after a transaction (Low).** The 3 s shared read is no longer
  reused across a transaction the page sent.
- **Two fresh deploys on one day overwrote the archived record (Low).** The archive name now has the time, and an
  existing file is never overwritten.
- **The 2,000-case claim could not be reproduced (Low).** The property tests' case counts were literals, which
  override `PROPTEST_CASES`. They now read it, with the old counts as defaults.

## D-062 The interface redrawn around the payment (Dec 24)

- **Why:** the dark, 3D front page (D-029, D-030) looked like a crypto launch page. It showed a globe, a plinth and
  an invoice field, but never what the product does with money, and it needed a graphics card (D-044 and D-059 were
  both about keeping it from blocking the page). The screens also called the same two people by four names
  (client/debtor, lender/financier).
- **Design:** a remittance slip. Paper `#e6ece7` with a fine guilloche, sheets `#f7f9f6`, ink `#101d2b`, 6px corners.
  Two inks with fixed meanings: lender blue `#2a4a8a` (mark `#3b62b3`) for the lender's share and a locked
  lockbox, business green `#1c6a4b` (mark `#1b8d5c`) for the business's share and an unlocked one; amber and red
  only for warnings and refusals. One typeface, Schibsted Grotesk; IBM Plex Mono only for addresses and hashes
  (both SIL OFL, self-hosted through fontsource). Sentence case throughout, no all-caps labels.
- **Front page:** the hero is a payment order (`web/components/flow.tsx`) that replays the newest invoice on this
  network that a client's payment repaid (`web/lib/story.ts`): lender advances, client pays, lender repaid first,
  business takes the rest, with that invoice's real amounts. Below it, every transaction of that invoice with
  explorer links, the three people, the contract's guarantees with their error names, the lockbox's live state and
  the questions. With no such invoice yet it shows the generic steps. It is an SVG on a timer, paused off screen;
  with reduced motion it shows the last frame; on phones the four steps alone tell it.
- **Removed:** three.js, the 3D scenes and the globe data (topojson, world-atlas), SplitText, ScrollTrigger, the
  preloader and the per-section entrance animations. GSAP stays for the menu and Lenis's clock. The front page now
  needs no WebGL, so `?3d=1` and the software-renderer check are gone with it.
- **Words:** screens say client and lender, "Business desk" and "Lender desk"; the checklist's detail lines too.
  Contract names (`debtor`, `financier`, `InvalidFinancier`, `request_advance(id, financier, …)`) stay where an
  entry point, event or error is named, and the `/financier` path stays so old links work. The browser tests'
  selectors and texts did not change.
- **Checked:** typecheck, the TypeScript tests, a production build, every page at desktop and phone size with no
  console errors and no sideways scrolling, and the testnet browser test (36 steps) on the new build.

## D-063 A new mark: the coin in the corner of an L (Dec 24)

- **Why:** the old mark (two L-shaped halves around a coin) was drawn for the 3D scenes removed in D-062.
- **Chosen:** four concepts were drawn and rendered from 96 down to 16 pixels: a square with the lender's share set
  apart, a coin held in the corner of an L, a padlock with an L keyway, and a drop box. The owner chose the coin
  in the corner of an L. The coin is the payment set aside for the lender, who is repaid first; the L that holds it
  is the business's share and the L of Lockbox. Together they close into one square.
- **Geometry** (48 grid, `web/components/logo.tsx`): coin centre (34, 14), radius 14, touching the square's top and
  right edges; the L's cut is that circle widened by a 4 seam (radius 18), so both arms are 22.686 at the edge;
  only the L's outer corners are rounded (radius 7). Colours: coin lender blue `#3b62b3`, L business green
  `#1b8d5c`; single-colour versions in ink and white.
- **Files:** the favicon (`web/app/icon.svg`), a home-screen icon (`web/app/apple-icon.png`, 180 px), a link-preview
  image (`web/app/opengraph-image.png`, 1200 x 630, with its alt text), and `brand/` (the mark as colour, ink and
  white SVG, and a brand sheet). Shared links resolve against the site's address (`metadataBase`, from Netlify's
  `URL` at build time, else the hosted app).

- **Front page trimmed (owner's request):** the explanatory sections (the three people, the guarantees, the
  questions) and the hero's paragraphs are gone, and the menu's notes under each page name are removed. What stays
  is the product: the headline, one line, the live payment order of a real invoice, its transactions (one line
  each: when, the transaction, the amount) and the lockbox's live numbers. The rules live on the protocol page.

## D-064 The afternoon mainnet advance run, on the redesigned app (Dec 24)

- **What:** the live advance run again on mainnet, through https://lockbox-stellar.netlify.app with mainnet picked, the
  redesigned screens (D-062) and the second keeper (D-057): invoice 7 for 0.30 USDC, advanced 0.20 with a 0.01 fee,
  paid in full, the lender repaid 0.21 by the hosted keeper, 0.09 withdrawn. PASS, 10 of 10 steps; 7 run transactions,
  6 signed in Varial and 1 by the keeper, receipts `advance/10` to `16`
  (`evidence/mainnet/browser-2026-12-24/README.md`).
- **Funding, the owner's go-ahead:** 0.5 USDC of the owner's swapped into 4.28 XLM on the Stellar exchange (at least 4.15
  or no swap), and `live-fin-1` and `live-client-1` reopened with 1.6 XLM each, then merged back. The owner's wallet
  ends with the same 0.70 USDC it had after the swap; the swap, setup, four attempts and closing cost about 0.13 XLM.
- **Three attempts stopped first, before any advance or payment:** the run script read the invoice number from a pay
  link that now carries `?network=`, filled the lender field by its old label ("Financier's"), and once built a pay
  link before `/health` reported the lockbox (the pay page refused it, as it should). Fixed in
  `scripts/tools/live-mainnet.ts`: the id comes from the link's path, the field from its new label, and the lockbox
  address is checked and retried. Each attempt is kept as a FAIL record; the first one's invoice and acknowledgement
  were reused by the passing run.
- **Evidence:** each run's screenshots now go in a folder named for its start (`browser-<date>-<HHMM>`), so a second run
  on the same day no longer overwrites the first's (the overwritten files were restored from git). The verifier counts
  each run's latest pass, so the README's live-run row is now 33 steps and 33 run transactions, 31 signed in the
  wallet; the ledger is 112 transactions. `mainnet-ledger.ts` labels a run wallet's own transaction that is not setup
  or a run step as its closing, which also corrects the 08:42 stranger-wallet closing that was filed as "running".

## D-065 A fuller front page, still without explanatory prose (Dec 24)

- **Why:** the owner found the trimmed front page (D-063) too brief and asked for a detailed, comprehensive one, after
  earlier finding a wordier version "like a documentation app". So each new section shows something real and keeps
  its copy to short labels: four facts under the hero (the advance cap read live from the lockbox), a 30-day timeline
  without and with Lockbox, the four steps tagged with who acts, the three parties (does, gets, never has to), nine of
  the contract's refusals with their stable error codes, the lender's six checks (`CHECK_LABELS` from
  `packages/core`, so the page and the lender desk can't drift apart), a before-and-after comparison, six verified
  numbers read from `web/lib/proof-data.json` (kept in step with `evidence/` by `pnpm verify`), the four parts with
  contract links, the live state, seven collapsed questions and a closing call to action.
- **The comparison column** describes a typical invoice advance in general terms (the client pays the business, which
  passes the repayment on); it names no provider and quotes no figures.

## D-066 The proof page let go of the reader, and every app page got the footer (Dec 24)

- **Bug:** while the replay played, each step called `scrollIntoView` on the current row so the list kept it in view.
  That also scrolls the window, so the page was pulled back to the replay every step and a reader could not scroll to
  the end of /proof. The replay now scrolls only its own list (bounding boxes, allowing for the sticky table head).
- **Inner lists:** Lenis took the wheel even over the replay list and the chart tables, so they did not scroll on their
  own. Both now carry `data-lenis-prevent`.
- **Footer:** only the front page had one; the app pages ended at their last card. The footer is now one component
  (`web/components/footer.tsx`) under the front page and every app page. The pay page keeps its checkout frame
  without it, since a client paying an invoice has no use for the back-office links.

## D-067 The frontend rebuilt in the language of the Swiper template, with a new mark (Dec 24)

- **Choice:** the owner picked Swiper (Framer marketplace, a dark fintech template) from five candidates (Invo, Swiper,
  Montra, Credvia, Contiant) to take direct inspiration from. Its measured tokens became the app's: ground #0a0a0a,
  panels #101012 lit by a 1 px inset highlight along the top, radii 16 / 12 / 8 and 100 for pills, Inter (600 for
  headings, tight tracking), muted text #8f8f94, the primary button as a blue gradient pill set in a 4 px ring,
  uppercase pill kickers above section headings. The old paper-and-ink look (D-062) and Schibsted Grotesk are gone.
- **App frame:** a sidebar with every page (the same list as the phone menu, `MENU` in `web/components/menu.tsx`),
  the lockbox address, the indexer's sync state and the network switch at its foot; the lock strip stays at the top of
  every screen. Below 980 px the sidebar gives way to a top bar and the full-screen menu. Every test id, label and
  text the browser tests use is unchanged.
- **Front page:** Swiper's section order with Lockbox's real content in each slot: centred hero over a drifting star
  field; a live miniature of the app (real totals, a cumulative USDC-received line, invoices by state) that rises from
  a steep 3D tilt on load and flattens as the page scrolls, as Swiper's dashboard does; a "built on" row; the platform
  2 x 2 with a live fragment in each card; the contract's refusals as a 3 x 3 grid; one real invoice's payment order
  and transactions; four steps; the three parties set as plan cards; an advance calculator where Swiper has pricing
  (the cap read from the lockbox, the fee a slider); the proof figures as case cards; questions as rounded panels.
  Swiper's logo row and testimonials have no honest Lockbox equivalent (there are no customers to quote), so the row
  names the infrastructure Lockbox runs on and the testimonial slot is the real invoice.
- **Totals:** the front page's dashboard uses the overview's own financing reconstruction (`financings` in
  `web/lib/describe.ts`), so the two pages never disagree about what was advanced or repaid.
- **Chart colours:** the two series moved to #3d8ef0 and #2fb86c, validated on the dark panel (lightness band, chroma,
  colour-blind separation and contrast all pass).
- **Mark:** the owner asked for Swiper's logo, without blue. The mark is Swiper's own, measured from the template's
  header and redrawn on a 48 x 48 grid: two equal parallelograms leaning right, the grey one (#8f8f94) offset down
  and to the right of the white one (#f2f2f2), with a dark seam cut out of the grey so the mark works on any
  background. An earlier draft in this round, a white plane over a blue one ending in a coin, was replaced the same
  day. It replaces D-063's coin-in-an-L everywhere: header, sidebar, invoice card, favicon (on a dark tile so it
  shows on light tab bars), phone icon, share image and `brand/`.

## D-068 Full live end-to-end on both networks after the Swiper rebuild (Dec 24)

- **Testnet:** the scripted demo (12 transactions, 8 wrong moves refused, invoices 41 and 42) and the browser
  end-to-end (36 of 36 steps, invoices 43 to 45) both pass against the rebuilt app; every page of the hosted site
  passes on both networks at desktop and phone width (footer reachable, no sideways scroll, no console errors).
- **Mainnet, the owner's go-ahead ("run a full live end-to-end test on both networks"):** the live advance run in Varial
  through the hosted site, invoice 8 for 0.30 USDC, PASS 12 of 12 at the first attempt
  (`evidence/runs/2026-12-24T18-43-30-484Z-mainnet-browser-advance-PASS.json`). Its 6 setup and 7 run transactions are in
  `evidence/mainnet/browser-2026-12-24/transactions.json` with receipts `advance/17` to `23`; the ledger is now 130
  transactions. Both throwaway wallets were closed back into the owner's wallet (0.70 USDC, 0.13 XLM of fees).
- **Test counts:** `pnpm verify --tests` showed the suites had grown since their records (Dec 22): 118 contract tests
  (107 lockbox) and 78 TypeScript tests (42 indexer), all passing. The records in `evidence/tests/`, the claims and the
  README now say so.

## D-069 Swiper's motion, measured and reproduced (Dec 24)

D-067 took Swiper's look but not its motion; the owner asked for both. The template's motion was measured rather than
guessed: its Framer appear data, a recording of every style change while the page loads and scrolls, and its button
layers on hover. Lockbox now does the same things with the same numbers (`web/components/landing.tsx`,
`web/app/landing.css`, `web/app/globals.css`).

- **Hero:** the label pill rises 14 px after 0.1 s, the headline and the line under it rise 16 px 0.3 s later, each
  over 0.5 s with an ease-out of (0, 0, 0.2, 1); the buttons do not move. The earlier blur-in is gone (Swiper has none).
- **Dashboard:** `perspective(500px) rotateX(...)`, starting at 16 deg and springing to a 4.77 deg lean on load, then
  to flat by 300 px of scroll. The spring is critically damped with an angular frequency of 16, which matches the
  template's measured curve (about 8 deg after 0.17 s, settled by 0.8 s) and gives the same lag when scrolled.
- **Headings:** each section's label rises 14 px, its title, subtitle and button 16 px, each as it comes into view,
  0.5 s, same ease. Cards and grids do not animate, as in Swiper; the old fade-and-blur on every block is removed.
- **Ticker:** the "Built on open Stellar infrastructure" row runs left at 25 px a second without end, with 100 px gaps
  and its outer tenth faded on each side, and pauses off screen. Swiper's client-logo strip does exactly this.
- **Four steps:** while on screen, each step in turn shows a blue running timer for 1.21 s, then a green check; a new
  step starts every 2.42 s, and after the last the row holds for 4 s and starts again. These are the template's
  timings and its three tints (slate, blue and green at 8 %).
- **Live dots:** the status dots and the "Repaid first" badge dot turn and fade to 15 % and back, 0.85 s each way, as
  Swiper's status and badge dots do.
- **Hover:** buttons keep their face and light their 4 px ring with a gradient overlay over 0.3 s; landing nav links
  go from white to grey over 0.3 s with Swiper's (0.44, 0, 0.56, 1) curve; text links dim to 60 %. The FAQ plus turns
  and the answer's height animates where the browser supports `::details-content`.
- **App pages:** each page's title and the line under it rise in the same way on arrival.
- **Reduced motion:** the dashboard lies flat, the steps all show done, the ticker becomes a still wrapped row, and
  everything is shown at once.
- **Checked:** typecheck; production builds; the 10-page sweep on both networks at desktop and phone width (footer
  reached, no sideways scroll, no errors); the landing scroll test; the motion measured on the build (tilt 10.8 deg at
  0.6 s and 4.77 deg settled, ticker 25.9 px a second, steps cycling in order, all 25 headings shown after a scroll);
  and the testnet browser end-to-end, 36 of 36 steps, on the rebuilt app.

## D-070 A lighter landing page: fewer words, photographs, motion you can see (Dec 24)

The owner found the landing page wordy, without images, and with motion too quiet to notice. Set side by side with
Swiper, the cause was clear: D-065 made the page detailed with sentences, while Swiper carries the same information in
short titles, pictures and product graphics, and D-069's motion is Swiper's own, which is subtle on a page of text.

- **Fewer words:** 1,166 words down to 754. The platform cards keep a title and their live graphic, without a
  paragraph. The guarantees became Swiper's icon grid: six one-line rules, without error codes (all 19 stay on
  `/protocol`). The real invoice keeps its animated flow and four numbers; its transaction list moved to the invoice
  page behind one button. Section subtitles, the people's bullet lists, the parts list and two FAQ answers are gone.
- **Photographs:** the three people are now Swiper's case-study cards: a photograph, a coloured tag, a title, one line
  and a link. The photographs (`web/public/people/`) were generated with Canva's image tool for this page; they are
  illustrations of a business, a lender and a client, not real customers, and no copy claims otherwise. Each is
  1360x850 JPEG, about 100 KB, lazy-loaded.
- **Motion you can see:** cards, tiles and photographs rise 28 px into place one after another along each row as
  they are reached; photographs settle from a slight zoom and zoom slowly on hover; the guarantee icons spring in;
  the repayment bar fills and the six checks tick in; the proof figures and the invoice's numbers count up from zero.
  Reduced motion shows everything at once and still.
- **Fixed on the way:** a step's state is now a `data-state` attribute, because changing its class removed the
  "risen" mark and hid step 1; the tile label rule no longer shrank the counted numbers.
- **Checked:** typecheck; production build; the 10-page sweep on both networks at desktop and phone width; the landing
  scroll test (desktop 7,404 px, phone 10,387 px, nothing left hidden, no errors); every one of the 24 rising items
  shown after a scroll on desktop, phone and reduced motion; all three photographs loaded; the counts end on 130, 37
  and 36.

## D-071 Full live end-to-end on both networks after the lighter landing page (Dec 24)

- **Offline:** 118 contract tests, clippy and `cargo fmt` clean, typecheck clean, 78 TypeScript tests, all passing.
- **Testnet:** the scripted demo passes (12 transactions, 8 wrong moves refused, invoices 49 and 50), and the
  browser end-to-end passes 36 of 36 steps (invoices 51 to 53) on a testnet-only build of the current app.
- **Mainnet, real USDC:** the advance run passes 12 of 12 first time through the hosted site with every transaction
  approved in Varial (invoice 9, 0.30 USDC: advanced 0.20 + 0.01 fee, repaid 0.21 by the keeper from the client's
  payment, 0.09 withdrawn). 6 setup and 7 run transactions are in
  `evidence/mainnet/browser-2026-12-24/transactions.json` (receipts `advance/24` to `30`, screenshots in
  `evidence/mainnet/browser-2026-12-24-2140/`, record `evidence/runs/2026-12-24T21-40-32-137Z-mainnet-browser-advance-PASS.json`).
  Both throwaway wallets were closed back into the owner's wallet: 0.70 USDC as before, 0.13 XLM of fees.
- **Numbers:** the live runs now total 47 real-USDC transactions (43 signed in the wallet) and the mainnet ledger 148
  transactions (130, plus this run's 13 and the 5 that closed its wallets). Claims, README and the proof page's data
  are updated, and `pnpm verify` holds all 12 claims.

## D-072 A wider layout that fills the screen (Dec 24)

The owner found the layout too narrow: on a 1920 px screen the landing page used 1,240 px and the app 1,280 px, with
wide empty margins on both sides.

- The content width is now up to 1,760 px everywhere (`--wide`), and the side margins scale with the window
  (`--gutter`: 16 px on phones, 4% of the width, at most 72 px) instead of fixed 28 to 32 px.
- On the landing page the product frame and the partner ticker go up to 1,440 px, the guarantees grid and the
  calculator to 1,280 px; the FAQ stays at 820 px so its lines stay readable. The pay page's checkout goes to 1,280 px.
- Measured: at 1,440 px the landing content spans the whole window inside its margins and the app page 1,192 px beside
  the sidebar; at 1,920 px, 1,760 px and 1,672 px; at 2,560 px the content stops at 1,760 px and is centred. No page
  scrolls sideways at any width; the 10-page sweep passes on both networks at desktop and phone width.

## D-073 Labels only: no explanatory text in the app or on the landing page (Dec 24)

The owner asked for every page to carry feature names only, no explanations: if a feature is Pay, the page says Pay;
an address is labelled Address, not "Payment address, unique to this invoice".

- **Rule:** headings and labels name the feature in one or two words. No page subtitles, card descriptions, helper
  sentences, eyebrows that explain, or captions under numbers. Kept: numbers, statuses, buttons, form labels, and
  short errors. A button's disabled reason is a few words plus the contract error name where there is one
  (`Locked (FinancingOpen)`), because the browser tests and the contract's error table rely on the name.
- **Safety text is kept, short:** the pay page still blocks an untrusted link with "Don't pay this link" and the
  reason in two or three words; the landing page lists "Unaudited" beside "No admin key". Check details on the lender
  and verify pages appear only when a check fails.
- **What changed:** every page's subtitle; the activity, timeline and overview lines (now figures: `Invoice 52, 4.00
  USDC, fee 0.20, GDLQ…7SFL`); event titles (Issued, Requested, Swept); the lock strip (a word and a figure line);
  the footer tagline; the protocol page (role function lists, no prose columns; error meanings move to hover); the
  proof page's intro paragraphs; the landing page's headlines, step and people lines, calculator captions and the
  FAQ, which is removed. Menu items are Overview, Business, Lender, Activity, Verify, Protocol, Proof, Status. The
  pre-advance checklist labels are Factory, USDC, Terms, Invoice, Payments (RPC), Payments (indexer).
- **Counted:** sentence-length text (five words or more) per page went from 76 to 15 on the landing page, 29 to 14 on
  the overview, 14 to 6 on the business desk, 17 to 5 on the lender desk, 74 to 13 on the protocol page; what is left
  is figures, table rows and footer links.
- **Checked:** typecheck, 78 TypeScript tests, production build, the browser end-to-end on testnet 36 of 36 with the
  new labels (`scripts/tools/live-mainnet.ts` now looks for "Lender", "Not the business" and "No USDC"), the 10-page
  sweep on both networks at desktop and phone width, and the landing motion check.


## D-074 Work pages belong to the connected wallet; the demo lockbox moves to the proof page (Dec 25)

- **Finding (owner):** Overview, Business, Activity and Lender all showed the demo lockbox, so every scripted test and
  live run filled the pages a new user lands on, and a fresh account had no visible place to start.
- **Workspace:** the work pages show the connected wallet's own data. The business's lockbox comes from the factory
  (`lockbox_of(wallet)`); without a wallet, or with a wallet that has no lockbox, Overview, Business and Activity show a
  start screen with three steps: Connect wallet, Create lockbox, Issue invoice. Create lockbox calls `factory.deploy`
  with an advance cap (default 80 %). The lock strip, balance and sidebar lockbox appear only when there is one.
- **Lender:** shows requests and financings that name the connected wallet in every lockbox the indexer follows, USDC
  held for it, and its own history (the table gains a Lockbox column). The demo lockbox's book of all financings is gone
  from this page.
- **Demo lockbox:** its invoices, payments and activity are on the proof page under "Demo lockbox", with links to
  `/invoices/<id>?lockbox=<demo>`. Verify keeps its demo examples. The landing page, footer and status page still read
  the demo lockbox, named explicitly.
- **Indexer:** follows every lockbox the factory deploys (`indexer/src/fleet.ts`): it pages the factory's
  `lockbox_deployed` events from the deploy ledger (or the oldest ledger RPC still keeps), and a request for an unknown
  lockbox makes it check `is_lockbox` and add it at once. Each lockbox has its own SQLite store, ingestor, payment
  status, keeper sweeps and storage upkeep (every 6 hours) under the same keeper key. The demo lockbox keeps its original
  loop and the bare routes; others are at `/l/<lockbox>/…`, and `/lockboxes` lists them. At most 500 lockboxes are
  followed per indexer (`INDEXER_FLEET=off` turns the fleet off).
- **Unverified:** a lockbox deployed while the indexer is down for longer than RPC's retention window (about 7 days on
  testnet) is picked up only when someone opens it; its earlier payments are then outside the indexed history, and
  `/health` for it reports that start ledger, so the pay page and the checklist refuse it as they do any gap.
- **Checked:** typecheck, 80 TypeScript tests (two new: the `/l` routes and the deploy-event decoder), a production
  build, the browser end-to-end on testnet 36 of 36 against the new indexer, a fresh testnet account through the browser
  (start screen on every work page, Create lockbox, first invoice shown Unpaid by the indexer in 16 s, empty lender,
  proof page's demo section, pay page), and the 10-page sweep on both networks at desktop and phone width.

## D-075 A collapsible sidebar, and an unfunded wallet told so before it signs (Dec 25)

- **Sidebar:** a button beside the logo folds the sidebar to a 72 px rail of icons (each with its name on hover) and
  back; the choice is kept per browser (`localStorage`, read after mount so the first render matches the server's).
  Folded, the sync dot and a T / M network switch stay.
- **Finding (owner):** a wallet Stellar has never funded saw "This account doesn't exist on Stellar mainnet yet" only
  after pressing Create lockbox. The account is created by its first XLM, so nothing can be signed before that. The
  create step now checks the account first and shows "Unfunded wallet" with the address: on mainnet "Send 2 XLM to"
  (1 XLM keeps the account, a lockbox deploy cost 0.11 XLM in fees), on testnet a "Get test XLM" button (Friendbot,
  added to the Content-Security-Policy).
- **Checked:** a new testnet keypair in the browser: Unfunded wallet, Get test XLM, Create lockbox, the desk; the
  sidebar folds to 72 px, stays folded after a reload and expands to 248 px; no page errors.

## D-076 Full live end-to-end on both networks after the wallet-scoped app (Dec 25)

- **Offline:** 118 contract tests, clippy and `cargo fmt` clean, typecheck clean, 80 TypeScript tests, all passing.
- **Testnet:** the scripted demo passes (12 transactions, 8 wrong moves refused, invoices 63 and 64); the browser
  end-to-end passes 36 of 36 steps against the hosted backend; a new keypair goes Unfunded wallet, Get test XLM,
  Create lockbox, desk (D-075).
- **Mainnet, real USDC:** the advance run passes 12 of 12 first time through the hosted site (`d9004ac`) with every
  transaction approved in Varial (invoice 10, 0.30 USDC: advanced 0.20 + 0.01 fee, repaid 0.21 by the keeper from the
  client's payment, 0.09 withdrawn). 6 setup and 7 run transactions are in
  `evidence/mainnet/browser-2026-12-24/transactions.json` (receipts `advance/31` to `37`, screenshots in
  `evidence/mainnet/browser-2026-12-25-0904/`, record `evidence/runs/2026-12-25T09-04-07-806Z-mainnet-browser-advance-PASS.json`).
  Both throwaway wallets were closed back into the owner's wallet: 0.70 USDC as before, 0.129 XLM of fees.
- **Numbers:** the live runs now total 54 real-USDC transactions (49 signed in the wallet) and the mainnet ledger 166
  transactions (148, plus this run's 13 and the 5 that closed its wallets). Claims, README and the proof page's data
  are updated, and `pnpm verify` holds all 12 claims.

## D-077 Audit fixes before submission (Dec 25)

A read-only audit of the wallet-scoped app (D-074 to D-076) found one critical issue and several high ones. Fixed:

- **Forged invoice links (critical).** The invoice page took any contract in `?lockbox=` and showed its invoice, QR
  code and payment address. A contract that answers four view calls could put its own address behind the genuine
  domain. A lockbox named in the URL is now shown only after the same check the pay page makes (`is_lockbox`, Circle's
  USDC, `lockbox_of(business)` names it), shared in `web/lib/trust.ts`; otherwise "Don't pay this link". The browser
  end-to-end checks it.
- **Broken quick-start (high).** The README's 4 clicks opened the start screen and named labels that no longer
  exist. They now carry `?lockbox=`, use the current labels (Swept, Pay page) and end on the proof page's demo
  lockbox. The landing page's and the verify page's invoice links carry the lockbox too; the landing page reads the
  demo lockbox's cap.
- **Demo data on a desk after reconnecting (high).** The active lockbox was set in a passive effect, after the desk's
  first reads, and an empty one meant the demo lockbox's routes. It is now set in a layout effect, which runs before
  any page's data effects, and an indexer read with no lockbox fails instead of reading the demo's.
- **Mainnet keeper paying for strangers (high).** Anyone can deploy a lockbox, and the keeper paid sweep fees and
  storage rent for every one the fleet follows. The fleet's sweeps and upkeep are now off on mainnet unless
  `INDEXER_FLEET_KEEPER=on`; `sweep()` is open to anyone, so a lender can trigger their own. Testnet is unchanged.
- **No history gap for a lockbox added on demand (high).** It started at the edge of RPC's window, so payments from
  before it went unseen without a gap being recorded. It now starts at the primary's deploy ledger, the earliest any
  factory lockbox can start, so the ingestor records a gap when that is past retention and the checklist refuses its
  invoices. Unverified: a lockbox added on demand before this change keeps its stored start; every lockbox the hosted
  indexers follow was found from its deploy event, which this doesn't affect.
- **Checked:** typecheck, 80 TypeScript tests, the browser end-to-end on testnet (37 of 37 steps, including the forged
  invoice link), a new keypair through Unfunded wallet, Get test XLM, Create lockbox and the desk.
- **Open (recorded, not fixed):** the lender page's book of acknowledged, never-financed invoices (removed in D-074);
  the fleet runs inside the primary's poll loop, so a large fleet can delay `/ready`; the 500-lockbox limit drops
  later lockboxes; unknown `/l/<id>` requests each cost one RPC check; the lender page polls every followed lockbox;
  the wallet connection is not kept across reloads.

## D-078 The remaining medium audit issues (Dec 25)

The open items of D-077, fixed:

- **Lender book (spec, Lender screen).** The spec's lender screen has "the book of acknowledged, never-financed
  invoices with raw debtor payment history (no score)"; D-074 removed it. The indexer now serves `GET /book`: invoices in
  every followed lockbox that are acknowledged, still Open (a financed invoice ends Settled or Released), not paid and
  not due, soonest due first, each with its debtor's raw record across all lockboxes (payments sent, USDC paid,
  invoices, how many paid in full). The lender page shows it as one card, five rows until "All". Lenders still can't
  pick an invoice to finance: the business names the lender in `request_advance`, so the book is for finding
  businesses and checking debtors, and each row opens the invoice page (behind the factory check of D-077).
- **One request for the lender's desk.** The page read every followed lockbox from the chain every 5 s and every
  lockbox's events every 8 s. `GET /lender/<address>` returns only the lockboxes whose events name that address as
  financier (a request to it or a financing it funded), with their events; the page reads only those from the chain.
  Held USDC needs no separate search: it is only ever held for a lockbox's financier. A request addressed to a lender
  now appears once indexed (one poll) instead of on the next chain read.
- **The fleet in its own loop.** The fleet ran inside the primary's poll, so a large fleet delayed it, and a failing
  primary poll stopped the fleet. It now has its own loop, polls four lockboxes at a time, and `/health` reports
  `fleet: {followed, ready, failing, waiting, max}`.
- **The 500-lockbox limit.** Lockboxes past the limit were logged and forgotten. They are now kept in a waiting list
  (up to 10,000), shown as `waiting` on `/health`, and followed after a restart with a higher `INDEXER_FLEET_MAX`.
- **Unknown `/l/<id>` requests.** Each new made-up id cost one factory view call, and past 10,000 ids the memory of
  them was cleared, letting repeats through. A gate now allows each id once per 10 minutes and at most 30 checks a
  minute in all, and forgets the oldest ids first.
- **Wallet kept across reloads.** The connection lived in page memory. The wallet's id and the public address it gave
  are kept in local storage and restored on load without opening a wallet window; Disconnect clears them. Nothing
  secret is stored, and every signature is still checked against the address and network (`signXdr`). A test keypair
  is restored only where the test hook exists (never on mainnet).
- **Demo accounts in real forms.** The business page prefilled the demo client and demo financier for every wallet,
  so a real invoice could go to the demo client by mistake. They now fill in only for the demo business itself (the
  scripted run).
- **Checked:** 48 indexer tests (new: `/book`, `/lender`, the request gate, the fleet's waiting list and restart) and 36
  core tests; typecheck; the new indexer run locally against testnet (5 followed lockboxes ready, 19 book rows, the demo
  lender's one lockbox); the browser end-to-end against it on testnet, 39 of 39 steps, including a reload that keeps the
  wallet and the book. One earlier run failed at a pre-advance RPC check that passed when run again by hand a minute
  later (a passing RPC error); the rerun passed.
- **Unverified:** the four-at-a-time fleet poll's load on public RPC with hundreds of lockboxes; the hosted fleets have
  six and one.



## D-079 Final audit fixes (Dec 25)

A fourth full audit (contracts, backend, web, ops; four independent reviews) found no critical or high issues. Everything
outside the contracts is fixed below. The contract findings need a redeploy on both networks: real XLM on mainnet, new
contract IDs, and the recorded mainnet evidence (166 transactions, the same-code check, the proof page) would no longer
describe the live contracts. Four days before the deadline that trade is not worth it, so they are documented as limits
and kept for the next redeploy, which needs the owner's go-ahead (AGENTS.md):

- **Other tokens can't be recovered.** Only USDC moves; XLM or another token sent to a lockbox by mistake is stuck. Next
  redeploy: a business-signed `rescue(token, to, amount)` that refuses USDC.
- **Requests don't expire** (already documented). Next: a `valid_until` on `AdvanceRequest`, with a new error code.
- **Held funds need the financier's signature.** If a financier can never sign again, its held USDC stays put. Next:
  claim to a recipient named at advance time.
- **After a clawback, held funds are first come, first served** (D-059). Next: pro-rata `claim`.
- **Events:** `advanced` has no `seq` and `held` no invoice id; the indexer relies on event order within a transaction.
  Next: add both, with the decoder in the same change.
- **Archival upkeep:** no permissionless extend for `Held` entries, a sweep that pays 0 doesn't extend the instance, and
  the factory's `extend` doesn't extend the lockbox code entry. Clients rely on Protocol 23 automatic restore.
- **Reference uniqueness is per lockbox and per exact hash** (README, D-059); the type's doc comment says more than that.
  Changing the comment changes the wasm (doc comments are in the contract spec), so it waits for the redeploy.
- **Every token failure is `TransferFailed` (15),** including a missing signature on the nested transfer.
- **`max_advance_bps` is the business's own cap,** not a protection for the financier (README).

These are listed in the README's limits.

**Scripts and CI:**

- **No accidental mainnet redeploy.** If the recorded lockbox doesn't match the factory's `lockbox_of`, `deploy.sh` stops
  on mainnet unless `--fresh` is given (testnet still redeploys). The `MAINNET_MIN_XLM` floor is checked on every mainnet
  run that spends, not only the first. `demo.sh` never deploys on mainnet; it prints the deploy command instead.
- **USDC price cap.** On mainnet `ensure_usdc` prices the purchase from Horizon's best path and offers it plus 5%,
  capped at `MAINNET_MAX_XLM_PER_USDC` (now 6, was 12 in D-051); a quote above the cap stops the script.
- **Clean clone for Netlify.** `scripts/netlify-clean-clone.sh [--no-fetch] [ref] [dir]` copies only committed files of
  `origin/main` into a new directory with no remote, writes `.build-commit`, and refuses on `.local`, `.env*` (except
  the example), identity files, SQLite files, `.netlify`, any `S…` secret key or an uncommitted file. Before, only a
  written rule kept the mainnet seed phrases in `.local/` out of an upload.
- **Live-run wallet password.** The Varial vault password came from a committed constant. It now comes from
  `LIVE_WALLET_PASSWORD`, or is generated once into `.local/live-password` (mode 600). The pinned extension is copied,
  hash-checked and unpacked into a new temporary directory every run, so a stale or altered unpack is never reused.
- **`pnpm verify` checks the mainnet ledger is complete.** `scripts/tools/ledger-complete.ts` pages Horizon for every
  recorded account and fails on any transaction a project account signed that isn't recorded, except declared ones
  (the one owner payout). Today: 167 signed, 166 recorded, 1 declared.
- **CI:** actions on Node 24 (checkout 7.0.1, setup-node 7.2.0, cache 6.1.0, pnpm/action-setup 6.1.1, pinned by SHA),
  shellcheck on `deploy/*.sh`, and a step that builds with `NEXT_PUBLIC_TEST_WALLET=1` and real mainnet values and
  fails if a mainnet marker reaches the build.
- **Smaller:** `.gitignore` covers SQLite WAL files and `.netlify/`; `.env.example` lists the demo amounts, fleet,
  keeper-budget and archive-RPC variables; `deploy.sh` explains a `.env` without `BUSINESS=`; `demo.sh` no longer crashes
  on an empty status; the proof data names the current app URL.

**Web app:**

- **Cancel.** The business can cancel an invoice from its detail (a Confirm box, then Cancel). Disabled with the reason,
  in contract order: financed before (4), not Open (2), under the open request (12).
- **Sweep and Restore.** Anyone can press Sweep on a lockbox with an active financing and a free balance (the keeper
  skips mainnet fleet lockboxes, D-077, and a "Keeper off" pill says so). An archived invoice shows Restore, which calls
  `extend(id)`; the page no longer fails on one. Restore is unverified on chain: no testnet invoice is archived.
- **The spec's disclosure** is back on the advance form: "All inflows repay the lender first" and "Withdraw X USDC first,
  otherwise it goes to the lender".
- **No double submit.** After an unknown outcome every action button stays locked and follows the transaction until it
  succeeds, fails, or the network's own latest ledger close time passes its time bound (then it says it was not applied).
  Buttons show Preparing, Wallet, Submitting, Confirming; preparing times out after 30 s and the lender's last checklist
  run after 45 s, so a hung indexer shows an error instead of "Signing…" forever.
- **Verify keeps the network,** and a genuine invoice on the other network reads "On Stellar mainnet" (or testnet), not
  forged. `?network=` in a link now lasts for that tab's visit; only the header switch saves the choice.
- **Lighter pages.** The landing and status pages read a build-time summary of the proof data instead of the 248 KB file;
  smooth scrolling loads only on the landing page; GSAP loads when the menu opens; the QR code loads lazily; checkout
  links don't prefetch. Script per page (raw, gzip in brackets): landing 1558 (397) → 1282 (330) KB, pay 1370 (364) →
  1261 (324) KB, with prefetches 1583 → 1284 KB. The Stellar SDK is still loaded on every page: every page reads the chain
  on load.
- **Less polling.** The business desk reads only the rows it shows plus the active and requested invoices; the full list
  for Collected every 60 s, Overview every 20 s, Activity every 15 s (was 5–8 s).
- **Smaller:** the lender desk falls back to the chain for lockboxes it has seen when the indexer is down, and says the
  requests are unknown rather than none; Create lockbox uses the deploy's returned address and keeps looking for 60 s;
  Book and Verify links bring the breadcrumb back to where the user came from; proof screenshots are pinned to the build
  commit; the status page adds the wallet's own lockbox; replay rows are keyboard buttons, the checkout has an h1, the
  activity filter is a button group; CSP images limited to self, data, blob, raw.githubusercontent.com and the wallet
  icons' host; the build refuses an RPC or indexer URL of the other network; the mainnet invoice amount starts empty.

**Indexer, keeper and core:**

- **A pending transaction is judged by the network's clock.** `submit` called a transaction expired when the local
  clock passed its time bound; a slow machine could call a transaction that later landed "expired". It now waits until
  the network's latest ledger close time is past the bound; the local clock is only a late fallback (bound + 180 s),
  which reports it as still pending.
- **History gaps are ranges.** A gap is recorded per ledger range in `history_gaps`, shown on `/health` as
  `historyGaps`. `--backfill-gap [--lockbox C…] [--archive-rpc URL]` (or `INDEXER_ARCHIVE_RPC_URL`) re-reads a range
  from an RPC that still keeps it; `--clear-gap` refuses while a gap is open, `--force-clear-gap` says why it is safe.
  Fleet discovery gaps (factory deploys not seen) are recorded too.
- **The fleet:** requested lockboxes displace idle members when the fleet is full; a member is ready by its lag, not
  only by one successful poll; caught-up lockboxes are read 5 to a `getEvents` call; the fleet's keeper and upkeep run
  in the fleet's own loop.
- **The book counts only what the debtor did.** `/book` counts only acknowledged invoices and payments sent by the
  debtor, and says when the debtor's history is incomplete (`debtorHistory.incomplete`, `beforeCreation`,
  `historyGap`).
- **The keeper's fee budget.** Every fee the keeper key pays counts against caps: per transaction
  (`KEEPER_MAX_TX_FEE_XLM`, 0.1), per UTC day in all (`KEEPER_DAILY_BUDGET_XLM`, 5) and per lockbox's sweeps per day
  (`KEEPER_LOCKBOX_DAILY_XLM`, 0.5). Storage renewals have their own per-transaction cap (`KEEPER_MAX_RENEW_FEE_XLM`, 1;
  rent can cost more than a sweep) and count against the daily total only, so a busy lockbox's sweeps can't leave its
  entries to be archived. The day's spend is kept in the database; `/health` shows `keeperBudget`. Invoices final for
  more than 30 days are no longer renewed. Before, anyone could deploy lockboxes and give the keeper unbounded work.
- **API:** ETags; `Cache-Control: max-age=5` on `/book`, `/lockboxes` and `/lender`; `/lender` is paged (200 by
  default, `X-Total-Count`); the reconciliation cache holds at most 64 lockboxes; the rate limiter's buckets are evicted
  oldest first.
- **Smaller:** `INDEXER_FLEET_MAX` and `KEEPER_MIN_SWEEP` are validated at start-up; burn events are indexed as
  outflows; a landed sweep that paid nothing is recorded as `noop`; an unreadable registry or lockbox file is set aside
  instead of blocking start-up; a `schema_migrations` table; `/flags?order=`; the low-XLM warning uses spendable XLM
  (balance less reserves; 0.5 XLM on mainnet, 4 on testnet); fleet databases are not backed up (documented).
- **Checked:** 113 TypeScript tests (44 core, 69 indexer; new: the checklist run, history gaps, the fleet at scale, the
  fee budget with renewals, the standby); typecheck; the browser end-to-end on testnet, 38 of 38 steps
  (`evidence/testnet/browser-e2e-2026-12-25.log`).
- **Unverified:** Restore (`extend`) on an archived invoice: no testnet invoice is archived. `--backfill-gap` against a
  real archive RPC: it was run only against the public RPC's own window.

## D-080 Fleet load test and a standby indexer (Dec 25)

The two limits left after D-079 were that no one had run the fleet with hundreds of lockboxes, and that each network
had one indexer (one SQLite file, one region) with no failover.

**Load test.** `scripts/tools/fleet-load.ts` (testnet only) funds a fresh account from Friendbot, deploys a separate
factory from the same factory wasm with the demo's lockbox code, creates business accounts 100 per transaction, deploys
one lockbox for each and an invoice in some. It ran with 600 lockboxes and 200 invoices in 7.6 minutes, under factory
`CC7TBEY4…CADE`; the demo's factory is untouched. `scripts/tools/fleet-measure.ts` then reads an indexer's `/health`
every 10 s and times new invoices from confirmation to being served. Against the current indexer, from empty storage:
500 followed (the default limit) and 99 queued; all ready in 19 s; a pass over the 500 in 1.45 s (median) with 100
`getEvents` calls; 12 of 12 new invoices served within 5.1 s; the demo lockbox's poll unchanged at 10 s. Record:
`evidence/testnet/fleet-load-2026-12-25/`. It found one bug, fixed: the pass's call count was summed with
`calls += await …` across concurrent workers and lost their counts.
**Unverified:** mainnet RPC rate limits at ~65 calls a second; a fleet with heavy payment traffic.

**Standby.** An indexer started with `INDEXER_ROLE=standby` and `INDEXER_PEER_URL=<primary>` keeps its own history and
serves the same read-only API. Its keeper (sweeps and storage upkeep, demo lockbox and fleet) stays idle while the
primary is healthy, judged every 30 s from the primary's `/health`: it must answer, be `ready`, run its keeper and not
report `keeperFailingSince`. After `INDEXER_TAKEOVER_SECONDS` (default 180) of failures, confirmed by a check, the
standby's keeper takes over; it hands back at the first healthy check. `/health` shows `role` and `peer`.

- **Why not a shared database:** SQLite is a file on one volume; a second writer needs another database server, a
  second region and its cost. Two independent copies of the history, each rebuilt from the chain, need nothing shared:
  the chain is the source of truth and every read the API serves is derived from it.
- **Why two keepers at once is safe:** `sweep()` decides the recipient and amount from contract state; a second sweep
  in the same window simulates to nothing and is skipped. The cost of a split brain (each thinks the other is down) is
  fees, bounded by each instance's own daily budget, so at most twice the budget. Both use the same keeper key, set by
  reference to the primary's variable on Railway, so the key is set in one place.
- **The web app** takes `INDEXER_STANDBY_URL` (`MAINNET_INDEXER_STANDBY_URL`), validated like `INDEXER_URL` and added
  to the CSP. A read that fails to connect, times out or gets a 5xx from the primary is retried on the standby, and the
  page keeps reading from the standby for 60 s before trying the primary again; a 4xx is an answer and isn't retried.
  The status page shows which endpoint is in use.
- **Hosting:** `lockbox-api-standby` and `lockbox-api-mainnet-standby` on Railway, in EU West (`europe-west4`) while the
  primaries are in US West, each with its own `/data` volume, built from `main` like the primaries.
- **Drill** (`evidence/testnet/failover-2026-12-25/`): locally on testnet, with a 30 s window. The browser test passed
  with both up; the primary was stopped; the standby took over 52 s later; the same browser test passed again on the
  standby alone, its keeper sweeping the client's payment (4.2 USDC, `4322710b…`); the primary was restarted and the
  standby stood down 8 s later. It found one bug, fixed: takeover was measured against the clock, so between checks the
  standby could report itself active without a check that still saw the primary down.
- **Unverified:** a regional outage on Railway; the hosted standbys' takeover (their window is 180 s, and the primaries
  were not stopped). During the window, payments land in the lockbox but wait for a sweep.

## D-081 Fixes from the final review of D-079 and D-080 (Dec 25)

An independent review of the D-079/D-080 commit (`2088470`) found nothing critical. Fixed:

- **Renewals stopped a lockbox's sweeps.** Renewal fees were refused against the daily total only, as D-079 says, but
  recorded against the lockbox's sweep cap: nine renewals of 0.045 XLM used up a lockbox's 0.5 XLM and stopped its
  sweeps for the day, and the keeper reported "skipped", not failing, so the standby would not take over either.
  Renewal spend is now kept under its own key (`renew:<lockbox>`), counted in the day's total only, through one
  `SpendBudget.renew()` used by both the primary's and the fleet's upkeep.
- **Fees of failed transactions weren't counted.** A transaction that fails on-chain still pays its fee. A failed
  sweep now counts at the sweep cap, and a failed or pending renewal at the renewal cap; one refused before sending
  (simulation) counts nothing.
- **The lender's checklist bypassed failover.** It read the indexer with plain `fetch` from a base chosen once. It now
  reads through the same failover as every other request (`checklistIndexer`), keeping each answer's HTTP status.
- **The standby didn't check which indexer it watched.** A peer URL pointing at itself, the other standby or the other
  network looked healthy forever. The peer must now report this network and lockbox and not be a standby; otherwise
  it counts as down (so a keeper still works) and `/health`'s `peer.lastError` says why. `pnpm verify` checks that each
  hosted standby watches its own primary and finds it healthy.
- **Cached events across a switch.** The app's event cache and paged lists use row offsets, which belong to one
  indexer. Both now start over when the page moves between the primary and the standby.
- **"Keeper on" on an idle standby.** A standby's `/health` (and each fleet member's) reports `keeper: "standby"` while
  the primary's keeper does the work; the status page shows "Standby".
- **Verify:** the load-test record must list distinct lockboxes, and the failover record must show the takeover, the
  standby's sweep and the stand-down in that order.
- **Not fixed (low):** the primary and fleet keeper loops share the budget without a lock, so near the cap both can
  pass the check and overshoot the day's total by at most one renewal plus one sweep fee.
- **Checked:** 115 TypeScript tests (44 core, 71 indexer; new: renewal spend kept apart, failed and pending fees,
  the peer's identity); typecheck.
