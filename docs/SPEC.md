> **About this file.** This is the build spec (v2, December 11, 2026) as it was written, kept unchanged. The
> implementation follows it and goes further where reviews and testnet runs found gaps, each recorded in
> [DECISIONS.md](../DECISIONS.md):
>
> - `advance` also repeats the request's sequence number, so a signature covers only the request that was checked (D-032).
> - Errors 13–19 are added after the spec's 1–12, never renumbered: InvalidFinancier, InvalidDebtor, TransferFailed,
>   NothingHeld, DuplicateReference, ReferenceMismatch, InvalidRecipient (D-050).
> - Payouts the token refuses are held for the financier and collected with `claim(financier, to)`, so a financier
>   can't block repayment (D-039, D-045).
> - Invoices carry a document reference that the debtor's acknowledgment must quote (D-045).
> - The pre-advance checklist also requires the indexer's history to cover the invoice, and orders events within a
>   ledger (D-034, D-046).
>
> The [README](../README.md) describes the system as built.

<p class="kicker">STELLAR HACKS: FULL ORBIT - MVP SPEC v2</p>

# Lockbox

<p class="subtitle">Programmable invoice collection on Stellar. Payment flow, contract responsibilities, security implications, the day-one spike, and a build prompt, written before any implementation.</p>

<div class="callout big">The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.</div>

<p class="meta">v2, December 11, 2026. Closes the gaps found in a review of v1 (sections 0 and 1 list them). Everything else from v1 stands. Items tagged <span class="v2">v2</span> are new or changed. Anything marked <b>[verify]</b> must be proven on testnet before code depends on it.</p>

<div class="pagebreak"></div>

## 0. What v2 changes

| # | Gap in v1 | Fix in v2 | Where |
|---|---|---|---|
| 1 | **An invoice that was already paid could still be financed.** The client pays, the business withdraws (allowed: no financing is open), then the business takes an advance on the same invoice. The money that should repay the financier is gone. | The financier screen blocks Advance if any inflow exists for that invoice id or from the invoice's debtor, read from RPC directly as well as from the indexer. Requesting an advance locks withdrawals, so anything paid after the check is swept to the financier. The remaining risk is disclosed. | 2, 3, 4, 6 |
| 2 | **`advance` needed business and financier signatures in one transaction.** In a browser, the second party must sign a Soroban auth entry, which many wallets don't support. | Split into `request_advance` (business signs) and `advance` (financier signs). Each is a normal one-signer transaction with its own hash. `advance` repeats the terms and fails unless they match. | 2, 3 |
| 3 | **The $5,000 demo vs the testnet USDC faucet.** The faucet gives small amounts per request. | Demo amounts are config. Defaults fit the faucet: invoice 10, advance 8, fee 0.20. Spike check 1 measures the faucet. Fallback: a self-issued test asset, listed under "What's mocked". | 5, 6, 7 |
| 4 | **Behaviour left open:** `repay` above owed, `release` outcome, which error fires first, due-date checks, repeat acknowledgment. | Each is defined. `repay` sweeps first and is capped at owed. `release` sweeps first and sets `Released`. Checks run in a fixed order. The due date is enforced. | 3 |
| 5 | **`due` was in unix milliseconds;** Soroban ledger time is seconds. | Unix seconds everywhere. | 3 |
| 6 | **No on-chain "paid".** A paid invoice that was never financed stays `Open` forever. | Two separate statuses: financing status (on-chain) and payment status (from the indexer). The UI shows both. | 3, 6 |
| 7 | **The indexer needs an account to call `sweep()`.** | `deploy.sh` creates and funds a `keeper` identity that holds only XLM for fees. | 7 |
| 8 | **One financing at a time; a balance already in the lockbox goes to the financier.** Neither was visible to the business. | Both stated in the README and shown in the business UI before it requests an advance. | 3, 6 |
| 9 | **Anyone could deploy a lockbox for any business, with any token.** (found while revising) | `factory.deploy` requires the business's auth. USDC is fixed in the factory. One lockbox per business. The financier screen checks the lockbox's origin and token. | 3, 4 |
| 10 | **RPC keeps events only for a limited window** [verify]. (found while revising) | The indexer reads from the deploy ledger, stores its cursor in SQLite, and is the long-term record. | 2, 4 |
| 11 | **Tool versions and the strkey helper name were unconfirmed.** | The spike records the actual versions and helper names in DECISIONS.md; they are pinned in `Cargo.toml` and `package.json`. | 5, 7 |

## 1. Claims from the v1 reviews

Both scope reviews pushed in the same direction: cut everything that makes Lockbox look like a lending app, and prove the W address before building on it. Unchanged from v1:

