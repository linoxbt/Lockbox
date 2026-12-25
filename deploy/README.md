# Hosting

Public values only. The keeper's secret key is set in the Railway dashboard and nowhere in this repository.

The backend runs on Railway, the web app on Netlify (D-055).

## Railway project `lockbox`

Four services, the testnet and mainnet backends and a standby for each, each built from this repository's `main` branch on every push.

| Setting | `lockbox-api` | `lockbox-api-mainnet` |
|---|---|---|
| What it runs | indexer, keeper and read-only API | the same, on mainnet (`LOCKBOX_NETWORK=mainnet`) |
| Dockerfile | `deploy/indexer.Dockerfile` | `deploy/indexer.Dockerfile` |
| Port | 8787 | 8787 |
| Health check | `GET /ready` (200 only when the history is complete and current), 300 s timeout | the same |
| Restart policy | always | always |
| Volume | `/data` (SQLite, one file per lockbox) | `/data` (`lockbox-mainnet-history`) |
| Replicas | 1 in us-west2 (the keeper and the SQLite file assume one) | 1 in us-west2 |
| URL | https://lockbox-api-production.up.railway.app/health | https://lockbox-api-mainnet-production.up.railway.app/health |

Variables: `RPC_URL`, `NETWORK_PASSPHRASE`, `USDC_SAC`, `LOCKBOX_ID`, `FACTORY_ID` (lets the storage upkeep renew
the factory's entries too), `DEPLOY_LEDGER`, `PORT=8787`, `KEEPER_SECRET` (dashboard only), and on the mainnet service
`LOCKBOX_NETWORK=mainnet` plus `CONFIRM_MAINNET=yes`, without which a mainnet keeper refuses to start (it pays real
fees; `--no-keeper` runs the indexer and API alone). `RAILWAY_RUN_UID=0` is left over from before
the image's entrypoint dropped privileges itself (D-046) and has no effect: the container starts as root in either
case, gives `/data` to the `node` user and runs the indexer as `node`.

**Standbys (D-080).** `lockbox-api-standby` and `lockbox-api-mainnet-standby` have the same settings as their primary,
except: region europe-west4 (EU West), their own `/data` volume, URLs
https://lockbox-api-standby-production.up.railway.app/health and
https://lockbox-api-mainnet-standby-production.up.railway.app/health, and three more variables:
`INDEXER_ROLE=standby`, `INDEXER_PEER_URL` (the primary's URL) and `INDEXER_TAKEOVER_SECONDS=180`. Every other variable,
the keeper key included, is a reference to the primary's (`${{lockbox-api.KEEPER_SECRET}}`), so it is set in one place.
The standby's keeper works only while the primary's `/health` has failed for the takeover window. The web build reads
them as `INDEXER_STANDBY_URL` and `MAINNET_INDEXER_STANDBY_URL` (`netlify.toml`).

Railway's config-file option (`railway.toml`) is deprecated and not available to these services, so the settings
above are kept here and applied through the Railway dashboard or API. The web app's `deploy/web.Dockerfile` is kept
for running the app in a container elsewhere; no hosted service uses it now.

## Netlify sites

| Site | What | URL | Deployed from |
|---|---|---|---|
| `lockbox-stellar` | the web app, both networks, with a Testnet / Mainnet switch (D-056) | https://lockbox-stellar.netlify.app | a fresh `git clone` of `main`, built from [`netlify.toml`](../netlify.toml) |
| `lockbox-mainnet` | a redirect to the app with mainnet picked, for older links | https://lockbox-mainnet.netlify.app | the folder [`mainnet-redirect/`](mainnet-redirect/) on its own |

Every build value is public: the unprefixed ones are testnet's, the `MAINNET_` ones mainnet's. Neither site is
linked to GitHub: deploy the app by uploading a fresh clone of `main`, never a working copy, which holds gitignored
files such as `.local/` (secret keys and seed phrases). `scripts/netlify-clean-clone.sh` makes that clone: it fetches
`origin/main` (or a ref you name), checks it out in a new temporary directory, writes `.build-commit`, refuses the
clone if it holds `.local`, `.env*` (but `.env.example`), identity files, `*.sqlite*`, `.netlify` or a secret key, and
prints its path. Upload that directory and nothing else; with the Netlify CLI, for example:

```sh
DIR="$(scripts/netlify-clean-clone.sh)" && cd "$DIR" && pnpm i --frozen-lockfile && netlify deploy --build --prod --site lockbox-stellar
```

## After a fresh testnet deploy

`pnpm deploy:testnet -- --fresh` writes new contract ids to `.env` and `DEPLOYMENTS.md`. Then:

1. Set `LOCKBOX_ID` and `DEPLOY_LEDGER` on `lockbox-api`.
2. Update `FACTORY_ID`, `LOCKBOX_ID` and `DEPLOY_LEDGER` in `netlify.toml`, commit, push, and upload a fresh clone to
   the `lockbox-stellar` site.
3. Check `/health` on the API names the new lockbox and reports `ready: true`.
