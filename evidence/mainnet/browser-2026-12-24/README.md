# Live mainnet runs in a real browser, Dec 24, 2026

Four runs on Stellar mainnet with real USDC, through the hosted mainnet app (https://lockbox-app-mainnet-production.up.railway.app, retired since: the same app now runs at https://lockbox-stellar.netlify.app/?network=mainnet, D-055 and D-056). Every wallet is a separate Chromium profile with **Varial 5.55.0** (the wallet formerly called Freighter, installed from its Chrome Web Store package), imported from its recovery phrase. Nothing is injected into the app: each transaction was built by the app, shown in Varial's own prompt, approved there and submitted. The script is [`scripts/tools/live-mainnet.ts`](../../../scripts/tools/live-mainnet.ts), started by [`scripts/live-runs.sh`](../../../scripts/live-runs.sh).

**Result:** all four runs pass. 47 run transactions (43 signed in Varial, 4 by the keeper) and 35 setup transactions, all successful on mainnet, for 0.8604 XLM in fees. The advance run was run again in the afternoon on the redesigned app, in the evening on the Swiper rebuild, and late in the evening on the lighter landing page (below). `pnpm verify` re-checks each one against Horizon ([`transactions.json`](transactions.json)).

## The late-evening advance run (invoice 9)

The advance run again, at 21:40 to 21:45 UTC, after the Swiper motion (D-069) and the lighter landing page (D-070),
at https://lockbox-stellar.netlify.app with mainnet picked, and the hosted `keeper-2`. It passed first time, 12 of 12
steps, and is now the advance run's latest pass, so `pnpm verify` counts it (still 35 steps across the four runs).

A 0.30 USDC invoice (invoice 9, `LIVE-202612242140-A`) is created and acknowledged in Varial, advanced 0.20 with a
0.01 fee after every pre-advance check passes, paid in full by the client; the hosted keeper repays the lender 0.21
from that payment; the business withdraws the 0.09 left. 7 run transactions, 6 signed in Varial and 1 by the keeper:
receipts `receipts/advance/24` to `30`, screenshots in [`../browser-2026-12-24-2140/`](../browser-2026-12-24-2140/).
Setup reopened `live-fin-1` (1.6 XLM, 0.21 USDC) and `live-client-1` (1.6 XLM, 0.30 USDC) from the owner's wallet;
afterwards both returned their USDC, removed their trustlines and merged back. The owner's wallet ends with the same
0.70 USDC; setup, run and closing cost 0.13 XLM in fees.

## The evening advance run (invoice 8)

The advance run again, at 18:43 to 18:48 UTC, on the frontend rebuilt in the Swiper template's language (D-067) at
https://lockbox-stellar.netlify.app with mainnet picked, and the hosted `keeper-2`. It passed first time, 12 of 12
steps; the late-evening run above has since replaced it as the advance run's latest pass.

A 0.30 USDC invoice (invoice 8, `LIVE-202612241843-A`) is created and acknowledged in Varial, advanced 0.20 with a
0.01 fee after every pre-advance check passes, paid in full by the client; the hosted keeper repays the lender 0.21
from that payment; the business withdraws the 0.09 left. 7 run transactions, 6 signed in Varial and 1 by the keeper:
receipts `receipts/advance/17` to `23`, screenshots in [`../browser-2026-12-24-1843/`](../browser-2026-12-24-1843/).
Setup reopened `live-fin-1` (1.6 XLM, 0.21 USDC) and `live-client-1` (1.6 XLM, 0.30 USDC) from the owner's wallet;
afterwards both returned their USDC, removed their trustlines and merged back. The owner's wallet ends with the same
0.70 USDC; setup, run and closing cost 0.13 XLM in fees.

## The afternoon advance run (invoice 7)

The advance run again, at 12:52 to 13:07 UTC, on the redesigned app at https://lockbox-stellar.netlify.app with
mainnet picked, and the second keeper (`keeper-2`, D-057). It is now the advance run's latest pass, so `pnpm verify`
counts it in place of the overnight one; both stay on chain and in [`../../runs/`](../../runs/).

A 0.30 USDC invoice (invoice 7, `LIVE-202612241252-A`) is advanced 0.20 with a 0.01 fee; the client pays in full; the
hosted keeper repays the lender 0.21 from that payment; the business withdraws the 0.09 left. Receipts
`receipts/advance/10` to `16`. Its setup swapped 0.5 USDC of the owner's into 4.28 XLM on the Stellar exchange and
reopened `live-fin-1` and `live-client-1` with 1.6 XLM each (the same keys, so the same addresses); afterwards both were
merged back into the owner's wallet.

Three earlier attempts stopped before any money moved, each on a gap in the run script after the redesign, and are
kept as FAIL records: the invoice number read from a pay link that now carries `?network=` (12:52, after the invoice
and its acknowledgement, which the passing run reused), the lender field's renamed label (12:55), and a pay link built
before the backend reported the lockbox address (12:58). Screenshots of each attempt are in their own
`browser-2026-12-24-HHMM/` folder.

## Receipts

Every run transaction has a receipt in [`receipts/`](receipts/), one folder per run, read back from Horizon by
[`scripts/tools/live-receipts.ts`](../../../scripts/tools/live-receipts.ts): what it was and what it proves, the
ledger and time, the signer and how it signed, the contract function with its arguments, every USDC transfer it made
with each party's role, and the step's screenshots. For example, the keeper repaying the lender out of the client's
payment: [`receipts/advance/08-sweep.json`](receipts/advance/08-sweep.json).

## Wallets

Throwaway wallets created and funded from the owner's wallet for these runs (setup transactions in [`transactions.json`](transactions.json)). Their keys are not in this repository. After the runs all six (not the business or keeper) were merged into the owner's
wallet ([`DEPLOYMENTS.mainnet.md`](../../../DEPLOYMENTS.mainnet.md)); the accounts no longer exist, and their runs stay on chain.

| Wallet | Role | Address |
|---|---|---|
| business | the business (the owner's own wallet) | [`GBBTIHTMSPJ6YBDLCHCFNR2H6A2ICXFEGPKU246K3TQWO3VOF67UWOHK`](https://stellar.expert/explorer/public/account/GBBTIHTMSPJ6YBDLCHCFNR2H6A2ICXFEGPKU246K3TQWO3VOF67UWOHK) |
| live-fin-1 | financier in the advance runs (invoices 4 and 7) and the refused run | [`GBXTCMS6B55YWNN27E4CCYLFR2ZMPPZTYCWYTPFPMRHI64MJ4IGQIW6B`](https://stellar.expert/explorer/public/account/GBXTCMS6B55YWNN27E4CCYLFR2ZMPPZTYCWYTPFPMRHI64MJ4IGQIW6B) |
| live-fin-2 | financier in the release run | [`GDL4USHUCHLOAEOS6NY5CITTCIRYZDB7Y5OQ2BXEM6M545L3PAMTS3DH`](https://stellar.expert/explorer/public/account/GDL4USHUCHLOAEOS6NY5CITTCIRYZDB7Y5OQ2BXEM6M545L3PAMTS3DH) |
| live-client-1 | client, invoices 4 and 7 | [`GC4JV3XMUSGD7XX57SVNH53HLO7C4EZQLAFIGGXOEZCLTNYJMNBWLQMN`](https://stellar.expert/explorer/public/account/GC4JV3XMUSGD7XX57SVNH53HLO7C4EZQLAFIGGXOEZCLTNYJMNBWLQMN) |
| live-client-2 | client, invoice 5 | [`GDKZJSIAFJLPXTDD7FJ4I6DPYPBWZRBME36QIF6ELGR2JH6U2BDIHJQZ`](https://stellar.expert/explorer/public/account/GDKZJSIAFJLPXTDD7FJ4I6DPYPBWZRBME36QIF6ELGR2JH6U2BDIHJQZ) |
| live-client-3 | client, invoice 6 | [`GDHKREPRGO7RMZBA7A4BVRAGTD5TI23CCON63MOFW2GZ2VSEFAYONQIZ`](https://stellar.expert/explorer/public/account/GDHKREPRGO7RMZBA7A4BVRAGTD5TI23CCON63MOFW2GZ2VSEFAYONQIZ) |
| live-stranger | a wallet with XLM only and no part in any invoice | [`GDPBR53I44MMWK4JJBPWR7EECFBUJP2QQVDT4RONVNZ5BBGZVTERJWNP`](https://stellar.expert/explorer/public/account/GDPBR53I44MMWK4JJBPWR7EECFBUJP2QQVDT4RONVNZ5BBGZVTERJWNP) |
| keeper-2 | the hosted keeper since Dec 24 (D-057), in the afternoon advance run | [`GDE4TSB4KJQVURP2BF76IVAPEMOXNKUERUQJ2SKKX4ZXN7HD4OYVZK6L`](https://stellar.expert/explorer/public/account/GDE4TSB4KJQVURP2BF76IVAPEMOXNKUERUQJ2SKKX4ZXN7HD4OYVZK6L) |
| keeper | the hosted keeper | [`GDTXPYVPW3MIO64NVSN2YRRNFMMDYA4NGO7OZ5VKO2VXOJ2XIKAMGJFY`](https://stellar.expert/explorer/public/account/GDTXPYVPW3MIO64NVSN2YRRNFMMDYA4NGO7OZ5VKO2VXOJ2XIKAMGJFY) |

## Stranger

A wallet with no part in any invoice: the app keeps it read-only, and a pay link for a contract the factory didn't make shows Don't pay. No transaction is sent.

Records, oldest first (every attempt is kept: [`evidence/runs/`](../../runs/)):

- [`2026-12-24T00-13-05-300Z-mainnet-browser-stranger-FAIL.json`](../../runs/2026-12-24T00-13-05-300Z-mainnet-browser-stranger-FAIL.json): FAIL, 0/1 steps — connect a stranger's wallet on the business screen: read-only: locator.click: Timeout 30000ms exceeded.
- [`2026-12-24T00-15-01-991Z-mainnet-browser-stranger-FAIL.json`](../../runs/2026-12-24T00-15-01-991Z-mainnet-browser-stranger-FAIL.json): FAIL, 0/1 steps — connect a stranger's wallet on the business screen: read-only: browserContext.waitForEvent: Timeout 60000ms exceeded while waiting for event "page"
- [`2026-12-24T00-16-41-548Z-mainnet-browser-stranger-FAIL.json`](../../runs/2026-12-24T00-16-41-548Z-mainnet-browser-stranger-FAIL.json): FAIL, 0/1 steps — connect a stranger's wallet on the business screen: read-only: page.waitForTimeout: Target page, context or browser has been closed
- [`2026-12-24T00-17-01-531Z-mainnet-browser-stranger-FAIL.json`](../../runs/2026-12-24T00-17-01-531Z-mainnet-browser-stranger-FAIL.json): FAIL, 2/3 steps — open a real invoice's pay link: cannot acknowledge someone else's invoice: no refusal shown
- [`2026-12-24T00-29-46-124Z-mainnet-browser-stranger-PASS.json`](../../runs/2026-12-24T00-29-46-124Z-mainnet-browser-stranger-PASS.json): PASS, 4/4 steps

| Record | Step | Who | What happened | Transaction | Screens |
|---|---|---|---|---|---|
| 00:13:05 | 1 | stranger | **failed:** connect a stranger's wallet on the business screen: read-only — locator.click: Timeout 30000ms exceeded. |  |  |
| 00:15:01 | 1 | stranger | **failed:** connect a stranger's wallet on the business screen: read-only — browserContext.waitForEvent: Timeout 60000ms exceeded while waiting for event "page" |  | [app](screens/stranger-01-connect-a-stranger-s-wallet-on-the-business-screen-read-only.png) |
| 00:16:41 | 1 | stranger | **failed:** connect a stranger's wallet on the business screen: read-only — page.waitForTimeout: Target page, context or browser has been closed |  | [app](screens/stranger-01-connect-a-stranger-s-wallet-on-the-business-screen-read-only.png) |
| 00:17:01 | 1 | stranger | connect a stranger's wallet on the business screen: read-only — not the business of this lockbox: read-only; withdraw: Only the business can do this |  | [app](screens/stranger-01-connect-a-stranger-s-wallet-on-the-business-screen-read-only.png) |
| 00:17:01 | 2 | stranger | open the financier screen: read-only, cannot advance — Signed in as GDPBR5…ERJWNPdisconnect |  | [app](screens/stranger-02-open-the-financier-screen-read-only-cannot-advance.png) |
| 00:17:01 | 3 | stranger | **failed:** open a real invoice's pay link: cannot acknowledge someone else's invoice — no refusal shown |  | [app](screens/stranger-03-open-a-real-invoice-s-pay-link-cannot-acknowledge-someone-else-s-invoice.png) |
| 00:29:46 | 1 | stranger | connect a stranger's wallet on the business screen: read-only — not the business of this lockbox: read-only; withdraw: Only the business can do this |  | [app](screens/stranger-01-connect-a-stranger-s-wallet-on-the-business-screen-read-only.png) |
| 00:29:46 | 2 | stranger | open the financier screen: read-only, cannot advance — Signed in as GDPBR5…ERJWNPdisconnect |  | [app](screens/stranger-02-open-the-financier-screen-read-only-cannot-advance.png) |
| 00:29:46 | 3 | stranger | open a real invoice's pay link: Pay stays off for a wallet with no USDC — This wallet holds no USDC. Pay from a wallet that has USDC on Stellar |  | [app](screens/stranger-03-open-a-real-invoice-s-pay-link-pay-stays-off-for-a-wallet-with-no-usdc.png) |
| 00:29:46 | 4 | stranger | open a pay link for a contract the factory didn't create: Don't pay — Don't pay this link.This contract was not created by the Lockbox factory. It isn't a Lockbox invoice, so this page shows nothing from it.If you expected an invo |  | [app](screens/stranger-04-open-a-pay-link-for-a-contract-the-factory-didn-t-create-don-t-pay.png) |

## Advance

A 0.30 USDC invoice is advanced 0.20 (+0.01 fee); the client pays in full; the keeper repays the financier from that payment; the business withdraws the rest.

Records, oldest first (every attempt is kept: [`evidence/runs/`](../../runs/)):

- [`2026-12-24T00-30-15-403Z-mainnet-browser-advance-FAIL.json`](../../runs/2026-12-24T00-30-15-403Z-mainnet-browser-advance-FAIL.json): FAIL, 2/3 steps — create a 0.30 USDC invoice for the client: create is disabled: Enter the client's G address
- [`2026-12-24T00-31-40-204Z-mainnet-browser-advance-FAIL.json`](../../runs/2026-12-24T00-31-40-204Z-mainnet-browser-advance-FAIL.json): FAIL, 6/7 steps — connect the financier wallet; every pre-advance check passes: a check failed: {"factory":true,"usdc":true,"terms":false,"invoice":true,"rpc":true,"indexer":true}
- [`2026-12-24T00-35-13-779Z-mainnet-browser-advance-FAIL.json`](../../runs/2026-12-24T00-35-13-779Z-mainnet-browser-advance-FAIL.json): FAIL, 7/8 steps — withdraw is locked while the advance is open: locator.waitFor: Timeout 30000ms exceeded.
- [`2026-12-24T00-39-32-880Z-mainnet-browser-advance-PASS.json`](../../runs/2026-12-24T00-39-32-880Z-mainnet-browser-advance-PASS.json): PASS, 8/8 steps

| Record | Step | Who | What happened | Transaction | Screens |
|---|---|---|---|---|---|
| 00:30:15 | 1 | business | connect the business wallet in Varial |  | [app](screens/advance-01-connect-the-business-wallet-in-varial.png) |
| 00:30:15 | 2 | business | withdraw anything left in the lockbox first — nothing to withdraw: Nothing to withdraw |  | [app](screens/advance-02-withdraw-anything-left-in-the-lockbox-first.png) |
| 00:30:15 | 3 | business | **failed:** create a 0.30 USDC invoice for the client — create is disabled: Enter the client's G address |  | [app](screens/advance-03-create-a-0-30-usdc-invoice-for-the-client.png) |
| 00:31:40 | 1 | business | connect the business wallet in Varial |  | [app](screens/advance-01-connect-the-business-wallet-in-varial.png) |
| 00:31:40 | 2 | business | withdraw anything left in the lockbox first — nothing to withdraw: Nothing to withdraw |  | [app](screens/advance-02-withdraw-anything-left-in-the-lockbox-first.png) |
| 00:31:40 | 3 | business | create a 0.30 USDC invoice for the client — invoice 4, LIVE-202612240031-A | [`8803236700…`](https://stellar.expert/explorer/public/tx/88032367002d9f59a01771db118871524545e7a40b80c5e3043896bb5b042661) | [app](screens/advance-03-create-a-0-30-usdc-invoice-for-the-client.png) [wallet](screens/advance-03-business-varial-create.png) |
| 00:31:40 | 4 | client | open the pay link and connect the client wallet — Unpaid 0.00 of 0.30 paid |  | [app](screens/advance-04-open-the-pay-link-and-connect-the-client-wallet.png) |
| 00:31:40 | 5 | client | acknowledge the invoice with its number | [`b722238077…`](https://stellar.expert/explorer/public/tx/b7222380774c017224ef790c4c0a38d945f42edf4aad6466be5563ad0ff1592f) | [app](screens/advance-05-acknowledge-the-invoice-with-its-number.png) [wallet](screens/advance-05-client-varial-ack.png) |
| 00:31:40 | 6 | business | request a 0.20 USDC advance with a 0.01 fee | [`75d71a0ab1…`](https://stellar.expert/explorer/public/tx/75d71a0ab1044c45a6076f9e462397fc5d7fcc78559d8e0e5475b6dd3926d4e2) | [app](screens/advance-06-request-a-0-20-usdc-advance-with-a-0-01-fee.png) [wallet](screens/advance-06-business-varial-request.png) |
| 00:31:40 | 7 | financier | **failed:** connect the financier wallet; every pre-advance check passes — a check failed: {"factory":true,"usdc":true,"terms":false,"invoice":true,"rpc":true,"indexer":true} |  | [app](screens/advance-07-connect-the-financier-wallet-every-pre-advance-check-passes.png) |
| 00:35:13 | 1 | business | connect the business wallet in Varial |  | [app](screens/advance-01-connect-the-business-wallet-in-varial.png) |
| 00:35:13 | 2 | business | revoke the request an earlier attempt left open | [`5701bd132c…`](https://stellar.expert/explorer/public/tx/5701bd132c538888a98e54c9159bf90e0c4ed2d04393b754e3015c47c7e307d5) | [app](screens/advance-02-revoke-the-request-an-earlier-attempt-left-open.png) [wallet](screens/advance-02-business-varial-revoke.png) |
| 00:35:13 | 3 | business | withdraw anything left in the lockbox first — nothing to withdraw: Nothing to withdraw |  | [app](screens/advance-03-withdraw-anything-left-in-the-lockbox-first.png) |
| 00:35:13 | 4 | client | open invoice 4's pay link (created and acknowledged by the earlier attempt) — Unpaid 0.00 of 0.30 paid |  | [app](screens/advance-04-open-invoice-4-s-pay-link-created-and-acknowledged-by-the-earlier-attempt-.png) |
| 00:35:13 | 5 | business | request a 0.20 USDC advance with a 0.01 fee | [`6b05a4183e…`](https://stellar.expert/explorer/public/tx/6b05a4183e50f23cc6a06d754850d9e41cdd44533ee8ca1989200985d112fb52) | [app](screens/advance-05-request-a-0-20-usdc-advance-with-a-0-01-fee.png) [wallet](screens/advance-05-business-varial-request.png) |
| 00:35:13 | 6 | financier | connect the financier wallet; every pre-advance check passes — {"factory":true,"usdc":true,"terms":true,"invoice":true,"rpc":true,"indexer":true} |  | [app](screens/advance-06-connect-the-financier-wallet-every-pre-advance-check-passes.png) |
| 00:35:13 | 7 | financier | advance 0.20 USDC to the business | [`92d3386ea6…`](https://stellar.expert/explorer/public/tx/92d3386ea6f695764f0fd319d96ecd1d45f44c046e90a178d9b94ee2c6da3564) | [app](screens/advance-07-advance-0-20-usdc-to-the-business.png) [wallet](screens/advance-07-financier-varial-advance.png) |
| 00:35:13 | 8 | business | **failed:** withdraw is locked while the advance is open — locator.waitFor: Timeout 30000ms exceeded. |  | [app](screens/advance-08-withdraw-is-locked-while-the-advance-is-open.png) |
| 00:39:32 | 1 | business | connect the business wallet in Varial |  | [app](screens/advance-01-connect-the-business-wallet-in-varial.png) |
| 00:39:32 | 2 | business | withdraw anything left in the lockbox first — nothing to withdraw: Locked: a financing is open (FinancingOpen) |  | [app](screens/advance-02-withdraw-anything-left-in-the-lockbox-first.png) |
| 00:39:32 | 3 | client | open invoice 4's pay link (created and acknowledged by the earlier attempt) — Unpaid 0.00 of 0.30 paid |  | [app](screens/advance-03-open-invoice-4-s-pay-link-created-and-acknowledged-by-the-earlier-attempt-.png) |
| 00:39:32 | 4 | financier | invoice 4 was already advanced by the earlier attempt — events so far: invoice_created, acknowledged, advance_requested, request_revoked, advance_requested, advanced |  | [app](screens/advance-04-invoice-4-was-already-advanced-by-the-earlier-attempt.png) |
| 00:39:32 | 5 | business | withdraw is locked while the advance is open — Locked: a financing is open (FinancingOpen) |  | [app](screens/advance-05-withdraw-is-locked-while-the-advance-is-open.png) |
| 00:39:32 | 6 | client | pay the invoice in full: 0.30 USDC | [`fb58e12473…`](https://stellar.expert/explorer/public/tx/fb58e12473bdb29c4f5157c5d508417a5ea3cdd56efff7c50a36fb7bc5b5e765) | [app](screens/advance-06-pay-the-invoice-in-full-0-30-usdc.png) [wallet](screens/advance-06-client-varial-pay.png) |
| 00:39:32 | 7 | financier | the keeper repays the financier from the payment (financing settles) — 661563124settled (repaid in full)bc7cabba…8f7afa26 ↗ | [`bc7cabba80…`](https://stellar.expert/explorer/public/tx/bc7cabba804a03df9229a838a6a6c87e4cda849e89dab0e491b240178f7afa26) | [app](screens/advance-07-the-keeper-repays-the-financier-from-the-payment-financing-settles-.png) [wallet](screens/advance-04-financier-varial-connect.png) |
| 00:39:32 | 8 | business | withdraw what is left after repayment — withdrew 0.09 USDC | [`a5c79c444b…`](https://stellar.expert/explorer/public/tx/a5c79c444bfde8222457e5ecf4f768d35ecbcc0faf3f19cedbdfb5ae017e0dc8) | [app](screens/advance-08-withdraw-what-is-left-after-repayment.png) [wallet](screens/advance-08-business-varial-withdraw.png) |

## Release

A 0.10 USDC invoice is advanced 0.05 (+0.005 fee); the financier releases it, so the client's payment goes to the business.

| Record | Step | Who | What happened | Transaction | Screens |
|---|---|---|---|---|---|
| 00:45:43 | 1 | business | connect the business wallet in Varial |  | [app](screens/release-01-connect-the-business-wallet-in-varial.png) |
| 00:45:43 | 2 | business | create a 0.10 USDC invoice for the client — invoice 5, LIVE-202612240045-B | [`ad294e33a5…`](https://stellar.expert/explorer/public/tx/ad294e33a55d4cd9126d81aed0f909da481263dabf39512c284df7fdab96340b) | [app](screens/release-02-create-a-0-10-usdc-invoice-for-the-client.png) [wallet](screens/release-02-business-varial-create.png) |
| 00:45:43 | 3 | client | open the pay link and connect the client wallet |  | [app](screens/release-03-open-the-pay-link-and-connect-the-client-wallet.png) |
| 00:45:43 | 4 | client | acknowledge the invoice | [`0b7e60c3a6…`](https://stellar.expert/explorer/public/tx/0b7e60c3a6c28850c14b08f8e746cf5df17feb395fa57052a5be39903092df35) | [app](screens/release-04-acknowledge-the-invoice.png) [wallet](screens/release-04-client-varial-ack.png) |
| 00:45:43 | 5 | business | request a 0.05 USDC advance with a 0.005 fee | [`0ff64302fe…`](https://stellar.expert/explorer/public/tx/0ff64302fe9e0726acdd917752901d9296de09d67a87b76e7ab785c87b75b640) | [app](screens/release-05-request-a-0-05-usdc-advance-with-a-0-005-fee.png) [wallet](screens/release-05-business-varial-request.png) |
| 00:45:43 | 6 | financier | connect the financier wallet; every check passes — {"factory":true,"usdc":true,"terms":true,"invoice":true,"rpc":true,"indexer":true} |  | [app](screens/release-06-connect-the-financier-wallet-every-check-passes.png) |
| 00:45:43 | 7 | financier | advance 0.05 USDC | [`4928121855…`](https://stellar.expert/explorer/public/tx/492812185593c6e194e401a8ba0b012c2723b623c3b5a7bdce6ee4037b3d2a3d) | [app](screens/release-07-advance-0-05-usdc.png) [wallet](screens/release-07-financier-varial-advance.png) |
| 00:45:43 | 8 | financier | release the invoice (gives up the claim) | [`aef7fe3ca9…`](https://stellar.expert/explorer/public/tx/aef7fe3ca964ac6efe5bb000c7cde39e0a62c4b7245fbf3ac6c451ce009409e3) | [app](screens/release-08-release-the-invoice-gives-up-the-claim-.png) [wallet](screens/release-08-financier-varial-release.png) |
| 00:45:43 | 9 | financier | the financing history shows it released — 661563665released by financier0.055 unpaidaef7fe3c…009409e3 ↗ |  | [app](screens/release-09-the-financing-history-shows-it-released.png) |
| 00:45:43 | 10 | client | pay the invoice in full: 0.10 USDC | [`d3397c599d…`](https://stellar.expert/explorer/public/tx/d3397c599d065ee26b4cf570789be7ab91ee7e85410a8f466e5dda01c4f24722) | [app](screens/release-10-pay-the-invoice-in-full-0-10-usdc.png) [wallet](screens/release-10-client-varial-pay.png) |
| 00:45:43 | 11 | business | withdraw the payment: nothing is owed after a release — withdrew 0.10 USDC | [`7b87cefd1c…`](https://stellar.expert/explorer/public/tx/7b87cefd1cc7fd29a0a177bb8af633735598242999446f474ff364cf59bd3a2b) | [app](screens/release-11-withdraw-the-payment-nothing-is-owed-after-a-release.png) [wallet](screens/release-11-business-varial-withdraw.png) |

## Refused

A partly paid invoice (0.04 of 0.10 paid) with a request for 0.06 + 0.005 fee, more than the 0.06 still due: the financier's checklist fails both payment-history checks and Advance stays disabled; the business revokes the request.

Records, oldest first (every attempt is kept: [`evidence/runs/`](../../runs/)):

- [`2026-12-24T00-49-47-016Z-mainnet-browser-refused-FAIL.json`](../../runs/2026-12-24T00-49-47-016Z-mainnet-browser-refused-FAIL.json): FAIL, 7/8 steps — the checklist refuses: the invoice was already paid into: the history checks should fail: {"factory":true,"usdc":true,"terms":true,"invoice":true,"rpc":true,"indexer":true}
- [`2026-12-24T00-53-28-707Z-mainnet-browser-refused-PASS.json`](../../runs/2026-12-24T00-53-28-707Z-mainnet-browser-refused-PASS.json): PASS, 8/8 steps

| Record | Step | Who | What happened | Transaction | Screens |
|---|---|---|---|---|---|
| 00:49:47 | 1 | business | connect the business wallet in Varial |  | [app](screens/refused-01-connect-the-business-wallet-in-varial.png) |
| 00:49:47 | 2 | business | create a 0.10 USDC invoice for the client — invoice 6, LIVE-202612240045-C | [`885f9adccc…`](https://stellar.expert/explorer/public/tx/885f9adccc7e536f586b0bb6af16d3eab954eb25064ca7bbdd7355629182f36b) | [app](screens/refused-02-create-a-0-10-usdc-invoice-for-the-client.png) [wallet](screens/refused-02-business-varial-create.png) |
| 00:49:47 | 3 | client | open the pay link and connect the client wallet |  | [app](screens/refused-03-open-the-pay-link-and-connect-the-client-wallet.png) |
| 00:49:47 | 4 | client | a wrong invoice number is refused before signing — That doesn't match this invoice's reference. Check the number on your invoice (ReferenceMismatch) |  | [app](screens/refused-04-a-wrong-invoice-number-is-refused-before-signing.png) |
| 00:49:47 | 5 | client | acknowledge with the right number | [`5847aa2348…`](https://stellar.expert/explorer/public/tx/5847aa2348d6f1e4988421df46e0526b5d00bcac266babc7e98a7ad7c2ca930e) | [app](screens/refused-05-acknowledge-with-the-right-number.png) [wallet](screens/refused-05-client-varial-ack.png) |
| 00:49:47 | 6 | client | pay 0.04 of 0.10 | [`73e8e2b310…`](https://stellar.expert/explorer/public/tx/73e8e2b3101ee440dfc67b9a46970bf988f064999280137c69b59248da314efe) | [app](screens/refused-06-pay-0-04-of-0-10.png) [wallet](screens/refused-06-client-varial-pay.png) |
| 00:49:47 | 7 | business | request a 0.05 USDC advance on the partly paid invoice — withdrew 0.04 USDC | [`f1ce5b69e8…`](https://stellar.expert/explorer/public/tx/f1ce5b69e8b193ffc69edc85567a65b38c1a1a157b817a3db45a69e40cffd405) [`46f02aab6a…`](https://stellar.expert/explorer/public/tx/46f02aab6ae6857d5e6ac7756e4c318a4dde9ff2d44ce3b46214cada0fdb8bfb) | [app](screens/refused-07-request-a-0-05-usdc-advance-on-the-partly-paid-invoice.png) [wallet](screens/refused-07-business-varial-request.png) |
| 00:49:47 | 8 | financier | **failed:** the checklist refuses: the invoice was already paid into — the history checks should fail: {"factory":true,"usdc":true,"terms":true,"invoice":true,"rpc":true,"indexer":true} |  | [app](screens/refused-08-the-checklist-refuses-the-invoice-was-already-paid-into.png) |
| 00:53:28 | 1 | business | connect the business wallet in Varial |  | [app](screens/refused-01-connect-the-business-wallet-in-varial.png) |
| 00:53:28 | 2 | client | open invoice 6's pay link (created, acknowledged and paid 0.04 by the earlier attempt) — Partial 0.04 of 0.10 paid |  | [app](screens/refused-02-open-invoice-6-s-pay-link-created-acknowledged-and-paid-0-04-by-the-earlier-attempt-.png) |
| 00:53:28 | 3 | business | revoke the earlier 0.055 request: the 0.06 still due covered it, so every check rightly passed | [`9f8ff05be6…`](https://stellar.expert/explorer/public/tx/9f8ff05be6e6686dc34e73ab39315458f54e63035905e2ec05f9c9044e816d65) | [app](screens/refused-03-revoke-the-earlier-0-055-request-the-0-06-still-due-covered-it-so-every-check-rightly-passed.png) [wallet](screens/refused-03-business-varial-revoke.png) |
| 00:53:28 | 4 | business | request a 0.06 USDC advance + 0.005 fee: more than the 0.06 still due — nothing to withdraw: Nothing to withdraw | [`09730e9f3a…`](https://stellar.expert/explorer/public/tx/09730e9f3a932f179bdab1aa15e3b204bbe262a141cdef55553460c67b6b8faf) | [app](screens/refused-04-request-a-0-06-usdc-advance-0-005-fee-more-than-the-0-06-still-due.png) [wallet](screens/refused-04-business-varial-request.png) |
| 00:53:28 | 5 | financier | the checklist refuses: the invoice was already paid into — {"factory":true,"usdc":true,"terms":true,"invoice":true,"rpc":false,"indexer":false}; advance disabled: Every check must pass |  | [app](screens/refused-05-the-checklist-refuses-the-invoice-was-already-paid-into.png) |
| 00:53:28 | 6 | business | revoke the request | [`1b29cf4006…`](https://stellar.expert/explorer/public/tx/1b29cf4006547a7826fb67c043e3293b9104da79bb4983e0ca9ab01406bc1e34) | [app](screens/refused-06-revoke-the-request.png) [wallet](screens/refused-06-business-varial-revoke.png) |
| 00:53:28 | 7 | client | pay the remaining 0.06 | [`0db0b2b1fc…`](https://stellar.expert/explorer/public/tx/0db0b2b1fc2eef5461baaab0c126928989dde98ea648ce33c3eb3e278ca05549) | [app](screens/refused-07-pay-the-remaining-0-06.png) [wallet](screens/refused-07-client-varial-pay.png) |
| 00:53:28 | 8 | business | withdraw the payment — withdrew 0.06 USDC | [`28305420e6…`](https://stellar.expert/explorer/public/tx/28305420e692c09b700e433b3ddb475fd06c0c92d8fc8c310b517ceca9742ac5) | [app](screens/refused-08-withdraw-the-payment.png) [wallet](screens/refused-08-business-varial-withdraw.png) |

## Why the failed records failed

Every attempt is kept. The failures came from the test script or the test's own numbers, except where noted; none
sent a transaction that failed on chain.

- **Stranger 00:13 to 00:17:** the script didn't yet handle Varial's onboarding (its password needs an uppercase
  letter), the wallet chooser that Stellar Wallets Kit shows first, or a prompt window that closes itself. The 00:17
  attempt then found a real gap in the app, below.
- **Advance 00:30:** the script read wallet addresses from a field the key files don't have; nothing was sent.
- **Advance 00:31:** the business requested the advance from the app's prefilled financier, which was the demo
  financier closed on Dec 22. The financier's checklist failed "Open request matches these terms" and Advance stayed
  off, as it should. The 00:35 attempt revoked that request and asked the right financier.
- **Advance 00:35:** reconnecting after a page reload needs the wallet chooser again; the script didn't pick Varial.
  The 00:39 attempt finished invoice 4.
- **Refused 00:49:** the test's numbers were wrong, not the app. 0.04 of 0.10 had been paid and the request was 0.05
  plus a 0.005 fee: the 0.06 still due covers 0.055, so every check rightly passed. The 00:53 attempt revoked it and
  asked for 0.06 plus 0.005, more than is still due, and both payment-history checks failed.

## What the runs found

1. **The pay page offered Pay to a wallet with no USDC.** The USDC contract refuses a balance read for an account
   without a USDC trustline (`Error(Contract, #13)`), so the balance check was skipped. Fixed in `d6ea774`: that read
   counts as zero and the page says "This wallet holds no USDC". The stranger run checks it on the hosted app.
2. **The mainnet app prefilled closed accounts.** The financier and client defaults were the demo accounts closed on
   Dec 22. The checklist caught the wrong financier (above); the hosted app's defaults then pointed to the live
   financier and client wallets, and were cleared when those wallets were closed.
3. **Varial calls every Lockbox domain "flagged as malicious".** Varial asks Blockaid, through its own backend
   (`scan-dapp`), about each site. Blockaid answers `is_malicious: true` with attack type `other` and no listed
   feature for all three Lockbox domains, mainnet, testnet and Netlify; for a known dapp it answers false
   ([`site-scan.json`](site-scan.json)). Every connect and every signature showed "This site was flagged as
   malicious" and needed "Connect anyway" or "Confirm anyway" ([example](screens/release-08-financier-varial-release.png)).
   Nothing in the code points at a cause; it looks like a verdict on new sites that ask for signatures. A real user
   would see this warning until Blockaid reviews the domains.
4. **Address poisoning within two minutes.** Strangers paid 0.0001 USDC to each new wallet from vanity addresses with
   the same first and last characters as the owner's wallet, and to the owner's wallet from look-alikes of each new
   wallet ([`address-poisoning.json`](address-poisoning.json)). In a shortened history view `GBBTRJ…WOHK` looks like
   the owner's `GBBTIH…WOHK`. Copying an address from history would send money to the impostor. Lockbox's pay page
   shows the business account and asks the client to check it; this is why.
