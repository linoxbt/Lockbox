import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, nativeToScVal, StrKey, xdr } from "@stellar/stellar-sdk";
import { decodeDeployed } from "./fleet.ts";

test("decodes the factory's lockbox_deployed event and rejects anything else", () => {
  const business = Keypair.random().publicKey();
  const lockbox = StrKey.encodeContract(Buffer.alloc(32, 7));
  const topics = [xdr.ScVal.scvSymbol("lockbox_deployed"), new Address(business).toScVal()];
  const value = nativeToScVal({ lockbox: new Address(lockbox), max_advance_bps: 8000 }, { type: { lockbox: ["symbol", null], max_advance_bps: ["symbol", "u32"] } });
  assert.deepEqual(decodeDeployed(topics, value), { business, lockbox, maxBps: 8000 });
  assert.equal(decodeDeployed([xdr.ScVal.scvSymbol("other"), topics[1]!], value), null);
  assert.equal(decodeDeployed(topics, nativeToScVal({ lockbox: "nope" })), null);
});
