// The lockbox's on-chain state, read by simulation. Shared by the business
// and financier desks.
import { StrKey } from "@stellar/stellar-sdk";
import { CONFIG, onNetworkChange } from "./config.ts";
import { read, sc, usdcBalance, type ChainInvoice, type Financing, type Request } from "./chain.ts";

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

export async function loadLockbox(limit: number): Promise<Snapshot> {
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
  const held = BigInt(heldTotal);
  const total = Number(BigInt(nextId) - 1n);
  const ids: bigint[] = [];
  for (let i = BigInt(total); i >= 1n && ids.length < limit; i--) ids.push(i);
  // The invoices behind an open request or financing are always loaded, even if older than the page.
  for (const extra of [active?.invoice_id, request?.invoice_id]) {
    if (extra !== undefined && !ids.includes(BigInt(extra))) ids.push(BigInt(extra));
  }
  const invoices = await Promise.all(ids.map(async (id) => ({ id, ...(await read<ChainInvoice>(L, "get_invoice", [sc.u64(id)])) })));
  return {
    business, maxBps: Number(maxBps), balance, held, free: balance > held ? balance - held : 0n, active: active ?? null, request: request ?? null, owed: BigInt(owed), total, invoices,
  };
}

/** A valid account (G…) address, checksum included. */
export const isAccount = (a: string) => StrKey.isValidEd25519PublicKey(a);
/** A valid account or contract address, checksum included. */
export const isAddress = (a: string) => StrKey.isValidEd25519PublicKey(a) || StrKey.isValidContract(a);
