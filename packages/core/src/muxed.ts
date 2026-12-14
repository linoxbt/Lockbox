// W addresses: a lockbox contract address (C...) plus a u64 invoice id.
//
// Protocol 23 (CAP-67) and CAP-84 let a SAC `transfer` target a muxed
// contract address. The ledger credits the base C address and the transfer
// event carries the id as `to_muxed_id`. Lockbox uses one W address per
// invoice so that a client can pay "a normal Stellar address".

import { encodeMuxedContractAddress, StrKey } from "@stellar/stellar-sdk";

export const U64_MAX = (1n << 64n) - 1n;

export interface MuxedContract {
  /** Base contract address, C... */
  contractId: string;
  /** Multiplexing id (the invoice id). */
  id: bigint;
}

function toU64(id: bigint | number | string): bigint {
  let n: bigint;
  try {
    n = BigInt(id);
  } catch {
    throw new RangeError(`muxed id is not an integer: ${String(id)}`);
  }
  if (n < 0n || n > U64_MAX) throw new RangeError(`muxed id out of u64 range: ${n}`);
  return n;
}

/** Encodes W(contractId, id). Throws on an invalid C address or id. */
export function toW(contractId: string, id: bigint | number | string): string {
  if (!StrKey.isValidContract(contractId)) {
    throw new TypeError(`not a contract address (C...): ${contractId}`);
  }
  return encodeMuxedContractAddress(contractId, toU64(id).toString());
}

/** Decodes a W address back to its contract address and id. */
export function fromW(w: string): MuxedContract {
  if (!StrKey.isValidMuxedContract(w)) {
    throw new TypeError(`not a muxed contract address (W...): ${w}`);
  }
  const raw = StrKey.decodeMuxedContract(w); // 32-byte contract id || 8-byte big-endian id
  if (raw.length !== 40) throw new TypeError(`unexpected W payload length ${raw.length}`);
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  return {
    contractId: StrKey.encodeContract(raw.subarray(0, 32)),
    id: view.getBigUint64(32, false),
  };
}

export function isW(address: string): boolean {
  return StrKey.isValidMuxedContract(address);
}
