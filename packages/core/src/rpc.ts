// Small RPC helpers shared by the indexer, scripts and web app.

import {
  Account,
  Address,
  BASE_FEE,
  Contract,
  Keypair,
  rpc,
  scValToNative,
  TransactionBuilder,
  xdr,
} from "@stellar/stellar-sdk";

/**
 * A throwaway source for read-only simulations. Simulation doesn't check the
 * source's sequence number or signature, so no funded account is needed.
 */
const VIEW_SOURCE = Keypair.fromRawEd25519Seed(new Uint8Array(32).fill(7) as Buffer).publicKey();

export class ContractError extends Error {
  readonly code: number | null;
  constructor(message: string, code: number | null) {
    super(message);
    this.name = "ContractError";
    this.code = code;
  }
}

/** "…Error(Contract, #5)…" -> 5 */
export function contractErrorCode(message: string): number | null {
  const m = /Error\(Contract, #(\d+)\)/.exec(message);
  return m ? Number(m[1]) : null;
}

/** Simulates `contractId.method(args)` and returns the native result. */
export async function view<T = unknown>(
  server: rpc.Server,
  passphrase: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
): Promise<T> {
  const tx = new TransactionBuilder(new Account(VIEW_SOURCE, "0"), { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(30)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new ContractError(`${method}: ${sim.error}`, contractErrorCode(sim.error));
  }
  const retval = sim.result?.retval;
  return (retval ? scValToNative(retval) : undefined) as T;
}

export interface Sent {
  hash: string;
  ledger: number;
  /** The call's return value, decoded. */
  result: unknown;
  /** The fee the network charged, in stroops, when the result says. */
  fee?: bigint;
}

/** Highest inclusion fee we offer, in stroops (0.01 XLM): testnet fees are tiny; this stops a fee spike draining a key. */
export const MAX_INCLUSION_FEE = 100_000;

/**
 * The inclusion fee to offer: the network's recent 90th percentile for
 * Soroban transactions, floored at the base fee and capped. A fixed base fee
 * gets a transaction stuck whenever the network is busy (second audit M2).
 * Falls back to the base fee if fee stats can't be read.
 */
export async function inclusionFee(server: Pick<rpc.Server, "getFeeStats">): Promise<string> {
  try {
    const stats = await server.getFeeStats();
    const p90 = Number(stats.sorobanInclusionFee.p90);
    if (!Number.isFinite(p90)) return BASE_FEE;
    return String(Math.min(MAX_INCLUSION_FEE, Math.max(Number(BASE_FEE), Math.ceil(p90))));
  } catch {
    return BASE_FEE;
  }
}

/**
 * Builds, simulates, signs (one signer: the source) and submits a contract
 * call, then waits for it. Throws ContractError on simulation failure, so
 * nothing is submitted that would fail.
 */
export async function invoke(
  server: rpc.Server,
  passphrase: string,
  signer: Keypair,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
  allowedSubcalls: ExpectedCall[] = [],
  opts: { maxFee?: bigint } = {},
): Promise<Sent> {
  const [account, fee] = await Promise.all([server.getAccount(signer.publicKey()), inclusionFee(server)]);
  const tx = new TransactionBuilder(account, { fee, networkPassphrase: passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new ContractError(`${method}: ${sim.error}`, contractErrorCode(sim.error));
  }
  // The signer here is one of our own keys (CLI tools, the keeper) signing
  // a call it chose; it still never signs a nested call it didn't expect.
  checkAuthEntries(sim.result?.auth ?? [], { contract: contractId, fn: method, args }, allowedSubcalls);
  const prepared = rpc.assembleTransaction(tx, sim).build();
  // A spending cap for unattended signers (the keeper): the whole fee, inclusion plus resources, is checked before
  // anything is signed.
  if (opts.maxFee !== undefined && BigInt(prepared.fee) > opts.maxFee) {
    throw new FeeCapError(method, BigInt(prepared.fee), opts.maxFee);
  }
  prepared.sign(signer);
  return submit(server, prepared);
}

/** A transaction would cost more than the signer's cap: nothing was signed or sent. */
export class FeeCapError extends Error {
  readonly fee: bigint;
  readonly cap: bigint;
  constructor(method: string, fee: bigint, cap: bigint) {
    super(`${method}: fee ${fee} stroops is over the cap of ${cap}: not sent`);
    this.name = "FeeCapError";
    this.fee = fee;
    this.cap = cap;
  }
}

/** The transaction was never applied and can no longer be: nothing changed, retrying is safe. */
export class TxExpiredError extends Error {
  readonly hash: string;
  constructor(hash: string) {
    super(`transaction ${hash} expired without being applied: nothing changed, it is safe to try again`);
    this.name = "TxExpiredError";
    this.hash = hash;
  }
}

/** The network accepted the transaction but its outcome couldn't be confirmed: check the hash before retrying. */
export class TxPendingError extends Error {
  readonly hash: string;
  constructor(hash: string, why: string) {
    super(`transaction ${hash} was submitted but not confirmed (${why}): check it before trying again`);
    this.name = "TxPendingError";
    this.hash = hash;
  }
}

/** The transaction was applied and failed on-chain. */
export class TxFailedError extends Error {
  readonly hash: string;
  readonly code: number | null;
  constructor(hash: string, detail: string) {
    super(`transaction ${hash} failed on-chain${detail ? `: ${detail}` : ""}`);
    this.name = "TxFailedError";
    this.hash = hash;
    this.code = contractErrorCode(detail);
  }
}

type Signed = Parameters<rpc.Server["sendTransaction"]>[0];

/** The result code inside a TransactionResult, e.g. "txFailed", for messages. */
function xdrKind(r: unknown): string {
  const inner = (r as { result?: { type?: string } } | undefined)?.result;
  return inner?.type ?? "error";
}
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

export interface SubmitOptions {
  /** Time between getTransaction polls (default 1 s). */
  pollMs?: number;
  /**
   * How long past the transaction's own validity window (measured on this device's clock) to keep polling when
   * the network never confirms an expiry: the outcome is then unknown (TxPendingError), never "expired" (default
   * 3 minutes).
   */
  marginMs?: number;
  /** This device's clock, in ms (tests). */
  now?: () => number;
}

/**
 * Submits a signed transaction and waits for its outcome: the result, a TxFailedError (applied and failed), a
 * TxExpiredError (can no longer be applied, safe to retry) or a TxPendingError (outcome unknown, do not blindly
 * retry). Before, polling gave up after 30 s on a transaction valid for 120 s, which invited a second payment (audit
 * bug 1).
 *
 * Expiry is decided by the network's clock, never this device's: only when getTransaction still says NOT_FOUND and
 * the close time of the latest ledger it has seen (`latestLedgerCloseTime`) is past the transaction's `maxTime` can
 * no later ledger include it. A device whose clock runs fast would otherwise call a transaction that is still valid
 * expired, and invite a second payment (audit, Dec 25). This device's clock is only a much later fallback for a
 * network that never answers usefully, and it reports the outcome as unknown.
 */
export async function submit(server: rpc.Server, signed: Signed, opts: SubmitOptions = {}): Promise<Sent> {
  const now = opts.now ?? Date.now;
  let sent: Awaited<ReturnType<rpc.Server["sendTransaction"]>>;
  try {
    sent = await server.sendTransaction(signed);
  } catch (e) {
    // The request may have reached the network before the connection failed:
    // the outcome is unknown, not failed, so never invite a blind retry.
    throw new TxPendingError(Array.from(signed.hash(), (b) => b.toString(16).padStart(2, "0")).join(""), e instanceof Error ? e.message : String(e));
  }
  if (sent.status === "ERROR") {
    throw new Error(`the network rejected the transaction: ${xdrKind(sent.errorResult)}`);
  }
  if (sent.status === "TRY_AGAIN_LATER") throw new Error("the network is busy and did not accept the transaction: try again");
  const maxTime = Number((signed as { timeBounds?: { maxTime: string } }).timeBounds?.maxTime ?? 0);
  const started = now();
  // The validity window as this device sees it (its clock set maxTime), then a generous margin. Only a fallback.
  const window = maxTime > 0 ? Math.max(0, maxTime * 1000 - started) : 120_000;
  const giveUpAt = started + window + (opts.marginMs ?? 180_000);
  let lastError = "";
  for (;;) {
    try {
      const r = await server.getTransaction(sent.hash);
      if (r.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        const fee = feeCharged(r.resultXdr);
        return { hash: sent.hash, ledger: r.ledger, result: r.returnValue ? scValToNative(r.returnValue) : undefined, ...(fee !== null ? { fee } : {}) };
      }
      if (r.status === rpc.Api.GetTransactionStatus.FAILED) {
        throw new TxFailedError(sent.hash, xdrKind(r.resultXdr));
      }
      // NOT_FOUND. Expired only by the network's own clock: no ledger closed after maxTime can include it.
      const closeTime = Number((r as { latestLedgerCloseTime?: number | string }).latestLedgerCloseTime);
      if (maxTime > 0 && Number.isFinite(closeTime) && closeTime > maxTime) throw new TxExpiredError(sent.hash);
      lastError = "";
    } catch (e) {
      if (e instanceof TxFailedError || e instanceof TxExpiredError) throw e;
      lastError = e instanceof Error ? e.message : String(e);
    }
    if (now() > giveUpAt) {
      throw new TxPendingError(sent.hash, lastError || "the network has not confirmed it or its expiry");
    }
    await sleep(opts.pollMs ?? 1000);
  }
}

/** The fee a transaction was charged, in stroops, from its result; null if it can't be read. */
function feeCharged(r: unknown): bigint | null {
  try {
    const f = (r as { feeCharged?: () => { toString(): string } } | undefined)?.feeCharged?.();
    return f === undefined ? null : BigInt(f.toString());
  } catch {
    return null;
  }
}

// ------------------------------------------------------------ what a signer authorizes

/** One contract call an auth entry may authorize, matched exactly or by predicate per argument. */
export interface ExpectedCall {
  contract: string;
  fn: string;
  args: Array<xdr.ScVal | ((v: xdr.ScVal) => boolean)>;
}

const scEq = (a: xdr.ScVal, b: xdr.ScVal) => a.toXDR("base64") === b.toXDR("base64");

function contractFn(inv: xdr.SorobanAuthorizedInvocation): xdr.InvokeContractArgs | null {
  const f = inv.function;
  return f.type === "sorobanAuthorizedFunctionTypeContractFn" ? f.contractFn : null;
}

function matches(inv: xdr.SorobanAuthorizedInvocation, want: ExpectedCall): boolean {
  const c = contractFn(inv);
  if (!c) return false;
  if (Address.fromScAddress(c.contractAddress).toString() !== want.contract) return false;
  if (c.functionName.toString() !== want.fn) return false;
  const args = c.args;
  if (args.length !== want.args.length) return false;
  return want.args.every((w, k) => (typeof w === "function" ? w(args[k]!) : scEq(args[k]!, w)));
}

/**
 * Checks every authorization entry a simulation asks the signer to sign
 * (audit S3). The root must be exactly the call being made, and every nested
 * call must be one of `allowed`, each used at most once. A contract that
 * isn't what it claims to be (a forged lockbox) can't slip a USDC transfer
 * out of the signer's account into an innocent-looking call.
 */
export function checkAuthEntries(entries: xdr.SorobanAuthorizationEntry[], root: ExpectedCall, allowed: ExpectedCall[] = []): void {
  const left = [...allowed];
  const walk = (inv: xdr.SorobanAuthorizedInvocation) => {
    for (const sub of inv.subInvocations) {
      const k = left.findIndex((w) => matches(sub, w));
      if (k < 0) {
        const c = contractFn(sub);
        const what = c
          ? `${c.functionName.toString()} on ${Address.fromScAddress(c.contractAddress).toString()}`
          : `${sub.function.type} (creating a contract)`;
        throw new Error(`refusing to sign: the call also asks you to authorize ${what}`);
      }
      left.splice(k, 1);
      walk(sub);
    }
  };
  for (const e of entries) {
    if (!matches(e.rootInvocation, root)) throw new Error("refusing to sign: the authorization is not for the call you made");
    walk(e.rootInvocation);
  }
}

/**
 * Builds and simulates a call with \`source\` as the transaction source, checks
 * what it would authorize (\`checkAuthEntries\`), and returns the prepared
 * transaction XDR for a wallet to sign. Throws ContractError if simulation
 * fails, so a call that would be rejected never reaches the wallet.
 */
export async function prepareCall(
  server: rpc.Server,
  passphrase: string,
  source: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
  allowedSubcalls: ExpectedCall[] = [],
): Promise<string> {
  const [account, fee] = await Promise.all([server.getAccount(source), inclusionFee(server)]);
  const tx = new TransactionBuilder(account, { fee, networkPassphrase: passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new ContractError(`${method}: ${sim.error}`, contractErrorCode(sim.error));
  }
  checkAuthEntries(sim.result?.auth ?? [], { contract: contractId, fn: method, args }, allowedSubcalls);
  return rpc.assembleTransaction(tx, sim).build().toXDR();
}

/** Submits a signed transaction XDR and waits for it (see \`submit\`). */
export async function submitXdr(server: rpc.Server, passphrase: string, signedXdr: string): Promise<Sent> {
  return submit(server, TransactionBuilder.fromXDR(signedXdr, passphrase) as Signed);
}
