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
//
// Every fee it pays counts against a budget (SpendBudget): a cap per
// transaction, per day in all and per day per lockbox. Past a daily cap it
// stops sending until the next UTC day and says so on /health (audit, Dec 25:
// anyone can deploy lockboxes and give the keeper work).

import { Keypair, rpc, scValToNative } from "@stellar/stellar-sdk";
import { fromStroops, invoke, TxFailedError, TxPendingError, view } from "@lockbox/core";
import type { Store } from "./db.ts";

export type KeeperOutcome =
  | { kind: "swept"; hash: string; ledger: number; paid: bigint; fee?: bigint }
  | { kind: "pending"; hash: string; paid: bigint }
  | { kind: "skipped"; reason: string; wouldPay: bigint };

/** The chain calls the keeper makes, separated so tests can fake them. */
export interface KeeperChain {
  /** What sweep() would pay now (simulation). */
  wouldPay(): Promise<bigint>;
  owed(): Promise<bigint>;
  sweep(): Promise<{ hash: string; ledger: number; paid: bigint; fee?: bigint }>;
  /** The keeper account's XLM balance in stroops. */
  xlmBalance(): Promise<bigint>;
  /** What it can spend: the balance less the reserves the network locks (base, subentries) and selling liabilities. */
  xlmSpendable?(): Promise<bigint>;
}

export interface KeeperOptions {
  /** Smallest payout worth a transaction, in USDC stroops (default 0.1 USDC). */
  minSweep?: bigint;
  /** The fee budget this keeper's lockbox draws on, and that lockbox's id. */
  budget?: SpendBudget;
  lockbox?: string;
  /** Minimum time between submissions (default 30 s). */
  minIntervalMs?: number;
  now?: () => number;
}

/** The network's base reserve, in stroops (0.5 XLM since protocol 10). */
export const BASE_RESERVE = 5_000_000n;

/**
 * XLM an account can actually spend: its balance less (2 + subentries + sponsoring - sponsored) base reserves and its
 * selling liabilities. The total balance overstates it: 1 XLM at least is locked (audit, Dec 25).
 */
export function spendableXlm(entry: unknown): bigint {
  // SDK 17 exposes XDR fields as properties; older layers as methods. Read either.
  const get = (o: unknown, k: string): unknown => {
    const v = (o as Record<string, unknown> | null | undefined)?.[k];
    return typeof v === "function" ? (v as () => unknown).call(o) : v;
  };
  const big = (v: unknown) => (v === undefined || v === null ? 0n : BigInt(String(v)));
  const balance = big(get(entry, "balance"));
  let entries = 2n + big(get(entry, "numSubEntries"));
  let selling = 0n;
  const ext = get(entry, "ext");
  const v1 = get(ext, "v1") ?? get(ext, "value");
  if (v1 && typeof v1 === "object") {
    selling = big(get(get(v1, "liabilities"), "selling"));
    const ext2 = get(v1, "ext");
    const v2 = get(ext2, "v2") ?? get(ext2, "value");
    if (v2 && typeof v2 === "object") entries += big(get(v2, "numSponsoring")) - big(get(v2, "numSponsored"));
  }
  const free = balance - entries * BASE_RESERVE - selling;
  return free > 0n ? free : 0n;
}

export function rpcKeeperChain(
  server: rpc.Server, passphrase: string, signer: Keypair, lockbox: string, opts: { maxFee?: bigint } = {},
): KeeperChain {
  return {
    wouldPay: async () => BigInt(await view<bigint>(server, passphrase, lockbox, "sweep")),
    owed: async () => BigInt(await view<bigint>(server, passphrase, lockbox, "owed")),
    sweep: async () => {
      const sent = await invoke(server, passphrase, signer, lockbox, "sweep", [], [], { maxFee: opts.maxFee });
      return { hash: sent.hash, ledger: sent.ledger, paid: BigInt(sent.result as bigint), fee: sent.fee };
    },
    xlmBalance: async () => BigInt((await server.getAccountEntry(signer.publicKey())).balance.toString()),
    xlmSpendable: async () => spendableXlm(await server.getAccountEntry(signer.publicKey())),
  };
}

export class Keeper {
  readonly #chain: KeeperChain;
  readonly #minSweep: bigint;
  readonly #minInterval: number;
  readonly #now: () => number;
  readonly #budget: SpendBudget | null;
  readonly #lockbox: string;
  #lastSent = -Infinity;

  constructor(chain: KeeperChain, opts: KeeperOptions = {}) {
    this.#chain = chain;
    this.#minSweep = opts.minSweep ?? 1_000_000n;
    this.#minInterval = opts.minIntervalMs ?? 30_000;
    this.#now = opts.now ?? Date.now;
    this.#budget = opts.budget ?? null;
    this.#lockbox = opts.lockbox ?? "";
  }

