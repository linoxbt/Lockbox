// Every lockbox the factory deploys, not only the one in LOCKBOX_ID (D-074).
//
// The primary lockbox (LOCKBOX_ID) keeps its own loop in main.ts, unchanged. The fleet follows the others: it reads
// the factory's `lockbox_deployed` events to learn of new lockboxes, and for each one keeps a history in its own
// SQLite file (indexer-<lockbox>.sqlite, the same layout as the primary's), runs the keeper's sweep and renews its
// storage. A lockbox the scan never saw (deployed before RPC's retention window, or while the factory scan's cursor had
// expired) is added the first time someone asks the API for it, once the factory confirms it is one of its own; it
// then starts from the primary's deploy ledger, so its own history records a gap (fail-closed) if that is gone.
//
// Cost per pass: lockboxes that are caught up are read together, five to a getEvents call (each needs one contract
// id and three USDC topic patterns; RPC takes five filters of five each), and each one's share of a page is committed
// with its own cursor. A lockbox that is behind (new, or after an error) is read on its own until it catches up.
// Readiness is by ledger lag, not by the clock.

import { existsSync, renameSync } from "node:fs";
import { resolve } from "node:path";
import { Address, Keypair, nativeToScVal, rpc, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import { cursorLedger, errorText, fromStroops, invoke, view } from "@lockbox/core";
import { Store } from "./db.ts";
import { Ingestor, isProcessingLimit, shrink, usdcTopics, type PollResult } from "./ingest.ts";
import { ActivityGate, Keeper, rpcKeeperChain, settlePending, type SpendBudget } from "./keeper.ts";
import { liveUntilFromRpc, retiredInvoices, runUpkeep } from "./upkeep.ts";
import { resolveMissingInvoices, STATUS_NAMES } from "./invoices.ts";

export { resolveMissingInvoices, STATUS_NAMES };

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
  /** The keeper's fee budget, shared with the primary. */
  budget?: SpendBudget;
  /** An RPC that keeps older ledgers (INDEXER_ARCHIVE_RPC_URL): repairs factory-scan gaps. */
  archive?: rpc.Server | null;
  /** On a standby (D-080): "standby" while its keeper is idle, for /health. Absent on a primary. */
  keeperState?: () => "on" | "standby";
  /** Ledgers without any event (and no open request or financing) before a member counts as idle (default 30 days). */
  idleLedgers?: number;
  /** A member followed for less than this is never displaced (default 1 hour), so two can't evict each other in turn. */
  minFollowMs?: number;
  /** A member more ledgers behind the network than this is not ready (default 24, the checklist's own limit). */
  readyLag?: number;
  now?: () => number;
}

export interface MemberInfo {
  lockbox: string;
  business: string;
  deployLedger: number;
}

export interface DiscoveryGap {
  from: number;
  to: number;
  why: string;
  at: string;
}

const UPKEEP_EVERY_MS = 6 * 3600_000;
/** Lockboxes (or batches) polled at once: a large fleet catches up quickly without flooding RPC. */
const POLL_CONCURRENCY = 4;
/** Lockboxes remembered while the fleet is full, to be followed once there is room. */
const MAX_WAITING = 10_000;
/** RPC getEvents limits: filters per request, contract ids per filter, topic patterns per filter. */
export const RPC_MAX_FILTERS = 5;
export const RPC_MAX_IDS = 5;
export const RPC_MAX_TOPICS = 5;
/** Lockboxes per batched read: one contract-id slot and three USDC topic patterns each (see batchFilters). */
export const BATCH_SIZE = 5;
/** A member within this many ledgers of the network is read in a batch; further behind, on its own. */
const BATCH_LAG = 120;
/** Ledgers per second on Stellar, for estimating the network's ledger between reads. */
const LEDGER_MS = 5_000;

/** The filters that read `lockboxes` together; throws if they don't fit RPC's limits. */
export function batchFilters(usdcSac: string, lockboxes: string[]): rpc.Api.EventFilter[] {
  const filters: rpc.Api.EventFilter[] = [];
  for (let i = 0; i < lockboxes.length; i += RPC_MAX_IDS) filters.push({ type: "contract", contractIds: lockboxes.slice(i, i + RPC_MAX_IDS) });
  const topics = lockboxes.flatMap((l) => usdcTopics(l));
  for (let i = 0; i < topics.length; i += RPC_MAX_TOPICS) filters.push({ type: "contract", contractIds: [usdcSac], topics: topics.slice(i, i + RPC_MAX_TOPICS) });
  if (filters.length > RPC_MAX_FILTERS) throw new Error(`${lockboxes.length} lockboxes need ${filters.length} filters, more than RPC's ${RPC_MAX_FILTERS}`);
  return filters;
}

