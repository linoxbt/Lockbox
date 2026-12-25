// The lockbox's on-chain state, read by simulation. Shared by the business
// and lender desks.
import { StrKey } from "@stellar/stellar-sdk";
import { CONFIG, onNetworkChange } from "./config.ts";
import { lastSentAt, read, sc, server, usdcBalance, type ChainInvoice, type Financing, type Request } from "./chain.ts";
import { readInvoices, readLockboxStorage } from "./state.ts";
import { L } from "./active.ts";

/** The lockbox being shown (lib/active.ts): the connected business's own. */
export { L };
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
  /** Issued invoices in that range whose entry is archived on chain (not shown until restored). */
  archived: bigint[];
  /** Of those, the ones behind the open request or financing: nothing can move on them until they are restored. */
  blocked: bigint[];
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

const coreCache = new Map<string, { at: number; p: Promise<Core> }>();
onNetworkChange(() => { coreCache.clear(); });

/**
 * The lockbox's state from one getLedgerEntries request (audit P1), shared: the header and the page asking within
 * 3 seconds of each other get the same read. Falls back to one simulation per view if storage can't be read.
 */
export function loadCore(lb = L): Promise<Core> {
  if (!lb) return Promise.reject(new Error("no lockbox"));
  // Shared for 3 s, but never across a transaction this page sent: the read after it must see the change.
  const hit = coreCache.get(lb);
  if (hit && Date.now() - hit.at < 3000 && hit.at > lastSentAt()) return hit.p;
  const p = readCore(lb);
  coreCache.set(lb, { at: Date.now(), p });
  p.catch(() => { if (coreCache.get(lb)?.p === p) coreCache.delete(lb); });
  return p;
}

async function readCore(L: string): Promise<Core> {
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

export async function loadLockbox(limit: number, L_ = L): Promise<Snapshot> {
  const L = L_;
  const core = await loadCore(L);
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
  // An issued invoice whose entry is missing has been archived (D-034). The desks list it with a Restore button
  // (extend) rather than fail as a whole; the one behind an open request or financing is flagged as blocking.
  const missing = ids.filter((id) => !found.has(id));
  const needed = [core.active?.invoice_id, core.request?.invoice_id].filter((x) => x !== undefined).map((x) => BigInt(x!));
  const invoices = ids.filter((id) => found.has(id)).map((id) => ({ id, ...found.get(id)! }));
  return {
    ...core, free: core.balance > core.held ? core.balance - core.held : 0n, invoices, archived: missing,
    blocked: missing.filter((id) => needed.includes(id)),
  };
}

/** A valid account (G…) address, checksum included. */
export const isAccount = (a: string) => StrKey.isValidEd25519PublicKey(a);
/** A valid account or contract address, checksum included. */
export const isAddress = (a: string) => StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a);
