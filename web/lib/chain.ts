// Chain access for the browser: reads by simulation, writes are prepared
// (simulated and their authorizations checked) here, signed by the connected
// wallet, then submitted and followed until they land or expire.
import { Address, nativeToScVal, rpc, scValToNative, TransactionBuilder, xdr } from "@stellar/stellar-sdk";
import {
  ContractError, errorName, errorText, FACTORY_ERRORS, fromStroops, LOCKBOX_ERRORS, prepareCall, SAC_ERRORS, submitXdr,
  TxExpiredError, TxFailedError, TxPendingError, view, type ExpectedCall, type Sent,
} from "@lockbox/core";
import { CONFIG, onNetworkChange } from "./config.ts";
import { POLL_TIMEOUT_MS, withTimeout } from "./hooks.ts";
import { signXdr } from "./wallet.tsx";

// `let`: importers see the new client when the network changes (ES modules export live bindings).
export let server = new rpc.Server(CONFIG.rpcUrl);
onNetworkChange(() => { server = new rpc.Server(CONFIG.rpcUrl); });

export const sc = {
  u64: (v: bigint | number) => nativeToScVal(BigInt(v), { type: "u64" }),
  u32: (v: number) => nativeToScVal(v, { type: "u32" }),
  i128: (v: bigint) => nativeToScVal(v, { type: "i128" }),
  addr: (a: string) => new Address(a).toScVal(),
  bytes: (b: Uint8Array) => nativeToScVal(b, { type: "bytes" }),
};

export const read = <T>(contract: string, method: string, args: xdr.ScVal[] = []) =>
  view<T>(server, CONFIG.passphrase, contract, method, args);

export interface ChainInvoice {
  amount: bigint;
  due: bigint;
  debtor: string;
  /** SHA-256 of the invoice document or number (D-045). */
  reference: Uint8Array;
  acknowledged: boolean;
  ever_financed: boolean;
  status: number;
}
export interface Financing {
  invoice_id: bigint;
  financier: string;
  principal: bigint;
  fee: bigint;
  repaid: bigint;
}
export interface Request {
  invoice_id: bigint;
  financier: string;
  principal: bigint;
  fee: bigint;
  /** The request's sequence number; `advance` must quote it (D-032). */
  seq: bigint;
}
export const STATUS = ["Open", "Financed", "Settled", "Released", "Cancelled"] as const;