/** The lockboxes a USDC event names in its 2nd and 3rd topics (from/to, or the account of a mint/clawback/burn). */
function namedAddresses(ev: rpc.Api.EventResponse): string[] {
  const out: string[] = [];
  for (const t of ev.topic.slice(1, 3)) {
    try {
      if (t.type === "scvAddress") out.push(Address.fromScVal(t).toString());
    } catch {
      // not an address
    }
  }
  return out;
}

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

type TxLookup = (hash: string) => Promise<{ status: string; ledger?: number; paid?: bigint }>;

/** One followed lockbox. */
export class Member {
  readonly info: MemberInfo;
  readonly store: Store;
  readonly ingestor: Ingestor;
  readonly #keeper: Keeper | null;
  readonly #keeperState: (() => "on" | "standby") | undefined;
  readonly #gate = new ActivityGate();
  ready = false;
  lastSuccessMs = 0;
  lastPoll = { at: "", latestLedger: 0 };
  lastError: string | null = null;
  keeperLastRunAt: string | null = null;
  keeperLastError: string | null = null;
  upkeepCheckedMs = 0;
  /** When the fleet started following it (this process). */
  readonly addedAtMs: number;
  /** Read on its own next pass: a batched read failed, and only its own ingestor records gaps. */
  solo = false;
  #polling: Promise<PollResult> | null = null;
  #batch: Promise<unknown> | null = null;

  constructor(server: rpc.Server, cfg: FleetConfig, info: MemberInfo, now = Date.now()) {
    this.info = info;
    this.addedAtMs = now;
    this.#keeperState = cfg.keeperState;
    this.store = new Store(resolve(cfg.dataDir, `indexer-${info.lockbox}.sqlite`), info.lockbox);
    const other = this.store.getMeta("lockbox");
    if (other && other !== info.lockbox) {
      this.store.close();
      throw new Error(`indexer-${info.lockbox}.sqlite indexes ${other}`);
    }
    this.store.setMeta("lockbox", info.lockbox);
    this.store.setMeta("usdcSac", cfg.usdcSac);
    this.ingestor = new Ingestor(server, this.store, { usdcSac: cfg.usdcSac, lockbox: info.lockbox, deployLedger: info.deployLedger });
    this.#keeper = cfg.keeperSecret
      ? new Keeper(rpcKeeperChain(server, cfg.passphrase, Keypair.fromSecret(cfg.keeperSecret), info.lockbox, { maxFee: cfg.budget?.limits.maxTxFee }), {
        minSweep: cfg.minSweep, budget: cfg.budget, lockbox: info.lockbox,
      })
      : null;
  }

