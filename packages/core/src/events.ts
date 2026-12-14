// Decoding SAC `transfer` events (CAP-67 shape, extended by CAP-84).
//
// topics: [Symbol "transfer", Address from, Address to, String asset]
// data:   i128 amount                                  (no muxed destination)
//      or Map { amount: i128, to_muxed_id: u64 | bytes | string }
//
// For a W destination `to` is the base C address and `to_muxed_id` is a u64.
// Classic memos can also surface as `to_muxed_id` with a bytes or string
// value; those are kept as `memo` and are never treated as an invoice id.

import { scValToNative, xdr } from "@stellar/stellar-sdk";

export interface SacTransfer {
  from: string;
  to: string;
  /** SEP-11 asset string, e.g. "USDC:G..." or "native". */
  asset: string;
  amount: bigint;
  /** Present only when the destination was muxed with a u64 id. */
  toMuxedId: bigint | null;
  /** A non-u64 `to_muxed_id` (classic text/hash memo), if any. */
  memo: string | null;
}

function toScVal(v: xdr.ScVal | string): xdr.ScVal {
  // SDK 17's XDR layer types `ScVal` as a union discriminated by `.type`.
  return typeof v === "string" ? (xdr.ScVal.fromXDR(v, "base64") as xdr.ScVal) : v;
}

/**
 * Decodes one transfer event. Returns null when the event is not a SAC
 * transfer (wrong first topic or topic count), so callers can filter.
 */
export function decodeSacTransfer(
  topics: ReadonlyArray<xdr.ScVal | string>,
  value: xdr.ScVal | string,
): SacTransfer | null {
  if (topics.length !== 4) return null;
  const t = topics.map(toScVal);
  const kind = t[0]!;
  if (kind.type !== "scvSymbol" || kind.value !== "transfer") return null;

  const from = scValToNative(t[1]!) as string;
  const to = scValToNative(t[2]!) as string;
  const asset = scValToNative(t[3]!) as string;
  const data = toScVal(value);

  if (data.type === "scvI128") {
    return { from, to, asset, amount: BigInt(scValToNative(data)), toMuxedId: null, memo: null };
  }
  if (data.type !== "scvMap") return null;

  let amount: bigint | null = null;
  let toMuxedId: bigint | null = null;
  let memo: string | null = null;
  for (const entry of data.map ?? []) {
    const key = scValToNative(entry.key);
    const val = entry.val;
    if (key === "amount") amount = BigInt(scValToNative(val));
    if (key === "to_muxed_id") {
      if (val.type === "scvU64") toMuxedId = val.u64;
      else {
        const native = scValToNative(val);
        memo = native instanceof Uint8Array ? Buffer.from(native).toString("hex") : String(native);
      }
    }
  }
  if (amount === null) return null;
  return { from, to, asset, amount, toMuxedId, memo };
}
