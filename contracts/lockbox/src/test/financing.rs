//! Phase 2: advance requests, advance, the sweep waterfall, repay, release
//! and withdraw. Every error code the financing flow can return has a test,
//! including the order in which the checks run.

use soroban_sdk::{
    testutils::{Address as _, Events, Ledger, MockAuth, MockAuthInvoke},
    Address, Event, IntoVal,
};

use super::harness::{assert_auth_rejected, DAY, NOW, T, USDC};
use crate::events::{
    AdvanceRequested, Advanced, InvoiceCancelled, Released, Repaid, RequestRevoked, Settled, Swept, Withdrawn,
};
use crate::{AdvanceRequest, Error, Financing, InvoiceStatus};

/// 10 USDC invoice, 8 USDC advanced for a 0.20 USDC fee: the demo numbers.
const AMOUNT: i128 = 10 * USDC;
const PRINCIPAL: i128 = 8 * USDC;
const FEE: i128 = USDC / 5;
const OWED: i128 = PRINCIPAL + FEE;

impl T<'_> {
    /// An acknowledged invoice with an open advance request for the demo terms.
    fn requested(&self) -> u64 {
        let id = self.acknowledged_invoice(AMOUNT);
        self.lockbox.request_advance(&id, &self.financier, &PRINCIPAL, &FEE);
        id
    }

    /// An invoice the financier has advanced against.
    fn financed(&self) -> u64 {
        let id = self.requested();
        self.fund(&self.financier, PRINCIPAL);
        self.lockbox.advance(&id, &PRINCIPAL, &FEE, &self.seq());
        id
    }

    /// The open request's sequence number.
    fn seq(&self) -> u64 {
        self.lockbox.get_request().expect("a request is open").seq
    }

    fn lockbox_events(&self) -> soroban_sdk::testutils::ContractEvents {
        self.env.events().all().filter_by_contract(&self.lockbox.address)
    }
}

// ------------------------------------------------------------ happy path

#[test]
fn full_cycle_pays_financier_first_then_unlocks_the_rest() {
    let t = T::new();
    let id = t.financed();
    assert_eq!(t.balance(&t.business), PRINCIPAL, "advance goes straight to the business");
    assert_eq!(t.balance(&t.financier), 0);
    assert_eq!(t.lockbox_balance(), 0, "the principal never touches the lockbox");

    t.pay(id, AMOUNT);
    assert_eq!(t.lockbox_balance(), AMOUNT);
    assert_eq!(t.lockbox.try_withdraw(&t.business, &AMOUNT), Err(Ok(Error::FinancingOpen)));

    assert_eq!(t.lockbox.sweep(), OWED);
    assert_eq!(t.balance(&t.financier), OWED);
    assert_eq!(t.lockbox_balance(), AMOUNT - OWED);
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Settled);
    assert_eq!(t.lockbox.get_active(), None);
    assert_eq!(t.lockbox.owed(), 0);

    t.lockbox.withdraw(&t.business, &(AMOUNT - OWED));
    assert_eq!(t.balance(&t.business), PRINCIPAL + AMOUNT - OWED);
    assert_eq!(t.lockbox_balance(), 0);
}

// ------------------------------------------------------------ request_advance

#[test]
fn request_advance_stores_request_and_emits_event() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &FEE);

    assert_eq!(t.env.auths()[0].0, t.business);
    assert_eq!(
        t.lockbox_events(),
        [AdvanceRequested { id, financier: t.financier.clone(), principal: PRINCIPAL, fee: FEE, seq: 1 }
            .to_xdr(&t.env, &t.lockbox.address)]
    );
    assert_eq!(
        t.lockbox.get_request(),
        Some(AdvanceRequest { invoice_id: id, financier: t.financier.clone(), principal: PRINCIPAL, fee: FEE, seq: 1 })
    );
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Open, "nothing financed yet");
}

#[test]
fn request_advance_accepts_exactly_the_cap_and_a_zero_fee() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    // MAX_BPS = 80%: 8 of 10 USDC is the largest allowed principal.
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &0);
    assert_eq!(t.lockbox.get_request().unwrap().fee, 0);
}

