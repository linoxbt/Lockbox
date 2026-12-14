# Next.js web app (Railway service "web").
FROM node:22-slim
WORKDIR /app
RUN corepack enable
COPY . .
RUN pnpm install --frozen-lockfile --filter "@lockbox/web..."
# next.config.ts bakes these public values into the browser bundle at build
# time, so they are build arguments. Public IDs only: no secret is read here.
ARG RPC_URL=https://soroban-testnet.stellar.org
ARG NETWORK_PASSPHRASE="Test SDF Network ; September 2015"
ARG USDC_SAC
ARG FACTORY_ID
ARG LOCKBOX_ID
ARG DEPLOY_LEDGER
ARG INDEXER_URL
ARG BUSINESS
ARG FINANCIER
ARG CLIENT
ENV RPC_URL=$RPC_URL NETWORK_PASSPHRASE=$NETWORK_PASSPHRASE USDC_SAC=$USDC_SAC FACTORY_ID=$FACTORY_ID \
    LOCKBOX_ID=$LOCKBOX_ID DEPLOY_LEDGER=$DEPLOY_LEDGER INDEXER_URL=$INDEXER_URL \
    BUSINESS=$BUSINESS FINANCIER=$FINANCIER CLIENT=$CLIENT NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @lockbox/web build
ENV NODE_ENV=production
CMD ["sh", "-c", "cd web && exec node_modules/.bin/next start -p ${PORT:-3000}"]
