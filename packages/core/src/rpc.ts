// Small RPC helpers shared by the indexer, scripts and web app.

import {
  Account,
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
): Promise<Sent> {
  const account = await server.getAccount(signer.publicKey());
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(60)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new ContractError(`${method}: ${sim.error}`, contractErrorCode(sim.error));
  }
  const prepared = rpc.assembleTransaction(tx, sim).build();
  prepared.sign(signer);
  return submit(server, prepared);
}

export async function submit(server: rpc.Server, signed: Parameters<rpc.Server["sendTransaction"]>[0]): Promise<Sent> {
  const sent = await server.sendTransaction(signed);
  if (sent.status === "ERROR" || sent.status === "TRY_AGAIN_LATER") {
    throw new Error(`send failed: ${sent.status} ${sent.errorResult?.toXDR("base64") ?? ""}`);
  }
  const done = await server.pollTransaction(sent.hash, { attempts: 30, sleepStrategy: () => 1000 });
  if (done.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`tx ${sent.hash} ${done.status}`);
  }
  return { hash: sent.hash, ledger: done.ledger, result: done.returnValue ? scValToNative(done.returnValue) : undefined };
}

/**
 * Builds and simulates a call with `source` as the transaction source, and
 * returns the prepared transaction XDR for a wallet to sign. Throws
 * ContractError if simulation fails, so a call that would be rejected never
 * reaches the wallet.
 */
export async function prepareCall(
  server: rpc.Server,
  passphrase: string,
  source: string,
  contractId: string,
  method: string,
  args: xdr.ScVal[] = [],
): Promise<string> {
  const account = await server.getAccount(source);
  const tx = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: passphrase })
    .addOperation(new Contract(contractId).call(method, ...args))
    .setTimeout(120)
    .build();
  const sim = await server.simulateTransaction(tx);
  if (rpc.Api.isSimulationError(sim)) {
    throw new ContractError(`${method}: ${sim.error}`, contractErrorCode(sim.error));
  }
  return rpc.assembleTransaction(tx, sim).build().toXDR();
}

/** Submits a signed transaction XDR and waits for it. */
export async function submitXdr(server: rpc.Server, passphrase: string, signedXdr: string): Promise<Sent> {
  return submit(server, TransactionBuilder.fromXDR(signedXdr, passphrase) as Parameters<rpc.Server["sendTransaction"]>[0]);
}
