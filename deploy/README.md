# Hosting

Public values only. The keeper's secret key is set in the Railway dashboard and nowhere in this repository.

The backend runs on Railway, the web app on Netlify (D-055).

## Railway project `lockbox`

Two services, the testnet and mainnet backends, each built from this repository's `main` branch on every push.

| Setting | `lockbox-api` | `lockbox-api-mainnet` |
|---|---|---|
| What it runs | indexer, keeper and read-only API | the same, on mainnet (`LOCKBOX_NETWORK=mainnet`) |
| Dockerfile | `deploy/indexer.Dockerfile` | `deploy/indexer.Dockerfile` |
| Port | 8787 | 8787 |
| Health check | `GET /ready` (200 only when the history is complete and current), 300 s timeout | the same |
| Restart policy | always | always |
| Volume | `/data` (SQLite, one file per lockbox) | `/data` (`lockbox-mainnet-history`) |
| Replicas | 1 in us-west2 (the keeper and the SQLite file assume one) | 1 in us-west2 |
| URL | https://lockbox-api-production.up.railway.app | https://lockbox-api-mainnet-production.up.railway.app |

Variables: `RPC_URL`, `NETWORK_PASSPHRASE`, `USDC_SAC`, `LOCKBOX_ID`, `DEPLOY_LEDGER`, `PORT=8787`, `KEEPER_SECRET`
(dashboard only), and `LOCKBOX_NETWORK=mainnet` on the mainnet service. `RAILWAY_RUN_UID=0` is left over from before
the image's entrypoint dropped privileges itself (D-046) and has no effect: the container starts as root in either
case, gives `/data` to the `node` user and runs the indexer as `node`.

Railway's config-file option (`railway.toml`) is deprecated and not available to these services, so the settings
above are kept here and applied through the Railway dashboard or API. The web app's `deploy/web.Dockerfile` is kept
for running the app in a container elsewhere; no hosted service uses it now.

## Netlify sites

| Site | Network | URL | Built from |
|---|---|---|---|
| `lockbox-stellar` | testnet | https://lockbox-stellar.netlify.app | [`netlify.toml`](../netlify.toml) |
| `lockbox-mainnet` | mainnet | https://lockbox-mainnet.netlify.app | [`netlify.mainnet.toml`](netlify.mainnet.toml), copied over `netlify.toml` |

Every build value is public. Neither site is linked to GitHub: deploy by uploading a fresh `git clone` of `main`,
never a working copy, which holds gitignored files such as `.local/`. For mainnet, run
`cp deploy/netlify.mainnet.toml netlify.toml` in that clone first; Netlify reads only a root `netlify.toml`.

## After a fresh testnet deploy

`pnpm deploy:testnet -- --fresh` writes new contract ids to `.env` and `DEPLOYMENTS.md`. Then:

1. Set `LOCKBOX_ID` and `DEPLOY_LEDGER` on `lockbox-api`.
2. Update `FACTORY_ID`, `LOCKBOX_ID` and `DEPLOY_LEDGER` in `netlify.toml`, commit, push, and upload a fresh clone to
   the `lockbox-stellar` site.
3. Check `/health` on the API names the new lockbox and reports `ready: true`.
