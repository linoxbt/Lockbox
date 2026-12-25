// Is evidence/mainnet/all-transactions.json complete? Lists, from Horizon, every transaction the file's accounts signed
// and returns the ones the file misses (used by verify.ts; read-only).
import type { Network } from "@lockbox/core";

async function getJson(url: string): Promise<any> {
  for (let attempt = 1; ; attempt++) {
    try {
      const r = await fetch(url, { signal: AbortSignal.timeout(20_000) });
      if (r.ok) return await r.json();
      if (attempt >= 4 || (r.status !== 429 && r.status < 500)) throw new Error(`${url}: HTTP ${r.status}`);
    } catch (e) {
      if (attempt >= 4) throw e;
    }
    await new Promise((ok) => setTimeout(ok, 1000 * attempt));
  }
}

/** Every record of a Horizon collection: `limit=200` pages, following `_links.next` until a page comes back short. */
export async function allPages(url: string): Promise<any[]> {
  const out: any[] = [];
  for (let next: string | undefined = url; next; ) {
    const page = await getJson(next);
    const records = (page?._embedded?.records ?? []) as any[];
    out.push(...records);
    const following: string | undefined = page?._links?.next?.href;
    next = records.length < 200 || !following || following === next ? undefined : following;
  }
  return out;
}

/**
 * Transactions a project account signed on Horizon that the ledger file doesn't list (audit: the list was only
 * checked for what it holds, not for what it misses). The rule is mainnet-ledger.ts's: every transaction whose source
 * is one of the file's accounts, from each account's first transaction on. The file may leave some out on purpose:
 * `leftOut` names them, by hash (an array) or by count (a number, as `ownerPayouts`: the owner's payout to their own
 * address, private). A counted one must be what it says: a payment from a project account to an outside address.
 */
export async function unlisted(network: Network, all: { accounts: Record<string, string>; contracts?: Record<string, string>; leftOut?: Record<string, number | string[]>; transactions: { hash: string }[] }): Promise<{ problems: string[]; scanned: number; leftOut: number }> {
  const project = new Set(Object.values(all.accounts));
  const listed = new Set(all.transactions.map((t) => t.hash));
  const byHash = new Set<string>();
  let allowedCount = 0;
  for (const v of Object.values(all.leftOut ?? {})) {
    if (Array.isArray(v)) v.forEach((h) => byHash.add(h));
    else if (typeof v === "number") allowedCount += v;
  }
  const signed = new Map<string, any>();
  const problems: string[] = [];
  for (const a of project) {
    const history = await allPages(`${network.horizonUrl}/accounts/${a}/transactions?limit=200&order=asc&include_failed=true`);
    // Horizon keeps a closed account's history; an empty one means the read failed, not that nothing happened.
    if (!history.length) problems.push(`no Horizon history for ${a.slice(0, 6)}…`);
    for (const t of history) if (project.has(t.source_account)) signed.set(t.hash, t);
  }
  const missing = [...signed.values()].filter((t) => !listed.has(t.hash) && !byHash.has(t.hash));
  const payouts: string[] = [];
  for (const t of missing) {
    const ops = (await allPages(`${network.horizonUrl}/transactions/${t.hash}/operations?limit=200`)) as any[];
    const payout = ops.length > 0 && ops.every((o) => ["payment", "path_payment_strict_send", "path_payment_strict_receive"].includes(o.type) && project.has(o.from) && !project.has(o.to));
    if (payout) payouts.push(t.hash);
    else problems.push(`${t.hash.slice(0, 12)}… (${t.created_at}, signed by ${t.source_account.slice(0, 6)}…) is on Horizon but not in the list: run node scripts/tools/mainnet-ledger.ts`);
  }
  if (payouts.length > allowedCount) {
    problems.push(`${payouts.length} payouts to outside addresses are not in the list, but leftOut declares ${allowedCount}: ${payouts.map((h) => `${h.slice(0, 12)}…`).join(", ")}`);
  } else if (payouts.length < allowedCount) {
    problems.push(`leftOut declares ${allowedCount} transactions left out, Horizon has ${payouts.length}`);
  }
  for (const h of byHash) if (!signed.has(h)) problems.push(`leftOut names ${h.slice(0, 12)}…, which no project account signed`);
  return { problems, scanned: signed.size, leftOut: payouts.length + byHash.size };
}
