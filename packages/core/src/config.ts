// Network constants. Testnet only: Lockbox never targets mainnet in the MVP.

export const TESTNET = {
  passphrase: "Test SDF Network ; September 2015",
  rpcUrl: "https://soroban-testnet.stellar.org",
  horizonUrl: "https://horizon-testnet.stellar.org",
  friendbotUrl: "https://friendbot.stellar.org",
  /** Circle's testnet USDC (checked in the day-one spike, see DECISIONS.md). */
  usdc: {
    code: "USDC",
    issuer: "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5",
    sac: "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA",
    decimals: 7,
  },
} as const;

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