#[test]
fn request_advance_requires_business_auth() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    t.strict();
    let res = t
        .lockbox
        .mock_auths(&[MockAuth {
            address: &t.financier,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "request_advance",
                args: (id, t.financier.clone(), PRINCIPAL, FEE).into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_request_advance(&id, &t.financier, &PRINCIPAL, &FEE);
    assert_auth_rejected(res);
    assert_eq!(t.lockbox.get_request(), None);
}

#[test]
fn request_advance_not_found() {
    let t = T::new();
    assert_eq!(t.lockbox.try_request_advance(&1, &t.financier, &PRINCIPAL, &FEE), Err(Ok(Error::NotFound)));
}

#[test]
fn request_advance_already_financed_beats_not_open() {
    let t = T::new();
    let id = t.financed();
    t.pay(id, AMOUNT);
    t.lockbox.sweep(); // Settled: both "ever financed" and "not open"
    assert_eq!(t.lockbox.try_request_advance(&id, &t.financier, &PRINCIPAL, &FEE), Err(Ok(Error::AlreadyFinanced)));
}

#[test]
fn request_advance_not_open() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    t.lockbox.cancel_invoice(&id);
    assert_eq!(t.lockbox.try_request_advance(&id, &t.financier, &PRINCIPAL, &FEE), Err(Ok(Error::NotOpen)));
}

#[test]
fn request_advance_not_acknowledged_beats_past_due() {
    let t = T::new();
    let id = t.invoice(AMOUNT);
    assert_eq!(t.lockbox.try_request_advance(&id, &t.financier, &PRINCIPAL, &FEE), Err(Ok(Error::NotAcknowledged)));
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 30 * DAY);
    assert_eq!(t.lockbox.try_request_advance(&id, &t.financier, &PRINCIPAL, &FEE), Err(Ok(Error::NotAcknowledged)));
}

#[test]
fn request_advance_past_due_at_and_after_due() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    let due = t.lockbox.get_invoice(&id).due;
    t.env.ledger().with_mut(|l| l.timestamp = due - 1);
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &FEE);
    t.lockbox.revoke_request();
    t.env.ledger().with_mut(|l| l.timestamp = due);
    assert_eq!(t.lockbox.try_request_advance(&id, &t.financier, &PRINCIPAL, &FEE), Err(Ok(Error::PastDue)));
}

#[test]
fn request_advance_financing_open() {
    let t = T::new();
    t.financed();
    let other = t.acknowledged_invoice(AMOUNT);
    assert_eq!(t.lockbox.try_request_advance(&other, &t.financier, &PRINCIPAL, &FEE), Err(Ok(Error::FinancingOpen)));
}

#[test]
fn request_advance_request_pending() {
    let t = T::new();
    t.requested();
    let other = t.acknowledged_invoice(AMOUNT);
    assert_eq!(t.lockbox.try_request_advance(&other, &t.financier, &PRINCIPAL, &FEE), Err(Ok(Error::RequestPending)));
}

#[test]
fn request_advance_invalid_amounts() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    let f = &t.financier;
    assert_eq!(t.lockbox.try_request_advance(&id, f, &0, &FEE), Err(Ok(Error::InvalidAmount)));
    assert_eq!(t.lockbox.try_request_advance(&id, f, &-1, &FEE), Err(Ok(Error::InvalidAmount)));
    assert_eq!(t.lockbox.try_request_advance(&id, f, &PRINCIPAL, &-1), Err(Ok(Error::InvalidAmount)));
    // principal + fee would overflow: rejected before the cap check.
    assert_eq!(t.lockbox.try_request_advance(&id, f, &i128::MAX, &1), Err(Ok(Error::InvalidAmount)));
}

#[test]
fn request_advance_too_large() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    let f = &t.financier;
    assert_eq!(t.lockbox.try_request_advance(&id, f, &(PRINCIPAL + 1), &0), Err(Ok(Error::AdvanceTooLarge)));
    // principal * 10_000 overflows i128: treated as too large, never wraps.
    assert_eq!(t.lockbox.try_request_advance(&id, f, &(i128::MAX / 2), &0), Err(Ok(Error::AdvanceTooLarge)));
}