| Claim | Status | Source / note |
|---|---|---|
| Only SAC `transfer` can send to a W address; `mint`/`transfer_from` won't carry it | Confirmed | CAP-84: a muxed contract destination can only originate from SAC transfer. A mint carries it only when the issuer is the source of a transfer. |
| Event shape: `to` = lockbox C address in topics, `to_muxed_id` (u64) in the data map | Confirmed | CAP-84 reuses CAP-67's convention. `to_muxed_id` is always SCV_U64. |
| A muxed address can't be a storage key | Confirmed | Protocol 30 upgrade guide. Invoices are keyed by the u64 id. |
| Functions that accept W must declare `MuxedAddress` | Confirmed | Protocol 30 guide: a plain `Address` argument rejects a W address. |
| CCTP mint can't land on a W address | Likely true | Follows from CAP-84. CCTP is out of the demo either way. |
| Most wallets and exchanges may not handle W yet | Plausible [verify] | That's why the pay page builds the transfer itself. |
| Failed actions shown "each with a hash" | Partly wrong | A rejected Soroban call fails in simulation and gets no ledger hash. Show the contract error code; prove it in tests. |
| Debtor acknowledgment as a stored signed-message hash | Upgraded | On-chain `acknowledge(id)` with `debtor.require_auth()`, so there is a real tx hash. |

### Scope, final

| In the MVP | Out of the MVP |
|---|---|
| LockboxFactory; one lockbox per business; invoices keyed by u64; a W address per invoice; on-chain debtor acknowledgment; **request_advance + advance as two one-signer steps** <span class="v2">v2</span>; one active financing and one open request per lockbox; permissionless sweep; withdraw lock; direct repay; financier release; USDC SAC transfer events indexed by `to_muxed_id`; payment status from the indexer; financier pre-advance check; three screens (business, payer, financier); tests plus fuzzing; one-command run; README with contract IDs and a hash walkthrough. | CCTP in the demo (optional note: mint to the lockbox C address only). CAP-85 fleet upgrades. Tokens, governance, pools, yield. Credit scoring, KYC. Multi-currency. Secondary marketplace. Mobile app, custom wallet. A mainnet pilot as a requirement (only if a real payer is lined up). |

## 2. Payment flow

```
BUSINESS              LOCKBOX (C...)                       FINANCIER        CLIENT (debtor)
 | create_invoice(amount, due, debtor) -> id=7                |                  |
 | pay-to = W(C..., 7) -------------------------------------------------------->  |
 |                      | <---- acknowledge(7)                       [debtor auth] |
 | request_advance(7, financier, principal, fee)            [business auth]       |
 |   withdraw is now locked (RequestPending)                  |                  |
 |                      |    financier checks: no inflow to id 7, none from debtor |
 |                      | <---- advance(7, principal, fee)  [financier auth]      |
 | <==== USDC principal: financier -> business (direct) =====|                  |
 |                      | <==== SAC transfer(client -> W(C...,7), amount) =======|
 |                      |   event topics [transfer, client, C..., asset]          |
 |                      |   data {amount, to_muxed_id: 7}                          |
 |   INDEXER sees event -> payment status of 7 = Paid -> calls sweep()            |
 |                      | sweep(): balance -> financier until owed = 0           |
 |                      | ====> financier: principal + fee;  invoice 7 Settled    |
 | withdraw(to, rest)   (allowed once no financing and no request is open)        |
```

### The one rule that makes repayment unambiguous

<div class="callout"><b>While a financing is open, every unit of USDC the lockbox holds goes to the financier, up to principal + fee, no matter which invoice it was paid against.</b> That includes anything already sitting in the lockbox when the advance is taken. The contract never needs to know which invoice a payment belongs to. It only needs its own balance. Matching invoices by <code>to_muxed_id</code> is reconciliation for people and the UI, never a security decision. This is how a bank lockbox sweep works.</div>

- **One active financing and at most one open advance request per lockbox (MVP).** No allocation between financiers is ever needed.
- **Two one-signer steps** <span class="v2">v2</span>. The business signs `request_advance` with the terms. The financier signs `advance` with the same terms. Neither party ever signs an auth entry for someone else's transaction, so any wallet in Stellar Wallets Kit works, and the demo gets one tx hash per step.
- **A request locks withdrawals** <span class="v2">v2</span>. From `request_advance` until the request is revoked or the financing closes, the business can't withdraw. A payment that lands after the financier's check stays in the lockbox and is swept to the financier.
- **Advance never touches the lockbox balance.** The principal moves financier to business directly inside `advance`, so it can't be mistaken for an inflow.
- **Sweep is permissionless.** Anyone can call it. The destination is fixed by contract state, so a caller can only cause the correct payout sooner.
- **Native Stellar USDC is the only payment method.** The pay page builds `transfer(from, W, amount)` on the USDC SAC and has the client sign it through Stellar Wallets Kit. It doesn't rely on a wallet understanding W.