export async function usdcBalance(who: string): Promise<bigint> {
  try {
    return BigInt(await read<bigint>(CONFIG.usdcSac, "balance", [sc.addr(who)]));
  } catch (e) {
    // The USDC contract refuses a balance read for an account with no USDC trustline
    // (Error(Contract, #13)): that account holds no USDC.
    if (who.startsWith("G") && /Error\(Contract, #13\)/.test(e instanceof Error ? e.message : String(e))) return 0n;
    throw e;
  }
}

/**
 * A USDC transfer the signer may authorize inside another call, e.g. the
 * financier's payment inside `advance`. `amount` is exact, or a test.
 */
export function usdcTransfer(from: string, to: string, amount: bigint | ((v: bigint) => boolean)): ExpectedCall {
  return {
    contract: CONFIG.usdcSac,
    fn: "transfer",
    args: [
      sc.addr(from),
      sc.addr(to),
      typeof amount === "bigint" ? sc.i128(amount) : (v: xdr.ScVal) => {
        try { return amount(BigInt(scValToNative(v) as bigint)); } catch { return false; }
      },
    ],
  };
}

/** The error table for codes raised by `contract`: the same number means different things per contract. */
function errorsOf(contract: string): Record<number, string> {
  if (contract === CONFIG.factory) return FACTORY_ERRORS;
  if (contract === CONFIG.usdcSac) return SAC_ERRORS;
  return LOCKBOX_ERRORS;
}

const SAC_HINTS: Record<number, string> = {
  10: "Not enough USDC in this wallet.",
  11: "This wallet's USDC is frozen by the issuer.",
  13: "This wallet has no USDC trustline. Add USDC to the wallet first.",
};

function rejection(contract: string, code: number): string {
  if (contract === CONFIG.usdcSac && SAC_HINTS[code]) return `${SAC_HINTS[code]} (${errorName(code, SAC_ERRORS)})`;
  return `Rejected by the contract: ${errorName(code, errorsOf(contract))}`;
}

/** Where a transaction is: built and simulated, in the wallet, being submitted, waiting for a ledger. */
export type Phase = "prepare" | "wallet" | "submit" | "confirm";

/** How long simulating a call may take before the button says so instead of spinning (audit). */
const PREPARE_TIMEOUT_MS = 30_000;

// The phase listener of the button whose transaction is running (components/ui.tsx TxButton). A `send` picks it up
// when it starts, so the call sites stay `() => send(...)`.
let phaseSink: ((p: Phase) => void) | null = null;
/** Reports the phases of the next `send` calls to `fn` until the returned function is called. */
export function reportPhasesTo(fn: (p: Phase) => void): () => void {
  phaseSink = fn;
  return () => { if (phaseSink === fn) phaseSink = null; };
}

/**
 * Simulate, check what the wallet would authorize, sign with the wallet,
 * submit and wait. `allowed` lists the nested calls the signer may authorize
 * (normally none, or one USDC transfer); anything else is refused before the
 * wallet is asked (audit S3). Throws a SendError with a readable message on
 * every failure; its `outcome` says whether the transaction may have landed.
 * `onSigned` gets the signed transaction's hash just before it is submitted.
 */
let sentAt = 0;
/** When this page last sent a transaction (ms): cached reads older than this are stale. */
export const lastSentAt = () => sentAt;

export async function send(
  signer: string, contract: string, method: string, args: xdr.ScVal[] = [], allowed: ExpectedCall[] = [],
  hooks: { onSigned?: (hash: string) => void; onPhase?: (p: Phase) => void } = {},
): Promise<Sent> {
  const phase = hooks.onPhase ?? phaseSink ?? (() => {});
  phase("prepare");
  let prepared: string;
  try {
    prepared = await withTimeout(prepareCall(server, CONFIG.passphrase, signer, contract, method, args, allowed), PREPARE_TIMEOUT_MS, `Stellar ${CONFIG.network} RPC`);
  } catch (e) {
    if (e instanceof ContractError) throw new SendError(e.code !== null ? rejection(contract, e.code) : humanize(e.message), "not-sent");
    throw new SendError(humanize(errorText(e)), "not-sent");
  }
  phase("wallet");
  const signed = await signXdr(prepared, signer);
  const tx = TransactionBuilder.fromXDR(signed, CONFIG.passphrase);
  const hash = Array.from(tx.hash(), (b) => b.toString(16).padStart(2, "0")).join("");
  const maxTime = Number(("timeBounds" in tx && tx.timeBounds?.maxTime) || 0);
  hooks.onSigned?.(hash);
  phase("submit");
  // submitXdr only sends and then polls: report the switch from one to the other.
  const watched = {
    sendTransaction: async (t: Parameters<rpc.Server["sendTransaction"]>[0]) => {
      const r = await server.sendTransaction(t);
      phase("confirm");
      return r;
    },
    getTransaction: (h: string) => server.getTransaction(h),
  } as unknown as rpc.Server;
  try {
    const done = await submitXdr(watched, CONFIG.passphrase, signed);
    sentAt = Date.now();
    return done;
  } catch (e) {
    sentAt = Date.now(); // a failed or pending submit may still have changed state
    if (e instanceof TxFailedError) {
      throw new SendError(e.code !== null ? `${rejection(contract, e.code)} (tx ${e.hash.slice(0, 10)}…)` : e.message, "failed");
    }
    if (e instanceof TxExpiredError) throw new SendError("The transaction expired before it was included. Nothing changed; you can try again.", "failed");
    if (e instanceof TxPendingError) {
      throw new SendError(`Submitted, not confirmed yet (tx ${e.hash.slice(0, 10)}…)`, "unknown", { hash: e.hash, maxTime, contract });
    }
    // Rejected by the RPC before it was accepted (ERROR / TRY_AGAIN_LATER).
    throw new SendError(humanize(errorText(e)), "failed");
  }
}

/**
 * A failed `send`. `not-sent`: refused before signing; `failed`: signed but
 * certainly not applied; `unknown`: it may still land, so don't retry blindly
 * (`pending` then names the transaction, for `followTx`).
 */
export class SendError extends Error {
  readonly outcome: "not-sent" | "failed" | "unknown";
  readonly pending: Pending | null;
  constructor(message: string, outcome: "not-sent" | "failed" | "unknown", pending: Pending | null = null) {
    super(message);
    this.name = "SendError";
    this.outcome = outcome;
    this.pending = pending;
  }
}

/** A signed transaction whose outcome isn't known yet: its hash, its time bound (unix s, 0 for none) and its contract. */
export interface Pending { hash: string; maxTime: number; contract: string }

export type Followed =
  | { status: "success"; sent: Sent }
  | { status: "failed"; error: string }
  /** The network closed a ledger after the transaction's time bound without including it: nothing changed. */
  | { status: "expired" };

/**
 * Follows a transaction whose outcome `send` couldn't confirm, until the network settles it: applied, failed, or
 * expired. Expiry is judged by the network's own clock (the latest ledger's close time past the transaction's
 * maxTime), never this computer's, so a retry is offered only once the first transaction can no longer land. RPC
 * errors are retried; `signal` stops it.
 */
export async function followTx(p: Pending, signal: AbortSignal, everyMs = 3000): Promise<Followed> {
  for (;;) {
    if (signal.aborted) throw new Error("stopped");
    try {
      const r = await withTimeout(server.getTransaction(p.hash), POLL_TIMEOUT_MS, `Stellar ${CONFIG.network} RPC`);
      if (r.status === rpc.Api.GetTransactionStatus.SUCCESS) {
        sentAt = Date.now();
        return { status: "success", sent: { hash: p.hash, ledger: r.ledger, result: r.returnValue ? scValToNative(r.returnValue) : undefined } };
      }
      if (r.status === rpc.Api.GetTransactionStatus.FAILED) {
        sentAt = Date.now();
        return { status: "failed", error: `Failed on chain (tx ${p.hash.slice(0, 10)}…)` };
      }
      if (p.maxTime > 0 && Number(r.latestLedgerCloseTime) > p.maxTime) return { status: "expired" };
    } catch { /* RPC unreachable or slow: ask again */ }
    await new Promise((res) => setTimeout(res, everyMs));
  }
}

function humanize(msg: string): string {
  if (/refusing to sign/.test(msg)) return `Lockbox refused to send this to your wallet: ${msg.replace(/^.*refusing to sign: /, "")}.`;
  if (/Error\(Auth/.test(msg)) return "Not authorized: this wallet can't sign for that call.";
  if (/Account not found/i.test(msg)) return CONFIG.mainnet
    ? "This account doesn't exist on Stellar mainnet yet: send it at least 1 XLM first."
    : "This account doesn't exist on testnet yet (fund it with friendbot).";
  if (/insufficient.?balance|txInsufficientBalance/i.test(msg)) return "Not enough XLM in this wallet for the network fee.";
  return msg.length > 300 ? msg.slice(0, 300) + "…" : msg;
}

/** USDC for display: at least two decimals, up to the token's seven. */
export const usdc = (v: bigint) => {
  const [i, f = ""] = fromStroops(v).split(".");
  return `${i}.${f.padEnd(2, "0")}`;
};
