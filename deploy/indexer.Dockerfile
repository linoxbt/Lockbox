# Indexer + keeper + read-only API (the Railway service "lockbox-api").
# Node runs the TypeScript sources directly (erasable syntax, Node >= 22.18).
FROM node:22.23-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS deps
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate
# Manifests first, so a source change doesn't reinstall dependencies.
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json ./
COPY packages/core/package.json packages/core/
COPY indexer/package.json indexer/
RUN pnpm install --frozen-lockfile --prod --filter "@lockbox/indexer..."

# The runtime holds the indexer, the shared core and their production
# dependencies only: no pnpm store, no web app, no toolchain.
FROM node:22.23-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /app
COPY --from=deps --chown=node:node /app ./
COPY --chown=node:node packages/core packages/core
COPY --chown=node:node indexer indexer
# Config comes from the service's environment: LOCKBOX_NETWORK (mainnet only;
# testnet is the default), RPC_URL, NETWORK_PASSPHRASE,
# USDC_SAC, LOCKBOX_ID, DEPLOY_LEDGER, KEEPER_SECRET, and optionally
# INDEXER_BACKUP_URL / INDEXER_BACKUP_AUTHORIZATION (indexer/src/backup.ts).
# The SQLite history lives in /data: mount a disk there, or set a backup URL
# on a host without one.
# One file per lockbox (indexer-<LOCKBOX_ID>.sqlite), so a redeploy starts a
# new history beside the old one instead of refusing to start.
ENV NODE_ENV=production INDEXER_DATA_DIR=/data
RUN mkdir -p /data && chown node:node /data
# Starts as root only to hand a root-owned volume at /data to `node`, then runs
# the indexer as `node` (indexer-entrypoint.sh). No RAILWAY_RUN_UID needed.
COPY --chmod=755 deploy/indexer-entrypoint.sh /usr/local/bin/indexer-entrypoint
ENTRYPOINT ["/usr/local/bin/indexer-entrypoint"]
EXPOSE 8787
HEALTHCHECK --interval=30s --timeout=5s --start-period=120s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/ready').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "indexer/src/main.ts"]
