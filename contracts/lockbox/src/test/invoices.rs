//! Phase 1: constructor, invoice lifecycle (create / acknowledge / cancel),
//! views, auth and TTL.

use soroban_sdk::{
    testutils::{
        storage::Persistent as _, Address as _, AuthorizedFunction, AuthorizedInvocation, Events, MockAuth,
        MockAuthInvoke,
    },
    Address, Event, IntoVal, Symbol,
};

use super::harness::{assert_auth_rejected, DAY, MAX_BPS, NOW, T, USDC};
use crate::events::{Acknowledged, InvoiceCancelled, InvoiceCreated};
use crate::storage::{DataKey, TTL_EXTEND_TO};
use crate::{Error, Invoice, InvoiceStatus, Lockbox};

// ------------------------------------------------------------ constructor

#[test]
fn constructor_stores_config() {
    let t = T::new();
    assert_eq!(t.lockbox.business(), t.business);
    assert_eq!(t.lockbox.usdc(), t.usdc.address);
    assert_eq!(t.lockbox.max_advance_bps(), MAX_BPS);
    assert_eq!(t.lockbox.next_id(), 1);
    assert_eq!(t.lockbox.get_active(), None);
    assert_eq!(t.lockbox.get_request(), None);
    assert_eq!(t.lockbox.owed(), 0);
}

#[test]
fn constructor_accepts_full_advance_cap() {
    let t = T::new();
    t.env.register(Lockbox, (&t.business, &t.usdc.address, 10_000u32));
}

#[test]
#[should_panic(expected = "Error(Contract, #7)")]
fn constructor_rejects_bps_above_100_percent() {
    let t = T::new();
    t.env.register(Lockbox, (&t.business, &t.usdc.address, 10_001u32));
}

// ------------------------------------------------------------ create_invoice

#[test]
fn create_invoice_stores_it_and_issues_sequential_ids() {
    let t = T::new();
    let due = NOW + 30 * DAY;
    assert_eq!(t.lockbox.create_invoice(&(5_000 * USDC), &due, &t.debtor, &t.next_ref()), 1);
    assert_eq!(t.lockbox.create_invoice(&(10 * USDC), &due, &t.debtor, &t.next_ref()), 2);
    assert_eq!(t.lockbox.next_id(), 3);

    assert_eq!(
        t.lockbox.get_invoice(&1),
        Invoice {
            amount: 5_000 * USDC,
            due,
            debtor: t.debtor.clone(),
            reference: super::harness::reference(&t.env, 1),
            acknowledged: false,
            ever_financed: false,
            status: InvoiceStatus::Open,
        }
    );
}

#[test]
fn create_invoice_requires_business_auth() {
    let t = T::new();
    let due = NOW + DAY;
    let r = t.next_ref();
    t.lockbox.create_invoice(&USDC, &due, &t.debtor, &r);
    assert_eq!(
        t.env.auths(),
        [(
            t.business.clone(),
            AuthorizedInvocation {
                function: AuthorizedFunction::Contract((
                    t.lockbox.address.clone(),
                    Symbol::new(&t.env, "create_invoice"),
                    (USDC, due, t.debtor.clone(), r).into_val(&t.env),
                )),
                sub_invocations: std::vec![],
            }
        )]
    );
}

