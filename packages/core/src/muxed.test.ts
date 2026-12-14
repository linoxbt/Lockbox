import { test } from "node:test";
import assert from "node:assert/strict";
import { StrKey } from "@stellar/stellar-sdk";
import { toW, fromW, isW, U64_MAX } from "./muxed.ts";

const C = StrKey.encodeContract(new Uint8Array(32).map((_, i) => i + 1));

test("W round-trips contract and id", () => {
  for (const id of [0n, 7n, 4294967296n, U64_MAX]) {
    const w = toW(C, id);
    assert.ok(w.startsWith("W"), w);
    assert.ok(isW(w));
    assert.deepEqual(fromW(w), { contractId: C, id });
  }
});

test("different ids give different W addresses", () => {
  assert.notEqual(toW(C, 7), toW(C, 8));
});

test("rejects bad input", () => {
  assert.throws(() => toW("GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5", 1), TypeError);
  assert.throws(() => toW(C, -1n), RangeError);
  assert.throws(() => toW(C, U64_MAX + 1n), RangeError);
  assert.throws(() => toW(C, "1.5"), RangeError);
  assert.throws(() => fromW(C), TypeError);
});
