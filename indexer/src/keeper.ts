// The keeper: calls the lockbox's permissionless sweep() when it would pay.
//
// It never picks a recipient or an amount; sweep() reads both from contract
// state. It simulates first and only submits when the payout would be > 0,
// so an idle lockbox costs no fees. Its key holds testnet XLM only.

import { Keypair, rpc } from "@stellar/stellar-sdk";
import { invoke, view } from "@lockbox/core";

export interface SweepResult {
  hash: string;
  ledger: number;
  paid: bigint;
}

export class Keeper {
  readonly #server: rpc.Server;
  readonly #passphrase: string;
  readonly #signer: Keypair;
  readonly #lockbox: string;

  constructor(server: rpc.Server, passphrase: string, signer: Keypair, lockbox: string) {
    this.#server = server;
    this.#passphrase = passphrase;
    this.#signer = signer;
    this.#lockbox = lockbox;
  }

  /** What sweep() would pay right now (simulation only). */
  async wouldPay(): Promise<bigint> {
    return BigInt(await view<bigint>(this.#server, this.#passphrase, this.#lockbox, "sweep"));
  }

  /** Submits sweep() if it would pay anything; returns null otherwise. */
  async run(): Promise<SweepResult | null> {
    if ((await this.wouldPay()) <= 0n) return null;
    const sent = await invoke(this.#server, this.#passphrase, this.#signer, this.#lockbox, "sweep");
    return { hash: sent.hash, ledger: sent.ledger, paid: BigInt(sent.result as bigint) };
  }
}
