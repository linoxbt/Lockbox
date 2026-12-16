# Deployments

Written by `scripts/deploy.sh` on 2026-12-16. **Testnet only.**
Secrets are never written here; they stay in `.local/stellar` and `.env` (both gitignored).

| What | Value |
|---|---|
| Network | Stellar testnet (`Test SDF Network ; September 2015`) |
| RPC | https://soroban-testnet.stellar.org |
| USDC (Circle testnet) SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| LockboxFactory | `CBFPPGFZGJMYHXCR2F5NW7ILF6LQQWAPTLZCF4BIKRFCAAKK6LC7UXL7` |
| Lockbox (demo business) | `CD3AS6T2QOG3HWF6DVBIIRGLPSGJHONLAT6KD3GXX6ADQQCDQP3M2LQ3` |
| Lockbox wasm hash | `26625ebe6601476aeb22f2e17ffa6bf8406e78e50868a6cbea2b4dc0de50cdb5` |
| Factory wasm hash | `a18a6d2b44ad947ae572e7f40a0f99e676de7666ab08f9524f91474c3c688a44` |
| Max advance | 8000 bps |
| Deploy ledger (indexer start) | 6272538 |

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
| Upload lockbox wasm | [`4c9570910523a02f5a69ce383a3dbcbb2077688d876108eb6ec7957f5cbcfe79`](https://stellar.expert/explorer/testnet/tx/4c9570910523a02f5a69ce383a3dbcbb2077688d876108eb6ec7957f5cbcfe79) |
| Deploy factory | [`20fc50832246df92e1a8e22316792e86a983a9f3bd1d0794fe37e929c472457d`](https://stellar.expert/explorer/testnet/tx/20fc50832246df92e1a8e22316792e86a983a9f3bd1d0794fe37e929c472457d) |
| `factory.deploy(business, 8000)` | [`b5706ec8beedb7ddc169887fbc0e2eec43b07b9bb43d2f5f4cf40d835c51284b`](https://stellar.expert/explorer/testnet/tx/b5706ec8beedb7ddc169887fbc0e2eec43b07b9bb43d2f5f4cf40d835c51284b) |

Explorer: [factory](https://stellar.expert/explorer/testnet/contract/CBFPPGFZGJMYHXCR2F5NW7ILF6LQQWAPTLZCF4BIKRFCAAKK6LC7UXL7),
[lockbox](https://stellar.expert/explorer/testnet/contract/CD3AS6T2QOG3HWF6DVBIIRGLPSGJHONLAT6KD3GXX6ADQQCDQP3M2LQ3).
