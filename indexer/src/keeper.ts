// The keeper: calls the lockbox's permissionless sweep() when it would pay.
//
// It never picks a recipient or an amount; sweep() reads both from contract
// state. It simulates first and only submits when the payout is worth a
// transaction (D-035):
//   - at least `minSweep`, unless the payout settles the financing, so a
//     stream of dust payments can't drain the keeper's XLM on fees;
//   - at most one submission per `minIntervalMs`.
// A sweep that was sent but not confirmed in time is reported as pending,
// so the caller can record it; the indexed `swept` event settles it later.
// Its key holds XLM only, for fees: never USDC.

import { Keypair, rpc } from "@stellar/stellar-sdk";
import { invoke, TxPendingError, view } from "@lockbox/core";

export type KeeperOutcome =
  | { kind: "swept"; hash: string; ledger: number; paid: bigint }
  | { kind: "pending"; hash: string; paid: bigint }
  | { kind: "skipped"; reason: string; wouldPay: bigint };

/** The chain calls the keeper makes, separated so tests can fake them. */
export interface KeeperChain {
  /** What sweep() would pay now (simulation). */
  wouldPay(): Promise<bigint>;
  owed(): Promise<bigint>;
  sweep(): Promise<{ hash: string; ledger: number; paid: bigint }>;
  /** The keeper account's XLM balance in stroops. */
  xlmBalance(): Promise<bigint>;
}

export interface KeeperOptions {
  /** Smallest payout worth a transaction, in USDC stroops (default 0.1 USDC). */
  minSweep?: bigint;
  /** Minimum time between submissions (default 30 s). */
  minIntervalMs?: number;
  now?: () => number;
}

export function rpcKeeperChain(server: rpc.Server, passphrase: string, signer: Keypair, lockbox: string): KeeperChain {
  return {
    wouldPay: async () => BigInt(await view<bigint>(server, passphrase, lockbox, "sweep")),
    owed: async () => BigInt(await view<bigint>(server, passphrase, lockbox, "owed")),
    sweep: async () => {
      const sent = await invoke(server, passphrase, signer, lockbox, "sweep");
      return { hash: sent.hash, ledger: sent.ledger, paid: BigInt(sent.result as bigint) };
    },
    xlmBalance: async () => BigInt((await server.getAccountEntry(signer.publicKey())).balance.toString()),
  };
}

export class Keeper {
  readonly #chain: KeeperChain;
  readonly #minSweep: bigint;
  readonly #minInterval: number;
  readonly #now: () => number;
  #lastSent = -Infinity;

  constructor(chain: KeeperChain, opts: KeeperOptions = {}) {
    this.#chain = chain;
    this.#minSweep = opts.minSweep ?? 1_000_000n;
    this.#minInterval = opts.minIntervalMs ?? 30_000;
    this.#now = opts.now ?? Date.now;
  }

  async run(): Promise<KeeperOutcome> {
    const wouldPay = await this.#chain.wouldPay();
    if (wouldPay <= 0n) return { kind: "skipped", reason: "nothing to sweep", wouldPay };
    if (this.#now() - this.#lastSent < this.#minInterval) return { kind: "skipped", reason: "rate limited", wouldPay };
    if (wouldPay < this.#minSweep && wouldPay < (await this.#chain.owed())) {
      return { kind: "skipped", reason: "below the minimum sweep and doesn't settle", wouldPay };
    }
    this.#lastSent = this.#now();
    try {
      const s = await this.#chain.sweep();
      return { kind: "swept", ...s };
    } catch (e) {
      if (e instanceof TxPendingError) return { kind: "pending", hash: e.hash, paid: wouldPay };
      throw e;
    }
  }

  xlmBalance(): Promise<bigint> {
    return this.#chain.xlmBalance();
  }
}

/**
 * Decides whether a keeper pass is worth running: only when the indexed history changed, or `backstopMs` passed.
 * A pass that fails is never remembered as done, so the next pass runs again instead of being skipped as "nothing
 * changed" and reported healthy (audit B1).
 */
export class ActivityGate {
  #done = -1;
  #checkedAt = -Infinity;
  readonly #backstopMs: number;
  constructor(backstopMs = 60_000) { this.#backstopMs = backstopMs; }
  /** True if a pass should run now for history version `activity`; marks the pass as started. */
  start(activity: number, now = Date.now()): boolean {
    if (activity === this.#done && now - this.#checkedAt < this.#backstopMs) return false;
    this.#done = -1;
    this.#checkedAt = now;
    return true;
  }
  /** The pass finished; `activity` is the history version it saw (after its own writes). */
  done(activity: number): void { this.#done = activity; }
}