#[test]
fn request_advance_rejects_business_or_lockbox_as_financier() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    // Either would let the business route lockbox money back to itself.
    assert_eq!(t.lockbox.try_request_advance(&id, &t.business, &PRINCIPAL, &FEE), Err(Ok(Error::InvalidFinancier)));
    let lockbox = t.lockbox.address.clone();
    assert_eq!(t.lockbox.try_request_advance(&id, &lockbox, &PRINCIPAL, &FEE), Err(Ok(Error::InvalidFinancier)));
}

#[test]
fn request_advance_terms_checked_before_financier() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    assert_eq!(t.lockbox.try_request_advance(&id, &t.business, &0, &FEE), Err(Ok(Error::InvalidAmount)));
}

// ------------------------------------------------------------ revoke_request

#[test]
fn revoke_request_without_request() {
    let t = T::new();
    assert_eq!(t.lockbox.try_revoke_request(), Err(Ok(Error::NoRequest)));
}

#[test]
fn revoke_then_request_new_terms() {
    let t = T::new();
    let id = t.requested();
    t.lockbox.revoke_request();
    assert_eq!(t.env.auths()[0].0, t.business);
    assert_eq!(t.lockbox_events(), [RequestRevoked { id, seq: 1 }.to_xdr(&t.env, &t.lockbox.address)]);
    assert_eq!(t.lockbox.get_request(), None);

    let cheaper = USDC / 10;
    t.lockbox.request_advance(&id, &t.financier, &PRINCIPAL, &cheaper);
    // The financier must sign the new terms, not the old ones.
    t.fund(&t.financier, PRINCIPAL);
    assert_eq!(t.lockbox.try_advance(&id, &PRINCIPAL, &FEE, &1), Err(Ok(Error::RequestMismatch)));
    assert_eq!(t.lockbox.try_advance(&id, &PRINCIPAL, &cheaper, &1), Err(Ok(Error::RequestMismatch)));
    t.lockbox.advance(&id, &PRINCIPAL, &cheaper, &2);
    assert_eq!(t.lockbox.owed(), PRINCIPAL + cheaper);
}

