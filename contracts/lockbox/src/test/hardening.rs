//! Regression tests for the audit findings fixed after the build (D-032,
//! D-033). Each test reproduces the attack or failure first described in the
//! audit and shows the contract now refuses it.

use soroban_sdk::{
    testutils::{
        storage::Persistent as _, Address as _, Events, IssuerFlags, Ledger, MockAuth, MockAuthInvoke,
        MuxedAddress as _,
    },
    token::{StellarAssetClient, TokenClient},
    Address, Env, Event, IntoVal, MuxedAddress,
};

use super::harness::{assert_auth_rejected, DAY, NOW, T, USDC};
use crate::events::{AdvanceRequested, Held, RequestRevoked, Swept};
use crate::storage::{DataKey, TTL_EXTEND_TO};
use crate::{Error, InvoiceStatus, Lockbox, LockboxClient};

const AMOUNT: i128 = 10 * USDC;
const PRINCIPAL: i128 = 8 * USDC;
const FEE: i128 = USDC / 5;

// ------------------------------------------------------------ D-032 request seq

/// The audit's Critical finding. The financier checks request 1 while the
/// lockbox is empty. The client then pays; the business revokes, withdraws
/// the payment and asks again with identical terms. The financier's signed
/// `advance` names request 1, so it no longer matches.
#[test]
fn revoke_withdraw_rerequest_cannot_reuse_a_checked_request() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &FEE);
    let checked = t.lockbox.get_request().unwrap().seq;
    assert_eq!(checked, 1);

    t.pay(id, AMOUNT); // the client pays after the financier's check
    t.lockbox.revoke_request();
    t.lockbox.withdraw(&t.business, &AMOUNT);
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &FEE);
    assert_eq!(t.lockbox.get_request().unwrap().seq, 2);

    t.fund(&t.financier, PRINCIPAL);
    assert_eq!(t.lockbox.try_advance(&id, &PRINCIPAL, &FEE, &checked), Err(Ok(Error::RequestMismatch)));
    assert_eq!(t.lockbox.get_active(), None);
    assert_eq!(t.balance(&t.financier), PRINCIPAL, "no money moved");
}

#[test]
fn request_seq_is_in_the_request_and_its_events_and_never_reused() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    for seq in 1..=3u64 {
        t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &FEE);
        assert_eq!(
            t.env.events().all().filter_by_contract(&t.lockbox.address),
            [AdvanceRequested { id, financier: t.financier.clone(), principal: PRINCIPAL, fee: FEE, seq }
                .to_xdr(&t.env, &t.lockbox.address)]
        );
        assert_eq!(t.lockbox.get_request().unwrap().seq, seq);
        t.lockbox.revoke_request();
        assert_eq!(
            t.env.events().all().filter_by_contract(&t.lockbox.address),
            [RequestRevoked { id, seq }.to_xdr(&t.env, &t.lockbox.address)]
        );
    }
    // A request for another invoice continues the same sequence.
    let other = t.acknowledged_invoice(AMOUNT);
    t.lockbox.request_advance(&other, &t.financier, &PRINCIPAL, &FEE);
    assert_eq!(t.lockbox.get_request().unwrap().seq, 4);
}

#[test]
fn advance_with_a_future_seq_is_a_mismatch() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &FEE);
    t.fund(&t.financier, PRINCIPAL);
    assert_eq!(t.lockbox.try_advance(&id, &PRINCIPAL, &FEE, &2), Err(Ok(Error::RequestMismatch)));
    assert_eq!(t.lockbox.try_advance(&id, &PRINCIPAL, &FEE, &0), Err(Ok(Error::RequestMismatch)));
    t.lockbox.advance(&id, &PRINCIPAL, &FEE, &1);
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Financed);
}

/// A payment that arrives while the request is open can't be withdrawn and
/// goes to the financier on the first sweep after the advance.
#[test]
fn payment_during_a_pending_request_is_held_for_the_financier() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &FEE);
    t.pay(id, 3 * USDC);
    assert_eq!(t.lockbox.try_withdraw(&t.business, &(3 * USDC)), Err(Ok(Error::RequestPending)));
    t.fund(&t.financier, PRINCIPAL);
    t.lockbox.advance(&id, &PRINCIPAL, &FEE, &1);
    assert_eq!(t.lockbox.sweep(), 3 * USDC);
    assert_eq!(t.balance(&t.financier), 3 * USDC);
    assert_eq!(t.lockbox.owed(), PRINCIPAL + FEE - 3 * USDC);
}

