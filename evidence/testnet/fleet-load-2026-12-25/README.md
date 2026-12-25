# Fleet load test, testnet, Dec 25, 2026

The question: does one indexer keep up with hundreds of lockboxes from one factory? The hosted fleets have a handful,
so this was a separate test on testnet (D-080).

## What was deployed

[`scripts/tools/fleet-load.ts`](../../../scripts/tools/fleet-load.ts) deployed a **separate factory**
`CC7TBEY4ZAVVM4BZZTN6WFH5OLVIUXUTTEXETVJLJP7Y3LSC5RNBCADE` with the demo's lockbox code, then **600 business
accounts, one lockbox each**, and a 10 USDC invoice in **200** of them. It took 7.6 minutes: accounts 105 s (100 per
transaction), deploys 255 s, invoices 85 s. Every lockbox, business account and transaction is in
[`deploy.json`](deploy.json). The demo's factory and lockbox are untouched. The keys are only on the machine that ran
it.

## What was measured

The current indexer, run locally against that factory from empty storage with the default settings
(`INDEXER_FLEET_MAX=500`), and [`scripts/tools/fleet-measure.ts`](../../../scripts/tools/fleet-measure.ts) reading
`/health` every 10 s for 15 minutes. Every 75 s it also created an invoice in a random followed lockbox and timed how
long after the transaction confirmed the indexer served it. Full samples: [`measure.json`](measure.json).

| Measure | Result |
|---|---|
| Lockboxes followed | 500, the limit; the other 99 queued, as `/health` shows, until the limit is raised |
| Ready from a cold start | 19 s for all 500 |
| A pass over all 500 (median, 95th percentile) | 1.45 s, 1.51 s; the first pass, reading each lockbox on its own, took 14 s |
| RPC calls per pass | 100 (`getEvents` reads 5 lockboxes per call) |
| New invoices served | 12 of 12, 5.0 s after confirmation (median), 5.03 s at most |
| The demo lockbox's own poll | every 10 s (median), unaffected by the fleet |
| Lockboxes failing at the end | 0 |

`pnpm verify` re-checks the counts, samples 10 lockboxes on the chain (the factory vouches for each, its deploy
succeeded) and the measured numbers against the claim.

## What it doesn't show

- Testnet's public RPC (`soroban-testnet.stellar.org`) served it. A mainnet indexer uses its own RPC provider, whose
  rate limits differ: 100 calls every ~1.5 s, about 65 a second, is the figure to check against them.
- The lockboxes were mostly idle (one event each, plus 200 invoices). A fleet with many payments in one ledger reads
  more pages per call; the batched reader pages until it reaches the network's ledger.
- The keeper had nothing to sweep in these lockboxes: none was financed.

The measurement also found a bug, fixed before this run: the pass's RPC call count was summed with
`calls += await …`, which lost the other workers' counts (it reported 25 calls instead of 100).
