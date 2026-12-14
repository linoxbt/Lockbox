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
//! Not upgradeable. No admin key over funds.
#![no_std]

mod error;
mod events;
mod storage;
mod types;

pub use error::Error;
pub use types::{AdvanceRequest, Financing, Invoice, InvoiceStatus};

use soroban_sdk::{contract, contractimpl, panic_with_error, Address, Env};

use crate::events::{Acknowledged, InvoiceCancelled, InvoiceCreated};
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
    /// reused. Its payment address is `W(lockbox, id)`.
    pub fn create_invoice(env: Env, amount: i128, due: u64, debtor: Address) -> Result<u64, Error> {
        storage::business(&env).require_auth();
        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        if due <= env.ledger().timestamp() {
            return Err(Error::PastDue);
        }
        let id = storage::next_id(&env);
        storage::set_next_id(&env, id.checked_add(1).expect("invoice id overflow"));
        let invoice = Invoice {
            amount,
            due,
            debtor: debtor.clone(),
            acknowledged: false,
            ever_financed: false,
            status: InvoiceStatus::Open,
        };
        storage::save_invoice(&env, id, &invoice);
        storage::extend_instance(&env);
        InvoiceCreated { id, amount, due, debtor }.publish(&env);
        Ok(id)
    }

    /// The debtor's notice of assignment: "I will pay invoice `id` to
    /// W(lockbox, id)". Calling it again is a no-op.
    pub fn acknowledge(env: Env, id: u64) -> Result<(), Error> {
        let mut invoice = storage::load_invoice(&env, id)?;
        invoice.debtor.require_auth();
        if invoice.status != InvoiceStatus::Open {
            return Err(Error::NotOpen);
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
        storage::extend_instance(&env);
        InvoiceCancelled { id }.publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------ views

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

    /// The id the next invoice will get. Ids in `1..next_id()` are issued;
    /// a payment to any other id is an "unknown id" for the indexer.
    pub fn next_id(env: Env) -> u64 {
        storage::next_id(&env)
    }
}

/// What the financier is still owed on `f`. Never negative: `repaid` is
/// capped at principal + fee by every path that increases it.
fn owed_of(f: &Financing) -> i128 {
    f.principal
        .checked_add(f.fee)
        .and_then(|total| total.checked_sub(f.repaid))
        .expect("owed overflow")
}

#[cfg(test)]
extern crate std;
#[cfg(test)]
mod test;
