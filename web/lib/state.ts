// The lockbox's state from one RPC getLedgerEntries request (audit P1).
//
// The desks used to make one simulation per view and per invoice, every few seconds: ~30 requests a poll, enough to
// hit the public RPC's rate limit with a few tabs open. Every view the desks need (business, max_advance_bps,
// next_id, get_active, get_request, held_total, owed, get_invoice) returns a stored value as is (contracts/lockbox
// src/lib.rs, storage.rs), so reading the storage itself gives the same answers in one request, for free.
// The USDC balance is the SAC's Balance(lockbox) entry. Reads are as trustworthy as a simulation: both come from
// the same RPC's view of the ledger.

import { Address, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import type { ChainInvoice, Financing, Request } from "./chain.ts";

export interface LockboxStorage {
  business: string;
  maxBps: number;
  nextId: bigint;
  active: Financing | null;
  request: Request | null;
  heldTotal: bigint;
  owed: bigint;
  balance: bigint;
  /** Invoices asked for, by id; missing ids (never issued, or archived) are absent. */
  invoices: Map<bigint, ChainInvoice>;
}

/** getLedgerEntries takes at most 200 keys per call. */
const MAX_KEYS = 200;

// The SDK's XDR objects expose union arms and struct fields as methods in some versions and as properties in
// others: read either.
const get = (o: unknown, name: string): unknown => {
  const v = (o as Record<string, unknown>)[name];
  return typeof v === "function" ? (v as () => unknown).call(o) : v;
};

const dataKey = (contract: string, key: xdr.ScVal) =>
  xdr.LedgerKey.contractData(new xdr.LedgerKeyContractData({
    contract: Address.fromString(contract).toScAddress(),
    key,
    durability: xdr.ContractDataDurability.persistent,
  }));
/** A #[contracttype] enum variant: a vec [symbol] or [symbol, value]. */
const variant = (name: string, v?: xdr.ScVal) => xdr.ScVal.scvVec(v ? [xdr.ScVal.scvSymbol(name), v] : [xdr.ScVal.scvSymbol(name)]);

/** Invoices by id in one request (getLedgerEntries); missing ids are absent. */
export async function readInvoices(server: rpc.Server, lockbox: string, ids: bigint[]): Promise<Map<bigint, ChainInvoice>> {
  const keys = ids.map((id) => dataKey(lockbox, variant("Invoice", xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())))));
  const entries: rpc.Api.LedgerEntryResult[] = [];
  for (let i = 0; i < keys.length; i += MAX_KEYS) entries.push(...(await server.getLedgerEntries(...keys.slice(i, i + MAX_KEYS))).entries);
  const byKey = new Map(entries.map((e) => [e.key.toXDR("base64"), e]));
  const out = new Map<bigint, ChainInvoice>();
  ids.forEach((id, n) => {
    const e = byKey.get(keys[n]!.toXDR("base64"));
    if (e) out.set(id, scValToNative(get(get(e.val, "contractData"), "val") as xdr.ScVal) as ChainInvoice);
  });
  return out;
}

export async function readLockboxStorage(server: rpc.Server, lockbox: string, usdcSac: string, ids: bigint[]): Promise<LockboxStorage> {
  const instanceKey = dataKey(lockbox, xdr.ScVal.scvLedgerKeyContractInstance());
  const balanceKey = dataKey(usdcSac, variant("Balance", Address.fromString(lockbox).toScVal()));
  const invoiceKeys = ids.map((id) => dataKey(lockbox, variant("Invoice", xdr.ScVal.scvU64(xdr.Uint64.fromString(id.toString())))));
  const keys = [instanceKey, balanceKey, ...invoiceKeys];
  const entries: rpc.Api.LedgerEntryResult[] = [];
  for (let i = 0; i < keys.length; i += MAX_KEYS) entries.push(...(await server.getLedgerEntries(...keys.slice(i, i + MAX_KEYS))).entries);

  const byKey = new Map(entries.map((e) => [e.key.toXDR("base64"), e]));
  const valueOf = (k: xdr.LedgerKey) => {
    const e = byKey.get(k.toXDR("base64"));
    return e ? (get(get(e.val, "contractData"), "val") as xdr.ScVal) : undefined;
  };

  const inst = valueOf(instanceKey);
  if (!inst) throw new Error("the lockbox contract was not found on this network");
  const storage = (get(get(inst, "instance"), "storage") ?? []) as xdr.ScMapEntry[];
  const fields = new Map<string, unknown>();
  for (const it of storage) {
    const k = scValToNative(get(it, "key") as xdr.ScVal) as unknown;
    fields.set(JSON.stringify(Array.isArray(k) ? k[0] : k), scValToNative(get(it, "val") as xdr.ScVal));
  }
  const f = (name: string) => fields.get(JSON.stringify(name));
  if (f("Business") === undefined || f("NextId") === undefined) throw new Error("unexpected lockbox storage");

  const active = (f("Active") as Financing | undefined) ?? null;
  const bal = valueOf(balanceKey);
  const balance = bal ? BigInt((scValToNative(bal) as { amount: bigint }).amount) : 0n;
  const invoices = new Map<bigint, ChainInvoice>();
  ids.forEach((id, n) => {
    const v = valueOf(invoiceKeys[n]!);
    if (v) invoices.set(id, scValToNative(v) as ChainInvoice);
  });
  return {
    business: String(f("Business")),
    maxBps: Number(f("MaxAdvanceBps")),
    nextId: BigInt(f("NextId") as bigint),
    active,
    request: (f("Pending") as Request | undefined) ?? null,
    heldTotal: BigInt((f("HeldTotal") as bigint | undefined) ?? 0n),
    owed: active ? BigInt(active.principal) + BigInt(active.fee) - BigInt(active.repaid) : 0n,
    balance,
    invoices,
  };
}
