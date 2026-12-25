// Every lockbox the factory deploys, not only the one in LOCKBOX_ID (D-074).
//
// The primary lockbox (LOCKBOX_ID) keeps its own loop in main.ts, unchanged. The fleet follows the others: it reads
// the factory's `lockbox_deployed` events to learn of new lockboxes, and for each one keeps a history in its own
// SQLite file (indexer-<lockbox>.sqlite, the same layout as the primary's), runs the keeper's sweep and renews its
// storage. A lockbox the scan never saw (deployed before RPC's retention window) is added the first time someone
// asks the API for it, once the factory confirms it is one of its own.

import { resolve } from "node:path";
import { Keypair, nativeToScVal, rpc, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { ContractError, cursorLedger, errorText, fromStroops, invoke, view } from "@lockbox/core";
import { Store } from "./db.ts";
import { Ingestor, type PollResult } from "./ingest.ts";
import { ActivityGate, Keeper, rpcKeeperChain } from "./keeper.ts";
import { liveUntilFromRpc, runUpkeep } from "./upkeep.ts";

export const STATUS_NAMES = ["Open", "Financed", "Settled", "Released", "Cancelled"];

/**
 * Ids seen in payments or lockbox events with no invoice row: either created before the indexed history (load them
 * from the contract) or never issued (remember that, and look again only when something new mentions them). At most
 * 20 lookups per call, so dust payments to many made-up ids can't stall a loop (audit S3).
 */
export async function resolveMissingInvoices(
  server: rpc.Server, passphrase: string, lockbox: string, store: Store, log: (...a: unknown[]) => void,
): Promise<void> {
  for (const { id, mentions } of store.unresolvedIds(20)) {
    try {
      const inv = await view<Record<string, unknown>>(server, passphrase, lockbox, "get_invoice", [nativeToScVal(id, { type: "u64" })]);
      store.upsertInvoice({
        id, amount: BigInt(inv.amount as bigint), due: Number(inv.due), debtor: String(inv.debtor),
        acknowledged: Boolean(inv.acknowledged), status: STATUS_NAMES[Number(inv.status)] ?? String(inv.status),
      }, "rpc");
      log(`invoice ${id}: created before indexed history, loaded from the contract`);
    } catch (e) {
      if (e instanceof ContractError && e.code === 1) store.setMeta(`checked:${id}`, String(mentions));
      else log(`invoice ${id}: lookup failed, will retry: ${errorText(e).slice(0, 200)}`);
    }
  }
}

/** A factory `lockbox_deployed` event: topics [name, business], data {lockbox, max_advance_bps}. */
export function decodeDeployed(topics: xdr.ScVal[], value: xdr.ScVal): { business: string; lockbox: string; maxBps: number } | null {
  try {
    if (topics.length !== 2 || scValToNative(topics[0]!) !== "lockbox_deployed") return null;
    const business = String(scValToNative(topics[1]!));
    const data = scValToNative(value) as { lockbox?: unknown; max_advance_bps?: unknown };
    const lockbox = String(data.lockbox ?? "");
    if (!StrKey.isValidEd25519PublicKey(business) && !StrKey.isValidContract(business)) return null;
    if (!StrKey.isValidContract(lockbox)) return null;
    return { business, lockbox, maxBps: Number(data.max_advance_bps ?? 0) };
  } catch {
    return null;
  }
}

export interface FleetConfig {
  passphrase: string;
  usdcSac: string;
  factory: string;
  /** LOCKBOX_ID: followed by main.ts, never by the fleet. */
  primary: string;
  /** Where each lockbox's SQLite file goes. */
  dataDir: string;
  /** Where the factory scan starts (the primary's deploy ledger: the factory is older). */
  startLedger: number;
  /** The keeper's key, or null for no keeper. */
  keeperSecret: string | null;
  minSweep?: bigint;
  /** How many lockboxes to follow at most, so a flood of deploys can't exhaust the host. */
  max?: number;
}

export interface MemberInfo {
  lockbox: string;
  business: string;
  deployLedger: number;
}

const UPKEEP_EVERY_MS = 6 * 3600_000;
/** Lockboxes polled at once: a large fleet catches up in a fraction of the time, without flooding RPC. */
const POLL_CONCURRENCY = 4;
/** Lockboxes remembered while the fleet is full, to be followed once there is room (a restart with a higher max). */
const MAX_WAITING = 10_000;

/**
 * Decides which unknown lockbox ids the API may ask the factory about. Each id at most once per `perIdMs`, and at
 * most `perMinute` checks in all, so a stream of made-up ids, each new, costs a bounded number of RPC calls (audit,
 * Dec 25: every new id cost one). The memory of ids is bounded too: the oldest are forgotten first.
 */
export class RequestGate {
  readonly #seen = new Map<string, number>();
  readonly #perIdMs: number;
  readonly #perMinute: number;
  readonly #maxIds: number;
  #windowStart = 0;
  #count = 0;

  constructor(perIdMs = 600_000, perMinute = 30, maxIds = 10_000) {
    this.#perIdMs = perIdMs;
    this.#perMinute = perMinute;
    this.#maxIds = maxIds;
  }

  allow(id: string, now = Date.now()): boolean {
    const last = this.#seen.get(id);
    if (last !== undefined && now - last < this.#perIdMs) return false;
    if (now - this.#windowStart >= 60_000) {
      this.#windowStart = now;
      this.#count = 0;
    }
    if (this.#count >= this.#perMinute) return false;
    this.#count++;
    this.#seen.delete(id);
    this.#seen.set(id, now);
    while (this.#seen.size > this.#maxIds) this.#seen.delete(this.#seen.keys().next().value!);
    return true;
  }
}

/** One followed lockbox. */
export class Member {
  readonly info: MemberInfo;
  readonly store: Store;
  readonly #ingestor: Ingestor;
  readonly #keeper: Keeper | null;
  readonly #gate = new ActivityGate();
  ready = false;
  lastSuccessMs = 0;
  lastPoll = { at: "", latestLedger: 0 };
  lastError: string | null = null;
  keeperLastRunAt: string | null = null;
  keeperLastError: string | null = null;
  upkeepCheckedMs = 0;

  constructor(server: rpc.Server, cfg: FleetConfig, info: MemberInfo) {
    this.info = info;
    this.store = new Store(resolve(cfg.dataDir, `indexer-${info.lockbox}.sqlite`), info.lockbox);
    const other = this.store.getMeta("lockbox");
    if (other && other !== info.lockbox) throw new Error(`indexer-${info.lockbox}.sqlite indexes ${other}`);
    this.store.setMeta("lockbox", info.lockbox);
    this.store.setMeta("usdcSac", cfg.usdcSac);
    this.#ingestor = new Ingestor(server, this.store, { usdcSac: cfg.usdcSac, lockbox: info.lockbox, deployLedger: info.deployLedger });
    this.#keeper = cfg.keeperSecret
      ? new Keeper(rpcKeeperChain(server, cfg.passphrase, Keypair.fromSecret(cfg.keeperSecret), info.lockbox), { minSweep: cfg.minSweep })
      : null;
  }

  poll(): Promise<PollResult> {
    return this.#ingestor.poll();
  }

  /** One keeper pass, when the history changed or once a minute. Returns what it did, for the log. */
  async keep(): Promise<string | null> {
    if (!this.#keeper || !this.ready || !this.#gate.start(this.store.version)) return null;
    this.store.settleKeeperRuns();
    const out = await this.#keeper.run();
    let said: string | null = null;
    if (out.kind === "swept") {
      this.store.addKeeperRun(out.hash, out.ledger, out.paid, out.paid === 0n ? "noop" : undefined);
      said = `sweep() paid ${fromStroops(out.paid)} USDC, tx ${out.hash}`;
      await this.poll();
    } else if (out.kind === "pending") {
      this.store.addKeeperRun(out.hash, 0, out.paid, "pending");
      said = `sweep() sent, not confirmed yet, tx ${out.hash}`;
    }
    this.#gate.done(this.store.version);
    this.keeperLastRunAt = new Date().toISOString();
    this.keeperLastError = null;
    return said;
  }

  health(network: string, isReady: boolean, keeperXlm: string | null): Record<string, unknown> {
    const cursor = this.store.getMeta("cursor");
    const cursorAt = cursor ? cursorLedger(cursor) : 0;
    const rpcLatest = Number(this.store.getMeta("latest_ledger") ?? 0);
    return {
      network,
      lockbox: this.info.lockbox,
      business: this.info.business,
      usdcSac: this.store.getMeta("usdcSac"),
      ready: isReady,
      startLedger: Number(this.store.getMeta("start_ledger") ?? this.info.deployLedger),
      cursorLedger: cursorAt,
      rpcLatestLedger: rpcLatest,
      lagLedgers: rpcLatest && cursorAt ? Math.max(0, rpcLatest - cursorAt) : null,
      lastEventLedger: Number(this.store.getMeta("last_event_ledger") ?? 0),
      historyGap: this.store.getMeta("history_gap"),
      historyGapUntil: this.store.getMeta("history_gap_until") ? Number(this.store.getMeta("history_gap_until")) : null,
      keeper: this.#keeper ? "on" : "off",
      keeperLastRunAt: this.keeperLastRunAt,
      keeperLastError: this.keeperLastError,
      keeperXlm,
      lastPoll: this.lastPoll,
      lastError: this.lastError === null ? null : this.lastError.replace(/https?:\/\/\S+/g, "(url)").slice(0, 200),
    };
  }
}

/** The lockboxes beside the primary, with the factory scan that finds them. */
export class Fleet {
  readonly #server: rpc.Server;
  readonly #cfg: FleetConfig;
  readonly #registry: Store;
  readonly #log: (...a: unknown[]) => void;
  readonly members = new Map<string, Member>();
  /** Factory lockboxes seen while the fleet was full, oldest first. */
  #waiting: MemberInfo[] = [];
  readonly #gate = new RequestGate();

  constructor(server: rpc.Server, cfg: FleetConfig, log: (...a: unknown[]) => void) {
    this.#server = server;
    this.#cfg = cfg;
    this.#log = log;
    // A small file of its own: the factory cursor and the list of lockboxes followed.
    this.#registry = new Store(resolve(cfg.dataDir, `fleet-${cfg.factory}.sqlite`), cfg.factory);
    const saved = JSON.parse(this.#registry.getMeta("members") ?? "[]") as MemberInfo[];
    for (const m of saved) {
      if (m.lockbox === cfg.primary) continue;
      try {
        this.members.set(m.lockbox, new Member(server, cfg, m));
      } catch (e) {
        log(`fleet: can't open ${m.lockbox}: ${errorText(e)}`);
      }
    }
    this.#waiting = JSON.parse(this.#registry.getMeta("waiting") ?? "[]") as MemberInfo[];
    // A restart with a higher INDEXER_FLEET_MAX follows the ones that waited, in the order they came.
    if (this.#waiting.length && this.members.size < this.#max) {
      const take = this.#waiting.splice(0, this.#max - this.members.size);
      for (const m of take) this.#add(m);
      this.#save();
    }
  }

  get #max(): number {
    return this.#cfg.max ?? 500;
  }

  /** Lockboxes not followed because the fleet is full. */
  get waiting(): number {
    return this.#waiting.length;
  }

  /** Every followed lockbox beside the primary, with its history. */
  entries(): Array<MemberInfo & { store: Store }> {
    return [...this.members.values()].map((m) => ({ ...m.info, store: m.store }));
  }

  /** A summary for the primary's /health. */
  stats(isReady: (m: Member) => boolean): { followed: number; ready: number; failing: number; waiting: number; max: number } {
    const all = [...this.members.values()];
    return {
      followed: all.length,
      ready: all.filter(isReady).length,
      failing: all.filter((m) => m.lastError !== null).length,
      waiting: this.#waiting.length,
      max: this.#max,
    };
  }

  /** Every lockbox the API can answer for, the primary first. */
  list(primary: MemberInfo): MemberInfo[] {
    return [primary, ...[...this.members.values()].map((m) => m.info)];
  }

  #save(): void {
    this.#registry.setMeta("members", JSON.stringify([...this.members.values()].map((m) => m.info)));
    this.#registry.setMeta("waiting", JSON.stringify(this.#waiting));
  }

  #add(info: MemberInfo): void {
    if (info.lockbox === this.#cfg.primary || this.members.has(info.lockbox)) return;
    if (this.members.size >= this.#max) {
      // Remembered, not dropped: shown as `waiting` on /health, and followed after a restart with a higher limit.
      if (!this.#waiting.some((w) => w.lockbox === info.lockbox) && this.#waiting.length < MAX_WAITING) {
        this.#waiting.push(info);
        this.#save();
        this.#log(`fleet: full (${this.#max} lockboxes), ${info.lockbox} waits; raise INDEXER_FLEET_MAX to follow it`);
      }
      return;
    }
    this.members.set(info.lockbox, new Member(this.#server, this.#cfg, info));
    this.#save();
    this.#log(`fleet: following ${info.lockbox} (business ${info.business}) from ledger ${info.deployLedger}`);
  }

  /** Reads the factory's deploy events since the last scan. Returns how many lockboxes were added. */
  async discover(): Promise<number> {
    const before = this.members.size;
    const filters: rpc.Api.EventFilter[] = [{
      type: "contract", contractIds: [this.#cfg.factory],
      topics: [[xdr.ScVal.scvSymbol("lockbox_deployed").toXDR("base64"), "*"]],
    }];
    for (let pages = 0; pages < 50; pages++) {
      const cursor = this.#registry.getMeta("factory_cursor");
      let res: rpc.Api.GetEventsResponse;
      if (cursor) {
        try {
          res = await this.#server.getEvents({ filters, cursor, limit: 100 });
        } catch (e) {
          const { oldestLedger } = await this.#server.getHealth();
          if (cursorLedger(cursor) >= oldestLedger) throw e;
          res = await this.#server.getEvents({ filters, startLedger: oldestLedger, limit: 100 });
        }
      } else {
        const { oldestLedger } = await this.#server.getHealth();
        res = await this.#server.getEvents({ filters, startLedger: Math.max(this.#cfg.startLedger, oldestLedger), limit: 100 });
      }
      for (const ev of res.events) {
        if (ev.contractId?.contractId() !== this.#cfg.factory) continue;
        const d = decodeDeployed(ev.topic, ev.value);
        if (d) this.#add({ lockbox: d.lockbox, business: d.business, deployLedger: ev.ledger });
      }
      this.#registry.setMeta("factory_cursor", res.cursor);
      if (res.events.length < 100 && cursorLedger(res.cursor) >= res.latestLedger) break;
    }
    return this.members.size - before;
  }

  /**
   * Someone asked the API for a lockbox the fleet doesn't follow. If the factory says it deployed it, follow it
   * from the primary's deploy ledger, the earliest any factory lockbox can start. Its real deploy ledger isn't known
   * here, so when that start is older than RPC's window the ingestor records a history gap, and the pre-advance
   * checklist refuses its invoices as it does any gap (audit, Dec 25: starting at the window's edge recorded none, so
   * payments from before it went unseen). The gate bounds the RPC calls this costs: each id at most once every 10
   * minutes, and at most 30 checks a minute in all.
   */
  request(id: string): void {
    if (!StrKey.isValidContract(id) || id === this.#cfg.primary || this.members.has(id)) return;
    if (!this.#gate.allow(id)) return;
    void (async () => {
      try {
        const mine = await view<boolean>(this.#server, this.#cfg.passphrase, this.#cfg.factory, "is_lockbox", [nativeToScVal(id, { type: "address" })]);
        if (!mine) return;
        const business = String(await view<string>(this.#server, this.#cfg.passphrase, id, "business"));
        this.#add({ lockbox: id, business, deployLedger: this.#cfg.startLedger });
      } catch (e) {
        this.#log(`fleet: check of ${id} failed: ${errorText(e).slice(0, 200)}`);
      }
    })();
  }

  /** One poll of every member, a few at a time; a member that fails doesn't stop the others. */
  async poll(isReadyWindowMs: number): Promise<void> {
    const list = [...this.members.values()];
    let next = 0;
    const worker = async () => {
      while (next < list.length) await this.#pollOne(list[next++]!, isReadyWindowMs);
    };
    await Promise.all(Array.from({ length: Math.min(POLL_CONCURRENCY, list.length) }, worker));
  }

  async #pollOne(m: Member, isReadyWindowMs: number): Promise<void> {
    try {
      const r = await m.poll();
      m.lastPoll = { at: new Date().toISOString(), latestLedger: r.latestLedger };
      m.ready = true;
      m.lastSuccessMs = Date.now();
      m.lastError = null;
      if (r.inflows || r.outflows || r.events) {
        this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: ledger ${r.latestLedger}: +${r.inflows} in, +${r.outflows} out, +${r.events} events`);
      }
      await resolveMissingInvoices(this.#server, this.#cfg.passphrase, m.info.lockbox, m.store, this.#log);
    } catch (e) {
      m.lastError = errorText(e);
      if (Date.now() - m.lastSuccessMs > isReadyWindowMs) m.ready = false;
      this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: poll failed: ${m.lastError.slice(0, 200)}`);
    }
  }

  /** One keeper pass over every member. */
  async keep(): Promise<void> {
    for (const m of this.members.values()) {
      try {
        const said = await m.keep();
        if (said) this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: keeper ${said}`);
      } catch (e) {
        m.keeperLastError = errorText(e).slice(0, 200);
        this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: keeper failed: ${m.keeperLastError}`);
      }
    }
  }

  /** Renews each member's storage before it is archived, every 6 hours (the primary's upkeep, per lockbox). */
  async upkeep(): Promise<void> {
    if (!this.#cfg.keeperSecret) return;
    const signer = Keypair.fromSecret(this.#cfg.keeperSecret);
    const s = this.#server, p = this.#cfg.passphrase, f = this.#cfg.factory;
    for (const m of this.members.values()) {
      if (Date.now() - m.upkeepCheckedMs < UPKEEP_EVERY_MS) continue;
      m.upkeepCheckedMs = Date.now();
      try {
        const ids = { lockbox: m.info.lockbox, factory: f, business: m.info.business };
        const r = await runUpkeep({
          latestLedger: async () => (await s.getLatestLedger()).sequence,
          liveUntil: (t) => liveUntilFromRpc(s, t, ids),
          extendInvoice: async (id) => (await invoke(s, p, signer, m.info.lockbox, "extend", [nativeToScVal(id, { type: "u64" })])).hash,
          extendFactory: async () => (await invoke(s, p, signer, f, "extend", [nativeToScVal(m.info.business, { type: "address" })])).hash,
        }, { lockbox: m.info.lockbox, invoiceIds: m.store.invoices().map((i) => i.id), factory: true });
        for (const x of r.extended) this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: upkeep extended ${x.what}, tx ${x.tx}`);
      } catch (e) {
        m.upkeepCheckedMs = Date.now() - UPKEEP_EVERY_MS + 3600_000;
        this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: upkeep failed, retrying in an hour: ${errorText(e).slice(0, 200)}`);
      }
    }
  }

  close(): void {
    for (const m of this.members.values()) m.store.close();
    this.#registry.close();
  }
}
