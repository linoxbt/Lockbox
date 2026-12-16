//! D-045: what the USDC issuer can do to the lockbox itself (freeze its
//! balance, claw USDC back) and where held funds can be claimed to.

use soroban_sdk::{
    testutils::{Address as _, IssuerFlags, Ledger, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    Address, Env, MuxedAddress,
};

use super::harness::{reference, DAY, NOW, USDC};
use crate::{Error, InvoiceStatus, Lockbox, LockboxClient};

struct S<'a> {
    env: Env,
    business: Address,
    financier: Address,
    lockbox: LockboxClient<'a>,
    usdc: TokenClient<'a>,
    admin: StellarAssetClient<'a>,
    id: u64,
}

/// A financed invoice (10 USDC, 8 advanced, no fee) on a revocable SAC,
/// optionally with clawback enabled before any balance exists.
fn financed<'a>(clawback: bool) -> S<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = NOW);
    let (business, debtor, financier) = (Address::generate(&env), Address::generate(&env), Address::generate(&env));
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    if clawback {
        sac.issuer().set_flag(IssuerFlags::ClawbackEnabledFlag);
    }
    let usdc = TokenClient::new(&env, &sac.address());
    let admin = StellarAssetClient::new(&env, &sac.address());
    let lockbox = LockboxClient::new(&env, &env.register(Lockbox, (&business, &sac.address(), 8_000u32)));
    let r = reference(&env, 1);
    let id = lockbox.create_invoice(&(10 * USDC), &(NOW + 30 * DAY), &debtor, &r);
    lockbox.acknowledge(&id, &r);
    lockbox.request_advance(&id, &financier, &(8 * USDC), &0);
    admin.mint(&financier, &(8 * USDC));
    lockbox.advance(&id, &(8 * USDC), &0, &1);
    S { env, business, financier, lockbox, usdc, admin, id }
}

fn pay(s: &S, amount: i128) {
    let payer = Address::generate(&s.env);
    s.admin.mint(&payer, &amount);
    s.usdc.transfer(&payer, MuxedAddress::new(s.lockbox.address.clone(), s.id), &amount);
}

#[test]
fn a_frozen_lockbox_records_no_repayment() {
    let s = financed(false);
    pay(&s, 8 * USDC);
    s.admin.set_authorized(&s.lockbox.address, &false);
    // Nothing can leave the lockbox, so nothing is counted as repaid.
    assert_eq!(s.lockbox.try_sweep(), Err(Ok(Error::TransferFailed)));
    assert_eq!(s.lockbox.get_invoice(&s.id).status, InvoiceStatus::Financed);
    assert_eq!(s.lockbox.owed(), 8 * USDC);
    assert_eq!(s.lockbox.held_total(), 0);
    assert_eq!(s.lockbox.try_release(), Err(Ok(Error::TransferFailed)));
    // Unfrozen, the same sweep pays the financier for real.
    s.admin.set_authorized(&s.lockbox.address, &true);
    assert_eq!(s.lockbox.sweep(), 8 * USDC);
    assert_eq!(s.usdc.balance(&s.financier), 8 * USDC);
    assert_eq!(s.lockbox.get_invoice(&s.id).status, InvoiceStatus::Settled);
}

#[test]
fn a_frozen_financier_is_still_held_for_while_the_lockbox_is_not_frozen() {
    let s = financed(false);
    pay(&s, 5 * USDC);
    s.admin.set_authorized(&s.financier, &false);
    assert_eq!(s.lockbox.sweep(), 5 * USDC);
    assert_eq!(s.lockbox.held(&s.financier), 5 * USDC);
}

#[test]
fn a_clawback_leaves_a_reported_shortfall_and_a_partial_claim() {
    let s = financed(true);
    pay(&s, 5 * USDC);
    s.admin.set_authorized(&s.financier, &false);
    assert_eq!(s.lockbox.sweep(), 5 * USDC); // held
    s.admin.clawback(&s.lockbox.address, &USDC);
    assert_eq!(s.lockbox.shortfall(), USDC);
    // Nothing is free: sweeps pay nothing and the business can't withdraw.
    assert_eq!(s.lockbox.sweep(), 0);
    s.lockbox.release();
    assert_eq!(s.lockbox.try_withdraw(&s.business, &1), Err(Ok(Error::InvalidAmount)));
    // The financier takes what is there; the rest stays held, visibly.
    s.admin.set_authorized(&s.financier, &true);
    assert_eq!(s.lockbox.claim(&s.financier, &s.financier), 4 * USDC);
    assert_eq!(s.lockbox.held(&s.financier), USDC);
    assert_eq!(s.lockbox.shortfall(), USDC);
    assert_eq!(s.lockbox.try_claim(&s.financier, &s.financier), Err(Ok(Error::TransferFailed)));
}

#[test]
fn held_funds_can_be_claimed_to_another_address() {
    let s = financed(false);
    pay(&s, 5 * USDC);
    s.admin.set_authorized(&s.financier, &false);
    s.lockbox.sweep();
    // The financier's own account stays frozen; it names another one.
    let other = Address::generate(&s.env);
    assert_eq!(s.lockbox.claim(&s.financier, &other), 5 * USDC);
    assert_eq!(s.usdc.balance(&other), 5 * USDC);
    assert_eq!(s.lockbox.held_total(), 0);
}

#[test]
fn held_funds_survive_a_later_financing_by_another_financier() {
    let s = financed(false);
    pay(&s, 5 * USDC);
    s.admin.set_authorized(&s.financier, &false);
    s.lockbox.release(); // 5 held for the first financier
    let second = Address::generate(&s.env);
    let r = reference(&s.env, 2);
    let debtor = Address::generate(&s.env);
    let id2 = s.lockbox.create_invoice(&(10 * USDC), &(NOW + 30 * DAY), &debtor, &r);
    s.lockbox.acknowledge(&id2, &r);
    s.lockbox.request_advance(&id2, &second, &(4 * USDC), &0);
    s.admin.mint(&second, &(4 * USDC));
    s.lockbox.advance(&id2, &(4 * USDC), &0, &2);
    // The held 5 is not free: the second financier's sweep finds nothing.
    assert_eq!(s.lockbox.sweep(), 0);
    let payer = Address::generate(&s.env);
    s.admin.mint(&payer, &(3 * USDC));
    s.usdc.transfer(&payer, MuxedAddress::new(s.lockbox.address.clone(), id2), &(3 * USDC));
    assert_eq!(s.lockbox.sweep(), 3 * USDC);
    assert_eq!(s.usdc.balance(&second), 3 * USDC);
    assert_eq!(s.lockbox.held(&s.financier), 5 * USDC);
}
