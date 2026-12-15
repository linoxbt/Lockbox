# Demo walkthrough (2026-12-15T16:24:18Z, testnet)

Lockbox `CBZTW5TNFVCUH7TDJHDLGMBT2QNB3PO7S4WDB7MDE4VQY3DVEBOFF6RY`, factory `CA5YFURKR2QQKYV7J35JT3VJPGGNFAL6DSCHMOPM5BYBMOG4VJ4MWA5G`, USDC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.

| # | Step | Signed by | Tx |
|---|---|---|---|
| 1 | `create_invoice(10 USDC)` → id 1 | business | [`4e01d4edd3a8…`](https://stellar.expert/explorer/testnet/tx/4e01d4edd3a846ac0f7b02ac4e5b0243e0962bcef902a44bff2879e17631d860) |
| | Invoice 1 payment address | | `WBZTW5TNFVCUH7TDJHDLGMBT2QNB3PO7S4WDB7MDE4VQY3DVEBOFEAAAAAAAAAAAAFPAC` |
| 2 | `acknowledge(1)` | client | [`2106b093b841…`](https://stellar.expert/explorer/testnet/tx/2106b093b841038458c804cd127fface158aefa6f3edd1387d518e3b22ec0cc2) |
| 3 | `request_advance(1, financier, 8, 0.2)` | business | [`58471f3effa8…`](https://stellar.expert/explorer/testnet/tx/58471f3effa858e3c5fd59d35c313034aefc994c93769684c4709c25984199ae) |
| – | Withdraw while the request is open | – | rejected: `Error(Contract, #12)` RequestPending |
| – | Pre-advance checklist | financier | all green |
| 4 | `advance(1, 8, 0.2, request #1)`: 8 USDC financier → business | financier | [`e7237e74a59d…`](https://stellar.expert/explorer/testnet/tx/e7237e74a59d00130704c1df22d80a09b5f266e71d91836535416645f1b1ee7b) |
| 5 | USDC `transfer(client → W, 10)`: event has `to_muxed_id = 1` | client | [`e35da9c097b0…`](https://stellar.expert/explorer/testnet/tx/e35da9c097b0807749c65815a874bef023e3b83c2ad19e1ceae1328d08ca9f7c) |
| 6 | `sweep()` by the keeper: 8.2 USDC lockbox → financier | keeper | [`313bf3cadb2a…`](https://stellar.expert/explorer/testnet/tx/313bf3cadb2a661a6553524f9417a34722dd2b42470436ea36c6de8ce2899f90) |
| 7 | `withdraw(1.8 USDC)` | business | [`6e533562d1b6…`](https://stellar.expert/explorer/testnet/tx/6e533562d1b6a636affc8c168af500b7bc8a0f17b4cfa7db8fae7f5e086ed792) |
| – | Request an advance on invoice 1 again | – | rejected: `Error(Contract, #4)` AlreadyFinanced |
| 8 | `create_invoice(5 USDC)` → id 2 | business | [`a5e54d6a9371…`](https://stellar.expert/explorer/testnet/tx/a5e54d6a9371f17a916b28fdb4490954df6c78e738818e94dfdb3e457a26f998) |
| 9 | `acknowledge(2)` | client | [`8a9edcfa8924…`](https://stellar.expert/explorer/testnet/tx/8a9edcfa8924c548f0e56f3fab22dc2839f63ef6e2c8c77ce7873cb219ed929d) |
| 10 | `request_advance(2, financier, 4, 0.1)` | business | [`5bbebe4c96a8…`](https://stellar.expert/explorer/testnet/tx/5bbebe4c96a853877e9a93d81e966fae80b94413a4b32d95669f536cff363cd4) |
| – | Advance with the earlier request's number (#1) | – | rejected: `Error(Contract, #10)` RequestMismatch |
| 11 | `advance(2, 4, 0.1, request #2)` | financier | [`4f68ef06eff5…`](https://stellar.expert/explorer/testnet/tx/4f68ef06eff5d3a2a58e17b2a928aedb85cd0e567820b854efbd8be183e0d7e3) |
| – | Withdraw while invoice 2 is financed | – | rejected: `Error(Contract, #5)` FinancingOpen |
| 12 | `repay(4.1)`: business → financier, invoice 2 Settled | business | [`5173b4bbfd80…`](https://stellar.expert/explorer/testnet/tx/5173b4bbfd80f6dd772dafbf704d2bddf928a05e452306017fe2197c9e69d67e) |
| – | Create an invoice the business owes itself | – | rejected: `Error(Contract, #14)` InvalidDebtor |
