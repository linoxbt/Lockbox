# Demo walkthrough (2026-12-16T02:07:55Z, testnet)

Lockbox `CD3AS6T2QOG3HWF6DVBIIRGLPSGJHONLAT6KD3GXX6ADQQCDQP3M2LQ3`, factory `CBFPPGFZGJMYHXCR2F5NW7ILF6LQQWAPTLZCF4BIKRFCAAKK6LC7UXL7`, USDC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.

| # | Step | Signed by | Tx |
|---|---|---|---|
| 1 | `create_invoice(10 USDC, ref sha256("DEMO-20261216-020759-1"))` → id 1 | business | [`797c1aa80f67…`](https://stellar.expert/explorer/testnet/tx/797c1aa80f6710f57fb07a5d382315fd6ab9106bbbbdb3133dd3faeeb52a93f7) |
| | Invoice 1 payment address | | `WD3AS6T2QOG3HWF6DVBIIRGLPSGJHONLAT6KD3GXX6ADQQCDQP3M2AAAAAAAAAAAAHVTE` |
| 2 | `acknowledge(1, ref)` | client | [`2932f5d2452d…`](https://stellar.expert/explorer/testnet/tx/2932f5d2452d89d722f27dc18568a47746b983cb13a4a162386c5a8e67ff3c50) |
| 3 | `request_advance(1, financier, 8, 0.2)` | business | [`4c85ed821d72…`](https://stellar.expert/explorer/testnet/tx/4c85ed821d725ad44db063bb051f15327a526cf20e16e24802117f661cc7f4fa) |
| – | Withdraw while the request is open | – | rejected: `Error(Contract, #12)` RequestPending |
| – | Pre-advance checklist | financier | all green |
| 4 | `advance(1, 8, 0.2, request #1)`: 8 USDC financier → business | financier | [`7789b8d6508b…`](https://stellar.expert/explorer/testnet/tx/7789b8d6508beed680bccfb462d99b2fdc2a48155d259865fd79d8aa25c37c0b) |
| 5 | USDC `transfer(client → W, 10)`: event has `to_muxed_id = 1` | client | [`7313dedd09c7…`](https://stellar.expert/explorer/testnet/tx/7313dedd09c75e205c08b97e8efadb5089249d665ce18b6ba67bc11315e521d5) |
| 6 | `sweep()` by the keeper: 8.2 USDC lockbox → financier | keeper | [`fb1bef61085e…`](https://stellar.expert/explorer/testnet/tx/fb1bef61085e72de07308772af6e99a9c8d9101ab049809d6f1c18ba75136fed) |
| 7 | `withdraw(1.8 USDC)` | business | [`0e20a7929d5d…`](https://stellar.expert/explorer/testnet/tx/0e20a7929d5dd63d3a9e25cf406d5a9dd46407c1c195af2b4caabb5a38d0bcd7) |
| – | Request an advance on invoice 1 again | – | rejected: `Error(Contract, #4)` AlreadyFinanced |
| – | Issue a second invoice with the same reference (DEMO-20261216-020759-1) | – | rejected: `Error(Contract, #17)` DuplicateReference |
| 8 | `create_invoice(5 USDC, ref sha256("DEMO-20261216-020759-2"))` → id 2 | business | [`b96f2ec397f9…`](https://stellar.expert/explorer/testnet/tx/b96f2ec397f91f63f7437ed0f1013ea90c778784bc4e7aee9fb36b0aec61ccb0) |
| – | Acknowledge invoice 2 quoting invoice 1's reference | – | rejected: `Error(Contract, #18)` ReferenceMismatch |
| 9 | `acknowledge(2, ref)` | client | [`e6fd9a33ad69…`](https://stellar.expert/explorer/testnet/tx/e6fd9a33ad69297c5db7a2e0035abecaf0e84546bffd44f3d734575470cca362) |
| 10 | `request_advance(2, financier, 4, 0.1)` | business | [`95a595a23ea2…`](https://stellar.expert/explorer/testnet/tx/95a595a23ea2f1c5982e948ea9973b01d075409e1f17f095b2558474866d5494) |
| – | Advance with the earlier request's number (#1) | – | rejected: `Error(Contract, #10)` RequestMismatch |
| 11 | `advance(2, 4, 0.1, request #2)` | financier | [`31e45c44051c…`](https://stellar.expert/explorer/testnet/tx/31e45c44051c547205d8fbf4ad46ab5920f000225722426729597a6acc399e03) |
| – | Withdraw while invoice 2 is financed | – | rejected: `Error(Contract, #5)` FinancingOpen |
| 12 | `repay(4.1)`: business → lockbox → financier, invoice 2 Settled | business | [`fc52c11ba8bb…`](https://stellar.expert/explorer/testnet/tx/fc52c11ba8bbac5c33513c265c459cc76a91d6ec47e86f9334d4fd8f1fc4279c) |
| – | Create an invoice the business owes itself | – | rejected: `Error(Contract, #14)` InvalidDebtor |
