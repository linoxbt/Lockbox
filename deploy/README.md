# Hosting

Public values only. The keeper's secret key is set in the Railway dashboard and nowhere in this repository.

## Railway project `lockbox`

Both services build from this repository's `main` branch on every push.

| Setting | `lockbox-api` | `lockbox-app` |
|---|---|---|
| What it runs | indexer, keeper and read-only API | the web app |
| Dockerfile | `deploy/indexer.Dockerfile` | `deploy/web.Dockerfile` |
| Port | 8787 | 3000 |
| Health check | `GET /ready` (200 only when the history is complete and current), 300 s timeout | `GET /`, 300 s timeout |
| Restart policy | always | always |
| Volume | `/data` (SQLite, one file per lockbox) | none |
| Replicas | 1 in us-west2 (the keeper and the SQLite file assume one) | 1 in us-west2 |
| URL | https://lockbox-api-production.up.railway.app | https://lockbox-app-production.up.railway.app |

Variables, `lockbox-api`: `RPC_URL`, `NETWORK_PASSPHRASE`, `USDC_SAC`, `LOCKBOX_ID`, `DEPLOY_LEDGER`, `PORT=8787`,
`KEEPER_SECRET` (dashboard only). `RAILWAY_RUN_UID=0` is left over from before the image's entrypoint dropped
privileges itself (D-046) and has no effect: the container starts as root in either case, gives `/data` to the
`node` user and runs the indexer as `node`.

Variables, `lockbox-app` (read at build time, all public): `RPC_URL`, `NETWORK_PASSPHRASE`, `USDC_SAC`,
`FACTORY_ID`, `LOCKBOX_ID`, `DEPLOY_LEDGER`, `INDEXER_URL`, `BUSINESS`, `FINANCIER`, `CLIENT`, `PORT=3000`.

Railway's config-file option (`railway.toml`) is deprecated and not available to these services, so the settings
above are kept here and applied through the Railway dashboard or API.

## Netlify site `lockbox-stellar`

A mirror of the web app at https://lockbox-stellar.netlify.app, built from [`netlify.toml`](../netlify.toml) (public
values only). It is not linked to GitHub: deploy it by uploading a fresh `git clone`, never a working copy, which
holds gitignored files such as `.local/`.

## After a fresh testnet deploy

`pnpm deploy:testnet -- --fresh` writes new contract ids to `.env` and `DEPLOYMENTS.md`. Then:

1. Set `LOCKBOX_ID` and `DEPLOY_LEDGER` on `lockbox-api`, and `FACTORY_ID`, `LOCKBOX_ID` and `DEPLOY_LEDGER` on
   `lockbox-app`.
2. Update the same three values in `netlify.toml`, commit, push, and upload a fresh clone to Netlify.
3. Check `/health` on the API names the new lockbox and reports `ready: true`.
