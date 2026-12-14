// Public configuration (from the root .env via next.config.ts). Testnet only.
export const CONFIG = {
  rpcUrl: process.env.NEXT_PUBLIC_RPC_URL!,
  passphrase: process.env.NEXT_PUBLIC_NETWORK_PASSPHRASE!,
  usdcSac: process.env.NEXT_PUBLIC_USDC_SAC!,
  factory: process.env.NEXT_PUBLIC_FACTORY_ID!,
  lockbox: process.env.NEXT_PUBLIC_LOCKBOX_ID!,
  deployLedger: Number(process.env.NEXT_PUBLIC_DEPLOY_LEDGER ?? 0),
  indexerUrl: process.env.NEXT_PUBLIC_INDEXER_URL!,
  /** Demo accounts, shown as hints only; any wallet can connect. */
  demo: {
    business: process.env.NEXT_PUBLIC_BUSINESS ?? "",
    financier: process.env.NEXT_PUBLIC_FINANCIER ?? "",
    client: process.env.NEXT_PUBLIC_CLIENT ?? "",
  },
};

export const explorerTx = (hash: string) => `https://stellar.expert/explorer/testnet/tx/${hash}`;
export const explorerContract = (id: string) => `https://stellar.expert/explorer/testnet/contract/${id}`;
