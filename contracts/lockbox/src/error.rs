use soroban_sdk::contracterror;

/// Stable error codes (spec v2, section 3). The UI and README show these as
/// `Error(Contract, #n) Name`; never renumber them. Codes 1-8 are from v1,
/// 9-12 were added in v2, 13 during the build.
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
    /// Principal above `amount * MaxAdvanceBps / 10_000`.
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
    /// The financier is the business or the lockbox itself. Added after the
    /// spec (DECISIONS.md D-013); codes 1-12 are unchanged.
    InvalidFinancier = 13,
}
