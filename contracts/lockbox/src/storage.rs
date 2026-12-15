//! Storage layout (spec v2, section 3).
//!
//! Instance storage holds the small, always-needed state and shares one TTL
//! with the contract instance. Each invoice is its own persistent entry keyed
//! by its u64 id; a muxed address is never used as a key.

use soroban_sdk::{contracttype, Address, Env};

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
    // persistent
    Invoice(u64),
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

/// Extends an invoice entry's TTL without writing it. Returns false if the
/// id was never issued.
pub fn extend_invoice(env: &Env, id: u64) -> bool {
    let key = DataKey::Invoice(id);
    if !env.storage().persistent().has(&key) {
        return false;
    }
    env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
    true
}
