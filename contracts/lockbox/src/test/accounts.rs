//! Audit G7: the other tests use generated contract addresses, which hold a SAC balance without a trustline. On
//! the network the business, client and financier are Stellar accounts (G addresses): their USDC sits on a
//! trustline, the issuer can freeze that trustline, and an account without one can't receive USDC at all. These
//! tests run the money paths with real account addresses.

extern crate std;

use soroban_sdk::{
    testutils::{IssuerFlags, Ledger as _, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    xdr, Address, Env, MuxedAddress, TryFromVal,
};

use super::harness::{reference, DAY, NOW, USDC};
use crate::{Error, InvoiceStatus, Lockbox, LockboxClient};

/// A fresh G address (from a fixed seed byte), with an account entry on the ledger.
fn account(env: &Env, seed: u8) -> Address {
    let key = xdr::Uint256([seed; 32]);
    let id = xdr::AccountId(xdr::PublicKey::PublicKeyTypeEd25519(key));
    let entry = xdr::LedgerEntry {
        data: xdr::LedgerEntryData::Account(xdr::AccountEntry {
            account_id: id.clone(),
            balance: 100_0000000,
            flags: 0,
            home_domain: Default::default(),
            inflation_dest: None,
            num_sub_entries: 0,
            seq_num: xdr::SequenceNumber(0),
            thresholds: xdr::Thresholds([1; 4]),
            signers: Default::default(),
            ext: xdr::AccountEntryExt::V0,
        }),
        last_modified_ledger_seq: 0,
        ext: xdr::LedgerEntryExt::V0,
    };
    let key = xdr::LedgerKey::Account(xdr::LedgerKeyAccount { account_id: id.clone() });
    env.host().add_ledger_entry(&std::rc::Rc::new(key), &std::rc::Rc::new(entry), None).unwrap();
    Address::try_from_val(env, &xdr::ScAddress::Account(id)).unwrap()
}

/// Gives `who` an authorized trustline for the SAC's asset.
fn trust(env: &Env, who: &Address, asset: &xdr::Asset) {
    let xdr::ScAddress::Account(id) = xdr::ScAddress::from(who) else { panic!("not an account") };
    let asset = match asset.clone() {
        xdr::Asset::CreditAlphanum4(a) => xdr::TrustLineAsset::CreditAlphanum4(a),
        xdr::Asset::CreditAlphanum12(a) => xdr::TrustLineAsset::CreditAlphanum12(a),
        xdr::Asset::Native => xdr::TrustLineAsset::Native,
    };
    let key = xdr::LedgerKey::Trustline(xdr::LedgerKeyTrustLine { account_id: id.clone(), asset: asset.clone() });
    let entry = xdr::LedgerEntry {
        data: xdr::LedgerEntryData::Trustline(xdr::TrustLineEntry {
            account_id: id,
            asset,
            balance: 0,
            limit: i64::MAX,
            flags: xdr::TrustLineFlags::AuthorizedFlag as u32,
            ext: xdr::TrustLineEntryExt::V0,
        }),
        last_modified_ledger_seq: 0,
        ext: xdr::LedgerEntryExt::V0,
    };
    env.host().add_ledger_entry(&std::rc::Rc::new(key), &std::rc::Rc::new(entry), None).unwrap();
}

struct A<'a> {
    env: Env,
    business: Address,
    debtor: Address,
    financier: Address,
    asset: xdr::Asset,
    lockbox: LockboxClient<'a>,
    usdc: TokenClient<'a>,
    admin: StellarAssetClient<'a>,
}

/// A lockbox whose business, debtor and financier are G accounts with USDC trustlines, on a revocable SAC.
fn setup<'a>() -> A<'a> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().with_mut(|l| l.timestamp = NOW);
    let issuer = account(&env, 1);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    sac.issuer().set_flag(IssuerFlags::RevocableFlag);
    let asset = sac.asset();
    let (business, debtor, financier) = (account(&env, 2), account(&env, 3), account(&env, 4));
    for who in [&business, &debtor, &financier] {
        trust(&env, who, &asset);
    }
    let usdc = TokenClient::new(&env, &sac.address());
    let admin = StellarAssetClient::new(&env, &sac.address());
    let lockbox = LockboxClient::new(&env, &env.register(Lockbox, (&business, &sac.address(), 8_000u32)));
    A { env, business, debtor, financier, asset, lockbox, usdc, admin }
}

impl A<'_> {
    fn invoice(&self, n: u32, amount: i128) -> u64 {
        let r = reference(&self.env, n);
        let id = self.lockbox.create_invoice(&amount, &(NOW + 30 * DAY), &self.debtor, &r);
        self.lockbox.acknowledge(&id, &r);
        id
    }
    /// The debtor (a G account) pays W(lockbox, id) from its own trustline.
    fn pay(&self, id: u64, amount: i128) {
        self.admin.mint(&self.debtor, &amount);
        self.usdc.transfer(&self.debtor, MuxedAddress::new(self.lockbox.address.clone(), id), &amount);
    }
    fn finance(&self, id: u64, principal: i128, fee: i128) {
        self.lockbox.request_advance(&id, &self.financier, &principal, &fee);
        self.admin.mint(&self.financier, &principal);
        self.lockbox.advance(&id, &principal, &fee, &self.lockbox.get_request().unwrap().seq);
    }
}