### Who decides what

| Component | Responsible for | Never does |
|---|---|---|
| Lockbox contract | Holding funds; invoice registry; acknowledgment; the single-financing and single-request rules; never refinancing an id; sweep waterfall; withdraw lock; all fund movement | Reading events or trusting off-chain data about who paid what |
| Indexer (Node + SQLite) | Reading USDC SAC transfer events to the lockbox from the deploy ledger onward; storing its cursor; matching `to_muxed_id` to invoices; deriving payment status; flagging unknown ids and unattributed inflows; calling `sweep()` from the keeper account | Choosing recipients or amounts. If it lies or goes down, funds stay safe and anyone can sweep. |
| Financier screen <span class="v2">v2</span> | Pre-advance checklist: no inflow to this id and none from this debtor (RPC and indexer), lockbox created by the factory, lockbox `usdc()` equals the known USDC SAC, terms match the request | Enabling Advance when any check fails (the button shows the reason) |
| Pay page | Building the SAC transfer to the W address for the amount still due; showing the W string and QR | Custody |
| Factory | Deploying one lockbox per business, with the business's auth, from a fixed wasm hash and a fixed USDC SAC; mapping business to lockbox | Upgrades (MVP lockboxes are not upgradeable) |

## 3. Contract design

### Storage

```
Instance:   Business: Address           Usdc: Address (USDC SAC)
            NextId: u64                 MaxAdvanceBps: u32 (<= 10000, e.g. 8000)
            Active:  Option<Financing>
            Pending: Option<AdvanceRequest>                                  [v2]
Persistent: Invoice(u64) -> Invoice

Invoice        { amount: i128, due: u64 (unix SECONDS, ledger time) [v2],
                 debtor: Address, acknowledged: bool, ever_financed: bool,
                 status: Open | Financed | Settled | Released [v2] | Cancelled }
Financing      { invoice_id: u64, financier: Address, principal: i128,
                 fee: i128, repaid: i128 }
AdvanceRequest { invoice_id: u64, financier: Address, principal: i128,
                 fee: i128 }                                                  [v2]
```

### Two statuses, never mixed <span class="v2">v2</span>

| Financing status (on-chain, `Invoice.status`) | Payment status (indexer only) |
|---|---|
| **Open**: not financed. May or may not be paid. **Financed**: financing open. **Settled**: financing repaid in full. **Released**: financier closed it with something still owed. **Cancelled**: withdrawn by the business before financing. | Per invoice: **Unpaid / Partial / Paid / Overpaid**, from the sum of inflows with `to_muxed_id = id`. Per lockbox: **unknown id** (payment to an id never issued) and **unattributed** (inflow with no `to_muxed_id`). |

`Settled` and `Released` describe the financing, not whether the client paid. The UI always labels both columns.

### Functions

| Function | Auth | Rules |
|---|---|---|
| `__constructor(business, usdc, max_advance_bps)` | factory | Set once. `max_advance_bps` ≤ 10000 (7). |
| `create_invoice(amount, due, debtor) -> u64` | business | amount > 0 (7); due > now (11). id = NextId++; never reused. |
| `acknowledge(id)` | debtor | Invoice Open (2). Sets `acknowledged`. Calling again is a no-op. This is the notice of assignment: "I will pay invoice id to W(lockbox, id)." |
| `cancel_invoice(id)` | business | Never financed (4); Open (2); not the subject of the open request (12). Sets Cancelled. |
| `request_advance(id, financier, principal, fee)` <span class="v2">v2</span> | business | Runs the advance checks below. Stores `Pending`. From here, withdraw is locked. |
| `revoke_request()` <span class="v2">v2</span> | business | A request is open (9). Clears `Pending`. |
| `advance(id, principal, fee)` <span class="v2">changed</span> | the financier named in `Pending` | A request is open (9) and its id, principal and fee match exactly (10). Re-runs the invoice checks. Transfers principal financier → business. Sets `Active`, `ever_financed`, status Financed. Clears `Pending`. |
| `sweep() -> i128` | anyone | If Active: pay = min(balance, owed) to the financier; repaid += pay; if owed reaches 0, clear Active and set the invoice Settled. Returns pay. With no Active or a zero balance: returns 0, no transfer. |
| `repay(amount) -> i128` <span class="v2">changed</span> | business | Active (8); amount > 0 (7). Runs `sweep()` first, so the lockbox balance is used before the business's wallet. Then transfers min(amount, owed) business → financier from the business's own wallet. Settles if owed reaches 0. Returns the amount pulled. |
| `release()` <span class="v2">changed</span> | financier of Active | Active (8). Runs `sweep()` first, then clears Active. The invoice becomes Released if anything is still owed, otherwise Settled. |
| `withdraw(to, amount)` | business | No Active (5); no open request (12); 0 < amount ≤ balance (7). |
| `get_invoice(id)`, `get_active()`, `get_request()`, `owed()`, `business()`, `usdc()` | none | Views for the UI and indexer. `owed()` = principal + fee − repaid, or 0 with no Active. |

