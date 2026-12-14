//! Property tests for the money invariants in the spec (section 6):
//! random sequences of inflows, sweeps, repays, withdraw attempts and at most
//! one release, starting from a random balance already in the lockbox.
//!
//! 1. The financier never receives more than principal + fee.
//! 2. Without a release, after a final sweep, the financier has received
//!    exactly min(pre-existing + inflows + repay amounts, principal + fee).
//! 3. The lockbox never pays out more than it has received.
//! 4. Withdraw never succeeds while a financing or a request is open.

use proptest::prelude::*;

use super::harness::{T, USDC};
use crate::{Error, InvoiceStatus};

const INVOICE: i128 = 100 * USDC;

#[derive(Clone, Debug)]
enum Op {
    Inflow(i128),
    Sweep,
    Repay(i128),
    Release,
    Withdraw(i128),
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        4 => (1..=30 * USDC).prop_map(Op::Inflow),
        3 => Just(Op::Sweep),
        2 => (1..=30 * USDC).prop_map(Op::Repay),
        1 => Just(Op::Release),
        2 => (1..=30 * USDC).prop_map(Op::Withdraw),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: 128, ..ProptestConfig::default() })]

    #[test]
    fn money_invariants(
        pre_existing in 0..=20 * USDC,
        principal in 1..=80 * USDC,
        fee in 0..=10 * USDC,
        ops in proptest::collection::vec(op(), 0..25),
        withdraw_while_requested in 1..=20 * USDC,
    ) {
        let t = T::new();
        let owed_total = principal + fee;

        // Money already sitting in the lockbox before the request.
        if pre_existing > 0 {
            let earlier = t.invoice(INVOICE);
            t.pay(earlier, pre_existing);
        }
        let id = t.acknowledged_invoice(INVOICE);
        t.lockbox.request_advance(&id, &t.financier, &principal, &fee);
        // (4) the request alone locks withdraw.
        prop_assert_eq!(
            t.lockbox.try_withdraw(&t.business, &withdraw_while_requested),
            Err(Ok(Error::RequestPending))
        );
        t.fund(&t.financier, principal);
        t.lockbox.advance(&id, &principal, &fee);
        prop_assert_eq!(t.balance(&t.financier), 0);
        t.fund(&t.business, 1_000 * USDC); // enough to cover any repay sequence

        let mut inflows: i128 = 0;
        let mut repay_attempts: i128 = 0;
        let mut repay_pulled: i128 = 0;
        let mut withdrawn: i128 = 0;
        let mut released = false;

        for op in ops {
            match op {
                Op::Inflow(a) => {
                    t.pay(id, a);
                    inflows += a;
                }
                Op::Sweep => {
                    t.lockbox.sweep();
                }
                Op::Repay(a) => {
                    let open = t.lockbox.get_active().is_some();
                    match t.lockbox.try_repay(&a) {
                        Ok(Ok(pulled)) => {
                            prop_assert!(open);
                            prop_assert!(pulled <= a);
                            repay_pulled += pulled;
                            repay_attempts += a;
                        }
                        Err(Ok(e)) => {
                            prop_assert!(!open);
                            prop_assert_eq!(e, Error::NoActiveFinancing);
                        }
                        other => prop_assert!(false, "unexpected repay result {:?}", other),
                    }
                }
                Op::Release => {
                    if released { continue; }
                    let open = t.lockbox.get_active().is_some();
                    if open {
                        t.lockbox.release();
                        released = true;
                    } else {
                        prop_assert_eq!(t.lockbox.try_release(), Err(Ok(Error::NoActiveFinancing)));
                    }
                }
                Op::Withdraw(a) => {
                    let open = t.lockbox.get_active().is_some() || t.lockbox.get_request().is_some();
                    let balance = t.lockbox_balance();
                    let res = t.lockbox.try_withdraw(&t.business, &a);
                    if open {
                        // (4)
                        prop_assert_eq!(res, Err(Ok(Error::FinancingOpen)));
                    } else if a <= balance {
                        prop_assert_eq!(res, Ok(Ok(())));
                        withdrawn += a;
                    } else {
                        prop_assert_eq!(res, Err(Ok(Error::InvalidAmount)));
                    }
                }
            }

            let received = t.balance(&t.financier);
            // (1)
            prop_assert!(received <= owed_total);
            // Bookkeeping matches the token balances.
            if let Some(f) = t.lockbox.get_active() {
                prop_assert_eq!(f.repaid, received);
                prop_assert_eq!(t.lockbox.owed(), owed_total - received);
            }
            // (3) everything that left the lockbox came in first.
            let from_lockbox = received - repay_pulled;
            prop_assert!(from_lockbox >= 0);
            prop_assert!(from_lockbox + withdrawn <= pre_existing + inflows);
            prop_assert_eq!(t.lockbox_balance(), pre_existing + inflows - from_lockbox - withdrawn);
        }

        t.lockbox.sweep();
        let received = t.balance(&t.financier);
        prop_assert!(received <= owed_total);
        let status = t.lockbox.get_invoice(&id).status;
        if !released {
            // (2)
            prop_assert_eq!(received, (pre_existing + inflows + repay_attempts).min(owed_total));
            prop_assert_eq!(status == InvoiceStatus::Settled, received == owed_total);
        } else {
            prop_assert!(status == InvoiceStatus::Released || status == InvoiceStatus::Settled);
            prop_assert_eq!(t.lockbox.get_active(), None);
        }
    }
}
