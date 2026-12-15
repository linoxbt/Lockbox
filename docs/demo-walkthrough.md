# Demo walkthrough (2026-12-15T16:48:59Z, testnet)

Lockbox `CCNEVGT45O4MN6RLIONUSM3HKISQPQLGYDXYAZX4T3HG4CCJPNDB3Z3T`, factory `CC7A7W2GUWEAYVXZ3LEX45KDDBBLPLY33SHBAYVTNJTSOTNJWG74VGU5`, USDC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.

| # | Step | Signed by | Tx |
|---|---|---|---|
| 1 | `create_invoice(10 USDC)` → id 1 | business | [`1e5a6ebd2cea…`](https://stellar.expert/explorer/testnet/tx/1e5a6ebd2ceafbbee7fe01f5b3bcc48504799fb9287eb0188a4474b1e0338716) |
| | Invoice 1 payment address | | `WCNEVGT45O4MN6RLIONUSM3HKISQPQLGYDXYAZX4T3HG4CCJPNDB2AAAAAAAAAAAAFIPY` |
| 2 | `acknowledge(1)` | client | [`0196b7c0bab6…`](https://stellar.expert/explorer/testnet/tx/0196b7c0bab69224cba08ed2e7528407f942e85cb03f31cd22de7eb6b78b1566) |
| 3 | `request_advance(1, financier, 8, 0.2)` | business | [`4aa44f3fb524…`](https://stellar.expert/explorer/testnet/tx/4aa44f3fb524764b48b31b9f351a443b7efc5a2844059da05aaa320b3dd7acd5) |
| – | Withdraw while the request is open | – | rejected: `Error(Contract, #12)` RequestPending |
| – | Pre-advance checklist | financier | all green |
| 4 | `advance(1, 8, 0.2, request #1)`: 8 USDC financier → business | financier | [`49d2b93b99e6…`](https://stellar.expert/explorer/testnet/tx/49d2b93b99e64075a4e4041b579e590dde385c7325b6fc2130208930f21053e9) |
| 5 | USDC `transfer(client → W, 10)`: event has `to_muxed_id = 1` | client | [`1432c7b38669…`](https://stellar.expert/explorer/testnet/tx/1432c7b386690f69dd476f74156a2fd8e153c6eb04c73de200b48b22fc075b55) |
| 6 | `sweep()` by the keeper: 8.2 USDC lockbox → financier | keeper | [`6db9fdd4edc3…`](https://stellar.expert/explorer/testnet/tx/6db9fdd4edc3d74bbdbf86db6aa25f797dacb4c0c2e28a048fbf8b4747046a43) |
| 7 | `withdraw(1.8 USDC)` | business | [`8a671eba1ce1…`](https://stellar.expert/explorer/testnet/tx/8a671eba1ce1cc654a3eb532ddf62c7c0cb84a6e599041c08b80fa9439caf0ed) |
| – | Request an advance on invoice 1 again | – | rejected: `Error(Contract, #4)` AlreadyFinanced |
| 8 | `create_invoice(5 USDC)` → id 2 | business | [`bb9e4900cb50…`](https://stellar.expert/explorer/testnet/tx/bb9e4900cb5021fbbda1fbaf2d6c4bf41782716c04204c46041cf89d7b82e9dc) |
| 9 | `acknowledge(2)` | client | [`6d155a0dd1e9…`](https://stellar.expert/explorer/testnet/tx/6d155a0dd1e93a9af71db7f3655efe490218b0c306f845de34d0be89ef1e6c5e) |
| 10 | `request_advance(2, financier, 4, 0.1)` | business | [`ac4a037fb8a9…`](https://stellar.expert/explorer/testnet/tx/ac4a037fb8a949a8549fd17df850cea75bec5515cba59c43ffbf2ebdcb4686c3) |
| – | Advance with the earlier request's number (#1) | – | rejected: `Error(Contract, #10)` RequestMismatch |
| 11 | `advance(2, 4, 0.1, request #2)` | financier | [`63101d1ea1f6…`](https://stellar.expert/explorer/testnet/tx/63101d1ea1f628e6b8f4cea3d2c86bf6d855f3d39a9bb29c48b1a4242a25a832) |
| – | Withdraw while invoice 2 is financed | – | rejected: `Error(Contract, #5)` FinancingOpen |
| 12 | `repay(4.1)`: business → lockbox → financier, invoice 2 Settled | business | [`d4e573c5e5bb…`](https://stellar.expert/explorer/testnet/tx/d4e573c5e5bbe45a42ea2c107fd5b96dc9b41b0617dcfb760ea3f9852df6c976) |
| – | Create an invoice the business owes itself | – | rejected: `Error(Contract, #14)` InvalidDebtor |
