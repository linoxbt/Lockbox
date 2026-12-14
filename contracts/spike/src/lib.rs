//! Day-one spike contract. Not part of the product.
//!
//! It exists for two go/no-go checks in `scripts/spike.sh`:
//! - check 2 needs any deployed contract, so there is a `C...` address to mux;
//! - check 7 needs a function that accepts a `W...` address, which on
//!   Protocol 23+ means declaring the argument as `MuxedAddress` (a plain
//!   `Address` argument rejects a muxed address).
#![no_std]

use soroban_sdk::{contract, contractimpl, Address, Env, MuxedAddress};

#[contract]
pub struct Spike;

#[contractimpl]
impl Spike {
    /// Returns the multiplexing id of `to`, or `None` for a plain address.
    pub fn muxed_id(_env: Env, to: MuxedAddress) -> Option<u64> {
        to.id()
    }

    /// Returns the underlying `G...`/`C...` address of `to`.
    pub fn base(_env: Env, to: MuxedAddress) -> Address {
        to.address()
    }
}

#[cfg(test)]
mod test;