// ------------------------------------------------------------ D-033 parties and terms

#[test]
fn create_invoice_rejects_the_business_or_lockbox_as_debtor() {
    let t = T::new();
    let due = NOW + 30 * DAY;
    assert_eq!(t.lockbox.try_create_invoice(&AMOUNT, &due, &t.business, &t.next_ref()), Err(Ok(Error::InvalidDebtor)));
    let lockbox = t.lockbox.address.clone();
    assert_eq!(t.lockbox.try_create_invoice(&AMOUNT, &due, &lockbox, &t.next_ref()), Err(Ok(Error::InvalidDebtor)));
    // Amount and due date are checked first.
    assert_eq!(t.lockbox.try_create_invoice(&0, &due, &t.business, &t.next_ref()), Err(Ok(Error::InvalidAmount)));
    assert_eq!(t.lockbox.try_create_invoice(&AMOUNT, &NOW, &t.business, &t.next_ref()), Err(Ok(Error::PastDue)));
    assert_eq!(t.lockbox.next_id(), 1, "no id was issued");
}

#[test]
fn request_advance_rejects_the_debtor_as_financier() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    assert_eq!(t.lockbox.try_request_advance(&id, &t.debtor, &PRINCIPAL, &FEE), Err(Ok(Error::InvalidFinancier)));
    assert_eq!(t.lockbox.get_request(), None);
}

#[test]
fn principal_plus_fee_may_not_exceed_the_invoice() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    let f = &t.financier;
    // Within the 80% principal cap, but the fee pushes the total over 10 USDC.
    assert_eq!(
        t.lockbox.try_request_advance(&id, f, &PRINCIPAL, &(AMOUNT - PRINCIPAL + 1)),
        Err(Ok(Error::AdvanceTooLarge))
    );
    assert_eq!(t.lockbox.try_request_advance(&id, f, &USDC, &AMOUNT), Err(Ok(Error::AdvanceTooLarge)));
    // Exactly the invoice amount is allowed.
    t.lockbox.request_advance(&id, f, &PRINCIPAL, &(AMOUNT - PRINCIPAL));
    assert_eq!(t.lockbox.get_request().unwrap().fee, AMOUNT - PRINCIPAL);
}

// ------------------------------------------------------------ D-033 frozen financier

/// A lockbox whose USDC issuer can freeze accounts, as Circle's can.
struct Frozen<'a> {
    env: Env,
    business: Address,
    financier: Address,
    lockbox: LockboxClient<'a>,
    usdc: TokenClient<'a>,
    admin: StellarAssetClient<'a>,
    id: u64,
}

fn financed_then_frozen<'a>() -> Frozen<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = NOW);
    let (business, debtor, financier) = (Address::generate(&env), Address::generate(&env), Address::generate(&env));
    let sac = env.register_stellar_asset_contract_v2(Address::generate(&env));
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    let usdc = TokenClient::new(&env, &sac.address());
    let admin = StellarAssetClient::new(&env, &sac.address());
    let lockbox = LockboxClient::new(&env, &env.register(Lockbox, (&business, &sac.address(), 8_000u32)));
    let r = super::harness::reference(&env, 1);
    let id = lockbox.create_invoice(&AMOUNT, &(NOW + 30 * DAY), &debtor, &r);
    lockbox.acknowledge(&id, &r);
    lockbox.request_advance(&id, &financier, &PRINCIPAL, &0);
    admin.mint(&financier, &PRINCIPAL);
    lockbox.advance(&id, &PRINCIPAL, &0, &1);
    let payer = Address::generate(&env);
    admin.mint(&payer, &(5 * USDC));
    usdc.transfer(&payer, MuxedAddress::new(lockbox.address.clone(), id), &(5 * USDC));
    admin.set_authorized(&financier, &false);
    Frozen { env, business, financier, lockbox, usdc, admin, id }
}