### Check order <span class="v2">v2</span>

Checks run in a fixed order, so each test and each live demo rejection hits exactly the error it names.

- `request_advance`: **1** NotFound → **4** AlreadyFinanced → **2** NotOpen → **3** NotAcknowledged → **11** PastDue → **5** FinancingOpen → **12** RequestPending → **7** InvalidAmount (principal ≤ 0 or fee < 0) → **6** AdvanceTooLarge (principal × 10000 > amount × MaxAdvanceBps, checked math).
- `advance`: **9** NoRequest → **10** RequestMismatch → then the invoice checks 1, 4, 2, 3, 11 again, since time has passed since the request.

### Errors (stable codes for UI and README)

Codes 1 to 8 are unchanged from v1. 9 to 12 are new.

| Code | Name | Raised by |
|---|---|---|
| 1 | NotFound | any call with an id never issued |
| 2 | NotOpen | acknowledge, cancel, request, advance on a non-Open invoice |
| 3 | NotAcknowledged | request_advance / advance before acknowledgment |
| 4 | AlreadyFinanced | request / advance / cancel on an invoice that was ever financed |
| 5 | FinancingOpen | request_advance or withdraw while a financing is open |
| 6 | AdvanceTooLarge | principal above amount × MaxAdvanceBps |
| 7 | InvalidAmount | amount ≤ 0, fee < 0, withdraw above balance, bps > 10000 |
| 8 | NoActiveFinancing | repay / release with nothing open |
| 9 | NoRequest <span class="v2">v2</span> | advance / revoke_request with no open request |
| 10 | RequestMismatch <span class="v2">v2</span> | advance with an id, principal or fee different from the request |
| 11 | PastDue <span class="v2">v2</span> | create_invoice with due ≤ now; request / advance at or after due |
| 12 | RequestPending <span class="v2">v2</span> | withdraw, a second request, or cancelling the requested invoice while a request is open |

Factory errors: **1** AlreadyDeployed (this business already has a lockbox).

Auth failures (wrong caller) are host errors, not contract codes. The UI shows them as "not authorized".

### Events <span class="v2">v2</span>

`invoice_created(id, amount, due, debtor)`, `acknowledged(id)`, `invoice_cancelled(id)`, `advance_requested(id, financier, principal, fee)`, `request_revoked(id)`, `advanced(id, financier, principal, fee)`, `swept(id, paid, repaid, owed)`, `repaid(id, amount)`, `settled(id)`, `released(id, repaid, unpaid)`, `withdrawn(to, amount)`.

### Factory <span class="v2">v2</span>

- `__constructor(lockbox_wasm_hash, usdc)`: both fixed for the factory's life.
- `deploy(business, max_advance_bps) -> Address`: `business.require_auth()`; fails with AlreadyDeployed if the business already has one; salt is derived from the business address, so the lockbox address is deterministic.
- `lockbox_of(business) -> Option<Address>` and `is_lockbox(address) -> bool` for the financier's origin check.

### Design choices to state in the README

- **Unrelated payments during a financing go to the financier,** including anything already in the lockbox when the advance is taken. The business UI shows the current balance and says "withdraw this first or it goes to the financier" before the business requests an advance.
- **Requesting an advance locks withdrawals** until the request is revoked or the financing closes. That's what makes the financier's pre-advance check hold.
- **One financing and one request at a time per lockbox.** Other invoices can't be financed until the current financing closes. That's fine for an MVP; a later version could split balances per financier.
- **Default handling:** the contract has no liquidation. Past the due date the lock simply stays. Inflows keep repaying the financier, and the business can cure with `repay()`. Recourse beyond that is off-chain.
- **Fee is fixed at advance time** (no interest accrual, no oracle, no time math).
- **On-chain status tracks the financing; payment status comes from the indexer.** A paid invoice that was never financed stays Open on-chain.
- **Not upgradeable in the MVP.** No admin key over funds. The factory only deploys.

## 4. Security implications

