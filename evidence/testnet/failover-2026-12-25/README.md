# Failover drill, testnet, Dec 25, 2026

The question: if the primary indexer goes down, does the app keep working, and does someone still sweep payments to
the financier? (D-080)

## Setup

On one machine, against live testnet and the demo lockbox:

- the **primary** indexer on `:8787`;
- a **standby** on `:8788` with its own storage, `INDEXER_ROLE=standby`, `INDEXER_PEER_URL=http://localhost:8787`
  and `INDEXER_TAKEOVER_SECONDS=30` (the hosted standbys use 180);
- the web app built with `INDEXER_URL=http://localhost:8787` and `INDEXER_STANDBY_URL=http://localhost:8788`.

## Runs

1. **Both up.** The browser test (`scripts/web-e2e.sh`) passed, 38 steps, 17 transactions:
   [`browser-e2e-primary.log`](browser-e2e-primary.log). The standby reported its peer healthy and its keeper idle.
2. **Primary stopped** at 18:39:24 UTC. The standby's next check confirmed it down after the 30 s window and took
   over at 18:40:16. The same browser test then passed again, 38 steps, 17 transactions:
   [`browser-e2e-failover.log`](browser-e2e-failover.log). With nothing on `:8787`, every page read from the standby.
   The client's payment in step B was swept to the financier by the **standby's** keeper,
   [`4322710b…`](https://stellar.expert/explorer/testnet/tx/4322710b21f51ccf7589ec484091e86e53c306e3c25e6aec9f27220cfefc87d7)
   (4.2 USDC). The status page showed the standby's endpoint, marked "In use".
3. **Primary restarted** at 18:44:08. The standby saw it healthy and stood down at 18:44:16. A fresh page load read
   from the primary again, with the standby shown as "Ready".

The standby's log lines for the three events: [`standby-events.log`](standby-events.log).

## Found and fixed during the drill

The first standby counted the takeover window against the clock rather than against its last check, so between two
checks it could report itself active on a check that had already gone stale. Takeover is now decided only by a check
that still finds the peer down (`indexer/src/peer.ts`, with a test).
