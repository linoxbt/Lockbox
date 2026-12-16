//! D-045: every invoice carries the SHA-256 of its document. Two live
//! invoices can't share one, and the debtor's acknowledgement names it.

use super::harness::{reference, DAY, NOW, T, USDC};
use crate::Error;

#[test]
fn a_reference_can_be_used_by_one_live_invoice_only() {
    let t = T::new();
    let due = NOW + 30 * DAY;
    let r = reference(&t.env, 900);
    let first = t.lockbox.create_invoice(&USDC, &due, &t.debtor, &r);
    // Same document, new id: refused, so one receivable can't be financed twice.
    assert_eq!(t.lockbox.try_create_invoice(&(2 * USDC), &due, &t.debtor, &r), Err(Ok(Error::DuplicateReference)));
    assert_eq!(t.lockbox.next_id(), first + 1);
}

#[test]
fn duplicate_reference_is_checked_after_the_debtor() {
    let t = T::new();
    let due = NOW + 30 * DAY;
    let r = reference(&t.env, 901);
    t.lockbox.create_invoice(&USDC, &due, &t.debtor, &r);
    assert_eq!(t.lockbox.try_create_invoice(&USDC, &due, &t.business, &r), Err(Ok(Error::InvalidDebtor)));
    assert_eq!(t.lockbox.try_create_invoice(&0, &due, &t.debtor, &r), Err(Ok(Error::InvalidAmount)));
}

#[test]
fn cancelling_frees_the_reference_for_a_corrected_invoice() {
    let t = T::new();
    let due = NOW + 30 * DAY;
    let r = reference(&t.env, 902);
    let id = t.lockbox.create_invoice(&USDC, &due, &t.debtor, &r);
    t.lockbox.cancel_invoice(&id);
    let again = t.lockbox.create_invoice(&(3 * USDC), &due, &t.debtor, &r);
    assert_eq!(t.lockbox.get_invoice(&again).reference, r);
}

#[test]
fn a_financed_invoice_keeps_its_reference_reserved() {
    let t = T::new();
    let id = t.acknowledged_invoice(10 * USDC);
    let r = t.lockbox.get_invoice(&id).reference;
    t.lockbox.request_advance(&id, &t.financier, &(5 * USDC), &0);
    t.fund(&t.financier, 5 * USDC);
    t.lockbox.advance(&id, &(5 * USDC), &0, &1);
    t.lockbox.repay(&(5 * USDC));
    assert_eq!(
        t.lockbox.try_create_invoice(&(10 * USDC), &(NOW + 30 * DAY), &t.debtor, &r),
        Err(Ok(Error::DuplicateReference))
    );
}

#[test]
fn acknowledge_must_name_the_invoice_s_reference() {
    let t = T::new();
    let id = t.invoice(USDC);
    let wrong = reference(&t.env, 999);
    assert_eq!(t.lockbox.try_acknowledge(&id, &wrong), Err(Ok(Error::ReferenceMismatch)));
    assert!(!t.lockbox.get_invoice(&id).acknowledged);
    t.ack(id);
    assert!(t.lockbox.get_invoice(&id).acknowledged);
}
