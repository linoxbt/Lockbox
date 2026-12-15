//! LockboxFactory: deploys one Lockbox per business.
//!
//! The lockbox wasm hash and the USDC contract are fixed when the factory is
//! created, so every lockbox it deploys runs the same audited code against
//! the same token. A financier checks `is_lockbox(address)` before advancing:
//! that rules out a look-alike contract or one wired to a fake token.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractevent, contractimpl, contracttype, xdr::ToXdr, Address, BytesN,
    ContractExecutable, Env,
};

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// This business already has a lockbox.
    AlreadyDeployed = 1,
    /// `max_advance_bps` above 10,000 (100%).
    InvalidMaxAdvance = 2,
}

#[contracttype]
#[derive(Clone)]
enum DataKey {
    WasmHash,
    Usdc,
    /// business -> its lockbox
    LockboxOf(Address),
    /// lockbox -> true, for the origin check
    IsLockbox(Address),
}

/// Emitted once per business. The indexer can discover lockboxes from it.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct LockboxDeployed {
    #[topic]
    pub business: Address,
    pub lockbox: Address,
    pub max_advance_bps: u32,
}

const DAY_IN_LEDGERS: u32 = 17_280;
const TTL_THRESHOLD: u32 = 30 * DAY_IN_LEDGERS;
const TTL_EXTEND_TO: u32 = 120 * DAY_IN_LEDGERS;

#[contract]
pub struct LockboxFactory;

#[contractimpl]
impl LockboxFactory {
    /// Both values are fixed for the factory's life. There is no admin.
    pub fn __constructor(env: Env, lockbox_wasm_hash: BytesN<32>, usdc: Address) {
        env.storage().instance().set(&DataKey::WasmHash, &lockbox_wasm_hash);
        env.storage().instance().set(&DataKey::Usdc, &usdc);
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
    }

    /// Deploys the business's lockbox. Needs the business's signature, so no
    /// one can squat a lockbox in someone else's name. The salt is derived
    /// from the business address: the lockbox address is deterministic.
    pub fn deploy(env: Env, business: Address, max_advance_bps: u32) -> Result<Address, Error> {
        business.require_auth();
        // The lockbox constructor rejects this too, but a failure inside a
        // deploy surfaces as an opaque host error; this one has a name.
        if max_advance_bps > 10_000 {
            return Err(Error::InvalidMaxAdvance);
        }
        let key = DataKey::LockboxOf(business.clone());
        if env.storage().persistent().has(&key) {
            return Err(Error::AlreadyDeployed);
        }
        let usdc: Address = env.storage().instance().get(&DataKey::Usdc).unwrap();
        let lockbox = env
            .deployer()
            .with_current_contract(salt_for(&env, &business))
            .deploy_contract(ContractExecutable::Wasm(wasm_hash(&env)), (business.clone(), usdc, max_advance_bps));

        save(&env, &key, &lockbox);
        save(&env, &DataKey::IsLockbox(lockbox.clone()), &true);
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        LockboxDeployed { business, lockbox: lockbox.clone(), max_advance_bps }.publish(&env);
        Ok(lockbox)
    }

    /// Permissionless upkeep: extends the factory instance and the business's
    /// two registry entries (`lockbox_of`, `is_lockbox`), so the origin check
    /// keeps working as long as someone pays for it. Returns the lockbox, or
    /// None if the business has none.
    pub fn extend(env: Env, business: Address) -> Option<Address> {
        env.storage().instance().extend_ttl(TTL_THRESHOLD, TTL_EXTEND_TO);
        let key = DataKey::LockboxOf(business);
        let lockbox: Address = env.storage().persistent().get(&key)?;
        env.storage().persistent().extend_ttl(&key, TTL_THRESHOLD, TTL_EXTEND_TO);
        env.storage().persistent().extend_ttl(&DataKey::IsLockbox(lockbox.clone()), TTL_THRESHOLD, TTL_EXTEND_TO);
        Some(lockbox)
    }

    pub fn lockbox_of(env: Env, business: Address) -> Option<Address> {
        env.storage().persistent().get(&DataKey::LockboxOf(business))
    }

    pub fn is_lockbox(env: Env, address: Address) -> bool {
        env.storage().persistent().get(&DataKey::IsLockbox(address)).unwrap_or(false)
    }

    /// The address `deploy(business, ..)` gives (or gave) that business.
    pub fn address_for(env: Env, business: Address) -> Address {
        env.deployer().with_current_contract(salt_for(&env, &business)).deployed_address()
    }

    pub fn usdc(env: Env) -> Address {
        env.storage().instance().get(&DataKey::Usdc).unwrap()
    }

    pub fn lockbox_wasm_hash(env: Env) -> BytesN<32> {
        wasm_hash(&env)
    }
}

fn wasm_hash(env: &Env) -> BytesN<32> {
    env.storage().instance().get(&DataKey::WasmHash).unwrap()
}

fn salt_for(env: &Env, business: &Address) -> BytesN<32> {
    env.crypto().sha256(&business.clone().to_xdr(env)).into()
}

fn save<V: soroban_sdk::IntoVal<Env, soroban_sdk::Val>>(env: &Env, key: &DataKey, value: &V) {
    env.storage().persistent().set(key, value);
    env.storage().persistent().extend_ttl(key, TTL_THRESHOLD, TTL_EXTEND_TO);
}

#[cfg(test)]
extern crate std;
#[cfg(test)]
mod test;
