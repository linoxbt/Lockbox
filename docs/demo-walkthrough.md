# Demo walkthrough (2026-12-14T08:44:09Z, testnet)

Lockbox `CA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR3ORT`, factory `CCAIRW2AKSZ6SCCTTVLV6EXYQVSN4FQGOU2ZSHKCYVAI5JLVBMG77K6O`, USDC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.

| # | Step | Signed by | Tx |
|---|---|---|---|
| 1 | `create_invoice(10 USDC)` → id 3 | business | [`8f5b3df6d1d5…`](https://stellar.expert/explorer/testnet/tx/8f5b3df6d1d5f155df26c6f7da28ecd1e8f432c930e470db70e83dc59a5e0b22) |
| | Invoice 3 payment address | | `WA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR2AAAAAAAAAAAANPSU` |
| 2 | `acknowledge(3)` | client | [`636b2901ffa8…`](https://stellar.expert/explorer/testnet/tx/636b2901ffa878ceb9c11c1878f03b4dc8b0b6447347c83687c694163ed48195) |
| 3 | `request_advance(3, financier, 8, 0.2)` | business | [`018fd27339c9…`](https://stellar.expert/explorer/testnet/tx/018fd27339c9338385ab0d6c5094c2bd31824928145251fdb97d9409a9f5d6f6) |
| – | Withdraw while the request is open | – | rejected: `Error(Contract, #12)` RequestPending (12) |
| – | Pre-advance checklist | financier | all green |
| 4 | `advance(3, 8, 0.2)`: 8 USDC financier → business | financier | [`a91a5ce0fdbd…`](https://stellar.expert/explorer/testnet/tx/a91a5ce0fdbd35033a0c30eceb720d4c194702d4dd11e77854e0a1e970902df5) |
| 5 | USDC `transfer(client → W, 10)`: event has `to_muxed_id = 3` | client | [`44375ab4972d…`](https://stellar.expert/explorer/testnet/tx/44375ab4972d4412d788ffb1ce313e2484acd12390fb5fdc0d0863be4cd1b370) |
| 6 | `sweep()` by the keeper: 8.2 USDC lockbox → financier | keeper | [`3a4990b47517…`](https://stellar.expert/explorer/testnet/tx/3a4990b4751774a180691e00b330e84c5e79b1f778c49febdfce04afb8576927) |
| 7 | `withdraw(1.8 USDC)` | business | [`02ce66f46b78…`](https://stellar.expert/explorer/testnet/tx/02ce66f46b78daad3d97b267d04c4baac0c3044c54b447023eb36b2a6dd4e9fe) |
| – | Request an advance on invoice 3 again | – | rejected: `Error(Contract, #4)` AlreadyFinanced (4) |
| 8 | `create_invoice(5 USDC)` → id 4 | business | [`6f6dcb0e9ac8…`](https://stellar.expert/explorer/testnet/tx/6f6dcb0e9ac85e716c9326318767563fe05c5fa78ccd95d50ca3d01f34773763) |
| 9 | `acknowledge(4)` | client | [`0f554e4a2a50…`](https://stellar.expert/explorer/testnet/tx/0f554e4a2a505de6255df3e878030391a3a36062f089e261c74f5d205644b073) |
| 10 | `request_advance(4, financier, 4, 0.1)` | business | [`165d6cdcf7fd…`](https://stellar.expert/explorer/testnet/tx/165d6cdcf7fd04e7066c0a2cb4badc40e170c06cfc52b027805b47f8bfa4e74e) |
| 11 | `advance(4, 4, 0.1)` | financier | [`00322f3964f4…`](https://stellar.expert/explorer/testnet/tx/00322f3964f445f14a0e121578d986d2efb5358503261acf3b549712c54a6a76) |
| – | Withdraw while invoice 4 is financed | – | rejected: `Error(Contract, #5)` FinancingOpen (5) |
| 12 | `repay(4.1)`: business → financier, invoice 4 Settled | business | [`83347deadc9f…`](https://stellar.expert/explorer/testnet/tx/83347deadc9f4d5bbe223fa594dc18b97b0704a41b7b7850077d57a230ab07fd) |
