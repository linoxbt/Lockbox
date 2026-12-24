# Next.js web app in a container, for self-hosting. The hosted app is built by Netlify from netlify.toml (D-055); the
# Railway service "lockbox-app" that used this file was removed.
FROM node:22.23-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb AS build
WORKDIR /app
RUN corepack enable && corepack prepare pnpm@10.28.0 --activate
COPY pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY . .
RUN pnpm install --offline --frozen-lockfile --filter "@lockbox/web..."
# next.config.ts bakes these public values into the browser bundle at build
# time, so they are build arguments. Public ids only: no secret is read here,
# and the build fails if a contract id is missing or doesn't match the network.
# LOCKBOX_NETWORK=mainnet (with mainnet's RPC_URL and passphrase) builds the
# mainnet app (D-051); the default is testnet.
ARG LOCKBOX_NETWORK=testnet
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
ENV LOCKBOX_NETWORK=$LOCKBOX_NETWORK RPC_URL=$RPC_URL NETWORK_PASSPHRASE=$NETWORK_PASSPHRASE USDC_SAC=$USDC_SAC FACTORY_ID=$FACTORY_ID \
    LOCKBOX_ID=$LOCKBOX_ID DEPLOY_LEDGER=$DEPLOY_LEDGER INDEXER_URL=$INDEXER_URL \
    BUSINESS=$BUSINESS FINANCIER=$FINANCIER CLIENT=$CLIENT NEXT_TELEMETRY_DISABLED=1 NEXT_OUTPUT=standalone
RUN pnpm --filter @lockbox/web build

# The runtime image holds only the standalone server Next traced, not the toolchain.
FROM node:22.23-slim@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb
WORKDIR /app
ENV NODE_ENV=production NEXT_TELEMETRY_DISABLED=1 HOSTNAME=0.0.0.0
COPY --from=build --chown=node:node /app/web/.next/standalone ./
COPY --from=build --chown=node:node /app/web/.next/static ./web/.next/static
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=30s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "web/server.js"]