  async run(): Promise<KeeperOutcome> {
    const wouldPay = await this.#chain.wouldPay();
    if (wouldPay <= 0n) return { kind: "skipped", reason: "nothing to sweep", wouldPay };
    if (this.#now() - this.#lastSent < this.#minInterval) return { kind: "skipped", reason: "rate limited", wouldPay };
    if (wouldPay < this.#minSweep && wouldPay < (await this.#chain.owed())) {
      return { kind: "skipped", reason: "below the minimum sweep and doesn't settle", wouldPay };
    }
    const refused = this.#budget?.refuses(this.#lockbox);
    if (refused) return { kind: "skipped", reason: refused, wouldPay };
    this.#lastSent = this.#now();
    try {
      const s = await this.#chain.sweep();
      this.#budget?.record(this.#lockbox, s.fee);
      return { kind: "swept", ...s };
    } catch (e) {
      if (e instanceof TxPendingError) {
        // The fee is unknown until it lands: count the most it can be.
        this.#budget?.record(this.#lockbox, undefined);
        return { kind: "pending", hash: e.hash, paid: wouldPay };
      }
      // A transaction that failed on-chain still paid its fee (review, Dec 25): count it at the cap.
      if (e instanceof TxFailedError) this.#budget?.record(this.#lockbox, undefined);
      throw e;
    }
  }

  xlmBalance(): Promise<bigint> {
    return this.#chain.xlmBalance();
  }

  /** Spendable XLM (balance less locked reserves); the total balance when the chain can't say. */
  xlmSpendable(): Promise<bigint> {
    return this.#chain.xlmSpendable ? this.#chain.xlmSpendable() : this.#chain.xlmBalance();
  }
}

// ------------------------------------------------------------ the fee budget

export interface BudgetLimits {
  /** Most fee one transaction may carry, in stroops: checked before signing (invoke's maxFee). */
  maxTxFee: bigint;
  /** Most the keeper spends on fees per UTC day, in all. */
  daily: bigint;
  /** Most it spends per UTC day on one lockbox's sweeps. */
  perLockboxDaily: bigint;
  /**
   * Most fee one storage renewal (`extend`) may carry. Renewals pay rent, which can cost far more than a sweep, and
   * one that is never sent lets an entry be archived; they count against the daily total, not a lockbox's sweep cap.
   */
  maxRenewFee: bigint;
}

/**
 * Defaults: 0.1 XLM a sweep, 5 XLM a day, 0.5 XLM a day per lockbox's sweeps, 1 XLM a renewal. A sweep costs about
 * 0.001 XLM on mainnet (D-057); no renewal has run on mainnet yet (D-079).
 */
export const DEFAULT_BUDGET: BudgetLimits = { maxTxFee: 1_000_000n, daily: 50_000_000n, perLockboxDaily: 5_000_000n, maxRenewFee: 10_000_000n };

const utcDay = (ms: number) => new Date(ms).toISOString().slice(0, 10);

/** The key a renewal's spend is kept under: it counts toward the day's total, never toward a lockbox's sweep cap. */
const renewKey = (lockbox: string) => `renew:${lockbox}`;

/**
 * The keeper's fee budget, shared by the primary lockbox and the fleet (one key pays for all). Spend is kept in the
 * primary's database, so a restart doesn't reset the day's count. A fee that isn't known (a transaction still
 * pending, or one that failed on-chain, which pays its fee too) is counted at that kind's per-transaction cap.
 */
export class SpendBudget {
  readonly limits: BudgetLimits;
  readonly #store: Pick<Store, "addSpend" | "spendOn" | "pruneSpend">;
  readonly #now: () => number;
  readonly #log: (...a: unknown[]) => void;
  #day = "";
  #total = 0n;
  readonly #by = new Map<string, bigint>();
  readonly #warned = new Set<string>();

  constructor(store: Pick<Store, "addSpend" | "spendOn" | "pruneSpend">, limits: BudgetLimits = DEFAULT_BUDGET, now = Date.now, log: (...a: unknown[]) => void = () => {}) {
    this.#store = store;
    this.limits = limits;
    this.#now = now;
    this.#log = log;
  }