#[test]
fn revoke_request_requires_business_auth() {
    let t = T::new();
    t.requested();
    t.strict();
    let res = t
        .lockbox
        .mock_auths(&[MockAuth {
            address: &t.financier,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "revoke_request",
                args: ().into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_revoke_request();
    assert_auth_rejected(res);
    assert!(t.lockbox.get_request().is_some());
}

// ------------------------------------------------------------ advance

#[test]
fn advance_opens_financing_and_emits_event() {
    let t = T::new();
    let id = t.requested();
    t.fund(&t.financier, PRINCIPAL);
    t.lockbox.advance(&id, &PRINCIPAL, &FEE, &1);

    assert_eq!(t.env.auths()[0].0, t.financier);
    assert_eq!(
        t.lockbox_events(),
        [Advanced { id, financier: t.financier.clone(), principal: PRINCIPAL, fee: FEE }
            .to_xdr(&t.env, &t.lockbox.address)]
    );
    assert_eq!(
        t.lockbox.get_active(),
        Some(Financing { invoice_id: id, financier: t.financier.clone(), principal: PRINCIPAL, fee: FEE, repaid: 0 })
    );
    assert_eq!(t.lockbox.get_request(), None);
    assert_eq!(t.lockbox.owed(), OWED);
    let invoice = t.lockbox.get_invoice(&id);
    assert_eq!(invoice.status, InvoiceStatus::Financed);
    assert!(invoice.ever_financed);
}

#[test]
fn advance_with_exactly_the_auth_a_wallet_signs() {
    // The financier signs advance() and, inside it, the USDC transfer to the
    // business. Nothing else is needed.
    let t = T::new();
    let id = t.requested();
    t.fund(&t.financier, PRINCIPAL);
    t.strict();
    t.lockbox
        .mock_auths(&[MockAuth {
            address: &t.financier,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "advance",
                args: (id, PRINCIPAL, FEE, 1u64).into_val(&t.env),
                sub_invokes: &[MockAuthInvoke {
                    contract: &t.usdc.address,
                    fn_name: "transfer",
                    args: (t.financier.clone(), t.business.clone(), PRINCIPAL).into_val(&t.env),
                    sub_invokes: &[],
                }],
            },
        }])
        .advance(&id, &PRINCIPAL, &FEE, &1);
    assert_eq!(t.balance(&t.business), PRINCIPAL);
}

#[test]
fn advance_by_anyone_but_the_named_financier_fails() {
    let t = T::new();
    let id = t.requested();
    let impostor = Address::generate(&t.env);
    t.fund(&impostor, PRINCIPAL);
    t.strict();
    let res = t
        .lockbox
        .mock_auths(&[MockAuth {
            address: &impostor,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "advance",
                args: (id, PRINCIPAL, FEE, 1u64).into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_advance(&id, &PRINCIPAL, &FEE, &1);
    assert_auth_rejected(res);
    assert_eq!(t.lockbox.get_active(), None);
}

#[test]
fn advance_without_request() {
    let t = T::new();
    let id = t.acknowledged_invoice(AMOUNT);
    assert_eq!(t.lockbox.try_advance(&id, &PRINCIPAL, &FEE, &1), Err(Ok(Error::NoRequest)));
}

#[test]
fn advance_request_mismatch() {
    let t = T::new();
    let id = t.requested();
    let other = t.acknowledged_invoice(AMOUNT);
    t.fund(&t.financier, PRINCIPAL);
    assert_eq!(t.lockbox.try_advance(&other, &PRINCIPAL, &FEE, &1), Err(Ok(Error::RequestMismatch)));
    assert_eq!(t.lockbox.try_advance(&id, &(PRINCIPAL - 1), &FEE, &1), Err(Ok(Error::RequestMismatch)));
    assert_eq!(t.lockbox.try_advance(&id, &PRINCIPAL, &(FEE + 1), &1), Err(Ok(Error::RequestMismatch)));
}

#[test]
fn advance_rechecks_due_date() {
    let t = T::new();
    let id = t.requested();
    t.fund(&t.financier, PRINCIPAL);
    t.env.ledger().with_mut(|l| l.timestamp = NOW + 30 * DAY);
    assert_eq!(t.lockbox.try_advance(&id, &PRINCIPAL, &FEE, &1), Err(Ok(Error::PastDue)));
    // The business can revoke the stale request and unlock withdraw.
    t.lockbox.revoke_request();
}

#[test]
fn advance_fails_whole_if_financier_cannot_pay() {
    let t = T::new();
    let id = t.requested();
    t.fund(&t.financier, PRINCIPAL - 1);
    // The token's BalanceError (#10) would read as the lockbox's #10
    // RequestMismatch; the lockbox reports its own TransferFailed instead.
    assert_eq!(t.lockbox.try_advance(&id, &PRINCIPAL, &FEE, &1), Err(Ok(Error::TransferFailed)));
    assert_eq!(t.lockbox.get_active(), None);
    assert!(t.lockbox.get_request().is_some());
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Open);
}

#[test]
fn financed_invoice_cannot_be_cancelled() {
    let t = T::new();
    let id = t.financed();
    assert_eq!(t.lockbox.try_cancel_invoice(&id), Err(Ok(Error::AlreadyFinanced)));
}

#[test]
fn invoice_with_pending_request_cannot_be_cancelled() {
    let t = T::new();
    let id = t.requested();
    let other = t.invoice(AMOUNT);
    assert_eq!(t.lockbox.try_cancel_invoice(&id), Err(Ok(Error::RequestPending)));
    // Other invoices are unaffected.
    t.lockbox.cancel_invoice(&other);
    assert_eq!(t.lockbox_events(), [InvoiceCancelled { id: other }.to_xdr(&t.env, &t.lockbox.address)]);
}

// ------------------------------------------------------------ sweep

#[test]
fn sweep_without_financing_is_a_no_op() {
    let t = T::new();
    let id = t.invoice(AMOUNT);
    t.pay(id, AMOUNT);
    assert_eq!(t.lockbox.sweep(), 0);
    assert_eq!(t.lockbox_balance(), AMOUNT);
    assert_eq!(t.lockbox_events().events().len(), 0);
}

#[test]
fn sweep_with_empty_lockbox_is_a_no_op() {
    let t = T::new();
    t.financed();
    assert_eq!(t.lockbox.sweep(), 0);
    assert_eq!(t.lockbox_events().events().len(), 0);
    assert_eq!(t.lockbox.owed(), OWED);
}

#[test]
fn sweep_handles_partial_payments() {
    let t = T::new();
    let id = t.financed();

    t.pay(id, 3 * USDC);
    assert_eq!(t.lockbox.sweep(), 3 * USDC);
    assert_eq!(
        t.lockbox_events(),
        [Swept { id, paid: 3 * USDC, repaid: 3 * USDC, owed: OWED - 3 * USDC }.to_xdr(&t.env, &t.lockbox.address)]
    );
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Financed);
    assert_eq!(t.lockbox.get_active().unwrap().repaid, 3 * USDC);

    t.pay(id, 7 * USDC);
    assert_eq!(t.lockbox.sweep(), OWED - 3 * USDC);
    assert_eq!(
        t.lockbox_events(),
        [
            Swept { id, paid: OWED - 3 * USDC, repaid: OWED, owed: 0 }.to_xdr(&t.env, &t.lockbox.address),
            Settled { id }.to_xdr(&t.env, &t.lockbox.address),
        ]
    );
    assert_eq!(t.balance(&t.financier), OWED);
    assert_eq!(t.lockbox_balance(), AMOUNT - OWED);
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Settled);
}

#[test]
fn sweep_needs_no_auth() {
    let t = T::new();
    let id = t.financed();
    t.pay(id, AMOUNT);
    t.strict();
    assert_eq!(t.lockbox.sweep(), OWED);
    assert!(t.env.auths().is_empty());
    assert_eq!(t.balance(&t.financier), OWED);
}

#[test]
fn any_inflow_repays_the_financier_while_financing_is_open() {
    // The lockbox can't tell which payment is "for" the financed invoice when
    // it is not, so everything in it repays the financier first.
    let t = T::new();
    t.financed();
    let other = t.invoice(AMOUNT);
    t.pay(other, 2 * USDC); // another invoice's W address
    let stranger = Address::generate(&t.env);
    t.fund(&stranger, USDC);
    t.usdc.transfer(&stranger, &t.lockbox.address, &USDC); // the bare C address
    assert_eq!(t.lockbox.sweep(), 3 * USDC);
    assert_eq!(t.balance(&t.financier), 3 * USDC);
}

#[test]
fn balance_already_in_the_lockbox_goes_to_the_financier() {
    let t = T::new();
    let earlier = t.invoice(AMOUNT);
    t.pay(earlier, 5 * USDC); // paid in, never withdrawn
    let id = t.financed();
    assert_eq!(t.lockbox.sweep(), 5 * USDC);
    assert_eq!(t.lockbox.get_active().unwrap().repaid, 5 * USDC);
    t.pay(id, AMOUNT);
    assert_eq!(t.lockbox.sweep(), OWED - 5 * USDC);
    assert_eq!(t.lockbox_balance(), AMOUNT + 5 * USDC - OWED);
}

#[test]
fn a_second_invoice_can_be_financed_after_settlement() {
    let t = T::new();
    let first = t.financed();
    t.pay(first, AMOUNT);
    t.lockbox.sweep();

    let second = t.financed();
    assert_eq!(t.lockbox.get_active().unwrap().invoice_id, second);
    // The 1.8 USDC left over from the first invoice now repays the second.
    assert_eq!(t.lockbox.sweep(), AMOUNT - OWED);
}

// ------------------------------------------------------------ repay

#[test]
fn repay_without_financing() {
    let t = T::new();
    assert_eq!(t.lockbox.try_repay(&USDC), Err(Ok(Error::NoActiveFinancing)));
}

#[test]
fn repay_invalid_amount() {
    let t = T::new();
    t.financed();
    assert_eq!(t.lockbox.try_repay(&0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(t.lockbox.try_repay(&-1), Err(Ok(Error::InvalidAmount)));
}

#[test]
fn repay_partially_from_business_wallet() {
    let t = T::new();
    let id = t.financed();
    assert_eq!(t.lockbox.repay(&(2 * USDC)), 2 * USDC);
    assert_eq!(
        t.lockbox_events(),
        [Repaid { id, amount: 2 * USDC, repaid: 2 * USDC, owed: OWED - 2 * USDC }.to_xdr(&t.env, &t.lockbox.address)]
    );
    assert_eq!(t.balance(&t.financier), 2 * USDC);
    assert_eq!(t.balance(&t.business), PRINCIPAL - 2 * USDC);
    assert_eq!(t.lockbox.owed(), OWED - 2 * USDC);
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Financed);
}

#[test]
fn repay_sweeps_first_and_caps_at_what_is_owed() {
    let t = T::new();
    let id = t.financed();
    t.fund(&t.business, 100 * USDC);
    t.pay(id, 3 * USDC);

    assert_eq!(t.lockbox.repay(&(100 * USDC)), OWED - 3 * USDC);
    assert_eq!(
        t.lockbox_events(),
        [
            Swept { id, paid: 3 * USDC, repaid: 3 * USDC, owed: OWED - 3 * USDC }.to_xdr(&t.env, &t.lockbox.address),
            Repaid { id, amount: OWED - 3 * USDC, repaid: OWED, owed: 0 }.to_xdr(&t.env, &t.lockbox.address),
            Settled { id }.to_xdr(&t.env, &t.lockbox.address),
        ]
    );
    assert_eq!(t.balance(&t.financier), OWED, "the financier is never paid twice");
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Settled);
    assert_eq!(t.lockbox.get_active(), None);
}

#[test]
fn repay_returns_zero_when_the_sweep_settles_it() {
    let t = T::new();
    let id = t.financed();
    t.pay(id, AMOUNT);
    let before = t.balance(&t.business);
    assert_eq!(t.lockbox.repay(&USDC), 0);
    assert_eq!(t.balance(&t.business), before, "nothing pulled from the business");
    assert_eq!(t.balance(&t.financier), OWED);
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Settled);
}

#[test]
fn repay_with_exactly_the_auth_a_wallet_signs() {
    let t = T::new();
    t.financed();
    t.strict();
    t.lockbox
        .mock_auths(&[MockAuth {
            address: &t.business,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "repay",
                args: (USDC,).into_val(&t.env),
                sub_invokes: &[MockAuthInvoke {
                    contract: &t.usdc.address,
                    fn_name: "transfer",
                    args: (t.business.clone(), t.lockbox.address.clone(), USDC).into_val(&t.env),
                    sub_invokes: &[],
                }],
            },
        }])
        .repay(&USDC);
    assert_eq!(t.lockbox.owed(), OWED - USDC);
}

