// Storage upkeep: keeps the lockbox's and factory's entries from being archived (audit G3).
//
// Soroban archives an entry whose TTL runs out. The contracts extend TTLs on every write, but an idle lockbox, an
// unfinanced invoice or the factory's record of this lockbox can run out after ~120 days. Reading TTLs is free
// (getLedgerEntries), so the keeper reads them every few hours and pays for a transaction only when an entry is
// inside the window where the contract's extend_ttl actually extends it (below 30 days left).
//
//   lockbox.extend(id)        lockbox instance (and its code) + invoice id's entry
//   factory.extend(business)  factory instance + LockboxOf(business) + IsLockbox(lockbox)
//
// Held(financier) entries, which exist only while a frozen lender's payout waits, have no extend call in the deployed
// contract. Any account can still renew one with the network's ExtendFootprintTTL operation, or bring an archived
// one back with RestoreFootprint before claiming, so held money is never lost (D-059).

import { Address, rpc, xdr } from "@stellar/stellar-sdk";

/** The contract extends only below 30 days (storage.rs TTL_THRESHOLD); act a day inside that. */
export const RENEW_BELOW_LEDGERS = 29 * 17_280;

/**
 * An invoice that became Settled, Released or Cancelled more than this long ago is no longer renewed for its own sake
 * (audit, Dec 25: the keeper renewed finished invoices forever). It can still carry the lockbox instance's renewal
 * while live, and anyone can restore an archived entry.
 */
export const TERMINAL_GRACE_LEDGERS = 30 * 17_280;

/**
 * Which invoices are retired: final for longer than the grace period. One whose final event isn't indexed (loaded
 * from the contract) is retired once the indexed history itself began longer ago than the grace period, since it was
 * final before that.
 */
export function retiredInvoices(terminal: Map<bigint, number | null>, latestLedger: number, startLedger: number, grace = TERMINAL_GRACE_LEDGERS): Set<bigint> {
  const cutoff = latestLedger - grace;
  const out = new Set<bigint>();
  for (const [id, at] of terminal) if (at === null ? startLedger < cutoff : at < cutoff) out.add(id);
  return out;
}

export type Target =
  | { kind: "instance"; contract: string }
  | { kind: "invoice"; id: bigint }
  | { kind: "factory-instance" }
  | { kind: "factory-entry"; name: "LockboxOf" | "IsLockbox"; address: string };

export interface UpkeepChain {
  latestLedger(): Promise<number>;
  /** Live-until ledger per target (same order); null when the entry doesn't exist. */
  liveUntil(targets: Target[]): Promise<(number | null)[]>;
  extendInvoice(id: bigint): Promise<string>;
  extendFactory(): Promise<string>;
}

export interface UpkeepResult {
  checked: number;
  /** Final invoices past the grace period: read, but not renewed for their own sake. */
  retired?: number;
  /** Ledgers left on the entry closest to archival, or null when none was read. */
  minLedgersLeft: number | null;
  extended: { what: string; tx: string }[];
  archived: string[];
}

const label = (t: Target) =>
  t.kind === "instance" ? "lockbox instance" : t.kind === "invoice" ? `invoice ${t.id}` : t.kind === "factory-instance" ? "factory instance" : `factory ${t.name}`;

/**
 * Reads the TTL of the lockbox instance, of `invoiceIds` and (with a factory) the factory's entries, and extends the
 * ones about to expire. One extend(id) also renews the instance, so the instance alone is renewed through the first
 * invoice that needs it, or any invoice. A `retired` invoice is never renewed for its own sake, nor reported when it
 * is archived, but may carry the instance's renewal while it is live.
 */
