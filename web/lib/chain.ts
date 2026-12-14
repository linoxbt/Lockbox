// Chain access for the browser: reads by simulation, writes are prepared
// (simulated) here, signed by the connected wallet, then submitted.
import { Address, nativeToScVal, rpc, xdr } from "@stellar/stellar-sdk";
import { ContractError, errorName, FACTORY_ERRORS, fromStroops, prepareCall, submitXdr, view, type Sent } from "@lockbox/core";
import { CONFIG } from "./config.ts";
import { signXdr } from "./wallet.tsx";

export const server = new rpc.Server(CONFIG.rpcUrl);

export const sc = {
  u64: (v: bigint | number) => nativeToScVal(BigInt(v), { type: "u64" }),
  i128: (v: bigint) => nativeToScVal(v, { type: "i128" }),
  addr: (a: string) => new Address(a).toScVal(),
};

export const read = <T>(contract: string, method: string, args: xdr.ScVal[] = []) =>
  view<T>(server, CONFIG.passphrase, contract, method, args);

export interface ChainInvoice {
  amount: bigint;
  due: bigint;
  debtor: string;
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
}
export const STATUS = ["Open", "Financed", "Settled", "Released", "Cancelled"] as const;

export async function usdcBalance(who: string): Promise<bigint> {
  return BigInt(await read<bigint>(CONFIG.usdcSac, "balance", [sc.addr(who)]));
}

/** Simulate, sign with the wallet, submit. Throws a readable message on rejection. */
export async function send(signer: string, contract: string, method: string, args: xdr.ScVal[] = []): Promise<Sent> {
  let prepared: string;
  try {
    prepared = await prepareCall(server, CONFIG.passphrase, signer, contract, method, args);
  } catch (e) {
    if (e instanceof ContractError) {
      const table = contract === CONFIG.factory ? FACTORY_ERRORS : undefined;
      throw new Error(e.code !== null ? `Rejected by the contract: ${errorName(e.code, table)}` : humanize(e.message));
    }
    throw new Error(humanize(errorText(e)));
  }
  const signed = await signXdr(prepared, signer);
  return submitXdr(server, CONFIG.passphrase, signed);
}

function errorText(e: unknown): string {
  if (e instanceof Error) return e.message;
  if (e && typeof e === "object" && "message" in e) return String((e as { message: unknown }).message);
  return String(e);
}

function humanize(msg: string): string {
  if (/Error\(Auth/.test(msg)) return "Not authorized: this wallet can't sign for that call.";
  if (/Account not found/i.test(msg)) return "This account doesn't exist on testnet yet (fund it with friendbot).";
  if (/trustline|balance is not sufficient|Error\(Contract, #10\)/.test(msg) && /transfer/.test(msg)) return "Not enough USDC.";
  return msg.length > 300 ? msg.slice(0, 300) + "…" : msg;
}

/** USDC for display: at least two decimals, up to the token's seven. */
export const usdc = (v: bigint) => {
  const [i, f = ""] = fromStroops(v).split(".");
  return `${i}.${f.padEnd(2, "0")}`;
};
export { errorText };
