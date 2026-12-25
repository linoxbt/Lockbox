// Invoice rows that come from the contract rather than from indexed events: shared by the primary loop (main.ts),
// the fleet (fleet.ts) and the gap backfill.

import { nativeToScVal, type rpc } from "@stellar/stellar-sdk";
import { ContractError, errorText, INVOICE_STATUS, view } from "@lockbox/core";
import type { Store } from "./db.ts";

/** The contract's InvoiceStatus, by number. */
export const STATUS_NAMES: readonly string[] = INVOICE_STATUS;

export interface ChainCtx {
  server: rpc.Server;
  passphrase: string;
  lockbox: string;
}

/** Reads invoice `id` from the contract into the store. Returns false if the contract never issued it (NotFound). */
export async function loadInvoice(c: ChainCtx, store: Store, id: bigint, source: "event" | "rpc"): Promise<boolean> {
  try {
    const inv = await view<Record<string, unknown>>(c.server, c.passphrase, c.lockbox, "get_invoice", [nativeToScVal(id, { type: "u64" })]);
    store.upsertInvoice({
      id, amount: BigInt(inv.amount as bigint), due: Number(inv.due), debtor: String(inv.debtor),
      acknowledged: Boolean(inv.acknowledged), status: STATUS_NAMES[Number(inv.status)] ?? String(inv.status),
    }, source);
    return true;
  } catch (e) {
    if (e instanceof ContractError && e.code === 1) return false; // 1 = NotFound
    throw e;
  }
}

/**
 * Ids seen in payments or lockbox events with no invoice row: either created before the indexed history (load them
 * from the contract) or never issued (remember that, and look again only when something new mentions them). At most
 * 20 lookups per call, so dust payments to many made-up ids can't stall a loop (audit S3); an id whose lookup fails
 * is skipped this time, not the ones after it (audit L4).
 */
export async function resolveMissingInvoices(c: ChainCtx, store: Store, log: (...a: unknown[]) => void): Promise<void> {
  for (const { id, mentions } of store.unresolvedIds(20)) {
    try {
      if (await loadInvoice(c, store, id, "rpc")) log(`invoice ${id}: created before indexed history, loaded from the contract`);
      else store.setMeta(`checked:${id}`, String(mentions)); // really unknown, until it is mentioned again
    } catch (e) {
      log(`invoice ${id}: lookup failed, will retry: ${errorText(e).replace(/https?:\/\/\S+/g, "(url)").slice(0, 200)}`);
    }
  }
}

/**
 * Brings the given invoices up to the contract's current state. A backfill stores older events without applying them
 * (an old status applied after a newer one would roll the invoice back); the contract is the truth they converge to.
 * Throws on the first lookup that fails, so a gap is never marked repaired with a stale projection.
 */
export async function refreshInvoices(c: ChainCtx, store: Store, ids: bigint[]): Promise<number> {
  let n = 0;
  for (const id of ids) {
    const created = store.events(id).some((e) => e.name === "invoice_created");
    if (await loadInvoice(c, store, id, created ? "event" : "rpc")) n++;
  }
  return n;
}