#[test]
fn a_financier_refusing_usdc_cannot_hold_the_business_hostage() {
    // D-039 (final review): a frozen or trustline-less financier used to make
    // every payout fail, keeping withdraw locked with no way out.
    let f = financed_then_frozen();
    // The sweep doesn't fail: the 5 USDC is held for the financier and counts.
    assert_eq!(f.lockbox.sweep(), 5 * USDC);
    assert_eq!(
        f.env.events().all().filter_by_contract(&f.lockbox.address),
        [
            Held { financier: f.financier.clone(), amount: 5 * USDC, held: 5 * USDC }
                .to_xdr(&f.env, &f.lockbox.address),
            Swept { id: f.id, paid: 5 * USDC, repaid: 5 * USDC, owed: PRINCIPAL - 5 * USDC }
                .to_xdr(&f.env, &f.lockbox.address),
        ]
    );
    assert_eq!(f.lockbox.held(&f.financier), 5 * USDC);
    assert_eq!(f.lockbox.held_total(), 5 * USDC);
    // The business can always pay off the rest itself...
    f.admin.mint(&f.business, &(PRINCIPAL - 5 * USDC));
    assert_eq!(f.lockbox.repay(&PRINCIPAL), PRINCIPAL - 5 * USDC);
    assert_eq!(f.lockbox.get_active(), None);
    assert_eq!(f.lockbox.get_invoice(&f.id).status, InvoiceStatus::Settled);
    assert_eq!(f.lockbox.held(&f.financier), PRINCIPAL);
    // ...and is unlocked, but can never touch what is held for the financier.
    assert_eq!(f.lockbox.try_withdraw(&f.business, &USDC), Err(Ok(Error::InvalidAmount)));
    let payer = Address::generate(&f.env);
    f.admin.mint(&payer, &(3 * USDC));
    f.usdc.transfer(&payer, MuxedAddress::new(f.lockbox.address.clone(), 2u64), &(3 * USDC));
    f.lockbox.withdraw(&f.business, &(3 * USDC));
    assert_eq!(f.lockbox.try_withdraw(&f.business, &1), Err(Ok(Error::InvalidAmount)));
    assert_eq!(f.usdc.balance(&f.lockbox.address), PRINCIPAL);

    // While still frozen, claim fails and keeps the funds held.
    assert_eq!(f.lockbox.try_claim(&f.financier, &f.financier), Err(Ok(Error::TransferFailed)));
    assert_eq!(f.lockbox.held(&f.financier), PRINCIPAL);
    // Unfrozen, the financier collects everything it was owed, once.
    f.admin.set_authorized(&f.financier, &true);
    assert_eq!(f.lockbox.claim(&f.financier, &f.financier), PRINCIPAL);
    assert_eq!(f.usdc.balance(&f.financier), PRINCIPAL);
    assert_eq!(f.lockbox.held_total(), 0);
    assert_eq!(f.usdc.balance(&f.lockbox.address), 0);
    assert_eq!(f.lockbox.try_claim(&f.financier, &f.financier), Err(Ok(Error::NothingHeld)));
}

#[test]
fn a_frozen_financier_can_still_release_and_its_balance_is_held() {
    let f = financed_then_frozen();
    f.lockbox.release();
    assert_eq!(f.lockbox.get_invoice(&f.id).status, InvoiceStatus::Released);
    assert_eq!(f.lockbox.get_active(), None);
    assert_eq!(f.lockbox.held(&f.financier), 5 * USDC);
    assert_eq!(f.lockbox.try_withdraw(&f.business, &1), Err(Ok(Error::InvalidAmount)));
}

#[test]
fn only_the_financier_can_claim_what_is_held_for_it() {
    let f = financed_then_frozen();
    f.lockbox.sweep();
    f.admin.set_authorized(&f.financier, &true);
    let thief = Address::generate(&f.env);
    let res = f
        .lockbox
        .mock_auths(&[MockAuth {
            address: &thief,
            invoke: &MockAuthInvoke {
                contract: &f.lockbox.address,
                fn_name: "claim",
                args: (f.financier.clone(), thief.clone()).into_val(&f.env),
                sub_invokes: &[],
            },
        }])
        .try_claim(&f.financier, &thief);
    assert_auth_rejected(res);
    assert_eq!(f.lockbox.held(&f.financier), 5 * USDC);
    // Someone with nothing held gets NothingHeld, not someone else's funds.
    f.env.mock_all_auths();
    assert_eq!(f.lockbox.try_claim(&thief, &thief), Err(Ok(Error::NothingHeld)));
}

