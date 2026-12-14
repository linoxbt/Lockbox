# Deployments

Written by `scripts/deploy.sh` on 2026-12-14. **Testnet only.**
Secrets are never written here; they stay in `.local/stellar` and `.env` (both gitignored).

| What | Value |
|---|---|
| Network | Stellar testnet (`Test SDF Network ; September 2015`) |
| RPC | https://soroban-testnet.stellar.org |
| USDC (Circle testnet) SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| LockboxFactory | `CCAIRW2AKSZ6SCCTTVLV6EXYQVSN4FQGOU2ZSHKCYVAI5JLVBMG77K6O` |
| Lockbox (demo business) | `CA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR3ORT` |
| Lockbox wasm hash | `44824986e0d51ce2b9ba29ae50581665c077bc3d4c5ad4afed0aa0a589474698` |
| Factory wasm hash | `e428995c52650067dc6fc4178499bbe899694f86aa9b96ad2310fef4e1b999df` |
| Max advance | 8000 bps |
| Deploy ledger (indexer start) | 6242819 |

## Demo accounts (public keys)

| Role | Address |
|---|---|
| Business | `GCZX6IDC23HKJUU6KAHVFQZB6CLJHLQMATQQMGHNNPYGA36GYCXJUZGX` |
| Financier | `GDLQKOV7E7IG2E34CQFZGWNLHI7PCPDGFSYNBCHFASJBOCHRQDKF7SFL` |
| Client (payer) | `GCTD42M3ZHLYPT3C73HTODYBHHIMUKP7HFF2KAJMC5FOAC2Z52CCD2AH` |
| Keeper (pays sweep fees, XLM only) | `GAWHPR3GVFCZKPP5Z3YP6NQ7VIQXUCF264OZIJ5DTFOUUHH4YORHSSAZ` |

## Deploy transactions

| Step | Tx hash |
|---|---|
| Upload lockbox wasm | already on the network |
| Deploy factory | [`24b98d7a355621d8ccbc8ae9c36df4a2c74240349e209992acd5f77087026ee1`](https://stellar.expert/explorer/testnet/tx/24b98d7a355621d8ccbc8ae9c36df4a2c74240349e209992acd5f77087026ee1) |
| `factory.deploy(business, 8000)` | [`b91e5418a20c7a9096f25b55f2cd3866f5bf1178825c115cdea5dba2465afe71`](https://stellar.expert/explorer/testnet/tx/b91e5418a20c7a9096f25b55f2cd3866f5bf1178825c115cdea5dba2465afe71) |

Explorer: [factory](https://stellar.expert/explorer/testnet/contract/CCAIRW2AKSZ6SCCTTVLV6EXYQVSN4FQGOU2ZSHKCYVAI5JLVBMG77K6O),
[lockbox](https://stellar.expert/explorer/testnet/contract/CA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR3ORT).
