# Deployments (Stellar mainnet)

Written by `scripts/deploy.sh` on 2026-12-22. **Mainnet: real USDC. The contracts have not had an outside security audit.**
Secrets are never written here; they stay in `.local/stellar-mainnet` and `.env.mainnet` (both gitignored).

| What | Value |
|---|---|
| Network | Stellar mainnet (`Public Global Stellar Network ; September 2015`) |
| RPC | https://mainnet.sorobanrpc.com |
| USDC (Circle) SAC | `CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75` |
| USDC issuer | `GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN` |
| LockboxFactory | `CCLY6WEIJJCNHO4GUGTGGEYW5EX4B2S3OKJ76PKY6VQHSC6AQR6UJ7MJ` |
| Lockbox (demo business) | `CCXDOPVKUOMAASLJY3GD4O3SBVHIDL6KNBVFRDCXBXXYTNFTR2HOIQ4V` |
| Lockbox wasm hash | `4b74ce3a6df3f4c597b281ecf5e64f5068c90c1c20348d89d1d5402e7bcadfc6` |
| Factory wasm hash | `a18a6d2b44ad947ae572e7f40a0f99e676de7666ab08f9524f91474c3c688a44` |
| Max advance | 8000 bps |
| Deploy ledger (indexer start) | 66129484 |

## Demo accounts (public keys)

| Role | Address |
|---|---|
| Business | `GBBTIHTMSPJ6YBDLCHCFNR2H6A2ICXFEGPKU246K3TQWO3VOF67UWOHK` |
| Financier (closed) | `GA236BSQOS6QEP3GNWZVRV6AV6Z7Y7NJLXJFEZXVD7K22SSPIPW5COG7` |
| Client (payer, closed) | `GBC5DUSDBFPFPOBWU5EA3UHPW2PI5ECSRVBNBK4CV7Q5XBKTIJ2INRRD` |
| Keeper (pays sweep fees, XLM only) | `GDE4TSB4KJQVURP2BF76IVAPEMOXNKUERUQJ2SKKX4ZXN7HD4OYVZK6L`, since Dec 24 (D-057); the first, `GDTXPYVPW3MIO64NVSN2YRRNFMMDYA4NGO7OZ5VKO2VXOJ2XIKAMGJFY`, is closed |


## Deploy transactions

