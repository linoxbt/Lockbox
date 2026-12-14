use super::{Spike, SpikeClient};
use soroban_sdk::{
    testutils::{Address as _, MuxedAddress as _},
    token::{StellarAssetClient, TokenClient},
    Address, Env, MuxedAddress,
};

/// Check 7: a contract function declared with `MuxedAddress` accepts a muxed
/// contract address (W...) and sees both its base address and its id.
#[test]
fn accepts_muxed_contract_address() {
    let env = Env::default();
    let id = env.register(Spike, ());
    let client = SpikeClient::new(&env, &id);

    let w = MuxedAddress::new(id.clone(), 7);
    assert_eq!(client.muxed_id(&w), Some(7));
    assert_eq!(client.base(&w), id);

    // A plain address is also accepted and carries no id.
    let plain: MuxedAddress = id.clone().into();
    assert_eq!(client.muxed_id(&plain), None);
}

/// Local version of checks 3 and 5: a SAC `transfer` to W(C, 7) credits the
/// balance of the base contract address C.
#[test]
fn sac_transfer_to_muxed_contract_credits_base_balance() {
    let env = Env::default();
    env.mock_all_auths();

    let issuer = Address::generate(&env);
    let sac = env.register_stellar_asset_contract_v2(issuer);
    let token = TokenClient::new(&env, &sac.address());
    let admin = StellarAssetClient::new(&env, &sac.address());

    let payer = Address::generate(&env);
    admin.mint(&payer, &1_000);

    let lockbox = env.register(Spike, ());
    let w = MuxedAddress::new(lockbox.clone(), 7);
    token.transfer(&payer, &w, &400);

    assert_eq!(token.balance(&lockbox), 400);
    assert_eq!(token.balance(&payer), 600);
}
