// Public configuration (from the root .env via next.config.ts). Testnet by
// default; a mainnet build (LOCKBOX_NETWORK=mainnet) handles real money (D-051).
const MAINNET = process.env.NEXT_PUBLIC_NETWORK === "mainnet";
export const CONFIG = {
  network: (MAINNET ? "mainnet" : "testnet") as "mainnet" | "testnet",
  mainnet: MAINNET,
  /** "Stellar testnet" / "Stellar mainnet" */
  networkLabel: MAINNET ? "Stellar mainnet" : "Stellar testnet",
  /** "testnet USDC" / "USDC" */
  usdcLabel: MAINNET ? "USDC" : "testnet USDC",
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

const EXPLORER = `https://stellar.expert/explorer/${MAINNET ? "public" : "testnet"}`;
export const explorerTx = (hash: string) => `${EXPLORER}/tx/${hash}`;
export const explorerContract = (id: string) => `${EXPLORER}/contract/${id}`;
