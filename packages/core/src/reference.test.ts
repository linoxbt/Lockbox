import { test } from "node:test";
import assert from "node:assert/strict";
import { fromHex, invoiceReference, toHex } from "./reference.ts";

test("the reference of an invoice number is the SHA-256 of its trimmed text", async () => {
  assert.equal(
    toHex(await invoiceReference("  INV-001 ")),
    toHex(await invoiceReference(new TextEncoder().encode("INV-001"))),
  );
  // sha256("abc"), the FIPS 180-2 test vector
  assert.equal(toHex(await invoiceReference("abc")), "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad");
});

test("hex round-trips and rejects malformed input", () => {
  const b = new Uint8Array([0, 1, 254, 255]);
  assert.deepEqual(fromHex(toHex(b)), b);
  assert.throws(() => fromHex("abc"));
  assert.throws(() => fromHex("zz"));
});
