import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, nativeToScVal, xdr, Keypair, StrKey } from "@stellar/stellar-sdk";
import { decodeSacTransfer } from "./events.ts";

const FROM = Keypair.random().publicKey();
const C = StrKey.encodeContract(new Uint8Array(32).fill(9));
const ASSET = "USDC:GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5";
const topics = [
  xdr.ScVal.scvSymbol("transfer"),
  new Address(FROM).toScVal(),
  new Address(C).toScVal(),
  xdr.ScVal.scvString(ASSET),
];
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const map = (entries: [string, xdr.ScVal][]) =>
  xdr.ScVal.scvMap(entries.map(([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v })));

test("plain transfer: amount only, no muxed id", () => {
  const ev = decodeSacTransfer(topics, i128(50_000_000n));
  assert.deepEqual(ev, { from: FROM, to: C, asset: ASSET, amount: 50_000_000n, toMuxedId: null, memo: null });
});

test("transfer to W: map with u64 to_muxed_id (also accepts base64 XDR)", () => {
  const data = map([["amount", i128(50_000_000n)], ["to_muxed_id", xdr.ScVal.scvU64(7n)]]);
  const ev = decodeSacTransfer(topics.map((t) => t.toXDR("base64")), data.toXDR("base64"));
  assert.equal(ev?.amount, 50_000_000n);
  assert.equal(ev?.toMuxedId, 7n);
  assert.equal(ev?.memo, null);
});

test("classic text memo is kept as memo, never as an invoice id", () => {
  const data = map([["amount", i128(1n)], ["to_muxed_id", xdr.ScVal.scvString("hello")]]);
  const ev = decodeSacTransfer(topics, data);
  assert.equal(ev?.toMuxedId, null);
  assert.equal(ev?.memo, "hello");
});

test("non-transfer events are ignored", () => {
  assert.equal(decodeSacTransfer([xdr.ScVal.scvSymbol("mint"), ...topics.slice(1)], i128(1n)), null);
  assert.equal(decodeSacTransfer(topics.slice(0, 3), i128(1n)), null);
});