| Risk | What happens | Mitigation in MVP |
|---|---|---|
| Business tells the client to pay a different address | Collections bypass the lockbox | On-chain acknowledgment ties the debtor to W(lockbox, id). Enforcement past that is legal and off-chain. Say so honestly. |
| **Invoice already paid and withdrawn before financing** <span class="v2">v2</span> | Financier advances against money that's gone and is never repaid | Financier screen disables Advance if any inflow exists with `to_muxed_id = id` or from the invoice's debtor address, checked against RPC directly as well as the indexer. `request_advance` locks withdraw, so payments arriving after the check are swept to the financier. **Residual:** payments from another account of the debtor, or older than the indexer's history. Disclose in the README. |
| Same invoice financed twice | Double-financing fraud | `ever_financed` flag per id plus a single Active financing. Tested. |
| **Terms changed between request and advance** <span class="v2">v2</span> | Financier signs terms they didn't agree to | `advance` repeats id, principal and fee and fails with RequestMismatch unless they match the stored request exactly. |
| Business drains the lockbox mid-financing | Financier unpaid | Withdraw blocked while a financing or request is open. No other outflow path exists: sweep, repay and release only ever pay the financier. |
| **Fake or squatted lockbox** <span class="v2">v2</span> | Someone deploys a "lockbox" for a business they don't control, or with a fake token | `factory.deploy` requires business auth; USDC is fixed in the factory; one lockbox per business. The financier screen checks `is_lockbox` on the factory and that `usdc()` equals the known USDC SAC. |
| Indexer bug, lie or downtime | Wrong UI state | Indexer has no power over funds. `sweep()` is permissionless and balance-based. The keeper key holds only XLM for fees. |
| **Event history lost** <span class="v2">v2</span> | RPC only keeps recent events [verify the window] | Indexer runs from the deploy ledger and keeps its cursor in SQLite as the long-term record. If it falls behind past the window, reconciliation has gaps; funds are still safe. |
| Payment to an id never issued, or overpayment | Funds land in the lockbox | Credited to the balance, swept by the same rule, flagged "unknown id" or "Overpaid" by the indexer. |
| Payer uses `transfer_from` or another path | No `to_muxed_id` in the event | Funds are still safe (balance-based). Reconciliation marks it "unattributed". The pay page always uses `transfer`. |
| USDC issuer controls (clawback, freeze) | Issuer can move or freeze funds | Disclose. Check the testnet USDC issuer and flags on day one. |
| State expiry (TTL) | Invoice entries archived | Extend TTL on every write, for both persistent invoices and instance storage. |
| Arithmetic | Overflow in fee or owed | i128 with checked ops. Fuzz the invariants in section 6. |
| Smart-account kits unaudited | n/a | Not used. Plain G accounts via Stellar Wallets Kit. |

<p class="small">Testnet only, small value. No mainnet funds unless a real pilot payer is lined up, and then capped. All G accounts that send or receive USDC (business, financier, client) need a USDC trustline; the lockbox C address does not.</p>

## 5. Day-one spike: go/no-go

Do this in a throwaway scratch folder, not the submission repo (only work done Dec 14-29 is scored). Nothing else gets built until all checks pass.

| # | Check | Pass when |
|---|---|---|
| 1 | Fund three testnet G accounts (client, financier, business) with XLM and USDC trustlines. Get testnet USDC; note its SAC contract ID, issuer flags, **and how much the faucet gives per request and how often** <span class="v2">v2</span>. | Client holds ≥ 10 USDC and financier ≥ 12 USDC (the demo defaults). [verify] the faucet path and limit |
| 2 | Deploy any trivial contract to get a C address. Encode W(C, 7) with JS SDK 17.4.0. Record the exact strkey helper name in DECISIONS.md. | A W... string that decodes back to (C, 7) |
| 3 | `stellar contract invoke --id <USDC_SAC> -- transfer --from A --to W... --amount 50000000` (CLI 30.0.1). | Tx succeeds. [verify] the CLI accepts W |
| 4 | RPC `getEvents` on the USDC SAC for that ledger. Record the RPC's event retention window <span class="v2">v2</span>. | topics = [transfer, A, C, asset]; data map has amount and `to_muxed_id = 7` (u64) |
| 5 | SAC `balance(C)`. | Equals the amount sent |
| 6 | Build the same transfer in a browser page and sign it with Stellar Wallets Kit. | Signed and confirmed from the browser |
| 7 | Minimal Rust contract with `fn f(to: MuxedAddress)` in SDK 30.0.0 tests. | Compiles; the test can pass a muxed address |

<div class="callout warn"><b>If check 3 or 4 fails, stop.</b> The fallback is a <code>pay(id, amount)</code> contract function. That still works but loses the "plain address" story, so re-pitch before building. If only 6 fails, ship the CLI and SDK path and record the wallet gap in the README. <span class="v2">v2</span> <b>If the faucet can't cover check 1:</b> issue a test asset from a demo issuer, wrap it with <code>stellar contract asset deploy</code>, and use that SAC. The event shape is the same. List it under "What's mocked".</div>

