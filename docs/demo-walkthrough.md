# Demo walkthrough (2026-12-21T21:40:08Z, testnet)

Lockbox `CCRFPF4MEXKQRXNALMLNLJDSALYLZWTDIAE7Q76KIDXZIPP3ON67NG4R`, factory `CDY26XWWGLHG4YVYI4TDTOZNVYXQCUUQJW4QI4APJYOBGXMVZDAE63IR`, USDC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.

| # | Step | Signed by | Tx |
|---|---|---|---|
| 1 | `create_invoice(10 USDC, ref sha256("DEMO-20261221-214011-1"))` → id 1 | business | [`90e14143fd3d…`](https://stellar.expert/explorer/testnet/tx/90e14143fd3d91da6b9348808efc0dcf88b59369351bcce93c93e0554d129a92) |
| | Invoice 1 payment address | | `WCRFPF4MEXKQRXNALMLNLJDSALYLZWTDIAE7Q76KIDXZIPP3ON67MAAAAAAAAAAAAHC5K` |
| 2 | `acknowledge(1, ref)` | client | [`25a70bc6489a…`](https://stellar.expert/explorer/testnet/tx/25a70bc6489ad5f7f2dda46dce4d14a7e05849b339321280411bcbd82832f7dd) |
| 3 | `request_advance(1, financier, 8, 0.2)` | business | [`e3fd0470b2a9…`](https://stellar.expert/explorer/testnet/tx/e3fd0470b2a9f2a1eea3e428fc860c9a053999cc783f861a5a6913ca98b69a1c) |
| – | Withdraw while the request is open | – | rejected: `Error(Contract, #12)` RequestPending |
| – | Pre-advance checklist | financier | all green |
| 4 | `advance(1, 8, 0.2, request #1)`: 8 USDC financier → business | financier | [`6694fa3ed382…`](https://stellar.expert/explorer/testnet/tx/6694fa3ed38251c64c35de3439e86da500a53e4f2d020f6c76d568e72e7d4565) |
| 5 | USDC `transfer(client → W, 10)`: event has `to_muxed_id = 1` | client | [`8f183e03f4c7…`](https://stellar.expert/explorer/testnet/tx/8f183e03f4c7fb8f45c309e8ea89a36fe37e7dda5b5a076399f5cbd98bd1074f) |
| 6 | `sweep()` by the keeper: 8.2 USDC lockbox → financier | keeper | [`c6cd6a68e8b2…`](https://stellar.expert/explorer/testnet/tx/c6cd6a68e8b206336b43f9117bec95ad46633c9a3c5d1a44619b13f55fbe71d8) |
| 7 | `withdraw(1.8 USDC)` | business | [`4b816e1fa51d…`](https://stellar.expert/explorer/testnet/tx/4b816e1fa51d5fbd59c4cde513f828d309fba4d6d1e9fc0bc88022704516d628) |
| – | Request an advance on invoice 1 again | – | rejected: `Error(Contract, #4)` AlreadyFinanced |
| – | Issue a second invoice with the same reference (DEMO-20261221-214011-1) | – | rejected: `Error(Contract, #17)` DuplicateReference |
| 8 | `create_invoice(5 USDC, ref sha256("DEMO-20261221-214011-2"))` → id 2 | business | [`a5285fdae1b0…`](https://stellar.expert/explorer/testnet/tx/a5285fdae1b02dd5035c71e7c13b2edd6e9c334590f6b9b5325b6ac1c6b95ea8) |
| – | Acknowledge invoice 2 quoting invoice 1's reference | – | rejected: `Error(Contract, #18)` ReferenceMismatch |
| 9 | `acknowledge(2, ref)` | client | [`d90c38f9d8db…`](https://stellar.expert/explorer/testnet/tx/d90c38f9d8dbe8ecf3c424c054605930126b6927675d29c7c6e416f44a172e67) |
| 10 | `request_advance(2, financier, 4, 0.1)` | business | [`4f72fcf14f3d…`](https://stellar.expert/explorer/testnet/tx/4f72fcf14f3dbed6b5afa0878b980dc283e129a190de4e9aab5e5b5496258a32) |
| – | Advance with the earlier request's number (#1) | – | rejected: `Error(Contract, #10)` RequestMismatch |
| 11 | `advance(2, 4, 0.1, request #2)` | financier | [`02f05c69e938…`](https://stellar.expert/explorer/testnet/tx/02f05c69e938fbb37d1c752eea530f61fcbf09e08e6f43ebbc9b0974e7a6c5e1) |
| – | Withdraw while invoice 2 is financed | – | rejected: `Error(Contract, #5)` FinancingOpen |
| 12 | `repay(4.1)`: business → lockbox → financier, invoice 2 Settled | business | [`f38943da5bb6…`](https://stellar.expert/explorer/testnet/tx/f38943da5bb648e7a108f68020c1c59435f89c0770b1d4e157614d8a57726c8e) |
| – | Create an invoice the business owes itself | – | rejected: `Error(Contract, #14)` InvalidDebtor |
| – | Claim held USDC into the lockbox itself | – | rejected: `Error(Contract, #19)` InvalidRecipient |
