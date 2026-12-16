//! Storage layout (spec v2, section 3).
//!
//! Instance storage holds the small, always-needed state and shares one TTL
//! with the contract instance. Each invoice is its own persistent entry keyed
//! by its u64 id; a muxed address is never used as a key.

use soroban_sdk::{contracttype, Address, BytesN, Env};

use crate::error::Error;
use crate::types::{AdvanceRequest, Financing, Invoice};

#[contracttype]
#[derive(Clone)]
pub enum DataKey {
    // instance
    Business,
    Usdc,
    NextId,
    MaxAdvanceBps,
    Active,
    Pending,
    /// Sequence number of the last advance request (D-032).
    RequestSeq,
    /// Total USDC in the lockbox held for financiers whose payout the token
    /// refused (D-039). Never withdrawable by the business.
    HeldTotal,
    // persistent
    Invoice(u64),
    /// USDC held for one financier, collected with `claim` (D-039).
    Held(Address),
    /// The id of the live invoice using a reference (D-045).
    Reference(BytesN<32>),
}

/// ~5 s ledgers.
const DAY_IN_LEDGERS: u32 = 17_280;
/// Every write extends the touched entries to ~120 days once they fall under
/// ~30 days. 120 days stays below testnet's maximum entry TTL (see DECISIONS.md).
pub const TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
pub const TTL_EXTEND_TO: u32 = 120 * DAY_IN_LEDGERS;

pub fn extend_instance(env: &Env) {
    env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
}

pub fn business(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Business).unwrap()
}

pub fn usdc(env: &Env) -> Address {
    env.storage().instance().get(&DataKey::Usdc).unwrap()
}

pub fn max_advance_bps(env: &Env) -> u32 {
    env.storage().instance().get(&DataKey::MaxAdvanceBps).unwrap()
}

pub fn next_id(env: &Env) -> u64 {
    env.storage().instance().get(&DataKey::NextId).unwrap()
}

pub fn set_next_id(env: &Env, id: u64) {
    env.storage().instance().set(&DataKey::NextId, &id);
}

pub fn active(env: &Env) -> Option<Financing> {
    env.storage().instance().get(&DataKey::Active)
}

pub fn set_active(env: &Env, f: &Option<Financing>) {
    match f {
        Some(f) => env.storage().instance().set(&DataKey::Active, f),
        None => env.storage().instance().remove(&DataKey::Active),
    }
}

pub fn pending(env: &Env) -> Option<AdvanceRequest> {
    env.storage().instance().get(&DataKey::Pending)
}

pub fn set_pending(env: &Env, r: &Option<AdvanceRequest>) {
    match r {
        Some(r) => env.storage().instance().set(&DataKey::Pending, r),
        None => env.storage().instance().remove(&DataKey::Pending),
    }
}

/// Issues the next request sequence number.
pub fn next_request_seq(env: &Env) -> u64 {
    let seq: u64 = env.storage().instance().get(&DataKey::RequestSeq).unwrap_or(0);
    let seq = seq.checked_add(1).expect("request seq overflow");
    env.storage().instance().set(&DataKey::RequestSeq, &seq);
    seq
}

pub fn invoice(env: &Env, id: u64) -> Option<Invoice> {
    env.storage().persistent().get(&DataKey::Invoice(id))
}

/// Loads an invoice or fails with `NotFound`.
pub fn load_invoice(env: &Env, id: u64) -> Result<Invoice, Error> {
    invoice(env, id).ok_or(Error::NotFound)
}

pub fn save_invoice(env: &Env, id: u64, inv: &Invoice) {
    let key = DataKey::Invoice(id);
    env.storage().persistent().set(&key, inv);
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// True if a live (not cancelled) invoice already uses `reference`.
pub fn reference_taken(env: &Env, reference: &BytesN<32>) -> bool {
    env.storage().persistent().has(&DataKey::Reference(reference.clone()))
}

pub fn set_reference(env: &Env, reference: &BytesN<32>, id: u64) {
    let key = DataKey::Reference(reference.clone());
    env.storage().persistent().set(&key, &id);
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

/// Frees a cancelled invoice's reference for a corrected reissue.
pub fn remove_reference(env: &Env, reference: &BytesN<32>) {
    env.storage().persistent().remove(&DataKey::Reference(reference.clone()));
}

/// Extends an invoice entry's TTL without writing it. Returns false if the
/// id was never issued.
pub fn extend_invoice(env: &Env, id: u64) -> bool {
    let key = DataKey::Invoice(id);
    let Some(inv) = invoice(env, id) else {
        return false;
    };
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    let rkey = DataKey::Reference(inv.reference);
    if env.storage().persistent().has(&rkey) {
        env.storage().persistent().extend_ttl(&rkey, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
    true
}

pub fn held_total(env: &Env) -> i128 {
    env.storage().instance().get(&DataKey::HeldTotal).unwrap_or(0)
}

pub fn held(env: &Env, financier: &Address) -> i128 {
    env.storage().persistent().get(&DataKey::Held(financier.clone())).unwrap_or(0)
}

/// Sets what is held for `financier` and moves the total by the difference.
pub fn set_held(env: &Env, financier: &Address, amount: i128) {
    let key = DataKey::Held(financier.clone());
    let before = held(env, financier);
    let total = held_total(env).checked_sub(before).and_then(|t| t.checked_add(amount)).expect("held overflow");
    if amount == 0 {
        env.storage().persistent().remove(&key);
    } else {
        env.storage().persistent().set(&key, &amount);
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    }
    env.storage().instance().set(&DataKey::HeldTotal, &total);
}