<span class="v2">v2</span> Record the exact versions installed (rustc, soroban-sdk, Stellar CLI, JS SDK, Stellar Wallets Kit) in DECISIONS.md and pin them in `Cargo.toml` and `package.json`.

## 6. Tests, screens and the demo

### Contract tests (soroban-sdk testutils)

- **Happy path:** create, acknowledge, request_advance, advance, client transfer to the muxed address, sweep. The financier gets principal + fee, Active is cleared, the invoice is Settled, and withdraw works.
- **Partial payments:** three inflows, three sweeps; repaid accumulates correctly and never exceeds owed.
- **Every error code, 1 to 12,** each reached through the documented check order. These include:
  - a second request on the same id after settlement (4);
  - a request while another financing is open (5);
  - withdraw while a financing is open (5);
  - withdraw while a request is open (12);
  - advance with no request (9);
  - advance with different terms (10);
  - a request at or after the due date (11);
  - a request above the cap (6).
- **Balances during a financing:** an unrelated inflow during a financing goes to the financier. So does a balance that was already in the lockbox at advance time. A stray inflow with no financing open can be withdrawn.
- **repay:** sweeps first, is capped at owed, and returns the amount pulled. A repay larger than owed pulls only what's owed.
- **release:** sweeps first; gives Released when something is still owed and Settled when nothing is.
- **Wrong callers** are rejected on every authorized function.
- **Factory:** requires the business's auth; a second deploy for the same business fails (AlreadyDeployed); the lockbox's `usdc()` equals the factory's.
- **Fuzz (proptest):** random sequences of inflows, sweeps, repays and at most one release, starting from a random pre-existing balance. Invariants:
  - the financier never receives more than principal + fee;
  - without a release, after a final sweep, the financier receives exactly min(pre-existing balance + inflows + repay amounts, principal + fee);
  - the lockbox never pays out more than it has received;
  - withdraw never succeeds while a financing or a request is open.

### Three screens

| Business | Payer | Financier |
|---|---|---|
| Create invoice. See the W address and QR. Per invoice, **financing status and payment status** side by side, plus acknowledgment. Request an advance: the form shows the terms, the rule "all inflows repay the financier first", and the current lockbox balance with "withdraw this first or it goes to the financier". Revoke the request. Balance. Withdraw (disabled with the reason: FinancingOpen or RequestPending). Other invoices show "lockbox busy" while a financing is open. | Invoice page from a link: amount, due date, business name, the W string and QR, the amount already paid (from the indexer). Acknowledge button. Pay button that builds the SAC transfer to W for the amount still due. Tx hash on success. | Requests addressed to you, plus the book of acknowledged, never-financed invoices with raw debtor payment history (no score). **Pre-advance checklist:** no inflow to this id; none from this debtor; lockbox created by the factory; USDC matches; terms match. Advance is disabled with the reason if any check fails. Advance signs one transaction with the exact terms. Live owed / repaid, links to every sweep tx, and Release. |

### How rejections show up

A call that violates a contract rule fails in simulation, so there's usually no ledger hash to show. The demo shows the contract's error code and name (e.g. `Error(Contract, #4) AlreadyFinanced`) live in the UI, and the README links the test that proves each one. On-chain failed transactions would need a hand-built footprint: optional, and not worth the risk in 15 days.

### The demo (under 3 minutes) <span class="v2">v2 amounts</span>

Amounts are config (`.env`); the defaults below fit the testnet faucet. Real testnet USDC throughout.

- The business creates a **10 USDC** invoice and gets its W address.
- The client acknowledges on-chain (tx hash).
- The business requests an advance of **8 USDC + 0.20 fee** (tx hash). Withdraw now shows "locked: request pending".
- The financier's checklist is all green. The financier advances 8 USDC and the business balance updates (tx hash).
- The client pays 10 USDC with a plain SAC transfer to the W address (tx hash). Stellar Expert shows `to_muxed_id` = invoice id.
- Sweep: the financier receives **8.20** (tx hash). The lockbox shows **1.80**, which the business withdraws (tx hash).
- Live rejections:
  - Request an advance on the same invoice again: AlreadyFinanced.
  - Open a financing on a second invoice (5 / 4 / 0.10), then try to withdraw: FinancingOpen.

The client needs 10 USDC and the financier 12 USDC in total.

## 7. Repo, run, plan

### Stack (versions from the hackathon Resources tab, pinned to what the spike records)

Rust + soroban-sdk 30.0.0; Stellar CLI 30.0.1; @stellar/stellar-sdk 17.4.0 on Node 22.12+; Next.js + Stellar Wallets Kit; indexer in Node with SQLite using RPC `getEvents`; testnet only.

