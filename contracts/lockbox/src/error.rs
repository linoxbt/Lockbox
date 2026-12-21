use soroban_sdk::contracterror;

/// Stable error codes (spec v2, section 3). The UI and README show these as
/// `Error(Contract, #n) Name`; never renumber them. Codes 1-8 are from v1,
/// 9-12 were added in v2, 13-18 during the build.
#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    /// An invoice id that was never issued.
    NotFound = 1,
    /// The invoice is not Open (financed, settled, released or cancelled).
    NotOpen = 2,
    /// Financing requested before the debtor acknowledged the invoice.
    NotAcknowledged = 3,
    /// The invoice has been financed before; an id is never refinanced.
    AlreadyFinanced = 4,
    /// A financing is open on this lockbox.
    FinancingOpen = 5,
    /// Principal above `amount * MaxAdvanceBps / 10_000`, or principal + fee
    /// above the invoice amount (D-033).
    AdvanceTooLarge = 6,
    /// Zero/negative amount, negative fee, withdraw above balance, bps > 10_000.
    InvalidAmount = 7,
    /// repay/release with no open financing.
    NoActiveFinancing = 8,
    /// advance/revoke_request with no open request.
    NoRequest = 9,
    /// advance terms differ from the open request.
    RequestMismatch = 10,
    /// Due date not in the future (at creation) or already reached (financing).
    PastDue = 11,
    /// An advance request is open on this lockbox.
    RequestPending = 12,
    /// The financier is the business, the lockbox itself or the invoice's
    /// debtor. Added after the spec (DECISIONS.md D-013, D-033).
    InvalidFinancier = 13,
    /// The debtor is the business or the lockbox itself (D-033).
    InvalidDebtor = 14,
    /// The USDC token refused a transfer: balance too low, no trustline or
    /// a frozen account. Replaces the token's own error, whose code would
    /// collide with these (D-033).
    TransferFailed = 15,
    /// `claim` by a financier with nothing held for it (D-039).
    NothingHeld = 16,
    /// `create_invoice` with a reference a live invoice already uses (D-045).
    DuplicateReference = 17,
    /// `acknowledge` naming a reference other than the invoice's (D-045).
    ReferenceMismatch = 18,
    /// `claim` paying to the lockbox itself, which would hand the financier's
    /// USDC to the business (D-050).
    InvalidRecipient = 19,
}
