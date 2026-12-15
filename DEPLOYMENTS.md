# Deployments

Written by `scripts/deploy.sh` on 2026-12-15. **Testnet only.**
Secrets are never written here; they stay in `.local/stellar` and `.env` (both gitignored).

| What | Value |
|---|---|
| Network | Stellar testnet (`Test SDF Network ; September 2015`) |
| RPC | https://soroban-testnet.stellar.org |
| USDC (Circle testnet) SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| LockboxFactory | `CA5YFURKR2QQKYV7J35JT3VJPGGNFAL6DSCHMOPM5BYBMOG4VJ4MWA5G` |
| Lockbox (demo business) | `CBZTW5TNFVCUH7TDJHDLGMBT2QNB3PO7S4WDB7MDE4VQY3DVEBOFF6RY` |
| Lockbox wasm hash | `9999b3e4c70d658699a8a542738ee069cdeea86cc5833d0640f10ea096245023` |
| Factory wasm hash | `a18a6d2b44ad947ae572e7f40a0f99e676de7666ab08f9524f91474c3c688a44` |
| Max advance | 8000 bps |
| Deploy ledger (indexer start) | 6265635 |

## Demo accounts (public keys)

| Role | Address |
|---|---|
| Business | `GCZX6IDC23HKJUU6KAHVFQZB6CLJHLQMATQQMGHNNPYGA36GYCXJUZGX` |
| Financier | `GDLQKOV7E7IG2E34CQFZGWNLHI7PCPDGFSYNBCHFASJBOCHRQDKF7SFL` |
| Client (payer) | `GCTD42M3ZHLYPT3C73HTODYBHHIMUKP7HFF2KAJMC5FOAC2Z52CCD2AH` |
| Keeper (pays sweep fees, XLM only) | `GAWHPR3GVFCZKPP5Z3YP6NQ7VIQXUCF264OZIJ5DTFOUUHH4YORHSSAZ` |
| Hosted keeper (Render, XLM only) | `GBQKRNW4TEA7PYFEAOZIRBNST5QHAFAQWUYYY3LOQYHED565ZADYP7MF` |

## Deploy transactions

| Step | Tx hash |
|---|---|
| Upload lockbox wasm | [`3b03e58150c2f2110b36ef6b2a17a4de2e71937e4ee54dadf55e61a34b1ca0be`](https://stellar.expert/explorer/testnet/tx/3b03e58150c2f2110b36ef6b2a17a4de2e71937e4ee54dadf55e61a34b1ca0be) |
| Deploy factory | [`abedc4cd31891cec7a781957fa62fba51947aba3b0576ec9cf5007796acee699`](https://stellar.expert/explorer/testnet/tx/abedc4cd31891cec7a781957fa62fba51947aba3b0576ec9cf5007796acee699) |
| `factory.deploy(business, 8000)` | [`d281241654a2793ce39a50d1ac795410d4d8a119e138671ce4412c83c0f2a5f1`](https://stellar.expert/explorer/testnet/tx/d281241654a2793ce39a50d1ac795410d4d8a119e138671ce4412c83c0f2a5f1) |

Explorer: [factory](https://stellar.expert/explorer/testnet/contract/CA5YFURKR2QQKYV7J35JT3VJPGGNFAL6DSCHMOPM5BYBMOG4VJ4MWA5G),
[lockbox](https://stellar.expert/explorer/testnet/contract/CBZTW5TNFVCUH7TDJHDLGMBT2QNB3PO7S4WDB7MDE4VQY3DVEBOFF6RY).
