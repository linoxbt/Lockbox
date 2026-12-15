// What a wallet is asked to authorize (audit S3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, nativeToScVal, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { checkAuthEntries, submit, TxPendingError } from "./rpc.ts";

const contract = () => StrKey.encodeContract(Keypair.random().rawPublicKey());
const LOCKBOX = contract();
const USDC = contract();
const FIN = Keypair.random().publicKey();
const BIZ = Keypair.random().publicKey();
const i128 = (n: bigint) => nativeToScVal(n, { type: "i128" });

function inv(c: string, fn: string, args: xdr.ScVal[], subs: xdr.SorobanAuthorizedInvocation[] = []) {
  return new xdr.SorobanAuthorizedInvocation({
    function: xdr.SorobanAuthorizedFunction.sorobanAuthorizedFunctionTypeContractFn(
      new xdr.InvokeContractArgs({ contractAddress: new Address(c).toScAddress(), functionName: fn, args }),
    ),
    subInvocations: subs,
  });
}
const entry = (root: xdr.SorobanAuthorizedInvocation) =>
  new xdr.SorobanAuthorizationEntry({ credentials: xdr.SorobanCredentials.sorobanCredentialsSourceAccount(), rootInvocation: root });

const advArgs = [nativeToScVal(3n, { type: "u64" }), i128(80n), i128(2n), nativeToScVal(1n, { type: "u64" })];
const transfer = [new Address(FIN).toScVal(), new Address(BIZ).toScVal(), i128(80n)];
const root = { contract: LOCKBOX, fn: "advance", args: advArgs };
const allowed = [{ contract: USDC, fn: "transfer", args: transfer }];

test("advance with exactly the expected USDC transfer is accepted", () => {
  checkAuthEntries([entry(inv(LOCKBOX, "advance", advArgs, [inv(USDC, "transfer", transfer)]))], root, allowed);
});

test("an unexpected nested transfer is refused", () => {
  const steal = [new Address(FIN).toScVal(), new Address(Keypair.random().publicKey()).toScVal(), i128(80n)];
  assert.throws(
    () => checkAuthEntries([entry(inv(LOCKBOX, "advance", advArgs, [inv(USDC, "transfer", steal)]))], root, allowed),
    /also asks you to authorize transfer/,
  );
  // A plain call (acknowledge) may not carry any nested call at all.
  const ack = [nativeToScVal(3n, { type: "u64" })];
  assert.throws(
    () => checkAuthEntries([entry(inv(LOCKBOX, "acknowledge", ack, [inv(USDC, "transfer", transfer)]))], { contract: LOCKBOX, fn: "acknowledge", args: ack }),
    /refusing to sign/,
  );
});

test("each allowed call can be used once, and the root must be the call made", () => {
  const twice = inv(LOCKBOX, "advance", advArgs, [inv(USDC, "transfer", transfer), inv(USDC, "transfer", transfer)]);
  assert.throws(() => checkAuthEntries([entry(twice)], root, allowed), /refusing to sign/);
  assert.throws(() => checkAuthEntries([entry(inv(USDC, "transfer", transfer))], root, allowed), /not for the call you made/);
});

test("predicates bound an argument instead of fixing it", () => {
  const atMost = (cap: bigint) => (v: xdr.ScVal) => v.type === "scvI128" && scValToNative(v) <= cap;
  const repay = [i128(50n)];
  const pull = [new Address(BIZ).toScVal(), new Address(FIN).toScVal(), i128(40n)];
  const rule = [{ contract: USDC, fn: "transfer", args: [new Address(BIZ).toScVal(), new Address(FIN).toScVal(), atMost(50n)] }];
  checkAuthEntries([entry(inv(LOCKBOX, "repay", repay, [inv(USDC, "transfer", pull)]))], { contract: LOCKBOX, fn: "repay", args: repay }, rule);
  const tooMuch = [new Address(BIZ).toScVal(), new Address(FIN).toScVal(), i128(60n)];
  assert.throws(() => checkAuthEntries([entry(inv(LOCKBOX, "repay", repay, [inv(USDC, "transfer", tooMuch)]))], { contract: LOCKBOX, fn: "repay", args: repay }, rule));
});

test("a send that throws is reported as pending with the transaction's own hash, never as failed", async () => {
  const { Account, Networks, Operation, TransactionBuilder } = await import("@stellar/stellar-sdk");
  const kp = Keypair.random();
  const tx = new TransactionBuilder(new Account(kp.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setTimeout(30)
    .build();
  tx.sign(kp);
  const server = { sendTransaction: async () => { throw new Error("socket hang up"); } } as never;
  await assert.rejects(submit(server, tx), (e: unknown) => {
    assert.ok(e instanceof TxPendingError);
    assert.equal(e.hash, Buffer.from(tx.hash()).toString("hex"));
    return true;
  });
});
