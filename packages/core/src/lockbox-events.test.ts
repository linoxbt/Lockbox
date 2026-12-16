import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, nativeToScVal, xdr } from "@stellar/stellar-sdk";
import { decodeLockboxEvent } from "./lockbox-events.ts";
import { contractErrorCode, errorName, FACTORY_ERRORS, SAC_ERRORS } from "./index.ts";

const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });
const map = (entries: [string, xdr.ScVal][]) =>
  xdr.ScVal.scvMap(entries.map(([k, v]) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(k), val: v })));

test("swept: id topic and i128 data map", () => {
  const ev = decodeLockboxEvent(
    [xdr.ScVal.scvSymbol("swept"), xdr.ScVal.scvU64(3n)].map((t) => t.toXDR("base64")),
    map([["owed", i128(0n)], ["paid", i128(82_000_000n)], ["repaid", i128(82_000_000n)]]).toXDR("base64"),
  );
  assert.equal(ev?.name, "swept");
  assert.equal(ev?.id, 3n);
  assert.deepEqual(ev?.data, { owed: 0n, paid: 82_000_000n, repaid: 82_000_000n });
});

test("withdrawn: recipient topic, no id", () => {
  const to = Keypair.random().publicKey();
  const ev = decodeLockboxEvent(
    [xdr.ScVal.scvSymbol("withdrawn"), new Address(to).toScVal()],
    map([["amount", i128(5n)]]),
  );
  assert.equal(ev?.id, null);
  assert.equal(ev?.to, to);
  assert.equal(ev?.data.amount, 5n);
});

test("unknown event names are ignored", () => {
  assert.equal(decodeLockboxEvent([xdr.ScVal.scvSymbol("transfer")], i128(1n)), null);
  assert.equal(decodeLockboxEvent([], i128(1n)), null);
});

test("contract error codes and names", () => {
  assert.equal(contractErrorCode("HostError: Error(Contract, #12)\n..."), 12);
  assert.equal(contractErrorCode("Error(Auth, InvalidAction)"), null);
  assert.equal(errorName(5), "Error(Contract, #5) FinancingOpen");
  assert.equal(errorName(2, FACTORY_ERRORS), "Error(Contract, #2) InvalidMaxAdvance");
  assert.equal(errorName(15), "Error(Contract, #15) TransferFailed");
  assert.equal(errorName(10, SAC_ERRORS), "Error(Contract, #10) Balance");
  assert.equal(errorName(99), "Error(Contract, #99)");
});

import { cursorLedger } from "./checklist.ts";

test("cursorLedger reads the ledger out of an RPC event cursor (TOID)", () => {
  // From a live testnet event at ledger 6242737.
  assert.equal(cursorLedger("0026812351252570112-0000000000"), 6242737);
  assert.equal(cursorLedger(""), 0);
});

test("invoice_created: the reference comes back as hex; claimed carries its recipient", () => {
  const debtor = Keypair.random().publicKey();
  const ref = new Uint8Array(32).fill(0xab);
  const created = decodeLockboxEvent(
    [xdr.ScVal.scvSymbol("invoice_created"), xdr.ScVal.scvU64(4n)],
    map([["amount", i128(1n)], ["debtor", new Address(debtor).toScVal()], ["due", nativeToScVal(9n, { type: "u64" })],
      ["reference", nativeToScVal(ref, { type: "bytes" })]]),
  );
  assert.equal(created?.id, 4n);
  assert.equal(created?.data.reference, "ab".repeat(32));
  const fin = Keypair.random().publicKey();
  const to = Keypair.random().publicKey();
  const claimed = decodeLockboxEvent(
    [xdr.ScVal.scvSymbol("claimed"), new Address(fin).toScVal()],
    map([["amount", i128(4n)], ["held", i128(1n)], ["to", new Address(to).toScVal()]]),
  );
  assert.equal(claimed?.to, fin);
  assert.deepEqual(claimed?.data, { amount: 4n, held: 1n, to });
  assert.equal(errorName(17), "Error(Contract, #17) DuplicateReference");
  assert.equal(errorName(18), "Error(Contract, #18) ReferenceMismatch");
});
