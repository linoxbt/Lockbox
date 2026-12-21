//! Lockbox: programmable invoice collection on Stellar.
//!
//! One lockbox contract per business. Each invoice `id` has its own payment
//! address, the muxed contract address `W(lockbox, id)`. Clients pay it with a
//! plain USDC SAC `transfer`; the ledger credits this contract's balance and
//! the transfer event carries `to_muxed_id = id` for reconciliation.
//!
//! The one rule (spec v2, section 2): while a financing is open, every unit
//! of USDC the lockbox holds goes to the financier, up to principal + fee, no
//! matter which invoice it was paid against. The contract never needs to know
//! who paid what. It only looks at its own balance.
//!
//! A payout the token refuses (the financier removed its USDC trustline or
//! is frozen) is held in the lockbox for the financier instead, still counts
//! as repaid, and is collected later with `claim`. So a financier can never
//! keep a financing open, and the business locked out, by refusing to be
//! paid (D-039). Held USDC is never withdrawable by the business.
//!
//! Not upgradeable. No admin key over funds.
#![no_std]

mod error;
mod events;
pub(crate) mod storage;
mod types;

pub use error::Error;
pub use types::{AdvanceRequest, Financing, Invoice, InvoiceStatus};

use soroban_sdk::{contract, contractimpl, panic_with_error, token, Address, BytesN, Env};

use crate::events::{
    Acknowledged, AdvanceRequested, Advanced, Claimed, Held, InvoiceCancelled, InvoiceCreated, Released, Repaid,
    RequestRevoked, Settled, Swept, Withdrawn,
};
use crate::storage::DataKey;

/// Basis-point denominator for `MaxAdvanceBps`.
pub const BPS_DENOMINATOR: u32 = 10_000;

#[contract]
pub struct Lockbox;

