// Decoding the Lockbox contract's own events (#[contractevent], D-012).
//
// topics: [Symbol name, u64 id]         for invoice events
//         [Symbol "withdrawn", Address to]
//         [Symbol "held" | "claimed", Address financier]   (D-039)
// data:   Map of the remaining fields (i128 amounts come back as bigint,
//         bytes such as an invoice reference as lowercase hex, D-045)

import { scValToNative, xdr } from "@stellar/stellar-sdk";
import { toHex } from "./reference.ts";

export const LOCKBOX_EVENTS = [
  "invoice_created",
  "acknowledged",
  "invoice_cancelled",
  "advance_requested",
  "request_revoked",
  "advanced",
  "swept",
  "repaid",
  "settled",
  "released",
  "withdrawn",
  "held",
  "claimed",
] as const;
export type LockboxEventName = (typeof LOCKBOX_EVENTS)[number];

export interface LockboxEvent {
  name: LockboxEventName;
  /** Invoice id; null for `withdrawn`, `held` and `claimed`. */
  id: bigint | null;
  /** `withdrawn`: the recipient; `held` / `claimed`: the financier. */
  to: string | null;
  /** The data map, decoded to native values (bigint for i128/u64). */
  data: Record<string, unknown>;
}

function toScVal(v: xdr.ScVal | string): xdr.ScVal {
  return typeof v === "string" ? (xdr.ScVal.fromXDR(v, "base64") as xdr.ScVal) : v;
}

export function decodeLockboxEvent(
  topics: ReadonlyArray<xdr.ScVal | string>,
  value: xdr.ScVal | string,
): LockboxEvent | null {
  if (topics.length < 1) return null;
  const t = topics.map(toScVal);
  const head = t[0]!;
  if (head.type !== "scvSymbol") return null;
  const name = String(head.value) as LockboxEventName;
  if (!LOCKBOX_EVENTS.includes(name)) return null;

  const raw = scValToNative(toScVal(value));
  const data: Record<string, unknown> = {};
  if (raw && typeof raw === "object" && !Array.isArray(raw)) {
    for (const [k, v] of Object.entries(raw as Record<string, unknown>)) data[k] = v instanceof Uint8Array ? toHex(v) : v;
  }
  if (name === "withdrawn" || name === "held" || name === "claimed") {
    return { name, id: null, to: t[1] ? (scValToNative(t[1]) as string) : null, data };
  }
  const idVal = t[1];
  const id = idVal && idVal.type === "scvU64" ? idVal.u64 : null;
  return { name, id, to: null, data };
}
