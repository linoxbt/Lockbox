//! Property tests for the money invariants in the spec (section 6):
//! random sequences of inflows, sweeps, repays, withdraw attempts and at most
//! one release, starting from a random balance already in the lockbox.
//!
//! 1. The financier never receives more than principal + fee.
//! 2. Without a release, after a final sweep, the financier has received
//!    exactly min(pre-existing + inflows + repay amounts, principal + fee).
//! 3. The lockbox never pays out more than it has received.
//! 4. Withdraw never succeeds while a financing or a request is open, and
//!    never touches USDC held for the financier.
//! 5. While the financier's account is frozen, payouts are held for it
//!    (still counted as repaid); `claim` pays them out once, after unfreezing.
//!
//! A second property test covers the request lifecycle before an advance
//! (invariants 5-7, D-032).

use proptest::prelude::*;
use soroban_sdk::testutils::{Address as _, Ledger as _};

use super::harness::{T, USDC};
use crate::{Error, InvoiceStatus};

const INVOICE: i128 = 100 * USDC;

/// Each property test's case count: its default, or PROPTEST_CASES when set (e.g. `PROPTEST_CASES=2000`), which a
/// literal in the config would otherwise override.
fn cases(default: u32) -> u32 {
    std::env::var("PROPTEST_CASES").ok().and_then(|v| v.parse().ok()).unwrap_or(default)
}

#[derive(Clone, Debug)]
enum Op {
    Inflow(i128),
    Sweep,
    Repay(i128),
    Release,
    Withdraw(i128),
    /// The issuer freezes / unfreezes the financier's USDC (D-039).
    Freeze,
    Unfreeze,
    Claim,
}

fn op() -> impl Strategy<Value = Op> {
    prop_oneof![
        4 => (1..=30 * USDC).prop_map(Op::Inflow),
        3 => Just(Op::Sweep),
        2 => (1..=30 * USDC).prop_map(Op::Repay),
        1 => Just(Op::Release),
        2 => (1..=30 * USDC).prop_map(Op::Withdraw),
        1 => Just(Op::Freeze),
        1 => Just(Op::Unfreeze),
        1 => Just(Op::Claim),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(128), ..ProptestConfig::default() })]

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
        t.lockbox.advance(&id, &principal, &fee, &1);
        prop_assert_eq!(t.balance(&t.financier), 0);
        t.fund(&t.business, 1_000 * USDC); // enough to cover any repay sequence

        let mut inflows: i128 = 0;
        let mut repay_attempts: i128 = 0;
        let mut repay_pulled: i128 = 0;
        let mut withdrawn: i128 = 0;
        let mut released = false;
        let mut frozen = false;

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
                    // Only the balance above what is held for the financier is free.
                    let free = t.lockbox_balance() - t.lockbox.held_total();
                    let res = t.lockbox.try_withdraw(&t.business, &a);
                    if open {
                        // (4)
                        prop_assert_eq!(res, Err(Ok(Error::FinancingOpen)));
                    } else if a <= free {
                        prop_assert_eq!(res, Ok(Ok(())));
                        withdrawn += a;
                    } else {
                        prop_assert_eq!(res, Err(Ok(Error::InvalidAmount)));
                    }
                }
                Op::Freeze => {
                    t.usdc_admin.set_authorized(&t.financier, &false);
                    frozen = true;
                }
                Op::Unfreeze => {
                    t.usdc_admin.set_authorized(&t.financier, &true);
                    frozen = false;
                }
                Op::Claim => {
                    let held = t.lockbox.held(&t.financier);
                    let res = t.lockbox.try_claim(&t.financier, &t.financier);
                    if held == 0 {
                        prop_assert_eq!(res, Err(Ok(Error::NothingHeld)));
                    } else if frozen {
                        // (5) refused, and still held.
                        prop_assert_eq!(res, Err(Ok(Error::TransferFailed)));
                        prop_assert_eq!(t.lockbox.held(&t.financier), held);
                    } else {
                        prop_assert_eq!(res, Ok(Ok(held)));
                        prop_assert_eq!(t.lockbox.held(&t.financier), 0);
                    }
                }
            }

            let paid = t.balance(&t.financier);
            let held = t.lockbox.held(&t.financier);
            let credited = paid + held;
            // (1) paid out plus held never exceeds what is owed.
            prop_assert!(credited <= owed_total);
            prop_assert_eq!(t.lockbox.held_total(), held);
            // Bookkeeping matches the token balances.
            if let Some(f) = t.lockbox.get_active() {
                prop_assert_eq!(f.repaid, credited);
                prop_assert_eq!(t.lockbox.owed(), owed_total - credited);
            }
            // (3) everything that left the lockbox came in first, and what is
            // held is still in it.
            let balance = t.lockbox_balance();
            prop_assert_eq!(balance, pre_existing + inflows + repay_pulled - paid - withdrawn);
            prop_assert!(balance >= held);
            prop_assert_eq!(t.lockbox.shortfall(), 0);
        }

        t.usdc_admin.set_authorized(&t.financier, &true);
        t.lockbox.sweep();
        if t.lockbox.held(&t.financier) > 0 {
            t.lockbox.claim(&t.financier, &t.financier);
        }
        prop_assert_eq!(t.lockbox.held_total(), 0);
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

