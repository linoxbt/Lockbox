// Second audit M1: rpcInflows must not stop on a full page that ends in the latest ledger.

import test from "node:test";
import assert from "node:assert/strict";
import { Address, nativeToScVal, xdr, Keypair, StrKey } from "@stellar/stellar-sdk";
import { rpcInflows } from "./checklist.ts";

const usdc = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA";
const lockbox = StrKey.encodeContract(Buffer.alloc(32, 9));
const debtor = Keypair.random().publicKey();
const LATEST = 1000;
const ev = (n: number, ledger: number) => ({
  id: `${(BigInt(ledger) << 32n) + BigInt(n)}-0000000000`,
  ledger, txHash: "aa".repeat(32), ledgerClosedAt: "", type: "contract",
  contractId: { contractId: () => usdc },
  topic: [xdr.ScVal.scvSymbol("transfer"), new Address(debtor).toScVal(), new Address(lockbox).toScVal(), nativeToScVal("USDC:G")],
  value: nativeToScVal(1n, { type: "i128" }),
});
// 250 events, all in the latest ledger; RPC pages 200 at a time.
const all = Array.from({ length: 250 }, (_, n) => ev(n, LATEST));
let calls = 0;
const server = {
  getHealth: async () => ({ oldestLedger: 1 }),
  getEvents: async (req: { cursor?: string; limit: number }) => {
    calls++;
    const start = req.cursor ? all.findIndex((e) => e.id === req.cursor) + 1 : 0;
    const page = all.slice(start, start + req.limit);
    return { events: page, cursor: page.at(-1)!.id, latestLedger: LATEST };
  },
};
test("rpcInflows reads every page", async () => {
  const r = await rpcInflows(server as never, usdc, lockbox, 1);
  assert.equal(r.inflows.length, 250);
});
