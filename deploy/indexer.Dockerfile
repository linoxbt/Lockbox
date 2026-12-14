# Indexer + keeper + read-only API (Railway service "indexer").
# Node runs the TypeScript sources directly (erasable syntax, Node >= 22.18).
FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@lockbox/indexer..."
# Config comes from the service's variables (RPC_URL, NETWORK_PASSPHRASE,
# USDC_SAC, LOCKBOX_ID, DEPLOY_LEDGER, KEEPER_SECRET). The SQLite history
# lives on the volume mounted at /data, so a restart doesn't rescan.
ENV NODE_ENV=production
CMD ["sh", "-c", "mkdir -p /data && exec node --disable-warning=ExperimentalWarning indexer/src/main.ts --db /data/indexer-${LOCKBOX_ID}.sqlite --port ${PORT:-8787}"]
