# Deployments

Written by `scripts/deploy.sh` on 2026-12-14. **Testnet only.**
Secrets are never written here; they stay in `.local/stellar` and `.env` (both gitignored).

| What | Value |
|---|---|
| Network | Stellar testnet (`Test SDF Network ; September 2015`) |
| RPC | https://soroban-testnet.stellar.org |
| USDC (Circle testnet) SAC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| LockboxFactory | `CBBNBJALGYI26KS5LGL2NGF2FZQLGPH3LO3YR5OFVSB7ZHTNLKSYLAEP` |
| Lockbox (demo business) | `CAOWBIPICUQGLVGHZ5VUUEISTVWCGAWNYGDOG2MVSXPPFDDIWQQFIR6Z` |
| Lockbox wasm hash | `44824986e0d51ce2b9ba29ae50581665c077bc3d4c5ad4afed0aa0a589474698` |
| Factory wasm hash | `e428995c52650067dc6fc4178499bbe899694f86aa9b96ad2310fef4e1b999df` |
| Max advance | 8000 bps |
| Deploy ledger (indexer start) | 6242673 |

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
| Deploy factory | [`5b948317db614dd0b0085c313b350a19fa8ec5d2b61b9edf91fd574d8757f065`](https://stellar.expert/explorer/testnet/tx/5b948317db614dd0b0085c313b350a19fa8ec5d2b61b9edf91fd574d8757f065) |
| `factory.deploy(business, 8000)` | [`3b1c8a3afc28ebf25909f9639061fef00841d31445874fd204dcd2ca325bac6b`](https://stellar.expert/explorer/testnet/tx/3b1c8a3afc28ebf25909f9639061fef00841d31445874fd204dcd2ca325bac6b) |

Explorer: [factory](https://stellar.expert/explorer/testnet/contract/CBBNBJALGYI26KS5LGL2NGF2FZQLGPH3LO3YR5OFVSB7ZHTNLKSYLAEP),
[lockbox](https://stellar.expert/explorer/testnet/contract/CAOWBIPICUQGLVGHZ5VUUEISTVWCGAWNYGDOG2MVSXPPFDDIWQQFIR6Z).