#[test]
fn create_invoice_rejects_other_callers() {
    let t = T::new();
    t.strict();
    let intruder = Address::generate(&t.env);
    let due = NOW + DAY;
    let r = t.next_ref();
    let res = t
        .lockbox
        .mock_auths(&[MockAuth {
            address: &intruder,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "create_invoice",
                args: (USDC, due, t.debtor.clone(), r.clone()).into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_create_invoice(&USDC, &due, &t.debtor, &r);
    assert_auth_rejected(res);
    assert_eq!(t.lockbox.next_id(), 1);
}

#[test]
fn create_invoice_rejects_non_positive_amount() {
    let t = T::new();
    let due = NOW + DAY;
    assert_eq!(t.lockbox.try_create_invoice(&0, &due, &t.debtor, &t.next_ref()), Err(Ok(Error::InvalidAmount)));
    assert_eq!(t.lockbox.try_create_invoice(&-1, &due, &t.debtor, &t.next_ref()), Err(Ok(Error::InvalidAmount)));
}

#[test]
fn create_invoice_rejects_due_not_in_future() {
    let t = T::new();
    assert_eq!(t.lockbox.try_create_invoice(&USDC, &NOW, &t.debtor, &t.next_ref()), Err(Ok(Error::PastDue)));
    assert_eq!(t.lockbox.try_create_invoice(&USDC, &(NOW - 1), &t.debtor, &t.next_ref()), Err(Ok(Error::PastDue)));
}

#[test]
fn create_invoice_checks_amount_before_due() {
    // Documented order: InvalidAmount (7) before PastDue (11).
    let t = T::new();
    assert_eq!(t.lockbox.try_create_invoice(&0, &NOW, &t.debtor, &t.next_ref()), Err(Ok(Error::InvalidAmount)));
}

#[test]
fn create_invoice_emits_event() {
    let t = T::new();
    let due = NOW + DAY;
    let reference = t.next_ref();
    let id = t.lockbox.create_invoice(&(7 * USDC), &due, &t.debtor, &reference);
    assert_eq!(
        t.env.events().all().filter_by_contract(&t.lockbox.address),
        [InvoiceCreated { id, amount: 7 * USDC, due, debtor: t.debtor.clone(), reference }
            .to_xdr(&t.env, &t.lockbox.address)]
    );
}

#[test]
fn invoice_entry_ttl_is_extended_on_write() {
    let t = T::new();
    let id = t.invoice(USDC);
    let ttl = t.env.as_contract(&t.lockbox.address, || t.env.storage().persistent().get_ttl(&DataKey::Invoice(id)));
    assert_eq!(ttl, TTL_EXTEND_TO);
}

// ------------------------------------------------------------ acknowledge

#[test]
fn acknowledge_by_debtor() {
    let t = T::new();
    let id = t.invoice(USDC);
    t.ack(id);
    // auths() and events() describe the last invocation, so read them first.
    assert_eq!(t.env.auths()[0].0, t.debtor);
    assert_eq!(
        t.env.events().all().filter_by_contract(&t.lockbox.address),
        [Acknowledged { id, debtor: t.debtor.clone() }.to_xdr(&t.env, &t.lockbox.address)]
    );
    assert!(t.lockbox.get_invoice(&id).acknowledged);
}

#[test]
fn acknowledge_rejects_anyone_but_the_debtor() {
    let t = T::new();
    let id = t.invoice(USDC);
    let r = t.lockbox.get_invoice(&id).reference;
    t.strict();
    // Not even the business can acknowledge on the debtor's behalf.
    let res = t
        .lockbox
        .mock_auths(&[MockAuth {
            address: &t.business,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "acknowledge",
                args: (id, r.clone()).into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_acknowledge(&id, &r);
    assert_auth_rejected(res);
    assert!(!t.lockbox.get_invoice(&id).acknowledged);
}

#[test]
fn acknowledge_twice_is_a_no_op() {
    let t = T::new();
    let id = t.invoice(USDC);
    t.ack(id);
    t.ack(id);
    // Only the first call emitted an event.
    assert_eq!(t.env.events().all().filter_by_contract(&t.lockbox.address).events().len(), 0);
    assert!(t.lockbox.get_invoice(&id).acknowledged);
}

#[test]
fn acknowledge_unknown_id() {
    let t = T::new();
    let r = t.next_ref();
    assert_eq!(t.lockbox.try_acknowledge(&1, &r), Err(Ok(Error::NotFound)));
    assert_eq!(t.lockbox.try_acknowledge(&0, &r), Err(Ok(Error::NotFound)));
}

#[test]
fn acknowledge_cancelled_invoice() {
    let t = T::new();
    let id = t.invoice(USDC);
    let r = t.lockbox.get_invoice(&id).reference;
    t.lockbox.cancel_invoice(&id);
    assert_eq!(t.lockbox.try_acknowledge(&id, &r), Err(Ok(Error::NotOpen)));
}

// ------------------------------------------------------------ cancel_invoice

#[test]
fn cancel_invoice() {
    let t = T::new();
    let id = t.acknowledged_invoice(USDC);
    t.lockbox.cancel_invoice(&id);
    assert_eq!(t.env.auths()[0].0, t.business);
    assert_eq!(
        t.env.events().all().filter_by_contract(&t.lockbox.address),
        [InvoiceCancelled { id }.to_xdr(&t.env, &t.lockbox.address)]
    );
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Cancelled);
}

#[test]
fn cancel_invoice_twice() {
    let t = T::new();
    let id = t.invoice(USDC);
    t.lockbox.cancel_invoice(&id);
    assert_eq!(t.lockbox.try_cancel_invoice(&id), Err(Ok(Error::NotOpen)));
}

#[test]
fn cancel_unknown_invoice() {
    let t = T::new();
    assert_eq!(t.lockbox.try_cancel_invoice(&42), Err(Ok(Error::NotFound)));
}

#[test]
fn cancel_rejects_anyone_but_the_business() {
    let t = T::new();
    let id = t.invoice(USDC);
    t.strict();
    let res = t
        .lockbox
        .mock_auths(&[MockAuth {
            address: &t.debtor,
            invoke: &MockAuthInvoke {
                contract: &t.lockbox.address,
                fn_name: "cancel_invoice",
                args: (id,).into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_cancel_invoice(&id);
    assert_auth_rejected(res);
    assert_eq!(t.lockbox.get_invoice(&id).status, InvoiceStatus::Open);
}

// ------------------------------------------------------------ payments land in the lockbox

#[test]
fn payment_to_invoice_address_credits_the_lockbox() {
    let t = T::new();
    let a = t.invoice(10 * USDC);
    let b = t.invoice(5 * USDC);
    t.pay(a, 10 * USDC);
    t.pay(b, 2 * USDC);
    // Payments to an id never issued still land; the indexer flags them.
    t.pay(99, USDC);
    assert_eq!(t.lockbox_balance(), 13 * USDC);
}

#[test]
fn get_invoice_unknown_id() {
    let t = T::new();
    t.invoice(USDC);
    assert_eq!(t.lockbox.try_get_invoice(&0), Err(Ok(Error::NotFound)));
    assert_eq!(t.lockbox.try_get_invoice(&2), Err(Ok(Error::NotFound)));
}