#[contractimpl]
impl Lockbox {
    /// Runs once, at deployment by the factory.
    /// `max_advance_bps` caps principal as a share of the invoice amount.
    pub fn __constructor(env: Env, business: Address, usdc: Address, max_advance_bps: u32) {
        if max_advance_bps > BPS_DENOMINATOR {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        let s = env.storage().instance();
        s.set(&DataKey::Business, &business);
        s.set(&DataKey::Usdc, &usdc);
        s.set(&DataKey::MaxAdvanceBps, &max_advance_bps);
        // Ids start at 1, so W(lockbox, 0) is never a valid invoice address.
        s.set(&DataKey::NextId, &1u64);
        storage::extend_instance(&env);
    }

    // ------------------------------------------------------------ invoices

    /// Registers an invoice and returns its id. Ids are sequential and never
    /// reused. Its payment address is `W(lockbox, id)`. `reference` is the
    /// SHA-256 of the invoice document; no two live invoices share one (D-045).
    pub fn create_invoice(
        env: Env,
        amount: i128,
        due: u64,
        debtor: Address,
        reference: BytesN<32>,
    ) -> Result<u64, Error> {
        storage::business(&env).require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if due <= env.ledger().timestamp() {
            return Err(Error::PastDue);
        }
        // The business can't owe itself, and the lockbox never pays an
        // invoice: either would let the business fake a paying client.
        if debtor == storage::business(&env) || debtor == env.current_contract_address() {
            return Err(Error::InvalidDebtor);
        }
        if storage::reference_taken(&env, &reference) {
            return Err(Error::DuplicateReference);
        }
        let id = storage::next_id(&env);
        storage::set_next_id(&env, id.checked_add(1).expect("invoice id overflow"));
        let invoice = Invoice {
            amount,
            due,
            debtor: debtor.clone(),
            reference: reference.clone(),
            acknowledged: false,
            ever_financed: false,
            status: InvoiceStatus::Open,
        };
        storage::save_invoice(&env, id, &invoice);
        storage::set_reference(&env, &reference, id);
        storage::extend_instance(&env);
        InvoiceCreated { id, amount, due, debtor, reference }.publish(&env);
        Ok(id)
    }

    /// The debtor's notice of assignment: "I will pay invoice `id`, the
    /// document with hash `reference`, to W(lockbox, id)". Naming the
    /// reference makes the debtor's signature cover the document itself, not
    /// just a number (D-045). Calling it again is a no-op.
    pub fn acknowledge(env: Env, id: u64, reference: BytesN<32>) -> Result<(), Error> {
        let mut invoice = storage::load_invoice(&env, id)?;
        invoice.debtor.require_auth();
        if invoice.status != InvoiceStatus::Open {
            return Err(Error::NotOpen);
        }
        if invoice.reference != reference {
            return Err(Error::ReferenceMismatch);
        }
        if invoice.acknowledged {
            return Ok(());
        }
        invoice.acknowledged = true;
        storage::save_invoice(&env, id, &invoice);
        storage::extend_instance(&env);
        Acknowledged { id, debtor: invoice.debtor }.publish(&env);
        Ok(())
    }

    /// Withdraws an invoice that was never financed and is not the subject of
    /// the open advance request.
    pub fn cancel_invoice(env: Env, id: u64) -> Result<(), Error> {
        storage::business(&env).require_auth();
        let mut invoice = storage::load_invoice(&env, id)?;
        if invoice.ever_financed {
            return Err(Error::AlreadyFinanced);
        }
        if invoice.status != InvoiceStatus::Open {
            return Err(Error::NotOpen);
        }
        if storage::pending(&env).is_some_and(|r| r.invoice_id == id) {
            return Err(Error::RequestPending);
        }
        invoice.status = InvoiceStatus::Cancelled;
        storage::save_invoice(&env, id, &invoice);
        storage::remove_reference(&env, &invoice.reference);
        storage::extend_instance(&env);
        InvoiceCancelled { id }.publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ financing

    /// The business asks `financier` to advance `principal` against invoice
    /// `id` for a fixed `fee`. From here until the request is revoked or the
    /// financing closes, `withdraw` is locked: anything paid in after the
    /// financier's pre-advance check stays in the lockbox for them.
    pub fn request_advance(env: Env, id: u64, financier: Address, principal: i128, fee: i128) -> Result<(), Error> {
        let business = storage::business(&env);
        business.require_auth();
        let invoice = storage::load_invoice(&env, id)?;
        check_financeable(&env, &invoice)?;
        if storage::active(&env).is_some() {
            return Err(Error::FinancingOpen);
        }
        if storage::pending(&env).is_some() {
            return Err(Error::RequestPending);
        }
        check_terms(&env, &invoice, principal, fee)?;
        if financier == business || financier == env.current_contract_address() || financier == invoice.debtor {
            return Err(Error::InvalidFinancier);
        }
        let seq = storage::next_request_seq(&env);
        storage::set_pending(
            &env,
            &Some(AdvanceRequest { invoice_id: id, financier: financier.clone(), principal, fee, seq }),
        );
        storage::extend_instance(&env);
        AdvanceRequested { id, financier, principal, fee, seq }.publish(&env);
        Ok(())
    }

    /// Withdraws the open advance request, unlocking `withdraw`.
    pub fn revoke_request(env: Env) -> Result<(), Error> {
        storage::business(&env).require_auth();
        let request = storage::pending(&env).ok_or(Error::NoRequest)?;
        storage::set_pending(&env, &None);
        storage::extend_instance(&env);
        RequestRevoked { id: request.invoice_id, seq: request.seq }.publish(&env);
        Ok(())
    }

    /// The financier named in the open request accepts it. The terms and the
    /// request's `seq` are repeated, so the signature covers exactly the
    /// request the financier checked: not a changed one, and not a later one
    /// with the same terms made after a revoke and withdraw (D-032). The
    /// principal moves financier -> business directly and never touches the
    /// lockbox balance.
    pub fn advance(env: Env, id: u64, principal: i128, fee: i128, seq: u64) -> Result<(), Error> {
        let request = storage::pending(&env).ok_or(Error::NoRequest)?;
        request.financier.require_auth();
        if request.invoice_id != id || request.principal != principal || request.fee != fee || request.seq != seq {
            return Err(Error::RequestMismatch);
        }
        let mut invoice = storage::load_invoice(&env, id)?;
        // Time has passed since the request: check the invoice again.
        check_financeable(&env, &invoice)?;
        if storage::active(&env).is_some() {
            return Err(Error::FinancingOpen); // unreachable while Pending is set; defence in depth
        }

        invoice.ever_financed = true;
        invoice.status = InvoiceStatus::Financed;
        storage::save_invoice(&env, id, &invoice);
        storage::set_active(
            &env,
            &Some(Financing { invoice_id: id, financier: request.financier.clone(), principal, fee, repaid: 0 }),
        );
        storage::set_pending(&env, &None);
        storage::extend_instance(&env);

        transfer(&env, &request.financier, &storage::business(&env), principal)?;
        Advanced { id, financier: request.financier, principal, fee }.publish(&env);
        Ok(())
    }

    /// Permissionless. Pays the lockbox balance to the financier, up to what
    /// is owed. The destination comes from contract state, so any caller can
    /// only make the correct payout happen sooner. Returns the amount paid;
    /// with no open financing or an empty lockbox it does nothing.
    pub fn sweep(env: Env) -> Result<i128, Error> {
        sweep_balance(&env)
    }

    /// The business pays the financier from its own wallet, to close early or
    /// cure a default. The lockbox balance is swept first, then at most what
    /// is still owed is pulled into the lockbox and paid on to the financier
    /// (or held for it, D-039). Returns the amount pulled from the business.
    pub fn repay(env: Env, amount: i128) -> Result<i128, Error> {
        let business = storage::business(&env);
        business.require_auth();
        if storage::active(&env).is_none() {
            return Err(Error::NoActiveFinancing);
        }
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        sweep_balance(&env)?;
        let Some(mut financing) = storage::active(&env) else {
            return Ok(0); // the sweep closed it
        };
        let pull = amount.min(owed_of(&financing));
        // Into the lockbox first: a financier refusing USDC can't block this.
        transfer(&env, &business, &env.current_contract_address(), pull)?;
        pay_financier(&env, &financing.financier, pull)?;
        financing.repaid = financing.repaid.checked_add(pull).expect("repaid overflow");
        let id = financing.invoice_id;
        let repaid = financing.repaid;
        let owed = owed_of(&financing);
        let closed = record_repayment(&env, financing);
        Repaid { id, amount: pull, repaid, owed }.publish(&env);
        if closed {
            Settled { id }.publish(&env);
        }
        Ok(pull)
    }

    /// The financier closes the financing (forgiveness or off-chain
    /// settlement). The lockbox balance is swept to them first (or held for
    /// them if the token refuses, D-039). The invoice ends Released if
    /// anything is still owed, Settled if not.
    pub fn release(env: Env) -> Result<(), Error> {
        let financing = storage::active(&env).ok_or(Error::NoActiveFinancing)?;
        financing.financier.require_auth();
        sweep_balance(&env)?;
        let Some(financing) = storage::active(&env) else {
            return Ok(()); // the sweep repaid it in full: Settled
        };
        let unpaid = owed_of(&financing);
        let id = financing.invoice_id;
        let mut invoice = storage::load_invoice(&env, id)?;
        invoice.status = InvoiceStatus::Released;
        storage::save_invoice(&env, id, &invoice);
        storage::set_active(&env, &None);
        storage::extend_instance(&env);
        Released { id, repaid: financing.repaid, unpaid }.publish(&env);
        Ok(())
    }

    /// The business takes money out of the lockbox. Locked while a financing
    /// or an advance request is open; there is no other outflow path.
    pub fn withdraw(env: Env, to: Address, amount: i128) -> Result<(), Error> {
        storage::business(&env).require_auth();
        if storage::active(&env).is_some() {
            return Err(Error::FinancingOpen);
        }
        if storage::pending(&env).is_some() {
            return Err(Error::RequestPending);
        }
        if amount <= 0 || amount > free_balance(&env) {
            return Err(Error::InvalidAmount); // held USDC is the financier's (D-039)
        }
        storage::extend_instance(&env);
        transfer(&env, &env.current_contract_address(), &to, amount)?;
        Withdrawn { to, amount }.publish(&env);
        Ok(())
    }

    /// The financier collects the USDC held for it after the token refused a
    /// payout (D-039), paid to `to`: its own address, or another of its
    /// choosing if its own can't hold USDC for good. Pays what the lockbox
    /// actually holds, up to the held amount; any rest stays held (an issuer
    /// clawback can leave the lockbox short, D-045). Fails with
    /// TransferFailed, keeping the funds held, if the token refuses, and with
    /// InvalidRecipient if `to` is the lockbox itself (D-050).
    pub fn claim(env: Env, financier: Address, to: Address) -> Result<i128, Error> {
        financier.require_auth();
        if to == env.current_contract_address() {
            return Err(Error::InvalidRecipient);
        }
        let held = storage::held(&env, &financier);
        if held <= 0 {
            return Err(Error::NothingHeld);
        }
        let amount = held.min(usdc_client(&env).balance(&env.current_contract_address()));
        if amount <= 0 {
            return Err(Error::TransferFailed);
        }
        let rest = held.checked_sub(amount).expect("held underflow");
        storage::set_held(&env, &financier, rest);
        storage::extend_instance(&env);
        transfer(&env, &env.current_contract_address(), &to, amount)?;
        Claimed { financier, to, amount, held: rest }.publish(&env);
        Ok(amount)
    }

    // ------------------------------------------------------------ views

    /// USDC held in the lockbox for `financier`, collectable with `claim`.
    pub fn held(env: Env, financier: Address) -> i128 {
        storage::held(&env, &financier)
    }

    /// All USDC held for financiers. The business can withdraw only the
    /// lockbox balance above this.
    pub fn held_total(env: Env) -> i128 {
        storage::held_total(&env)
    }

    /// How far the lockbox's USDC balance is below what it holds for
    /// financiers. Zero unless the issuer clawed USDC back from the lockbox
    /// (D-045); while it is non-zero, nothing is free to sweep or withdraw.
    pub fn shortfall(env: Env) -> i128 {
        let balance = usdc_client(&env).balance(&env.current_contract_address());
        storage::held_total(&env).checked_sub(balance).map_or(0, |s| s.max(0))
    }

    pub fn get_invoice(env: Env, id: u64) -> Result<Invoice, Error> {
        storage::load_invoice(&env, id)
    }

    /// The open financing, if any.
    pub fn get_active(env: Env) -> Option<Financing> {
        storage::active(&env)
    }

    /// The open advance request, if any.
    pub fn get_request(env: Env) -> Option<AdvanceRequest> {
        storage::pending(&env)
    }

    /// principal + fee - repaid of the open financing, or 0 with none open.
    pub fn owed(env: Env) -> i128 {
        storage::active(&env).map_or(0, |f| owed_of(&f))
    }

    pub fn business(env: Env) -> Address {
        storage::business(&env)
    }

    pub fn usdc(env: Env) -> Address {
        storage::usdc(&env)
    }

    pub fn max_advance_bps(env: Env) -> u32 {
        storage::max_advance_bps(&env)
    }

    /// Permissionless upkeep: extends the TTL of the contract instance and of
    /// invoice `id`'s entry, so neither is archived while it still matters.
    /// Anyone (the indexer's keeper, a financier) can pay for it.
    pub fn extend(env: Env, id: u64) -> Result<(), Error> {
        storage::extend_instance(&env);
        if storage::extend_invoice(&env, id) {
            Ok(())
        } else {
            Err(Error::NotFound)
        }
    }

    /// The id the next invoice will get. Ids in `1..next_id()` are issued;
    /// a payment to any other id is an "unknown id" for the indexer.
    pub fn next_id(env: Env) -> u64 {
        storage::next_id(&env)
    }
}

fn usdc_client(env: &Env) -> token::TokenClient<'_> {
    token::TokenClient::new(env, &storage::usdc(env))
}

/// A USDC transfer that fails with the lockbox's own `TransferFailed` when
/// the token refuses it (balance too low, no trustline, account frozen).
/// Letting the token's error escape would be ambiguous: the SAC's codes
/// overlap the lockbox's (its #10 BalanceError would read as our #10
/// RequestMismatch). Returning an error rolls back the whole call (D-033).
fn transfer(env: &Env, from: &Address, to: &Address, amount: i128) -> Result<(), Error> {
    match usdc_client(env).try_transfer(from, to, &amount) {
        Ok(Ok(())) => Ok(()),
        _ => Err(Error::TransferFailed),
    }
}

/// Invoice-level checks shared by `request_advance` and `advance`, in the
/// documented order: AlreadyFinanced, NotOpen, NotAcknowledged, PastDue.
/// (NotFound comes first, from loading the invoice.)
fn check_financeable(env: &Env, invoice: &Invoice) -> Result<(), Error> {
    if invoice.ever_financed {
        return Err(Error::AlreadyFinanced);
    }
    if invoice.status != InvoiceStatus::Open {
        return Err(Error::NotOpen);
    }
    if !invoice.acknowledged {
        return Err(Error::NotAcknowledged);
    }
    if env.ledger().timestamp() >= invoice.due {
        return Err(Error::PastDue);
    }
    Ok(())
}

/// InvalidAmount, then AdvanceTooLarge. Any overflow rejects. Besides the
/// principal cap, principal + fee may not exceed the invoice amount: the
/// financier can never be owed more than the client was billed (D-033).
fn check_terms(env: &Env, invoice: &Invoice, principal: i128, fee: i128) -> Result<(), Error> {
    let Some(total) = principal.checked_add(fee).filter(|_| principal > 0 && fee >= 0) else {
        return Err(Error::InvalidAmount);
    };
    let bps = i128::from(storage::max_advance_bps(env));
    match (principal.checked_mul(i128::from(BPS_DENOMINATOR)), invoice.amount.checked_mul(bps)) {
        (Some(lhs), Some(cap)) if lhs <= cap && total <= invoice.amount => Ok(()),
        _ => Err(Error::AdvanceTooLarge),
    }
}

/// The lockbox's USDC balance minus what is held for financiers, never
/// below zero. It can only go under after an issuer clawback (D-045).
fn free_balance(env: &Env) -> i128 {
    let balance = usdc_client(env).balance(&env.current_contract_address());
    balance.checked_sub(storage::held_total(env)).map_or(0, |free| free.max(0))
}

/// Whether the issuer lets the lockbox's own USDC balance move. A token that
/// can't answer is treated as authorized; its transfer decides.
fn lockbox_authorized(env: &Env) -> bool {
    let sac = token::StellarAssetClient::new(env, &storage::usdc(env));
    !matches!(sac.try_authorized(&env.current_contract_address()), Ok(Ok(false)))
}

/// Pays `amount` from the lockbox to `financier`. If the token refuses
/// because of the financier's account (no trustline, frozen, limit reached),
/// the amount stays in the lockbox, held for the financier, and the payment
/// still counts (D-039). If the lockbox's own balance is frozen, nothing can
/// move and nothing is recorded: TransferFailed rolls the call back (D-045).
fn pay_financier(env: &Env, financier: &Address, amount: i128) -> Result<(), Error> {
    if transfer(env, &env.current_contract_address(), financier, amount).is_ok() {
        return Ok(());
    }
    if !lockbox_authorized(env) {
        return Err(Error::TransferFailed);
    }
    let held = storage::held(env, financier).checked_add(amount).expect("held overflow");
    storage::set_held(env, financier, held);
    Held { financier: financier.clone(), amount, held }.publish(env);
    Ok(())
}

/// The sweep waterfall: min(free balance, owed) to the financier.
fn sweep_balance(env: &Env) -> Result<i128, Error> {
    let Some(mut financing) = storage::active(env) else {
        return Ok(0);
    };
    let pay = free_balance(env).min(owed_of(&financing));
    if pay <= 0 {
        return Ok(0);
    }
    let id = financing.invoice_id;
    // The token is the fixed USDC SAC, so calling it before writing state
    // can't re-enter the lockbox.
    pay_financier(env, &financing.financier, pay)?;
    financing.repaid = financing.repaid.checked_add(pay).expect("repaid overflow");
    let repaid = financing.repaid;
    let owed = owed_of(&financing);
    let closed = record_repayment(env, financing);
    // Keep the financed invoice's entry alive for as long as money flows.
    storage::extend_invoice(env, id);
    Swept { id, paid: pay, repaid, owed }.publish(env);
    if closed {
        Settled { id }.publish(env);
    }
    Ok(pay)
}

/// Stores the new `repaid`. On full repayment it closes the financing and
/// marks the invoice Settled, and returns true so the caller can publish
/// `Settled` after its own event.
fn record_repayment(env: &Env, financing: Financing) -> bool {
    let closed = owed_of(&financing) == 0;
    if closed {
        let id = financing.invoice_id;
        let mut invoice = storage::load_invoice(env, id).expect("financed invoice exists");
        invoice.status = InvoiceStatus::Settled;
        storage::save_invoice(env, id, &invoice);
        storage::set_active(env, &None);
    } else {
        storage::set_active(env, &Some(financing));
    }
    storage::extend_instance(env);
    closed
}

/// What the financier is still owed on `f`. Never negative: `repaid` is
/// capped at principal + fee by every path that increases it.
fn owed_of(f: &Financing) -> i128 {
    f.principal.checked_add(f.fee).and_then(|total| total.checked_sub(f.repaid)).expect("owed overflow")
}

#[cfg(test)]
extern crate std;
#[cfg(test)]
mod test;