| Step | Tx hash |
|---|---|
| Upload lockbox wasm | [`fbf30adbd8e47851aa661e49f1a6b156d6fc69b306ba3723d77271831247dd4f`](https://stellar.expert/explorer/public/tx/fbf30adbd8e47851aa661e49f1a6b156d6fc69b306ba3723d77271831247dd4f) |
| Deploy factory | [`4a7066c79387f086e5ddcd117b0d99a5ebd3a8800438f35cf8b8065824550fbe`](https://stellar.expert/explorer/public/tx/4a7066c79387f086e5ddcd117b0d99a5ebd3a8800438f35cf8b8065824550fbe) |
| `factory.deploy(business, 8000)` | [`6662160d1abcfd2477103696cbccee2cac55245d083dfe4f43319c5c066ed81c`](https://stellar.expert/explorer/public/tx/6662160d1abcfd2477103696cbccee2cac55245d083dfe4f43319c5c066ed81c) |

Explorer: [factory](https://stellar.expert/explorer/public/contract/CCLY6WEIJJCNHO4GUGTGGEYW5EX4B2S3OKJ76PKY6VQHSC6AQR6UJ7MJ),
[lockbox](https://stellar.expert/explorer/public/contract/CCXDOPVKUOMAASLJY3GD4O3SBVHIDL6KNBVFRDCXBXXYTNFTR2HOIQ4V).

## Hosted services

| Service | URL |
|---|---|
| Web app | https://lockbox-stellar.netlify.app/?network=mainnet: the one Lockbox app with **Mainnet** picked in its network switch (D-056). It was a separate site before Dec 24, first on Railway, then on `lockbox-mainnet.netlify.app`, which now redirects here |
| Indexer, keeper and API | https://lockbox-api-mainnet-production.up.railway.app/health |

Railway service `lockbox-api-mainnet` (volume `lockbox-mainnet-history` at `/data`), built from
`deploy/indexer.Dockerfile` with `LOCKBOX_NETWORK=mainnet`. The web app ran on Railway (`lockbox-app-mainnet`) until
Dec 24 and is now on Netlify (D-055). The keeper's key is set only as a Railway service variable, never in a file in git.

## Costs (actual)

| Item | XLM |
|---|---|
| Upload lockbox wasm | 24.455 |
| All other deploy, trustline, account and demo fees | 6.324 |
| **Network fees, total (spent)** | **30.779** |
| Starting balances of financier, client, keeper (recoverable by merging) | 11 |
| 1.2 USDC bought on the DEX for the demo (still held; recoverable by selling) | 10.759 |

## Demo run

Run of `LOCKBOX_NETWORK=mainnet CONFIRM_MAINNET=yes bash scripts/demo.sh` on 2026-12-22. A first attempt stopped
after `request_advance` on invoice 1 (a read from the load-balanced RPC ran a ledger behind; that request was revoked
at the start of the next run). The second stopped when the client's payment was dropped from the network's queue
without being included (`NOT_FOUND` by hash); it was resumed with `--resume 20261222-113127`.

| # | Step | Signed by | Tx |
|---|---|---|---|
| 1 | Revoke leftover request | business | [`9dfa93733f9e…`](https://stellar.expert/explorer/public/tx/9dfa93733f9e4d3d240ac4135dedfcf789c44f67910be162428eb8b0badca739) |
| 2 | `create_invoice(0.5 USDC, ref sha256("DEMO-20261222-113127-1"))` → id 2 | business | [`f32076f5e1ee…`](https://stellar.expert/explorer/public/tx/f32076f5e1ee74153d1583269284478105e1576ff8a15878192a7ad1b6701cb0) |
| | Invoice 2 payment address | | `WCXDOPVKUOMAASLJY3GD4O3SBVHIDL6KNBVFRDCXBXXYTNFTR2HOIAAAAAAAAAAAAIEDQ` |
| 3 | `acknowledge(2, ref)` | client | [`eefc864b2b4d…`](https://stellar.expert/explorer/public/tx/eefc864b2b4dbca0a41189c49d688ca5457a4dbee99737815417d0fd4cce8748) |
| 4 | `request_advance(2, financier, 0.4, 0.01)` | business | [`b526a70795f1…`](https://stellar.expert/explorer/public/tx/b526a70795f1f529bb2b92e87055af02dc7a14fc78182b83cb7ee1d25e1c8e6c) |
| – | Withdraw while the request is open | – | rejected: `Error(Contract, #12)` RequestPending |
| – | Pre-advance checklist | financier | all green |
| 5 | `advance(2, 0.4, 0.01, request #2)`: 0.4 USDC financier → business | financier | [`cfe6de91eda8…`](https://stellar.expert/explorer/public/tx/cfe6de91eda831a201665345e11d390898ec26f4a38ed3a477ba665fb9df363e) |
| – | Resumed: the client's payment was dropped by the network (never included) and is sent again | – | – |
| 6 | USDC `transfer(client → W, 0.5)`: event has `to_muxed_id = 2` | client | [`b89727694118…`](https://stellar.expert/explorer/public/tx/b89727694118dc9e243d98bed6f5391e0d978676b3aee262af1700ab7af5d63a) |
| 7 | `sweep()` by the keeper: 0.41 USDC lockbox → financier | keeper | [`485e5784fb8e…`](https://stellar.expert/explorer/public/tx/485e5784fb8e0209dbb9c611fb9b5f24028aecf91e64d31eae97acddf1f77546) |
| 8 | `withdraw(0.09 USDC)` | business | [`6bb19a4026b3…`](https://stellar.expert/explorer/public/tx/6bb19a4026b3ef6ee297b99e4daca290eaee4f5e09bea5938dd118eb80f5b916) |
| – | Request an advance on invoice 2 again | – | rejected: `Error(Contract, #4)` AlreadyFinanced |
| – | Issue a second invoice with the same reference (DEMO-20261222-113127-1) | – | rejected: `Error(Contract, #17)` DuplicateReference |
| 9 | `create_invoice(0.2 USDC, ref sha256("DEMO-20261222-113127-2"))` → id 3 | business | [`2b9eb6b52f89…`](https://stellar.expert/explorer/public/tx/2b9eb6b52f89ab629aabc86fa09b1523ea6ababf77ca8219c4c7d1e03e79f1b3) |
| – | Acknowledge invoice 3 quoting invoice 2's reference | – | rejected: `Error(Contract, #18)` ReferenceMismatch |
| 10 | `acknowledge(3, ref)` | client | [`e2e908cc796d…`](https://stellar.expert/explorer/public/tx/e2e908cc796d35518b102f71b6fa05610a0c1a12ba62906671c47998e8763e22) |
| 11 | `request_advance(3, financier, 0.1, 0.01)` | business | [`afb19feccc6b…`](https://stellar.expert/explorer/public/tx/afb19feccc6bea2dadb71ab9452101079a2a7453a66a227f9f56f38320d2e9fd) |
| – | Advance with the earlier request's number (#2) | – | rejected: `Error(Contract, #10)` RequestMismatch |
| 12 | `advance(3, 0.1, 0.01, request #3)` | financier | [`614f8123ac7e…`](https://stellar.expert/explorer/public/tx/614f8123ac7e11e58820d85b8de6b710f06524b04892c6ce21a1a60e9c9b91ee) |
| – | Withdraw while invoice 3 is financed | – | rejected: `Error(Contract, #5)` FinancingOpen |
| 13 | `repay(0.11)`: business → lockbox → financier, invoice 3 Settled | business | [`2bb521a3a310…`](https://stellar.expert/explorer/public/tx/2bb521a3a310b44d5e9055620cca6f901f16f8e26cb2f2b6db365d43fddb7931) |
| – | Create an invoice the business owes itself | – | rejected: `Error(Contract, #14)` InvalidDebtor |
| – | Claim held USDC into the lockbox itself | – | rejected: `Error(Contract, #19)` InvalidRecipient |

Final balances: lockbox 0 USDC; business 0.48, financier 0.52, client 0.20 USDC.

## Demo accounts closed

On 2026-12-22, at the owner's request, the financier and client sent their USDC to the business, removed their USDC
trustlines and merged into the business (`account_merge`), returning everything they held. Both accounts no longer
exist; the invoices and events they took part in stay on chain. The keeper stays open for the hosted sweeps. A new
mainnet demo run needs new helper accounts (`deploy.sh` recreates missing ones).

| Account | USDC to business | Trustline removed | Merged into business |
|---|---|---|---|
| Financier | [`40847e178d60…`](https://stellar.expert/explorer/public/tx/40847e178d6088fe895e0b7c680a350eba8902174e4c13d5b33d0301926f0012) | [`01f858292585…`](https://stellar.expert/explorer/public/tx/01f858292585e33ca2c103eb9c543371d5844763c3685cfd248971dbeda4f058) | [`664302a1e4e8…`](https://stellar.expert/explorer/public/tx/664302a1e4e81dee80a06e3a3613131a8810e4a7556a9291dc3b595b31428ba8) |
| Client | [`5ff642b71be5…`](https://stellar.expert/explorer/public/tx/5ff642b71be59a894a97ec4fc71bd84272ee929a62f97fc590a2ee5f2dd5c19d) | [`cf17fe93a36f…`](https://stellar.expert/explorer/public/tx/cf17fe93a36fefdc7430e9d0d4d3138fa891f15ab0220f1b2bcef6c6876ee766) | [`9cfd1caf352b…`](https://stellar.expert/explorer/public/tx/9cfd1caf352b23f713800076bb73d4c36ee7f4f86b47f37c0cc90c8287c1acfe) |

Business afterwards: 54.36 XLM, 1.20 USDC.


### Live-run wallets closed (Dec 24)

At the owner's request, after the live browser runs (D-053), the six run wallets sent their USDC to the business, removed
their trustlines and merged into the business. They no longer exist; their runs stay on chain. The owner then had the
business send 52.2932318 XLM to an address of the owner's choosing, keeping the 1.5 XLM reserve its USDC
trustline needs plus 0.1 XLM for fees. The hosted mainnet app's `FINANCIER` and `CLIENT` defaults were cleared, so the
business types both addresses.

| Account | USDC to business | Trustline removed | Merged into business |
|---|---|---|---|
| live-fin-1 | [`0efab9b312d9…`](https://stellar.expert/explorer/public/tx/0efab9b312d93e782d652f4718a44ce6e1c2578233b846480ab71c0103007e9d) | [`a14d52d97a5b…`](https://stellar.expert/explorer/public/tx/a14d52d97a5bde51362a3b14da210e104146558ef0a9b3a4efdc929b63c1ab6b) | [`147c5516a180…`](https://stellar.expert/explorer/public/tx/147c5516a180b65f5215cacf950e42e293b05eb2f55a2eafe04bfb53c0c557a1) |
| live-fin-2 | [`97e3da863d9a…`](https://stellar.expert/explorer/public/tx/97e3da863d9a9c9e463289fbf36cc049da48b1c79dbfdb4b9eca80bed142f557) | [`1abf159006bb…`](https://stellar.expert/explorer/public/tx/1abf159006bb4559380c0944da9656f82b4c36c4a8608c7123622bbbd246f33a) | [`3431dbac5d13…`](https://stellar.expert/explorer/public/tx/3431dbac5d13c5e42059752fcb7507a4ec3e7f177c0db8c535ef931c0bfefa86) |
| live-client-1 | none held | [`843574c44bb1…`](https://stellar.expert/explorer/public/tx/843574c44bb1ac5dd47e875d408918c8e6d77dd4051240173b6ff09eadfcc03e) | [`a1c4f03d5da2…`](https://stellar.expert/explorer/public/tx/a1c4f03d5da2d500de37dc978bb96a22f0acb3d689421536cb528879736489eb) |
| live-client-2 | none held | [`31f374f9e94d…`](https://stellar.expert/explorer/public/tx/31f374f9e94d8608a5ea5ab0981b565889df2636223c315706041340b6be6986) | [`3ddbf5cf0d74…`](https://stellar.expert/explorer/public/tx/3ddbf5cf0d7433f1d587754787ef9a21b30eaf5c64760cfd29aabd9e6ec82cc4) |
| live-client-3 | none held | [`b2c485a4792e…`](https://stellar.expert/explorer/public/tx/b2c485a4792e5ea08559356dcc00c7fbc811247b10154babeca27bf45b6158d7) | [`328d69a114a5…`](https://stellar.expert/explorer/public/tx/328d69a114a569a939a524d12fc0b756e64d19c028b7e9cb8bd84642451b7c9f) |
| live-stranger | none held | no trustline | [`e1a36b324c75…`](https://stellar.expert/explorer/public/tx/e1a36b324c75791c68caf4e4a7fbbe6fd057051f632a5e0fe872dd07f945802a) |

Later the same day, also at the owner's request, the keeper merged into the business, returning 3.998 XLM
([`5a89c1d71b89…`](https://stellar.expert/explorer/public/tx/5a89c1d71b895e21784366651242036bd755edfecc37dfa965777aaa97d61145)). Mainnet had no keeper for a few
minutes, until the owner chose a new one.

## New keeper (Dec 24)

At the owner's request a second keeper was created and funded from the business (D-057). Its key is set only on the
Railway service `lockbox-api-mainnet` and in the gitignored `.env.mainnet`.

| Step | Transaction |
|---|---|
| fund the new keeper with 2.5 XLM from the business | [`e4f9d2654f1a…`](https://stellar.expert/explorer/public/tx/e4f9d2654f1ac1865e328b7deb705c9905884ebb20f8f179c95b4ad1f2d262fa) |

Business afterwards: 5.60 XLM, 1.20 USDC; after funding the new keeper, 3.10 XLM and 1.20 USDC.