```
lockbox/
  contracts/factory/   contracts/lockbox/   (tests + fuzz)
  indexer/             (getEvents -> sqlite -> payment status -> sweep keeper)
  web/                 (business, pay/[lockbox]/[id], financier)
  scripts/spike.sh  scripts/deploy.sh  scripts/demo.sh (prints every tx hash)
  README.md  AGENTS.md  DEPLOYMENTS.md (contract IDs, network)  DECISIONS.md
  .env.example         (amounts, RPC URL, USDC SAC; never secrets in git)

one command:  pnpm i && pnpm demo     # or: docker compose up
```

<span class="v2">v2</span> `deploy.sh`:
1. Creates and friendbot-funds the `business`, `financier`, `client` and `keeper` identities.
2. Adds USDC trustlines for the first three.
3. Deploys the factory with the USDC SAC and deploys the business's lockbox through it.
4. Writes DEPLOYMENTS.md and a local, gitignored `.env`.

The keeper holds XLM only; the indexer uses it to call `sweep()`, simulating first and skipping when the payout would be 0.

### README must open with

<div class="callout big">The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.</div>

Then:
- the contract IDs;
- the full hash walkthrough from `scripts/demo.sh`;
- the error-code table (1 to 12);
- the design choices from section 3;
- the residual risks from section 4;
- a "What's mocked" list: testnet USDC (or the self-issued fallback), demo amounts sized to the faucet, demo financier and business accounts, fixed fee, no legal assignment beyond the on-chain acknowledgment.

### Plan, Dec 14-29

| Dates | Work | Exit criterion |
|---|---|---|
| Dec 14 | Re-run the spike in the repo as `scripts/spike.sh`; record versions, helper names, faucet limit and RPC retention in DECISIONS.md | All 7 checks pass |
| Dec 15-18 | Lockbox (with request_advance / advance) + factory contracts, unit tests for all 12 errors, fuzz | All tests green; deployed to testnet |
| Dec 19-21 | Indexer with payment status + keeper; `demo.sh` end to end from the CLI | Full flow runs headless with hashes printed |
| Dec 22-25 | Three screens, pay page with Wallets Kit, financier checklist | Demo runs in the browser |
| Dec 26-27 | README, AGENTS.md, DEPLOYMENTS.md, DECISIONS.md, error table, optional video | A fresh clone runs with one command |
| Dec 28 | Buffer; optional real pilot invoice | - |
| Dec 29 | Submit by early afternoon Lagos time (deadline 21:00 Lagos / 20:00 UTC) | Submitted |

<p class="small">Sources: CAP-67 and CAP-84 (stellar-protocol); Stellar Protocol 30 "Bell" upgrade guide; developers.stellar.org Cross-Chain USDC Transfers with CCTP; Full Orbit Details, Resources and Rules tabs on DoraHacks.</p>

## 8. Build prompt (paste into your coding agent on Dec 14)

