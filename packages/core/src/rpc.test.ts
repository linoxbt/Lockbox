// What a wallet is asked to authorize (audit S3).
import { test } from "node:test";
import assert from "node:assert/strict";
import { Address, Keypair, nativeToScVal, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { checkAuthEntries, submit, TxExpiredError, TxPendingError } from "./rpc.ts";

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

// ------------------------------------------------------------ expiry by the network's clock (audit, Dec 25)

async function signedTx(timeoutSecs = 120) {
  const { Account, Networks, Operation, TransactionBuilder } = await import("@stellar/stellar-sdk");
  const kp = Keypair.random();
  const tx = new TransactionBuilder(new Account(kp.publicKey(), "1"), { fee: "100", networkPassphrase: Networks.TESTNET })
    .addOperation(Operation.bumpSequence({ bumpTo: "2" }))
    .setTimeout(timeoutSecs)
    .build();
  tx.sign(kp);
  return { tx, maxTime: Number(tx.timeBounds!.maxTime) };
}

/** A fake RPC whose getTransaction answers NOT_FOUND with the network clock `closeTimes[k]` on the k-th poll. */
function pollingServer(answers: Array<{ status?: "SUCCESS" | "NOT_FOUND"; closeTime?: number; throws?: string }>) {
  let k = 0;
  const server = {
    sendTransaction: async () => ({ status: "PENDING", hash: "ab".repeat(32) }),
    getTransaction: async () => {
      const a = answers[Math.min(k++, answers.length - 1)]!;
      if (a.throws) throw new Error(a.throws);
      if (a.status === "SUCCESS") return { status: "SUCCESS", ledger: 77, returnValue: undefined, latestLedgerCloseTime: a.closeTime };
      return { status: "NOT_FOUND", latestLedgerCloseTime: a.closeTime };
    },
  };
  return { server: server as never, polls: () => k };
}

test("a device clock running fast never calls a still-valid transaction expired", async () => {
  const { tx, maxTime } = await signedTx();
  // The device thinks it is already 10 minutes past maxTime; the network's ledgers are still inside the window.
  let clock = maxTime * 1000 + 600_000;
  const { server, polls } = pollingServer([
    { closeTime: maxTime - 100 }, { closeTime: maxTime - 50 }, { closeTime: maxTime - 5 }, { status: "SUCCESS", closeTime: maxTime - 1 },
  ]);
  const sent = await submit(server, tx, { pollMs: 0, now: () => (clock += 1000) });
  assert.equal(sent.ledger, 77);
  assert.equal(polls(), 4);
});

test("a device clock running slow does not delay an expiry the network already shows", async () => {
  const { tx, maxTime } = await signedTx();
  // The device is an hour behind: by its clock the transaction has most of its window left.
  const clock = maxTime * 1000 - 3_600_000;
  const { server, polls } = pollingServer([{ closeTime: maxTime + 3_000 }]);
  await assert.rejects(submit(server, tx, { pollMs: 0, now: () => clock }), TxExpiredError);
  assert.equal(polls(), 1);
});

test("a real expiry: NOT_FOUND until the network's close time passes maxTime", async () => {
  const { tx, maxTime } = await signedTx();
  let clock = Date.now();
  const { server, polls } = pollingServer([
    { closeTime: maxTime - 10 }, { closeTime: maxTime }, { closeTime: maxTime + 5 },
  ]);
  await assert.rejects(submit(server, tx, { pollMs: 0, now: () => (clock += 1000) }), (e: unknown) => {
    assert.ok(e instanceof TxExpiredError);
    return true;
  });
  assert.equal(polls(), 3, "a ledger closing exactly at maxTime can still include it");
});

test("with no answer from the network the local clock only ever gives 'pending', never 'expired'", async () => {
  const { tx, maxTime } = await signedTx(30);
  let clock = (maxTime - 30) * 1000;
  // An RPC without latestLedgerCloseTime, then one that fails outright.
  const { server } = pollingServer([{}, {}, { throws: "socket hang up" }]);
  await assert.rejects(submit(server, tx, { pollMs: 0, marginMs: 60_000, now: () => (clock += 10_000) }), (e: unknown) => {
    assert.ok(e instanceof TxPendingError);
    assert.match(e.message, /socket hang up/);
    return true;
  });
});
