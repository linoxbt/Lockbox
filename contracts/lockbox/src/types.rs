use soroban_sdk::{contracttype, Address, BytesN};

/// Financing lifecycle of an invoice. This is *not* payment status: whether
/// the client has paid is derived off-chain by the indexer from SAC transfer
/// events (`to_muxed_id`), because the contract only ever looks at its balance.
#[contracttype]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum InvoiceStatus {
    /// Not financed. May or may not be paid.
    Open = 0,
    /// A financing against this invoice is open.
    Financed = 1,
    /// The financing was repaid in full (principal + fee).
    Settled = 2,
    /// The financier closed the financing with something still owed.
    Released = 3,
    /// Withdrawn by the business before it was ever financed.
    Cancelled = 4,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Invoice {
    /// Face value in USDC stroops (7 decimals).
    pub amount: i128,
    /// Due date, unix seconds (ledger time).
    pub due: u64,
    pub debtor: Address,
    /// SHA-256 of the invoice document (or of the business's own reference
    /// text). Unique among the lockbox's live invoices, and named again by the
    /// debtor in `acknowledge`, so one receivable can't be issued, and
    /// financed, under two ids (D-045).
    pub reference: BytesN<32>,
    /// The debtor's on-chain notice of assignment: "I will pay invoice id to W(lockbox, id)".
    pub acknowledged: bool,
    /// Set once by `advance`; an id is never financed twice.
    pub ever_financed: bool,
    pub status: InvoiceStatus,
}

/// The single open financing of a lockbox.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Financing {
    pub invoice_id: u64,
    pub financier: Address,
    pub principal: i128,
    /// Fixed at advance time: no interest, no oracle, no time math.
    pub fee: i128,
    /// Total paid to the financier so far, from sweeps and repays.
    pub repaid: i128,
}

/// Terms the business has asked a financier to advance against.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AdvanceRequest {
    pub invoice_id: u64,
    pub financier: Address,
    pub principal: i128,
    pub fee: i128,
    /// Number of this request on the lockbox (1, 2, ...), never reused.
    /// `advance` must name it, so a financier's signature covers this exact
    /// request and not a later one with the same terms (D-032).
    pub seq: u64,
}