#[test]
fn repay_by_financier_fails() {
    let t = T::new();
    t.financed();
    t.strict();
    let res = t
        .lockbox
        .mock_auths(&[MockAuth {
            address: &t.financier,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "repay",
                args: (USDC,).into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_repay(&USDC);
    assert_auth_rejected(res);
    assert_eq!(t.lockbox.owed(), OWED);
}

// ------------------------------------------------------------ release

#[test]
fn release_without_financing() {
    let t = T::new();
    assert_eq!(t.lockbox.try_release(), Err(Ok(Error::NoActiveFinancing)));
}

#[test]
fn release_sweeps_then_closes_as_released() {
    let t = T::new();
    let id = t.financed();
    t.pay(id, 3 * USDC);
    t.lockbox.release();

    assert_eq!(t.env.auths()[0].0, t.financier);
    assert_eq!(
        t.lockbox_events(),
        [
            Swept { id, paid: 3 * USDC, repaid: 3 * USDC, owed: OWED - 3 * USDC }.to_xdr(&t.env, &t.lockbox.address),
            Released { id, repaid: 3 * USDC, unpaid: OWED - 3 * USDC }.to_xdr(&t.env, &t.lockbox.address),
        ]
    );
    assert_eq!(t.balance(&t.financier), 3 * USDC);
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Released);
    assert_eq!(t.lockbox.get_active(), None);

    // Withdraw is unlocked, and the invoice can't be financed a second time.
    t.pay(id, 7 * USDC);
    t.lockbox.withdraw(&t.business, &(7 * USDC));
    assert_eq!(t.lockbox.try_request_advance(&id, &t.financier, &PRINCIPAL, &FEE), Err(Ok(Error::AlreadyFinanced)));
}

#[test]
fn release_when_the_sweep_covers_it_settles() {
    let t = T::new();
    let id = t.financed();
    t.pay(id, AMOUNT);
    t.lockbox.release();
    assert_eq!(
        t.lockbox_events(),
        [
            Swept { id, paid: OWED, repaid: OWED, owed: 0 }.to_xdr(&t.env, &t.lockbox.address),
            Settled { id }.to_xdr(&t.env, &t.lockbox.address),
        ]
    );
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Settled);
}

#[test]
fn release_by_business_fails() {
    let t = T::new();
    t.financed();
    t.strict();
    let res = t
        .lockbox
        .mock_auths(&[MockAuth {
            address: &t.business,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "release",
                args: ().into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_release();
    assert_auth_rejected(res);
    assert!(t.lockbox.get_active().is_some());
}

// ------------------------------------------------------------ withdraw

#[test]
fn withdraw_when_nothing_is_financed() {
    let t = T::new();
    let id = t.invoice(AMOUNT);
    t.pay(id, AMOUNT);
    let to = Address::generate(&t.env);
    t.lockbox.withdraw(&to, &(4 * USDC));
    assert_eq!(t.env.auths()[0].0, t.business);
    assert_eq!(t.lockbox_events(), [Withdrawn { to: to.clone(), amount: 4 * USDC }.to_xdr(&t.env, &t.lockbox.address)]);
    assert_eq!(t.balance(&to), 4 * USDC);
    assert_eq!(t.lockbox_balance(), 6 * USDC);
}

#[test]
fn withdraw_locked_while_request_pending() {
    let t = T::new();
    let id = t.requested();
    t.pay(id, AMOUNT);
    assert_eq!(t.lockbox.try_withdraw(&t.business, &USDC), Err(Ok(Error::RequestPending)));
    t.lockbox.revoke_request();
    t.lockbox.withdraw(&t.business, &USDC);
}

#[test]
fn withdraw_locked_while_financing_open() {
    let t = T::new();
    let id = t.financed();
    t.pay(id, AMOUNT);
    assert_eq!(t.lockbox.try_withdraw(&t.business, &USDC), Err(Ok(Error::FinancingOpen)));
}

#[test]
fn withdraw_invalid_amounts() {
    let t = T::new();
    let id = t.invoice(AMOUNT);
    t.pay(id, AMOUNT);
    assert_eq!(t.lockbox.try_withdraw(&t.business, &0), Err(Ok(Error::InvalidAmount)));
    assert_eq!(t.lockbox.try_withdraw(&t.business, &-1), Err(Ok(Error::InvalidAmount)));
    assert_eq!(t.lockbox.try_withdraw(&t.business, &(AMOUNT + 1)), Err(Ok(Error::InvalidAmount)));
    t.lockbox.withdraw(&t.business, &AMOUNT);
}

#[test]
fn withdraw_requires_business_auth() {
    let t = T::new();
    let id = t.invoice(AMOUNT);
    t.pay(id, AMOUNT);
    let thief = Address::generate(&t.env);
    t.strict();
    let res = t
        .lockbox
        .mock_auths(&[MockAuth {
            address: &thief,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "withdraw",
                args: (thief.clone(), AMOUNT).into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_withdraw(&thief, &AMOUNT);
    assert_auth_rejected(res);
    assert_eq!(t.lockbox_balance(), AMOUNT);
}
