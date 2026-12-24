# Evidence

Every number in the main README's results table comes from a record in this folder, and one command checks each
of them again against its source.

```sh
pnpm verify           # the chain (Horizon, Stellar RPC) and the hosted backends
pnpm verify --tests   # also re-runs both test suites and counts what passes
```

It prints one line per claim and exits 1 if any claim does not hold. It is read-only: it signs and sends nothing,
so it is safe to run against mainnet.

| File | What it records | How `pnpm verify` checks it |
|---|---|---|
| [`claims.json`](claims.json) | Each claim, its number, its record and its check; the deployed contract IDs | The list it works through |
| [`tests/contracts.txt`](tests/contracts.txt) | `pnpm test:contracts` result lines | With `--tests`, runs it again and adds up the passes |
| [`tests/js.txt`](tests/js.txt) | `pnpm test:js` result lines | With `--tests`, runs it again and adds up the passes |
| [`testnet/demo-2026-12-22.md`](testnet/demo-2026-12-22.md) | The scripted testnet demo (`pnpm demo`): every step, its signer and transaction | Each transaction is successful on testnet; counts the refusals |
| [`testnet/browser-e2e-2026-12-22.log`](testnet/browser-e2e-2026-12-22.log) | The headless browser test (`pnpm test:web`) | It passed, has 36 steps, and each transaction in it is successful |
| [`mainnet/demo-2026-12-22.md`](mainnet/demo-2026-12-22.md) | The mainnet demo with real USDC | Each transaction is successful on mainnet; counts the refusals |
| [`mainnet/all-transactions.json`](mainnet/all-transactions.json) | Every mainnet transaction a Lockbox account signed, read from Horizon (`scripts/tools/mainnet-ledger.ts`): phase, label, signer, contract call and every USDC or XLM movement. The proof page replays it. The owner's payout to their own address is left out | It holds every transaction the other mainnet records name, and each is successful at its recorded ledger with its recorded fee |
| [`runs/`](runs/) | One record per live browser run, pass or fail, never edited: each step, its transaction, the app screen and the wallet prompt it answered | The latest record of each run passed, with every step |
| [`mainnet/browser-2026-12-24/`](mainnet/browser-2026-12-24/README.md) | The live mainnet runs with the Varial wallet: report, one receipt per transaction (`receipts/<run>/`), every transaction (`transactions.json`), screenshots, the wallet's site scan and the look-alike payments | Every transaction in the run records is in `transactions.json` and has a receipt; each is successful on Horizon with exactly its recorded ledger, signer and fee |
| [`mainnet/fees.json`](mainnet/fees.json) | Every fee-paying transaction of the mainnet deploy and demo | Horizon charged exactly each recorded fee; adds them up |

Beyond the records, it reads the live contracts on both networks: the factory vouches for its lockbox and refuses
another contract, the lockbox pays in Circle's USDC with an 80% advance cap, and both lockboxes run the same wasm. It
also asks both hosted backends whether they are caught up with the chain.

To add a number to the README, add its record here and its claim to `claims.json` first, then run `pnpm verify`.
