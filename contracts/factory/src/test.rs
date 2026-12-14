//! Factory tests run against the real lockbox wasm, so `pnpm test:contracts`
//! builds it first (`stellar contract build --package lockbox`).

use soroban_sdk::{
    testutils::{Address as _, Events, MockAuth, MockAuthInvoke},
    Address, BytesN, Env, Event, IntoVal,
};

use crate::{Error, LockboxDeployed, LockboxFactory, LockboxFactoryClient};

mod lockbox {
    soroban_sdk::contractimport!(file = "../../target/wasm32v1-none/release/lockbox.wasm");
}

struct T<'a> {
    env: Env,
    usdc: Address,
    factory: LockboxFactoryClient<'a>,
}

fn setup<'a>() -> T<'a> {
    let env = Env::default();
    env.mock_all_auths();
    let hash: BytesN<32> = env.deployer().upload_contract_wasm(lockbox::WASM);
    let usdc = env.register_stellar_asset_contract_v2(Address::generate(&env)).address();
    let id = env.register(LockboxFactory, (hash, &usdc));
    let factory = LockboxFactoryClient::new(&env, &id);
    T { env, usdc, factory }
}

#[test]
fn deploy_creates_a_lockbox_wired_to_the_factory_usdc() {
    let t = setup();
    let business = Address::generate(&t.env);
    let addr = t.factory.deploy(&business, &8_000);

    assert_eq!(t.env.auths()[0].0, business);
    assert_eq!(
        t.env.events().all().filter_by_contract(&t.factory.address),
        [LockboxDeployed { business: business.clone(), lockbox: addr.clone(), max_advance_bps: 8_000 }
            .to_xdr(&t.env, &t.factory.address)]
    );

    let lb = lockbox::Client::new(&t.env, &addr);
    assert_eq!(lb.business(), business);
    assert_eq!(lb.usdc(), t.usdc);
    assert_eq!(lb.usdc(), t.factory.usdc());
    assert_eq!(lb.max_advance_bps(), 8_000);
    assert_eq!(lb.next_id(), 1);

    assert_eq!(t.factory.lockbox_of(&business), Some(addr.clone()));
    assert!(t.factory.is_lockbox(&addr));
    assert_eq!(t.factory.address_for(&business), addr, "address is deterministic");
}

#[test]
fn second_deploy_for_the_same_business_fails() {
    let t = setup();
    let business = Address::generate(&t.env);
    t.factory.deploy(&business, &8_000);
    assert_eq!(t.factory.try_deploy(&business, &5_000), Err(Ok(Error::AlreadyDeployed)));
}

#[test]
fn each_business_gets_its_own_lockbox() {
    let t = setup();
    let (a, b) = (Address::generate(&t.env), Address::generate(&t.env));
    let la = t.factory.deploy(&a, &8_000);
    let lb = t.factory.deploy(&b, &8_000);
    assert_ne!(la, lb);
    assert_eq!(t.factory.lockbox_of(&b), Some(lb));
}

#[test]
fn deploy_requires_the_business_signature() {
    let t = setup();
    let business = Address::generate(&t.env);
    let squatter = Address::generate(&t.env);
    t.env.set_auths(&[]);
    let res = t
        .factory
        .mock_auths(&[MockAuth {
            address: &squatter,
            invoke: &MockAuthInvoke {
                contract: &t.factory.address,
                fn_name: "deploy",
                args: (business.clone(), 8_000u32).into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .try_deploy(&business, &8_000);
    assert!(res.is_err());
    assert_eq!(t.factory.lockbox_of(&business), None);
}

#[test]
fn deploy_with_exactly_the_auth_a_wallet_signs() {
    let t = setup();
    let business = Address::generate(&t.env);
    t.env.set_auths(&[]);
    t.factory
        .mock_auths(&[MockAuth {
            address: &business,
            invoke: &MockAuthInvoke {
                contract: &t.factory.address,
                fn_name: "deploy",
                args: (business.clone(), 8_000u32).into_val(&t.env),
                sub_invokes: &[],
            },
        }])
        .deploy(&business, &8_000);
    assert!(t.factory.lockbox_of(&business).is_some());
}

#[test]
fn deploy_rejects_bps_above_100_percent() {
    let t = setup();
    let business = Address::generate(&t.env);
    assert_eq!(t.factory.try_deploy(&business, &10_001), Err(Ok(Error::InvalidMaxAdvance)));
    t.factory.deploy(&business, &10_000);
}

#[test]
fn unknown_addresses_are_not_lockboxes() {
    let t = setup();
    let business = Address::generate(&t.env);
    assert!(!t.factory.is_lockbox(&business));
    assert!(!t.factory.is_lockbox(&t.usdc));
    // A lockbox registered directly, outside the factory, is not recognised.
    let rogue = t.env.register(lockbox::WASM, (&business, &t.usdc, 8_000u32));
    assert!(!t.factory.is_lockbox(&rogue));
    assert_eq!(t.factory.lockbox_of(&business), None);
}