#[test]
fn claim_refuses_the_lockbox_itself_as_recipient() {
    let f = financed_then_frozen();
    f.lockbox.sweep();
    f.admin.set_authorized(&f.financier, &true);
    let lockbox = f.lockbox.address.clone();
    let before = f.usdc.balance(&lockbox);
    // Paying into the lockbox would turn the financier's USDC into the
    // business's withdrawable balance.
    assert_eq!(f.lockbox.try_claim(&f.financier, &lockbox), Err(Ok(Error::InvalidRecipient)));
    assert_eq!(f.lockbox.held(&f.financier), 5 * USDC);
    assert_eq!(f.lockbox.held_total(), 5 * USDC);
    assert_eq!(f.usdc.balance(&lockbox), before);
    // A financier with nothing held is still told it may not use the lockbox.
    let other = Address::generate(&f.env);
    assert_eq!(f.lockbox.try_claim(&other, &lockbox), Err(Ok(Error::InvalidRecipient)));
    // The same claim to its own address goes through.
    assert_eq!(f.lockbox.claim(&f.financier, &f.financier), 5 * USDC);
}

#[test]
fn release_still_sweeps_when_the_financier_is_not_frozen() {
    let f = financed_then_frozen();
    f.admin.set_authorized(&f.financier, &true);
    f.lockbox.release();
    assert_eq!(f.usdc.balance(&f.financier), 5 * USDC);
    assert_eq!(f.lockbox.get_invoice(&f.id).status, InvoiceStatus::Released);
}

// ------------------------------------------------------------ TTL upkeep

fn invoice_ttl(t: &T, id: u64) -> u32 {
    t.env.as_contract(&t.lockbox.address, || t.env.storage().persistent().get_ttl(&DataKey::Invoice(id)))
}

#[test]
fn extend_is_permissionless_and_refreshes_an_invoice_entry() {
    let t = T::new();
    let id = t.invoice(AMOUNT);
    let start = t.env.ledger().sequence();
    assert_eq!(invoice_ttl(&t, id), TTL_EXTEND_TO);
    t.env.ledger().with_mut(|l| l.sequence_number = start + 100 * 17_280);
    let aged = invoice_ttl(&t, id);
    assert!(aged < TTL_EXTEND_TO - 99 * 17_280);

    t.strict(); // no one signs
    t.lockbox.extend(&id);
    assert_eq!(invoice_ttl(&t, id), TTL_EXTEND_TO);
    assert_eq!(t.lockbox.try_extend(&99), Err(Ok(Error::NotFound)));
}

#[test]
fn each_sweep_keeps_the_financed_invoice_alive() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &FEE);
    t.fund(&t.financier, PRINCIPAL);
    t.lockbox.advance(&id, &PRINCIPAL, &FEE, &1);
    let start = t.env.ledger().sequence();
    t.env.ledger().with_mut(|l| {
        l.sequence_number = start + 100 * 17_280;
        l.timestamp = NOW + 100 * DAY;
    });
    t.pay(id, USDC);
    t.lockbox.sweep();
    assert_eq!(invoice_ttl(&t, id), TTL_EXTEND_TO);
}

#[test]
fn token_refusals_surface_as_transfer_failed() {
    let f = financed_then_frozen();
    f.admin.set_authorized(&f.financier, &true);
    f.lockbox.release();
    // Withdrawing to a frozen account: the token refuses, the lockbox says so.
    let frozen = Address::generate(&f.env);
    f.admin.set_authorized(&frozen, &false);
    f.admin.mint(&f.lockbox.address, &USDC);
    assert_eq!(f.lockbox.try_withdraw(&frozen, &USDC), Err(Ok(Error::TransferFailed)));
    assert_eq!(f.usdc.balance(&f.lockbox.address), USDC, "nothing left the lockbox");
    assert_eq!(f.usdc.balance(&f.financier), 5 * USDC, "release swept the payment to the financier");
}

#[test]
fn repay_beyond_the_business_balance_is_transfer_failed() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &FEE);
    t.fund(&t.financier, PRINCIPAL);
    t.lockbox.advance(&id, &PRINCIPAL, &FEE, &1);
    // The business holds exactly the principal; owed is principal + fee.
    assert_eq!(t.lockbox.try_repay(&(PRINCIPAL + FEE)), Err(Ok(Error::TransferFailed)));
    assert_eq!(t.lockbox.owed(), PRINCIPAL + FEE, "nothing recorded");
}