/// Steps before an advance: the business requests, revokes, withdraws and
/// requests again while the client pays at random points; the financier
/// signs `advance` for the request it checked (D-032).
#[derive(Clone, Debug)]
enum Pre {
    Inflow(i128),
    Request,
    Revoke,
    Withdraw(i128),
    /// The financier "checks" the open request now: remembers its seq and
    /// the lockbox balance at that moment.
    Check,
    /// The financier signs `advance` for the request it last checked.
    Advance,
}

fn pre() -> impl Strategy<Value = Pre> {
    prop_oneof![
        3 => (1..=30 * USDC).prop_map(Pre::Inflow),
        3 => Just(Pre::Request),
        2 => Just(Pre::Revoke),
        3 => (1..=30 * USDC).prop_map(Pre::Withdraw),
        2 => Just(Pre::Check),
        2 => Just(Pre::Advance),
    ]
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(128), ..ProptestConfig::default() })]

    /// 5. A financier's signed advance only ever opens the exact request it
    ///    checked: never one created after a revoke.
    /// 6. Money paid in after the check can't leave the lockbox before the
    ///    advance, except to the financier: at the advance, the lockbox holds
    ///    at least what it held at the check.
    /// 7. Withdraw succeeds exactly when no request and no financing is open.
    #[test]
    fn request_lifecycle_invariants(steps in proptest::collection::vec(pre(), 0..30)) {
        let t = T::new();
        let id = t.acknowledged_invoice(INVOICE);
        let (principal, fee) = (50 * USDC, USDC);
        t.fund(&t.financier, principal);
        let mut checked: Option<(u64, i128)> = None;
        let mut advanced = false;

        for step in steps {
            if advanced { break; }
            let pending = t.lockbox.get_request();
            match step {
                Pre::Inflow(a) => t.pay(id, a),
                Pre::Request => {
                    let res = t.lockbox.try_request_advance(&id, &t.financier, &principal, &fee);
                    if pending.is_some() {
                        prop_assert_eq!(res, Err(Ok(Error::RequestPending)));
                    } else {
                        prop_assert_eq!(res, Ok(Ok(())));
                    }
                }
                Pre::Revoke => {
                    let res = t.lockbox.try_revoke_request();
                    if pending.is_some() {
                        prop_assert_eq!(res, Ok(Ok(())));
                    } else {
                        prop_assert_eq!(res, Err(Ok(Error::NoRequest)));
                    }
                }
                Pre::Withdraw(a) => {
                    let balance = t.lockbox_balance();
                    let res = t.lockbox.try_withdraw(&t.business, &a);
                    if pending.is_some() {
                        // (7)
                        prop_assert_eq!(res, Err(Ok(Error::RequestPending)));
                    } else if a <= balance {
                        prop_assert_eq!(res, Ok(Ok(())));
                    } else {
                        prop_assert_eq!(res, Err(Ok(Error::InvalidAmount)));
                    }
                }
                Pre::Check => {
                    checked = pending.map(|r| (r.seq, t.lockbox_balance()));
                }
                Pre::Advance => {
                    let Some((seq, balance_at_check)) = checked else { continue };
                    let res = t.lockbox.try_advance(&id, &principal, &fee, &seq);
                    match pending {
                        Some(r) if r.seq == seq => {
                            prop_assert_eq!(res, Ok(Ok(())));
                            // (6) nothing left the lockbox since the check.
                            prop_assert!(t.lockbox_balance() >= balance_at_check);
                            advanced = true;
                        }
                        // (5) a later request, or none at all, never matches.
                        Some(_) => prop_assert_eq!(res, Err(Ok(Error::RequestMismatch))),
                        None => prop_assert_eq!(res, Err(Ok(Error::NoRequest))),
                    }
                }
            }
        }
        if advanced {
            prop_assert_eq!(t.lockbox.try_withdraw(&t.business, &1), Err(Ok(Error::FinancingOpen)));
            let held = t.lockbox_balance();
            t.lockbox.sweep();
            prop_assert_eq!(t.balance(&t.financier), held.min(principal + fee));
        }
    }
}

