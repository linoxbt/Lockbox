//! Shared test setup: a real Stellar Asset Contract stands in for USDC, and
//! payments to an invoice go to its muxed address W(lockbox, id), exactly as
//! a client's wallet would send them.

use soroban_sdk::{
    testutils::{Address as _, Ledger, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    Address, Env, MuxedAddress,
};

use crate::{Lockbox, LockboxClient};

/// 1 USDC in stroops (7 decimals).
pub const USDC: i128 = 10_000_000;
/// Ledger time at the start of every test.
pub const NOW: u64 = 1_800_000_000;
pub const DAY: u64 = 86_400;
pub const MAX_BPS: u32 = 8_000;

pub struct T<'a> {
    pub env: Env,
    pub business: Address,
    pub debtor: Address,
    pub financier: Address,
    pub lockbox: LockboxClient<'a>,
    pub usdc: TokenClient<'a>,
    pub usdc_admin: StellarAssetClient<'a>,
}

impl<'a> T<'a> {
    /// A lockbox with auth mocked for every call. Tests that check *who*
    /// authorized a call read `env.auths()` afterwards or use `strict()`.
    pub fn new() -> Self {
        let env = Env::default();
        env.mock_all_auths();
        env.ledger().with_mut(|l| l.timestamp = NOW);

        let business = Address::generate(&env);
        let debtor = Address::generate(&env);
        let financier = Address::generate(&env);

        let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
        let usdc = TokenClient::new(&env, &sac.address());
        let usdc_admin = StellarAssetClient::new(&env, &sac.address());

        let id = env.register(Lockbox, (&business, &sac.address(), MAX_BPS));
        let lockbox = LockboxClient::new(&env, &id);

        T { env, business, debtor, financier, lockbox, usdc, usdc_admin }
    }

    /// Stops mocking auth: from here on a call succeeds only with the
    /// authorizations given through `client.mock_auths(...)`.
    pub fn strict(&self) {
        self.env.set_auths(&[]);
    }

    /// Creates an invoice due in 30 days.
    pub fn invoice(&self, amount: i128) -> u64 {
        self.lockbox.create_invoice(&amount, &(NOW + 30 * DAY), &self.debtor)
    }

    /// Creates and acknowledges an invoice.
    pub fn acknowledged_invoice(&self, amount: i128) -> u64 {
        let id = self.invoice(amount);
        self.lockbox.acknowledge(&id);
        id
    }

    /// The invoice's payment address W(lockbox, id).
    pub fn w(&self, id: u64) -> MuxedAddress {
        MuxedAddress::new(self.lockbox.address.clone(), id)
    }

    /// A fresh payer pays `amount` to W(lockbox, id) with a plain SAC transfer.
    pub fn pay(&self, id: u64, amount: i128) {
        let payer = Address::generate(&self.env);
        self.usdc_admin.mint(&payer, &amount);
        self.usdc.transfer(&payer, self.w(id), &amount);
    }

    pub fn fund(&self, who: &Address, amount: i128) {
        self.usdc_admin.mint(who, &amount);
    }

    pub fn balance(&self, who: &Address) -> i128 {
        self.usdc.balance(who)
    }

    pub fn lockbox_balance(&self) -> i128 {
        self.usdc.balance(&self.lockbox.address)
    }
}

/// Asserts that a `try_` call was rejected by the host's authorization check
/// (`Error(Auth, InvalidAction)`), not by one of the contract's own error
/// codes or anything else. A bare `is_err()` would also pass if the call
/// failed for an unrelated reason.
pub fn assert_auth_rejected<T: core::fmt::Debug, C: core::fmt::Debug, E: core::fmt::Debug>(
    res: Result<Result<T, C>, Result<E, soroban_sdk::InvokeError>>,
) {
    assert!(matches!(res, Err(Err(soroban_sdk::InvokeError::Abort))), "expected an auth rejection, got {res:?}");
}
