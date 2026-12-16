//! One event per state change (spec v2, section 3). The first topic is the
//! struct name in snake_case; invoice ids are topics so an indexer can filter
//! on them. Amounts are USDC stroops.

use soroban_sdk::{contractevent, Address, BytesN};

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvoiceCreated {
    #[topic]
    pub id: u64,
    pub amount: i128,
    pub due: u64,
    pub debtor: Address,
    /// SHA-256 of the invoice document (D-045).
    pub reference: BytesN<32>,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Acknowledged {
    #[topic]
    pub id: u64,
    pub debtor: Address,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct InvoiceCancelled {
    #[topic]
    pub id: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdvanceRequested {
    #[topic]
    pub id: u64,
    pub financier: Address,
    pub principal: i128,
    pub fee: i128,
    /// The request's sequence number, which `advance` must name (D-032).
    pub seq: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct RequestRevoked {
    #[topic]
    pub id: u64,
    pub seq: u64,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Advanced {
    #[topic]
    pub id: u64,
    pub financier: Address,
    pub principal: i128,
    pub fee: i128,
}

/// A sweep that moved funds. `owed` is what remains after it.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Swept {
    #[topic]
    pub id: u64,
    pub paid: i128,
    pub repaid: i128,
    pub owed: i128,
}

/// The business paid the financier from its own wallet. `repaid` is the
/// running total and `owed` what remains after it, as in `Swept`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Repaid {
    #[topic]
    pub id: u64,
    pub amount: i128,
    pub repaid: i128,
    pub owed: i128,
}

/// The financing was repaid in full.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Settled {
    #[topic]
    pub id: u64,
}

/// The financier closed the financing; `unpaid` is what they gave up.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Released {
    #[topic]
    pub id: u64,
    pub repaid: i128,
    pub unpaid: i128,
}

#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Withdrawn {
    #[topic]
    pub to: Address,
    pub amount: i128,
}

/// The token refused a payout to the financier, so the amount stays in the
/// lockbox, held for it, and still counts as repaid (D-039).
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Held {
    #[topic]
    pub financier: Address,
    pub amount: i128,
    /// Everything now held for this financier.
    pub held: i128,
}

/// The financier collected what was held for it, paid to `to`.
#[contractevent]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Claimed {
    #[topic]
    pub financier: Address,
    pub to: Address,
    pub amount: i128,
    /// Still held for this financier: non-zero only when the lockbox held
    /// less than that (an issuer clawback, D-045).
    pub held: i128,
}