/// One step inside a financing round of `sequential_financings`.
#[derive(Clone, Debug)]
enum Step {
    Inflow(i128),
    Sweep,
    /// Time passes (days): nothing about repayment depends on the clock.
    Days(u64),
    Freeze,
    Unfreeze,
    Withdraw(i128),
    Release,
}

fn step() -> impl Strategy<Value = Step> {
    prop_oneof![
        4 => (1..=40 * USDC).prop_map(Step::Inflow),
        3 => Just(Step::Sweep),
        2 => (0..=45u64).prop_map(Step::Days),
        1 => Just(Step::Freeze),
        1 => Just(Step::Unfreeze),
        1 => (1..=20 * USDC).prop_map(Step::Withdraw),
        1 => Just(Step::Release),
    ]
}

#[derive(Clone, Debug)]
struct Round {
    /// Which of the two financiers funds this round.
    second: bool,
    principal: i128,
    fee: i128,
    /// Days that pass before the invoice is created.
    gap_days: u64,
    steps: proptest::std_facade::Vec<Step>,
}

fn round() -> impl Strategy<Value = Round> {
    (any::<bool>(), 1..=80 * USDC, 0..=10 * USDC, 0..=60u64, proptest::collection::vec(step(), 0..15))
        .prop_map(|(second, principal, fee, gap_days, steps)| Round { second, principal, fee, gap_days, steps })
}

