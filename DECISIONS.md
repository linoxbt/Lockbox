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