  #roll(): void {
    const day = utcDay(this.#now());
    if (day === this.#day) return;
    this.#day = day;
    this.#by.clear();
    this.#warned.clear();
    this.#total = 0n;
    for (const r of this.#store.spendOn(day)) {
      this.#by.set(r.lockbox, r.stroops);
      this.#total += r.stroops;
    }
    this.#store.pruneSpend(utcDay(this.#now() - 7 * 86_400_000));
  }

  /** Why a transaction for `lockbox` may not be sent now, or null if it may. A renewal is held to the daily total only. */
  refuses(lockbox: string, kind: "sweep" | "renew" = "sweep"): string | null {
    this.#roll();
    const cap = kind === "renew" ? this.limits.maxRenewFee : this.limits.maxTxFee;
    let why: string | null = null;
    if (this.#total + cap > this.limits.daily) why = `the keeper's daily fee budget (${fromStroops(this.limits.daily)} XLM) is spent`;
    else if (kind === "sweep" && (this.#by.get(lockbox) ?? 0n) + cap > this.limits.perLockboxDaily) {
      why = `this lockbox's daily fee budget (${fromStroops(this.limits.perLockboxDaily)} XLM) is spent`;
    }
    if (why && !this.#warned.has(lockbox || "*")) {
      this.#warned.add(lockbox || "*");
      this.#log(`keeper: not sending for ${lockbox || "the keeper"} until tomorrow (UTC): ${why}`);
    }
    return why;
  }

  /**
   * Counts a fee paid for `lockbox` (undefined: unknown, counted at that kind's per-transaction cap). A renewal's fee
   * is kept apart from the lockbox's sweeps, so renewing many entries never stops its sweeps (review, Dec 25).
   */
  record(lockbox: string, fee: bigint | undefined, kind: "sweep" | "renew" = "sweep"): void {
    this.#roll();
    const f = fee ?? (kind === "renew" ? this.limits.maxRenewFee : this.limits.maxTxFee);
    const key = kind === "renew" ? renewKey(lockbox) : lockbox;
    this.#total += f;
    this.#by.set(key, (this.#by.get(key) ?? 0n) + f);
    this.#store.addSpend(this.#day, key, f);
  }

  /**
   * Sends a renewal within the budget: refuses past the day's total, and counts its fee whether it lands, fails
   * on-chain (it still paid) or is left pending (counted at the renewal cap).
   */
  async renew<T extends { fee?: bigint }>(lockbox: string, send: () => Promise<T>): Promise<T> {
    const refused = this.refuses(lockbox, "renew");
    if (refused) throw new Error(refused);
    try {
      const sent = await send();
      this.record(lockbox, sent.fee, "renew");
      return sent;
    } catch (e) {
      if (e instanceof TxFailedError || e instanceof TxPendingError) this.record(lockbox, undefined, "renew");
      throw e;
    }
  }

  /** For /health. */
  status(): { day: string; spentXlm: string; dailyXlm: string; perLockboxDailyXlm: string; maxTxFeeXlm: string; maxRenewFeeXlm: string; exhausted: boolean; lockboxesAtCap: number } {
    this.#roll();
    const cap = this.limits.maxTxFee;
    return {
      day: this.#day,
      spentXlm: fromStroops(this.#total),
      dailyXlm: fromStroops(this.limits.daily),
      perLockboxDailyXlm: fromStroops(this.limits.perLockboxDaily),
      maxTxFeeXlm: fromStroops(cap),
      maxRenewFeeXlm: fromStroops(this.limits.maxRenewFee),
      exhausted: this.#total + cap > this.limits.daily,
      lockboxesAtCap: [...this.#by].filter(([k, v]) => !k.startsWith("renew:") && v + cap > this.limits.perLockboxDaily).length,
    };
  }
}

/** settlePending's lookup through RPC getTransaction (within RPC's retention, which a pending sweep always is). */
export function rpcTxLookup(server: rpc.Server): (hash: string) => Promise<{ status: string; ledger?: number; paid?: bigint }> {
  return async (hash) => {
    const r = await server.getTransaction(hash);
    if (r.status !== rpc.Api.GetTransactionStatus.SUCCESS) return { status: r.status, ledger: "ledger" in r ? r.ledger : undefined };
    let paid: bigint | undefined;
    try { paid = r.returnValue ? BigInt(scValToNative(r.returnValue) as bigint) : undefined; } catch { paid = undefined; }
    return { status: r.status, ledger: r.ledger, paid };
  };
}

/**
 * Pending sweeps that never produced a `swept` event: one that landed but paid nothing emits none, and used to be
 * marked "expired" (audit, Dec 25). Each pending run older than `afterMs` is looked up: landed is "noop", failed is
 * "failed"; one the network doesn't know is left for settleKeeperRuns to expire.
 */
export async function settlePending(
  store: Store,
  getTx: (hash: string) => Promise<{ status: string; ledger?: number; paid?: bigint }>,
  now = Date.now(),
  afterMs = 90_000,
): Promise<void> {
  for (const hash of store.pendingKeeperRuns(now - afterMs)) {
    try {
      const r = await getTx(hash);
      // sweep() returns what it paid: a landed sweep that paid something is confirmed even before its event is indexed.
      if (r.status === "SUCCESS") store.markKeeperRun(hash, r.paid && r.paid > 0n ? "confirmed" : "noop", r.ledger ?? 0, r.paid ?? 0n);
      else if (r.status === "FAILED") store.markKeeperRun(hash, "failed", r.ledger ?? 0);
    } catch {
      // Unknown for now; asked again next pass.
    }
  }
  store.settleKeeperRuns(now);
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
