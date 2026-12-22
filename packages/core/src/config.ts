// Network constants. Testnet is the default everywhere; mainnet is opt-in
// (LOCKBOX_NETWORK=mainnet) and holds real money (D-051).

export const TESTNET = {
  name: "testnet",
  label: "Stellar testnet",
  passphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  /** stellar.expert path segment. */
  explorer: "testnet",
  /** Circle's testnet USDC (checked in the day-one spike, see DECISIONS.md). */
  usdc: {
    code: "USDC",
    issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    sac: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    decimals: 7,
  },
} as const;

export const MAINNET = {
  name: "mainnet",
  label: "Stellar mainnet",
  passphrase: "Public Global Stellar Network ; September 2015",
  rpcUrl: "https://mainnet.sorobanrpc.com",
  horizonUrl: "https://horizon.stellar.org",
  friendbotUrl: null,
  explorer: "public",
  /** Circle's USDC (issuer from circle.com/.well-known/stellar.toml; SAC checked with `stellar contract id asset`). */
  usdc: {
    code: "USDC",
    issuer: "GA5ZSEJYB37JRC5AVCIA5MOP4RHTM335X2KGX3IHOJAPP5RE34K4KZVN",
    sac: "CCW67TSZV3SSS2HXMBQ5JFGCKJNXKZM7UQUWUZPUTHXSTZLEO7SJMI75",
    decimals: 7,
  },
} as const;

export type Network = typeof TESTNET | typeof MAINNET;
export const NETWORKS: readonly Network[] = [TESTNET, MAINNET];

/**
 * The network a passphrase names. Mainnet is returned only when the caller
 * also opted in (`LOCKBOX_NETWORK=mainnet`), so a stray passphrase can never
 * point a component at real money. Throws otherwise.
 */
export function resolveNetwork(passphrase: string, optIn: string | undefined): Network {
  const net = NETWORKS.find((n) => n.passphrase === passphrase);
  if (!net) throw new Error(`unknown NETWORK_PASSPHRASE: "${passphrase}"`);
  const want = optIn || "testnet";
  if (want !== "testnet" && want !== "mainnet") throw new Error(`LOCKBOX_NETWORK must be testnet or mainnet, got "${want}"`);
  if (net.name !== want) {
    throw new Error(net.name === "mainnet"
      ? "NETWORK_PASSPHRASE is mainnet's but LOCKBOX_NETWORK is not mainnet: refusing (set LOCKBOX_NETWORK=mainnet to opt in)"
      : `LOCKBOX_NETWORK=${want} but NETWORK_PASSPHRASE is ${net.name}'s`);
  }
  return net;
}

const UNIT = 10n ** 7n;

/** "12.5" -> 125000000n (7 decimals). Rejects more than 7 decimal places. */
export function toStroops(amount: string): bigint {
  const m = /^(\d+)(?:\.(\d{1,7}))?$/.exec(amount.trim());
  if (!m) throw new RangeError(`invalid amount: ${amount}`);
  return BigInt(m[1]!) * UNIT + BigInt((m[2] ?? "").padEnd(7, "0"));
}

/** 125000000n -> "12.5" */
export function fromStroops(v: bigint): string {
  const sign = v < 0n ? "-" : "";
  const a = v < 0n ? -v : v;
  const frac = (a % UNIT).toString().padStart(7, "0").replace(/0+$/, "");
  return `${sign}${a / UNIT}${frac ? "." + frac : ""}`;
}
