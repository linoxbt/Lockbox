# Deployments

Written by `scripts/deploy.sh` on 2026-12-21. **Testnet only.**
Secrets are never written here; they stay in `.local/stellar` and `.env` (both gitignored).

| What | Value |
|---|---|
| Network | Stellar testnet (`Test SDF Network ; September 2015`) |
| RPC | https://soroban-testnet.stellar.org |
| USDC (Circle testnet) SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| LockboxFactory | `CDY26XWWGLHG4YVYI4TDTOZNVYXQCUUQJW4QI4APJYOBGXMVZDAE63IR` |
| Lockbox (demo business) | `CCRFPF4MEXKQRXNALMLNLJDSALYLZWTDIAE7Q76KIDXZIPP3ON67NG4R` |
| Lockbox wasm hash | `4b74ce3a6df3f4c597b281ecf5e64f5068c90c1c20348d89d1d5402e7bcadfc6` |
| Factory wasm hash | `a18a6d2b44ad947ae572e7f40a0f99e676de7666ab08f9524f91474c3c688a44` |
| Max advance | 8000 bps |
| Deploy ledger (indexer start) | 6373105 |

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
| Upload lockbox wasm | already on the network |
| Deploy factory | [`f88414e397e715ec01f427f8f1ef97f85837e95b3f7caa27063e24ad6a98cda4`](https://stellar.expert/explorer/testnet/tx/f88414e397e715ec01f427f8f1ef97f85837e95b3f7caa27063e24ad6a98cda4) |
| `factory.deploy(business, 8000)` | [`585becb705594c1e9fee269464ed2e0856133a0229e39cf321b4666a438d6f7a`](https://stellar.expert/explorer/testnet/tx/585becb705594c1e9fee269464ed2e0856133a0229e39cf321b4666a438d6f7a) |

Explorer: [factory](https://stellar.expert/explorer/testnet/contract/CDY26XWWGLHG4YVYI4TDTOZNVYXQCUUQJW4QI4APJYOBGXMVZDAE63IR),
[lockbox](https://stellar.expert/explorer/testnet/contract/CCRFPF4MEXKQRXNALMLNLJDSALYLZWTDIAE7Q76KIDXZIPP3ON67NG4R).