  /** A read of its own: one at a time (a second caller joins the running one), and never during a batched read. */
  poll(): Promise<PollResult> {
    this.#polling ??= (async () => {
      while (this.#batch) await this.#batch.catch(() => {});
      return this.ingestor.poll();
    })().finally(() => { this.#polling = null; });
    return this.#polling;
  }

  /** True while a read of this lockbox is running. */
  get busy(): boolean {
    return this.#polling !== null || this.#batch !== null;
  }

  /** Marks the member as read by a batch until `p` settles (fleet.ts only). */
  claim(p: Promise<unknown>): void {
    this.#batch = p;
    void p.catch(() => {}).finally(() => { if (this.#batch === p) this.#batch = null; });
  }

  /** The ledger of its newest indexed event, or its deploy ledger: how recently anything happened. */
  lastActivityLedger(): number {
    return Number(this.store.getMeta("last_event_ledger") ?? 0) || this.info.deployLedger;
  }

  /** Nothing pending (no open request or financing) and no event for `idleLedgers` ledgers. */
  idle(latestLedger: number, idleLedgers: number): boolean {
    return !this.store.hasOpenRequest() && !this.store.hasOpenFinancing() && latestLedger - this.lastActivityLedger() > idleLedgers;
  }

  /** One keeper pass, when the history changed or once a minute. Returns what it did, for the log. */
  async keep(getTx: TxLookup): Promise<string | null> {
    if (!this.#keeper || !this.ready) return null;
    await settlePending(this.store, getTx);
    // sweep() pays nothing without an open financing; a history without gaps says so without a simulation, which
    // keeps a large fleet's keeper pass cheap.
    if (!this.store.getMeta("history_gap") && !this.store.hasOpenFinancing()) return null;
    if (!this.#gate.start(this.store.version)) return null;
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
      historyGaps: this.store.gaps({ open: true }).map((g) => ({ from: g.from, to: g.to, why: g.why })),
      keeper: this.#keeper ? (this.#keeperState?.() ?? "on") : "off",
      keeperLastRunAt: this.keeperLastRunAt,
      keeperLastError: this.keeperLastError,
      keeperXlm,
      lastPoll: this.lastPoll,
      lastError: this.lastError === null ? null : this.lastError.replace(/https?:\/\/\S+/g, "(url)").slice(0, 200),
    };
  }
}

/** Parses a saved list of members, keeping only well-formed entries; null if the JSON itself is unreadable. */
function parseInfos(raw: string | null): MemberInfo[] | null {
  if (raw === null) return [];
  try {
    const v = JSON.parse(raw) as unknown;
    if (!Array.isArray(v)) return null;
    return v.filter((m): m is MemberInfo => !!m && typeof m === "object" && StrKey.isValidContract(String((m as MemberInfo).lockbox))
      && typeof (m as MemberInfo).business === "string" && Number.isSafeInteger((m as MemberInfo).deployLedger));
  } catch {
    return null;
  }
}

/** The lockboxes beside the primary, with the factory scan that finds them. */
export class Fleet {
  readonly #server: rpc.Server;
  readonly #cfg: FleetConfig;
  readonly #registry: Store;
  readonly #log: (...a: unknown[]) => void;
  readonly #now: () => number;
  readonly members = new Map<string, Member>();
  /** Factory lockboxes seen while the fleet was full (or displaced), oldest first. */
  #waiting: MemberInfo[] = [];
  /** Lockboxes whose history file couldn't be opened; retried at the next start, shown on /health. */
  readonly #broken = new Map<string, MemberInfo & { error: string }>();
  readonly #gate = new RequestGate();
  #latest = { ledger: 0, atMs: 0 };
  #evicted = 0;
  #lastPass = { at: "", ms: 0, calls: 0, batched: 0, solo: 0 };

  constructor(server: rpc.Server, cfg: FleetConfig, log: (...a: unknown[]) => void) {
    this.#server = server;
    this.#cfg = cfg;
    this.#log = log;
    this.#now = cfg.now ?? Date.now;
    // A small file of its own: the factory cursor and the list of lockboxes followed. A file that can't be opened is
    // set aside, not fatal: the scan starts again and finds the lockboxes, whose own histories are untouched.
    this.#registry = Fleet.#openRegistry(resolve(cfg.dataDir, `fleet-${cfg.factory}.sqlite`), cfg.factory, log);
    let saved = parseInfos(this.#registry.getMeta("members"));
    if (saved === null) {
      log("fleet: the saved list of lockboxes is unreadable; scanning the factory again from the start");
      this.#registry.deleteMeta("factory_cursor");
      saved = [];
    }
    const broken = parseInfos(this.#registry.getMeta("broken")) ?? [];
    for (const m of [...saved, ...broken]) {
      if (m.lockbox === cfg.primary || this.members.has(m.lockbox)) continue;
      this.#open(m);
    }
    this.#waiting = parseInfos(this.#registry.getMeta("waiting")) ?? [];
    // A restart with a higher INDEXER_FLEET_MAX follows the ones that waited, in the order they came.
    if (this.#waiting.length && this.members.size < this.#max) {
      const take = this.#waiting.splice(0, this.#max - this.members.size);
      for (const m of take) this.#open(m);
    }
    this.#save();
  }

  static #openRegistry(path: string, factory: string, log: (...a: unknown[]) => void): Store {
    try {
      return new Store(path, factory);
    } catch (e) {
      const aside = `${path}.unreadable-${Date.now()}`;
      log(`fleet: can't open ${path} (${errorText(e).slice(0, 200)}); moved it to ${aside} and starting a new one`);
      for (const ext of ["", "-wal", "-shm"]) if (existsSync(path + ext)) renameSync(path + ext, aside + ext);
      return new Store(path, factory);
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

  /** Ranges of ledgers whose factory deploys the scan never saw (its cursor expired, or the start was too old). */
  discoveryGaps(): DiscoveryGap[] {
    try {
      const v = JSON.parse(this.#registry.getMeta("discovery_gaps") ?? "[]") as DiscoveryGap[];
      return Array.isArray(v) ? v : [];
    } catch {
      return [];
    }
  }

  #addDiscoveryGap(from: number, to: number, why: string): void {
    if (to <= from) return;
    const gaps = [...this.discoveryGaps(), { from, to, why, at: new Date(this.#now()).toISOString() }];
    this.#registry.setMeta("discovery_gaps", JSON.stringify(gaps.slice(-100)));
    this.#log(`fleet: factory deploys in ledgers ${from}-${to} were not seen (${why}); those lockboxes are followed once someone opens them, with a history gap`);
  }

  /** The network's ledger now, from the last RPC answer and the time since (one ledger about every 5 s). */
  networkLedger(now = this.#now()): number {
    if (!this.#latest.ledger) return 0;
    return this.#latest.ledger + Math.floor(Math.max(0, now - this.#latest.atMs) / LEDGER_MS);
  }

  #saw(latestLedger: number): void {
    if (latestLedger >= this.#latest.ledger) this.#latest = { ledger: latestLedger, atMs: this.#now() };
  }

  /** Ready: read at least once, and its cursor within `readyLag` ledgers of the network's (estimated) ledger. */
  isReady(m: Member): boolean {
    const at = m.ingestor.cursorLedger();
    const net = this.networkLedger();
    return m.ready && at !== null && net > 0 && net - at <= (this.#cfg.readyLag ?? 24);
  }

  /** A summary for the primary's /health. */
  stats(): Record<string, unknown> {
    const all = [...this.members.values()];
    const gaps = this.discoveryGaps();
    return {
      followed: all.length,
      ready: all.filter((m) => this.isReady(m)).length,
      failing: all.filter((m) => m.lastError !== null).length,
      waiting: this.#waiting.length,
      max: this.#max,
      broken: this.#broken.size,
      evicted: this.#evicted,
      withHistoryGap: all.filter((m) => m.store.getMeta("history_gap") !== null).length,
      discoveryGaps: gaps.map((g) => ({ from: g.from, to: g.to, why: g.why })),
      lastPass: this.#lastPass,
    };
  }

  /** Every lockbox the API can answer for, the primary first. */
  list(primary: MemberInfo): MemberInfo[] {
    return [primary, ...[...this.members.values()].map((m) => m.info)];
  }

  #save(): void {
    this.#registry.setMeta("members", JSON.stringify([...this.members.values()].map((m) => m.info)));
    this.#registry.setMeta("waiting", JSON.stringify(this.#waiting));
    this.#registry.setMeta("broken", JSON.stringify([...this.#broken.values()].map(({ error: _, ...info }) => info)));
  }

  /** Opens a member's history; one that can't be opened is set aside as broken, never fatal (audit, Dec 25). */
  #open(info: MemberInfo): Member | null {
    try {
      const m = new Member(this.#server, this.#cfg, info, this.#now());
      this.members.set(info.lockbox, m);
      this.#broken.delete(info.lockbox);
      return m;
    } catch (e) {
      const error = errorText(e).slice(0, 200);
      this.#broken.set(info.lockbox, { ...info, error });
      this.#log(`fleet: can't open ${info.lockbox}: ${error}`);
      return null;
    }
  }

  /**
   * The member to make room with: idle (no open request or financing, no event for `idleLedgers`), followed for at
   * least `minFollowMs`, and the least recently active of those. Null if none qualifies.
   */
  #evictable(): Member | null {
    const latest = this.networkLedger();
    const idleFor = this.#cfg.idleLedgers ?? 30 * 17_280;
    const minMs = this.#cfg.minFollowMs ?? 3600_000;
    let best: Member | null = null;
    for (const m of this.members.values()) {
      if (m.busy || this.#now() - m.addedAtMs < minMs || !m.idle(latest, idleFor)) continue;
      if (!best || m.lastActivityLedger() < best.lastActivityLedger()) best = m;
    }
    return best;
  }

  /**
   * Follows `info`. When the fleet is full, a lockbox someone asked for (`priority`) takes the place of the least
   * recently active idle member, which keeps its history on disk and goes to the waiting list; asked for again, it
   * resumes from its cursor (or records a gap if that expired). Anything else waits.
   */
  #add(info: MemberInfo, priority = false): "added" | "waiting" | "exists" | "broken" {
    if (info.lockbox === this.#cfg.primary || this.members.has(info.lockbox)) return "exists";
    if (this.members.size >= this.#max) {
      const out = priority ? this.#evictable() : null;
      if (!out) {
        // Remembered, not dropped: shown as `waiting` on /health, and followed after a restart with a higher limit.
        if (!this.#waiting.some((w) => w.lockbox === info.lockbox) && this.#waiting.length < MAX_WAITING) {
          this.#waiting.push(info);
          this.#save();
          this.#log(`fleet: full (${this.#max} lockboxes), ${info.lockbox} waits; raise INDEXER_FLEET_MAX to follow it`);
        }
        return "waiting";
      }
      this.#log(`fleet: full; ${out.info.lockbox} (idle since ledger ${out.lastActivityLedger()}) makes room for ${info.lockbox}, its history kept`);
      this.members.delete(out.info.lockbox);
      out.store.close();
      this.#waiting.push(out.info);
      this.#evicted++;
    }
    this.#waiting = this.#waiting.filter((w) => w.lockbox !== info.lockbox);
    const m = this.#open(info);
    this.#save();
    if (!m) return "broken";
    this.#log(`fleet: following ${info.lockbox} (business ${info.business}) from ledger ${info.deployLedger}`);
    return "added";
  }

  static readonly #deployFilter = (factory: string): rpc.Api.EventFilter[] => [{
    type: "contract", contractIds: [factory], topics: [[xdr.ScVal.scvSymbol("lockbox_deployed").toXDR("base64"), "*"]],
  }];

  #addDeploys(events: rpc.Api.EventResponse[]): void {
    for (const ev of events) {
      if (ev.contractId?.contractId() !== this.#cfg.factory) continue;
      const d = decodeDeployed(ev.topic, ev.value);
      if (d) this.#add({ lockbox: d.lockbox, business: d.business, deployLedger: ev.ledger });
    }
  }

  /** Reads the factory's deploy events since the last scan. Returns how many lockboxes were added. */
  async discover(): Promise<number> {
    const before = this.members.size;
    const filters = Fleet.#deployFilter(this.#cfg.factory);
    let limit = 100;
    for (let pages = 0; pages < 50; pages++) {
      const cursor = this.#registry.getMeta("factory_cursor");
      let res: rpc.Api.GetEventsResponse;
      try {
        if (cursor) {
          try {
            res = await this.#server.getEvents({ filters, cursor, limit });
          } catch (e) {
            const { oldestLedger } = await this.#server.getHealth();
            if (cursorLedger(cursor) >= oldestLedger) throw e;
            // The scan was stopped longer than RPC keeps events: deploys in between were not seen (audit, Dec 25).
            this.#addDiscoveryGap(cursorLedger(cursor), oldestLedger, `factory cursor expired: ${errorText(e).slice(0, 120)}`);
            res = await this.#server.getEvents({ filters, startLedger: oldestLedger, limit });
          }
        } else {
          const { oldestLedger } = await this.#server.getHealth();
          if (this.#cfg.startLedger < oldestLedger) {
            this.#addDiscoveryGap(this.#cfg.startLedger, oldestLedger, "the factory is older than RPC retention");
          }
          res = await this.#server.getEvents({ filters, startLedger: Math.max(this.#cfg.startLedger, oldestLedger), limit });
        }
      } catch (e) {
        if (!isProcessingLimit(e) || limit <= 10) throw e;
        limit = shrink(limit);
        continue;
      }
      this.#saw(res.latestLedger);
      this.#addDeploys(res.events);
      this.#registry.setMeta("factory_cursor", res.cursor);
      if (res.events.length < limit && cursorLedger(res.cursor) >= res.latestLedger) break;
    }
    await this.#repairDiscoveryGaps();
    return this.members.size - before;
  }

  /** With an archive RPC that reaches back far enough, reads the deploys a gap missed and closes it. */
  async #repairDiscoveryGaps(): Promise<void> {
    const archive = this.#cfg.archive;
    const gaps = this.discoveryGaps();
    if (!archive || !gaps.length) return;
    const left: DiscoveryGap[] = [];
    for (const g of gaps) {
      try {
        const h = await archive.getHealth();
        if (h.oldestLedger > g.from) throw new Error(`the archive keeps ledgers from ${h.oldestLedger}`);
        let cursor: string | null = null;
        for (let pages = 0; ; pages++) {
          if (pages > 10_000) throw new Error("too many pages");
          const res: rpc.Api.GetEventsResponse = cursor
            ? await archive.getEvents({ filters: Fleet.#deployFilter(this.#cfg.factory), cursor, limit: 100 })
            : await archive.getEvents({ filters: Fleet.#deployFilter(this.#cfg.factory), startLedger: g.from, endLedger: g.to, limit: 100 });
          this.#addDeploys(res.events.filter((e) => e.ledger >= g.from && e.ledger < g.to));
          const at = cursorLedger(res.cursor);
          if (at >= g.to || (res.events.length < 100 && at >= Math.min(res.latestLedger, g.to - 1)) || res.cursor === cursor) break;
          cursor = res.cursor;
        }
        this.#log(`fleet: read the factory's deploys in ledgers ${g.from}-${g.to} from the archive RPC`);
      } catch (e) {
        left.push(g);
        this.#log(`fleet: can't repair the factory scan's gap ${g.from}-${g.to} yet: ${errorText(e).slice(0, 200)}`);
      }
    }
    this.#registry.setMeta("discovery_gaps", JSON.stringify(left));
  }

  /**
   * Someone asked the API for a lockbox the fleet doesn't follow. If the factory says it deployed it, follow it,
   * ahead of idle lockboxes when the fleet is full. Its real deploy ledger is known only if it waited; otherwise it
   * starts from the primary's deploy ledger, the earliest any factory lockbox can start, so when that start is older
   * than RPC's window the ingestor records a history gap and the pre-advance checklist refuses its invoices as it does
   * any gap (audit, Dec 25). The gate bounds the RPC calls this costs: each id at most once every 10 minutes, and at
   * most 30 checks a minute in all.
   */
  request(id: string): Promise<void> | undefined {
    if (!StrKey.isValidContract(id) || id === this.#cfg.primary || this.members.has(id)) return;
    if (!this.#gate.allow(id, this.#now())) return;
    return (async () => {
      try {
        const mine = await view<boolean>(this.#server, this.#cfg.passphrase, this.#cfg.factory, "is_lockbox", [nativeToScVal(id, { type: "address" })]);
        if (!mine) return;
        const known = this.#waiting.find((w) => w.lockbox === id) ?? this.#broken.get(id);
        const business = known?.business ?? String(await view<string>(this.#server, this.#cfg.passphrase, id, "business"));
        this.#add({ lockbox: id, business, deployLedger: known?.deployLedger ?? this.#cfg.startLedger }, true);
      } catch (e) {
        this.#log(`fleet: check of ${id} failed: ${errorText(e).slice(0, 200)}`);
      }
    })();
  }

  /** One pass over every member: caught-up ones in batches, the rest on their own, a few at a time. */
  async poll(): Promise<void> {
    const started = this.#now();
    const latest = this.networkLedger();
    const batchable: Member[] = [];
    const solo: Member[] = [];
    for (const m of this.members.values()) {
      if (m.busy) continue; // its own read (after a sweep) is running
      const at = m.ingestor.cursorLedger();
      if (!m.solo && m.ready && at !== null && latest > 0 && latest - at <= BATCH_LAG) batchable.push(m);
      else solo.push(m);
    }
    const jobs: Array<() => Promise<number>> = [
      ...solo.map((m) => () => this.#pollOne(m)),
    ];
    for (let i = 0; i < batchable.length; i += BATCH_SIZE) {
      const group = batchable.slice(i, i + BATCH_SIZE);
      jobs.push(() => this.#pollBatch(group));
    }
    let next = 0;
    let calls = 0;
    const worker = async () => {
      // Awaited first, then added: `calls += await …` would read `calls` before the await and lose the other
      // workers' counts.
      while (next < jobs.length) { const n = await jobs[next++]!(); calls += n; }
    };
    await Promise.all(Array.from({ length: Math.min(POLL_CONCURRENCY, jobs.length) }, worker));
    this.#lastPass = { at: new Date(started).toISOString(), ms: this.#now() - started, calls, batched: batchable.length, solo: solo.length };
  }

  /** A member read on its own (its ingestor records any gap). Returns roughly how many reads it cost. */
  async #pollOne(m: Member): Promise<number> {
    try {
      const r = await m.poll();
      this.#saw(r.latestLedger);
      this.#done(m, r);
      m.solo = false;
    } catch (e) {
      m.lastError = errorText(e);
      m.ready = false;
      this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: poll failed: ${m.lastError.replace(/https?:\/\/\S+/g, "(url)").slice(0, 200)}`);
    }
    await this.#resolve(m);
    return 1;
  }

  #done(m: Member, r: PollResult): void {
    m.lastPoll = { at: new Date(this.#now()).toISOString(), latestLedger: r.latestLedger };
    m.ready = true;
    m.lastSuccessMs = this.#now();
    m.lastError = null;
    if (r.inflows || r.outflows || r.events) {
      this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: ledger ${r.latestLedger}: +${r.inflows} in, +${r.outflows} out, +${r.events} events`);
    }
  }

  async #resolve(m: Member): Promise<void> {
    try {
      await resolveMissingInvoices({ server: this.#server, passphrase: this.#cfg.passphrase, lockbox: m.info.lockbox }, m.store, this.#log);
    } catch (e) {
      this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: invoice lookups failed: ${errorText(e).slice(0, 200)}`);
    }
  }

  /**
   * Reads up to five caught-up members with one getEvents call per page, from the earliest of their cursors, and
   * gives each its share of every page with the page's cursor (never moving a cursor back). Re-reading a member's
   * own last ledger is harmless: events are stored once by id. On any error the group is read one by one next pass,
   * where each ingestor's own rules apply (a cursor past retention is a recorded gap).
   */
  async #pollBatch(group: Member[]): Promise<number> {
    const done = (async () => {
      const ids = group.map((m) => m.info.lockbox);
      const filters = batchFilters(this.#cfg.usdcSac, ids);
      const byId = new Map(group.map((m) => [m.info.lockbox, m]));
      const start = Math.min(...group.map((m) => m.ingestor.cursorLedger()!));
      const totals = new Map(group.map((m) => [m, { inflows: 0, outflows: 0, events: 0, latestLedger: 0 }]));
      let limit = 200;
      let cursor: string | null = null;
      let calls = 0;
      for (let pages = 0; ; pages++) {
        if (pages >= 200) throw new Error(`batched read stopped after ${pages} pages`);
        let res: rpc.Api.GetEventsResponse;
        try {
          calls++;
          res = cursor
            ? await this.#server.getEvents({ filters, cursor, limit })
            : await this.#server.getEvents({ filters, startLedger: start, limit });
        } catch (e) {
          if (!isProcessingLimit(e) || limit <= 10) throw e;
          limit = shrink(limit);
          continue;
        }
        this.#saw(res.latestLedger);
        const share = new Map<Member, rpc.Api.EventResponse[]>(group.map((m) => [m, []]));
        for (const ev of res.events) {
          const contract = ev.contractId?.contractId();
          const named = contract === this.#cfg.usdcSac ? namedAddresses(ev) : contract ? [contract] : [];
          for (const a of new Set(named)) {
            const m = byId.get(a);
            if (m) share.get(m)!.push(ev);
          }
        }
        for (const m of group) {
          const evs = share.get(m)!;
          const t = totals.get(m)!;
          const own = m.ingestor.cursorLedger();
          if (own !== null && cursorLedger(res.cursor) < own) {
            // Still behind this member's own cursor: store its events (idempotent), leave its cursor alone.
            if (evs.length) m.ingestor.commitPage({ events: evs, cursor: m.store.getMeta("cursor")!, latestLedger: res.latestLedger });
          } else {
            const c = m.ingestor.commitPage({ events: evs, cursor: res.cursor, latestLedger: res.latestLedger });
            t.inflows += c.inflows; t.outflows += c.outflows; t.events += c.events;
          }
          t.latestLedger = res.latestLedger;
        }
        if (res.events.length < limit && cursorLedger(res.cursor) >= res.latestLedger) break;
        if (res.cursor === cursor) throw new Error("RPC returned the same cursor twice");
        cursor = res.cursor;
      }
      for (const m of group) this.#done(m, totals.get(m)!);
      return calls;
    })();
    for (const m of group) m.claim(done);
    try {
      const calls = await done;
      for (const m of group) await this.#resolve(m);
      return calls;
    } catch (e) {
      const why = errorText(e);
      for (const m of group) {
        m.solo = true;
        m.lastError = why;
      }
      this.#log(`fleet: batched read of ${group.length} lockboxes failed, reading them one by one: ${why.replace(/https?:\/\/\S+/g, "(url)").slice(0, 200)}`);
      return 1;
    }
  }

  /** One keeper pass over every member. */
  async keep(): Promise<void> {
    const getTx = async (hash: string) => {
      const r = await this.#server.getTransaction(hash);
      if (r.status !== rpc.Api.GetTransactionStatus.SUCCESS) return { status: r.status, ledger: "ledger" in r ? r.ledger : undefined };
      return { status: r.status, ledger: r.ledger, paid: r.returnValue ? BigInt(scValToNative(r.returnValue) as bigint) : undefined };
    };
    for (const m of [...this.members.values()]) {
      if (!this.isReady(m)) continue; // sweep only on a current history
      try {
        const said = await m.keep(getTx);
        if (said) this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: keeper ${said}`);
      } catch (e) {
        m.keeperLastError = errorText(e).replace(/https?:\/\/\S+/g, "(url)").slice(0, 200);
        this.#log(`fleet ${m.info.lockbox.slice(0, 6)}: keeper failed: ${m.keeperLastError}`);
      }
    }
  }

  /**
   * Renews each member's storage before it is archived, every 6 hours (the primary's upkeep, per lockbox). Each
   * renewal draws on the keeper's fee budget; invoices final for more than 30 days are no longer renewed.
   */
  async upkeep(): Promise<void> {
    if (!this.#cfg.keeperSecret) return;
    const signer = Keypair.fromSecret(this.#cfg.keeperSecret);
    const s = this.#server, p = this.#cfg.passphrase, f = this.#cfg.factory, budget = this.#cfg.budget;
    const maxFee = budget?.limits.maxRenewFee;
    for (const m of [...this.members.values()]) {
      if (this.#now() - m.upkeepCheckedMs < UPKEEP_EVERY_MS) continue;
      m.upkeepCheckedMs = this.#now();
      const lb = m.info.lockbox;
      const paid = async (contract: string, arg: xdr.ScVal) => {
        const send = () => invoke(s, p, signer, contract, "extend", [arg], [], { maxFee });
        return (budget ? await budget.renew(lb, send) : await send()).hash;
      };
      try {
        const ids = { lockbox: lb, factory: f, business: m.info.business };
        const latest = (await s.getLatestLedger()).sequence;
        const retired = retiredInvoices(m.store.terminalInvoices(), latest, Number(m.store.getMeta("start_ledger") ?? m.info.deployLedger));
        const r = await runUpkeep({
          latestLedger: async () => latest,
          liveUntil: (t) => liveUntilFromRpc(s, t, ids),
          extendInvoice: (id) => paid(lb, nativeToScVal(id, { type: "u64" })),
          extendFactory: () => paid(f, nativeToScVal(m.info.business, { type: "address" })),
        }, { lockbox: lb, invoiceIds: m.store.invoices().map((i) => i.id), factory: true, retired });
        for (const x of r.extended) this.#log(`fleet ${lb.slice(0, 6)}: upkeep extended ${x.what}, tx ${x.tx}`);
      } catch (e) {
        m.upkeepCheckedMs = this.#now() - UPKEEP_EVERY_MS + 3600_000;
        this.#log(`fleet ${lb.slice(0, 6)}: upkeep failed, retrying in an hour: ${errorText(e).replace(/https?:\/\/\S+/g, "(url)").slice(0, 200)}`);
      }
    }
  }

  close(): void {
    for (const m of this.members.values()) m.store.close();
    this.#registry.close();
  }
}