#[test]
fn the_full_flow_works_between_accounts() {
    let a = setup();
    let id = a.invoice(1, 10 * USDC);
    a.finance(id, 8 * USDC, USDC / 2);
    // The advance went from the financier's trustline to the business's.
    assert_eq!(a.usdc.balance(&a.financier), 0);
    assert_eq!(a.usdc.balance(&a.business), 8 * USDC);
    a.pay(id, 10 * USDC);
    assert_eq!(a.lockbox.sweep(), 8 * USDC + USDC / 2);
    assert_eq!(a.usdc.balance(&a.financier), 8 * USDC + USDC / 2);
    assert_eq!(a.lockbox.get_invoice(&id).status, InvoiceStatus::Settled);
    // The rest is the business's, to its own account.
    a.lockbox.withdraw(&a.business, &(USDC + USDC / 2));
    assert_eq!(a.usdc.balance(&a.business), 8 * USDC + USDC + USDC / 2);
    assert_eq!(a.usdc.balance(&a.lockbox.address), 0);
}

#[test]
fn a_frozen_financier_account_is_held_for_then_claims() {
    let a = setup();
    let id = a.invoice(1, 10 * USDC);
    a.finance(id, 8 * USDC, 0);
    a.admin.set_authorized(&a.financier, &false);
    a.pay(id, 10 * USDC);
    // A payout to a deauthorized trustline is held, and still counts as repaid.
    a.lockbox.sweep();
    assert_eq!(a.lockbox.held(&a.financier), 8 * USDC);
    assert_eq!(a.lockbox.get_invoice(&id).status, InvoiceStatus::Settled);
    assert_eq!(a.lockbox.try_claim(&a.financier, &a.financier), Err(Ok(Error::TransferFailed)));
    a.admin.set_authorized(&a.financier, &true);
    assert_eq!(a.lockbox.claim(&a.financier, &a.financier), 8 * USDC);
    assert_eq!(a.usdc.balance(&a.financier), 8 * USDC);
}

#[test]
fn held_funds_can_be_claimed_to_another_account_with_a_trustline() {
    let a = setup();
    let id = a.invoice(1, 10 * USDC);
    a.finance(id, 8 * USDC, 0);
    a.admin.set_authorized(&a.financier, &false);
    a.pay(id, 8 * USDC);
    a.lockbox.sweep();
    let other = account(&a.env, 9);
    trust(&a.env, &other, &a.asset);
    assert_eq!(a.lockbox.claim(&a.financier, &other), 8 * USDC);
    assert_eq!(a.usdc.balance(&other), 8 * USDC);
    assert_eq!(a.lockbox.held_total(), 0);
}

#[test]
fn a_claim_to_an_account_without_a_trustline_fails_and_keeps_the_hold() {
    let a = setup();
    let id = a.invoice(1, 10 * USDC);
    a.finance(id, 8 * USDC, 0);
    a.admin.set_authorized(&a.financier, &false);
    a.pay(id, 8 * USDC);
    a.lockbox.sweep();
    let untrusted = account(&a.env, 10);
    assert_eq!(a.lockbox.try_claim(&a.financier, &untrusted), Err(Ok(Error::TransferFailed)));
    assert_eq!(a.lockbox.held(&a.financier), 8 * USDC);
    assert_eq!(a.lockbox.held_total(), 8 * USDC);
}

#[test]
fn a_withdrawal_to_an_account_without_a_trustline_fails_cleanly() {
    let a = setup();
    let id = a.invoice(1, 10 * USDC);
    a.pay(id, 5 * USDC);
    let untrusted = account(&a.env, 11);
    // The SAC refuses the transfer, so the whole call fails and the money stays in the lockbox.
    assert!(a.lockbox.try_withdraw(&untrusted, &(5 * USDC)).is_err());
    assert_eq!(a.usdc.balance(&a.lockbox.address), 5 * USDC);
    a.lockbox.withdraw(&a.business, &(5 * USDC));
    assert_eq!(a.usdc.balance(&a.business), 5 * USDC);
}

#[test]
fn an_advance_from_a_frozen_financier_account_fails_and_opens_nothing() {
    let a = setup();
    let id = a.invoice(1, 10 * USDC);
    a.lockbox.request_advance(&id, &a.financier, &(8 * USDC), &0);
    a.admin.mint(&a.financier, &(8 * USDC));
    a.admin.set_authorized(&a.financier, &false);
    assert!(a.lockbox.try_advance(&id, &(8 * USDC), &0, &a.lockbox.get_request().unwrap().seq).is_err());
    assert_eq!(a.lockbox.get_active(), None);
    assert!(a.lockbox.get_request().is_some());
    assert_eq!(a.usdc.balance(&a.business), 0);
}