proptest! {
    #![proptest_config(ProptestConfig { cases: cases(64), ..ProptestConfig::default() })]

    /// Several financings one after another, by two financiers, while time passes and the issuer freezes and
    /// unfreezes the financier of the round (audit G8):
    /// 8. Over every round, each financier is credited (paid or held) at most what its financings were owed.
    /// 9. What is held is held for someone: held_total is the sum of both financiers' holds, and the lockbox
    ///    always has it.
    /// 10. Every unit that left the lockbox came in: balance = inflows - payouts - withdrawals.
    /// 11. A round ends Settled exactly when its financier got principal + fee; otherwise it is Released.
    /// 12. Money held for one financier survives the other's later financing and is claimable once.
    #[test]
    fn sequential_financings(rounds in proptest::collection::vec(round(), 1..5)) {
        let t = T::new();
        let other = soroban_sdk::Address::generate(&t.env);
        let fins = [t.financier.clone(), other];
        let mut owed_sum = [0i128; 2];
        let mut inflows: i128 = 0;
        let mut withdrawn: i128 = 0;
        let mut now = super::harness::NOW;

        for r in rounds {
            let k = usize::from(r.second);
            let f = &fins[k];
            now += r.gap_days * super::harness::DAY;
            t.env.ledger().with_mut(|l| l.timestamp = now);
            let reference = t.next_ref();
            let id = t.lockbox.create_invoice(&INVOICE, &(now + 30 * super::harness::DAY), &t.debtor, &reference);
            t.lockbox.acknowledge(&id, &reference);
            t.lockbox.request_advance(&id, f, &r.principal, &r.fee);
            let seq = t.lockbox.get_request().unwrap().seq;
            t.fund(f, r.principal);
            t.lockbox.advance(&id, &r.principal, &r.fee, &seq);
            owed_sum[k] += r.principal + r.fee;
            let credited_before = t.balance(f) + t.lockbox.held(f);
            let mut released = false;

            for s in r.steps {
                match s {
                    Step::Inflow(a) => { t.pay(id, a); inflows += a; }
                    Step::Sweep => { t.lockbox.sweep(); }
                    Step::Days(d) => {
                        now += d * super::harness::DAY;
                        t.env.ledger().with_mut(|l| l.timestamp = now);
                    }
                    Step::Freeze => t.usdc_admin.set_authorized(f, &false),
                    Step::Unfreeze => t.usdc_admin.set_authorized(f, &true),
                    Step::Withdraw(a) => {
                        // Read before the call: what is open and free when the business asks.
                        let open = t.lockbox.get_active().is_some();
                        let free = t.lockbox_balance() - t.lockbox.held_total();
                        let res = t.lockbox.try_withdraw(&t.business, &a);
                        if open {
                            prop_assert_eq!(res, Err(Ok(Error::FinancingOpen)));
                        } else if a <= free {
                            prop_assert_eq!(res, Ok(Ok(())));
                            withdrawn += a;
                        } else {
                            prop_assert_eq!(res, Err(Ok(Error::InvalidAmount)));
                        }
                    }
                    Step::Release => {
                        if !released && t.lockbox.get_active().is_some() {
                            t.lockbox.release();
                            released = true;
                        }
                    }
                }
                // (8) this round's financier never gets more than this round owes it, on top of earlier rounds.
                prop_assert!(t.balance(f) + t.lockbox.held(f) - credited_before <= r.principal + r.fee);
                // (9)
                prop_assert_eq!(t.lockbox.held_total(), t.lockbox.held(&fins[0]) + t.lockbox.held(&fins[1]));
                prop_assert!(t.lockbox_balance() >= t.lockbox.held_total());
                // (10) each financier spent exactly its principals, so its balance is what it was paid.
                prop_assert_eq!(t.lockbox_balance(), inflows - t.balance(&fins[0]) - t.balance(&fins[1]) - withdrawn);
            }

            // End the round: unfreeze, sweep what is there, and if the financing is still open the financier
            // gives up the rest.
            t.usdc_admin.set_authorized(f, &true);
            if t.lockbox.get_active().is_some() { t.lockbox.sweep(); }
            if t.lockbox.get_active().is_some() { t.lockbox.release(); }
            let got = t.balance(f) + t.lockbox.held(f) - credited_before;
            // (11)
            let status = t.lockbox.get_invoice(&id).status;
            prop_assert_eq!(status == InvoiceStatus::Settled, got == r.principal + r.fee);
            prop_assert!(status == InvoiceStatus::Settled || status == InvoiceStatus::Released);
            // The business takes what is free, so the next round starts from what is held only.
            let free = t.lockbox_balance() - t.lockbox.held_total();
            if free > 0 { t.lockbox.withdraw(&t.business, &free); withdrawn += free; }
        }

        // (12) holds from any round are still there, and each is paid out exactly once.
        for f in &fins {
            t.usdc_admin.set_authorized(f, &true);
            let held = t.lockbox.held(f);
            if held > 0 {
                prop_assert_eq!(t.lockbox.claim(f, f), held);
                prop_assert_eq!(t.lockbox.try_claim(f, f), Err(Ok(Error::NothingHeld)));
            }
        }
        prop_assert_eq!(t.lockbox.held_total(), 0);
        for k in 0..2 {
            prop_assert!(t.balance(&fins[k]) <= owed_sum[k]);
        }
        prop_assert_eq!(t.lockbox_balance(), inflows - t.balance(&fins[0]) - t.balance(&fins[1]) - withdrawn);
    }
}
