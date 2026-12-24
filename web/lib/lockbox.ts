// The lockbox's on-chain state, read by simulation. Shared by the business
// and financier desks.
import { StrKey } from "@stellar/stellar-sdk";
import { CONFIG, onNetworkChange } from "./config.ts";
import { read, sc, server, usdcBalance, type ChainInvoice, type Financing, type Request } from "./chain.ts";
import { readInvoices, readLockboxStorage } from "./state.ts";

/** The active network's lockbox (a live binding: it follows a network change). */
export let L = CONFIG.lockbox;
onNetworkChange(() => { L = CONFIG.lockbox; });
/** Invoices read per page: each is one simulation. */
export const PAGE = 25;

export interface Snapshot {
  business: string;
  maxBps: number;
  balance: bigint;
  /** USDC held for financiers whose payout the token refused (D-039); never withdrawable. */
  held: bigint;
  /** What the business may withdraw when unlocked: balance minus held. */
  free: bigint;
  active: Financing | null;
  request: Request | null;
  owed: bigint;
  /** How many invoices the lockbox has issued (ids 1..total). */
  total: number;
  /** The newest `limit` invoices, newest first. */
  invoices: Array<{ id: bigint } & ChainInvoice>;
}

/** The lockbox's own state (no invoices). */
export interface Core {
  business: string;
  maxBps: number;
  balance: bigint;
  held: bigint;
  active: Financing | null;
  request: Request | null;
  owed: bigint;
  /** How many invoices the lockbox has issued (ids 1..total). */
  total: number;
}

let coreCache: { at: number; lockbox: string; p: Promise<Core> } | null = null;
onNetworkChange(() => { coreCache = null; });

/**
 * The lockbox's state from one getLedgerEntries request (audit P1), shared: the header and the page asking within
 * 3 seconds of each other get the same read. Falls back to one simulation per view if storage can't be read.
 */
export function loadCore(): Promise<Core> {
  if (coreCache && coreCache.lockbox === L && Date.now() - coreCache.at < 3000) return coreCache.p;
  const p = readCore();
  coreCache = { at: Date.now(), lockbox: L, p };
  p.catch(() => { if (coreCache?.p === p) coreCache = null; });
  return p;
}

async function readCore(): Promise<Core> {
  try {
    const s = await readLockboxStorage(server, L, CONFIG.usdcSac, []);
    return { business: s.business, maxBps: s.maxBps, balance: s.balance, held: s.heldTotal, active: s.active, request: s.request, owed: s.owed, total: Number(s.nextId - 1n) };
  } catch (e) {
    console.warn("storage read failed, simulating each view instead:", e);
    const [business, maxBps, balance, active, request, owed, nextId, heldTotal] = await Promise.all([
      read<string>(L, "business"),
      read<number>(L, "max_advance_bps"),
      usdcBalance(L),
      read<Financing | undefined>(L, "get_active"),
      read<Request | undefined>(L, "get_request"),
      read<bigint>(L, "owed"),
      read<bigint>(L, "next_id"),
      read<bigint>(L, "held_total"),
    ]);
    return { business, maxBps: Number(maxBps), balance, held: BigInt(heldTotal), active: active ?? null, request: request ?? null, owed: BigInt(owed), total: Number(BigInt(nextId) - 1n) };
  }
}

export async function loadLockbox(limit: number): Promise<Snapshot> {
  const core = await loadCore();
  const ids: bigint[] = [];
  for (let i = BigInt(core.total); i >= 1n && ids.length < limit; i--) ids.push(i);
  // The invoices behind an open request or financing are always loaded, even if older than the page.
  for (const extra of [core.active?.invoice_id, core.request?.invoice_id]) {
    if (extra !== undefined && !ids.includes(BigInt(extra))) ids.push(BigInt(extra));
  }
  let found: Map<bigint, ChainInvoice>;
  try {
    found = await readInvoices(server, L, ids);
  } catch (e) {
    console.warn("storage read failed, simulating each invoice instead:", e);
    found = new Map(await Promise.all(ids.map(async (id) => [id, await read<ChainInvoice>(L, "get_invoice", [sc.u64(id)])] as const)));
  }
  // An issued invoice whose entry is missing has been archived (D-034): say so rather than skip it silently.
  const missing = ids.filter((id) => !found.has(id));
  if (missing.length) throw new Error(`invoice ${missing.join(", ")} is not readable on chain (archived?): restore it before using this page`);
  const invoices = ids.map((id) => ({ id, ...found.get(id)! }));
  return { ...core, free: core.balance > core.held ? core.balance - core.held : 0n, invoices };
}

/** A valid account (G…) address, checksum included. */
export const isAccount = (a: string) => StrKey.isValidEd25519PublicKey(a);
/** A valid account or contract address, checksum included. */
export const isAddress = (a: string) => StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a);