export async function runUpkeep(chain: UpkeepChain, opts: { lockbox: string; invoiceIds: bigint[]; factory: boolean; retired?: Set<bigint> }): Promise<UpkeepResult> {
  const targets: Target[] = [{ kind: "instance", contract: opts.lockbox }, ...opts.invoiceIds.map((id) => ({ kind: "invoice" as const, id }))];
  if (opts.factory) {
    targets.push({ kind: "factory-instance" }, { kind: "factory-entry", name: "LockboxOf", address: "" }, { kind: "factory-entry", name: "IsLockbox", address: opts.lockbox });
  }
  const [latest, live] = await Promise.all([chain.latestLedger(), chain.liveUntil(targets)]);
  const retired = opts.retired ?? new Set<bigint>();
  const out: UpkeepResult = { checked: targets.length, minLedgersLeft: null, extended: [], archived: [], retired: 0 };
  const due: Target[] = [];
  let liveInvoice: bigint | null = null;
  targets.forEach((t, i) => {
    const until = live[i];
    if (until === null || until === undefined) return;
    const left = until - latest;
    if (t.kind === "invoice" && left >= 0 && liveInvoice === null) liveInvoice = t.id;
    if (t.kind === "invoice" && retired.has(t.id)) {
      out.retired!++;
      return;
    }
    out.minLedgersLeft = out.minLedgersLeft === null ? left : Math.min(out.minLedgersLeft, left);
    if (left < 0) out.archived.push(label(t));
    else if (left < RENEW_BELOW_LEDGERS) due.push(t);
  });
  const invoices = due.filter((t): t is Extract<Target, { kind: "invoice" }> => t.kind === "invoice");
  for (const t of invoices) out.extended.push({ what: label(t), tx: await chain.extendInvoice(t.id) });
  // lockbox.extend(id) renews the instance too, but only for an invoice whose entry is still live.
  if (due.some((t) => t.kind === "instance") && invoices.length === 0) {
    if (liveInvoice !== null) out.extended.push({ what: "lockbox instance", tx: await chain.extendInvoice(liveInvoice) });
    else out.archived.push("lockbox instance: no live invoice to renew it through");
  }
  if (due.some((t) => t.kind === "factory-instance" || t.kind === "factory-entry")) {
    out.extended.push({ what: "factory entries", tx: await chain.extendFactory() });
  }
  return out;
}

/** The ledger key of a target, for getLedgerEntries. */
export function ledgerKey(t: Target, ids: { lockbox: string; factory: string | null; business: string }): xdr.LedgerKey | null {
  const data = (contract: string, key: xdr.ScVal) =>
    xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
      contract: Address.fromString(contract).toScAddress(),
      key,
      durability: xdr.ContractDataDurability.persistent,
    }));
  // A #[contracttype] enum variant with a value is a vec [symbol, value].
  const variant = (name: string, v?: xdr.ScVal) => xdr.ScVal.scvVec(v ? [xdr.ScVal.scvSymbol(name), v] : [xdr.ScVal.scvSymbol(name)]);
  switch (t.kind) {
    case "instance": return data(t.contract, xdr.ScVal.scvLedgerKeyContractInstance());
    case "invoice": return data(ids.lockbox, variant("Invoice", xdr.ScVal.scvU64(xdr.Uint64.fromString(t.id.toString()))));
    case "factory-instance": return ids.factory ? data(ids.factory, xdr.ScVal.scvLedgerKeyContractInstance()) : null;
    case "factory-entry":
      if (!ids.factory) return null;
      return data(ids.factory, variant(t.name, Address.fromString(t.name === "LockboxOf" ? ids.business : t.address).toScVal()));
  }
}

/** Reads live-until ledgers through RPC getLedgerEntries (free, no transaction). */
export async function liveUntilFromRpc(server: rpc.Server, targets: Target[], ids: { lockbox: string; factory: string | null; business: string }): Promise<(number | null)[]> {
  const keys = targets.map((t) => ledgerKey(t, ids));
  const real = keys.filter((k): k is xdr.LedgerKey => k !== null);
  // RPC takes at most 200 keys per request.
  const byKey = new Map<string, number | null>();
  for (let i = 0; i < real.length; i += 200) {
    const res = await server.getLedgerEntries(...real.slice(i, i + 200));
    for (const e of res.entries) byKey.set(e.key.toXDR("base64"), e.liveUntilLedgerSeq ?? null);
  }
  return keys.map((k) => (k ? byKey.get(k.toXDR("base64")) ?? null : null));
}
