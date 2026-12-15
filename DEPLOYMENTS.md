# Deployments

Written by `scripts/deploy.sh` on 2026-12-15. **Testnet only.**
Secrets are never written here; they stay in `.local/stellar` and `.env` (both gitignored).

| What | Value |
|---|---|
| Network | Stellar testnet (`Test SDF Network ; September 2015`) |
| RPC | https://soroban-testnet.stellar.org |
| USDC (Circle testnet) SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| LockboxFactory | `CC7A7W2GUWEAYVXZ3LEX45KDDBBLPLY33SHBAYVTNJTSOTNJWG74VGU5` |
| Lockbox (demo business) | `CCNEVGT45O4MN6RLIONUSM3HKISQPQLGYDXYAZX4T3HG4CCJPNDB3Z3T` |
| Lockbox wasm hash | `c5fe2c85551306ee817fee30c3a71e6215006bc50c8a058e57d660788d7871f6` |
| Factory wasm hash | `a18a6d2b44ad947ae572e7f40a0f99e676de7666ab08f9524f91474c3c688a44` |
| Max advance | 8000 bps |
| Deploy ledger (indexer start) | 6265933 |

## Demo accounts (public keys)

| Role | Address |
|---|---|
| Business | `GCZX6IDC23HKJUU6KAHVFQZB6CLJHLQMATQQMGHNNPYGA36GYCXJUZGX` |
| Financier | `GDLQKOV7E7IG2E34CQFZGWNLHI7PCPDGFSYNBCHFASJBOCHRQDKF7SFL` |
| Client (payer) | `GCTD42M3ZHLYPT3C73HTODYBHHIMUKP7HFF2KAJMC5FOAC2Z52CCD2AH` |
| Keeper (pays sweep fees, XLM only) | `GAWHPR3GVFCZKPP5Z3YP6NQ7VIQXUCF264OZIJ5DTFOUUHH4YORHSSAZ` |
| Hosted keeper (Railway, XLM only) | `GBQKRNW4TEA7PYFEAOZIRBNST5QHAFAQWUYYY3LOQYHED565ZADYP7MF` |

## Deploy transactions

| Step | Tx hash |
|---|---|
| Upload lockbox wasm | [`2424fb437194713c6238e148edf5c1d581a4b51a1c105440df0a6c573bb1df05`](https://stellar.expert/explorer/testnet/tx/2424fb437194713c6238e148edf5c1d581a4b51a1c105440df0a6c573bb1df05) |
| Deploy factory | [`ffce2dc2e09305752874ceda561061dde2e31d2c0cd301af0f93376bf250ef2c`](https://stellar.expert/explorer/testnet/tx/ffce2dc2e09305752874ceda561061dde2e31d2c0cd301af0f93376bf250ef2c) |
| `factory.deploy(business, 8000)` | [`f2b0515e8578c20e7f9a6baa01cba1e26ca716f694aa445f034c33d18668be36`](https://stellar.expert/explorer/testnet/tx/f2b0515e8578c20e7f9a6baa01cba1e26ca716f694aa445f034c33d18668be36) |

Explorer: [factory](https://stellar.expert/explorer/testnet/contract/CC7A7W2GUWEAYVXZ3LEX45KDDBBLPLY33SHBAYVTNJTSOTNJWG74VGU5),
[lockbox](https://stellar.expert/explorer/testnet/contract/CCNEVGT45O4MN6RLIONUSM3HKISQPQLGYDXYAZX4T3HG4CCJPNDB3Z3T).