```
Build LOCKBOX: programmable invoice collection on Stellar testnet.
Positioning: collection infrastructure, NOT a lending protocol.
Versions: soroban-sdk 30.0.0, stellar CLI 30.0.1, @stellar/stellar-sdk
17.4.0, Node >= 22.12, Next.js, Stellar Wallets Kit. Testnet only. USDC only.
Pin the versions the spike records. Document every assumption in
DECISIONS.md instead of making it silently.

STEP 0 (blocking): scripts/spike.sh proves: USDC SAC transfer from a G
account to a W address (muxed contract address = lockbox C + u64 id)
succeeds; RPC getEvents shows topics [transfer, from, C, asset] and data
map {amount, to_muxed_id:u64}; SAC balance(C) increases. Also record: the
strkey helper name, the faucet amount/limit, the RPC event retention
window, installed versions. If the transfer or event check fails, STOP and
report. Do not work around it silently. If the faucet can't fund the demo
(client 10, financier 12 USDC), use a self-issued test asset wrapped as a
SAC and note it as mocked.

CONTRACT lockbox (one per business, deployed by factory, not upgradeable):
- storage: instance Business, Usdc, NextId:u64, MaxAdvanceBps:u32 (<=10000),
  Active:Option<Financing>, Pending:Option<AdvanceRequest>; persistent
  Invoice(u64). Never use a MuxedAddress as a storage key. Extend TTL on
  every write (persistent and instance). due is unix SECONDS.
- Invoice.status: Open | Financed | Settled | Released | Cancelled.
  It tracks financing only; payment status is computed by the indexer.
- create_invoice(amount,due,debtor)->u64 [business]: amount>0, due>now.
- acknowledge(id) [debtor.require_auth]: Open; repeat call is a no-op.
- cancel_invoice(id) [business]: never financed, Open, not requested.
- request_advance(id,financier,principal,fee) [business]: check order
  NotFound, AlreadyFinanced, NotOpen, NotAcknowledged, PastDue,
  FinancingOpen, RequestPending, InvalidAmount (principal<=0 or fee<0),
  AdvanceTooLarge (principal*10000 > amount*MaxAdvanceBps). Sets Pending.
- revoke_request() [business]: NoRequest if none. Clears Pending.
- advance(id,principal,fee) [Pending.financier.require_auth]: NoRequest,
  RequestMismatch unless id/principal/fee equal Pending; re-check
  NotFound, AlreadyFinanced, NotOpen, NotAcknowledged, PastDue; transfer
  principal financier->business directly; set Active, ever_financed,
  Financed; clear Pending.
- sweep()->i128 [permissionless]: if Active, pay min(balance, owed) to
  financier, repaid+=pay; if owed==0 clear Active, invoice Settled.
  No Active or zero balance: return 0, no transfer.
- repay(amount)->i128 [business]: NoActiveFinancing, InvalidAmount; run
  sweep first; then transfer min(amount, owed) business->financier;
  settle if owed==0; return amount pulled.
- release() [Active.financier]: NoActiveFinancing; run sweep first; clear
  Active; invoice Released if owed>0 else Settled.
- withdraw(to,amount) [business]: FinancingOpen if Active; RequestPending
  if Pending; InvalidAmount unless 0<amount<=balance.
- views: get_invoice, get_active, get_request, owed, business, usdc.
- errors: 1 NotFound 2 NotOpen 3 NotAcknowledged 4 AlreadyFinanced
  5 FinancingOpen 6 AdvanceTooLarge 7 InvalidAmount 8 NoActiveFinancing
  9 NoRequest 10 RequestMismatch 11 PastDue 12 RequestPending
- checked i128 math; events: invoice_created, acknowledged,
  invoice_cancelled, advance_requested, request_revoked, advanced, swept,
  repaid, settled, released, withdrawn.

CONTRACT factory: constructor(lockbox_wasm_hash, usdc) fixed for life;
deploy(business,max_bps)->Address [business.require_auth], error 1
AlreadyDeployed, salt from business; lockbox_of(business);
is_lockbox(address).

TESTS: happy path; partial payments; every error code 1-12 via the check
order; unrelated inflow AND pre-existing balance during financing go to
financier; stray inflow with no financing is withdrawable; repay sweeps
first and caps at owed; release -> Released/Settled; wrong callers
rejected; factory auth + AlreadyDeployed. proptest invariants: financier
never receives > principal+fee; with no release, after a final sweep
financier receives exactly min(pre-existing + inflows + repay amounts,
principal+fee); lockbox never pays out more than it received; withdraw
never succeeds while Active or Pending.

INDEXER: from the lockbox deploy ledger, poll getEvents on the USDC SAC
filtered to the lockbox C address; persist cursor in SQLite; record
amount, from, to_muxed_id; compute payment status per invoice (Unpaid /
Partial / Paid / Overpaid); flag unknown ids and unattributed inflows;
when Active, simulate sweep() and submit it from the keeper account if
it would pay > 0. It must never choose recipients or amounts.

WEB: /business (create, W + QR, financing status AND payment status,
request advance showing the rule 'all inflows repay the financier first'
and the current balance with 'withdraw this first or it goes to the
financier', revoke, withdraw disabled with reason), /pay/[lockbox]/[id]
(acknowledge; pay = build SAC transfer to W for the amount still due and
sign via Wallets Kit; never rely on the wallet parsing W), /financier
(requests to you + book of acknowledged unfinanced invoices with raw
debtor payment history; pre-advance checklist: no inflow to this id and
none from this debtor via RPC AND indexer, factory.is_lockbox, usdc()
matches, terms match -> Advance disabled with reason otherwise; advance;
owed/repaid; sweep links; release). Show contract error names on
rejection. Every action is a one-signer transaction.

DELIVERY: scripts/deploy.sh (creates + funds business, financier, client,
keeper; trustlines; factory; lockbox; writes DEPLOYMENTS.md and a
gitignored .env), scripts/demo.sh (amounts from .env, defaults
10/8/0.20 and 5/4/0.10; prints every tx hash), README opening with:
'The client pays a normal Stellar address. The lender is repaid from
that address before the business can touch the money.' + contract IDs,
hash walkthrough, error table 1-12, design choices, residual risks,
What's mocked. AGENTS.md with one run command. No CCTP, no tokens, no
pools, no scoring, no KYC, no custom wallet.
```
