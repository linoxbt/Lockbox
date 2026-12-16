"use client";
// Every contract event and every USDC payment into the lockbox, newest first,
// with filters by kind and a search by invoice number or address.
import Link from "next/link";
import { useState } from "react";
import { Icon } from "@/components/icons.tsx";
import { Pill, TxLink } from "@/components/ui.tsx";
import { usdc } from "@/lib/chain.ts";
import { ago, ledgerOf, when, type Kind } from "@/lib/describe.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";

const FILTERS: Array<{ key: Kind | "all"; label: string }> = [
  { key: "all", label: "All" },
  { key: "invoice", label: "Invoices" },
  { key: "financing", label: "Financing" },
  { key: "payment", label: "Payments" },
  { key: "withdrawal", label: "Withdrawals" },
];
const PAGE = 40;

export default function ActivityPage() {
  const ev = usePoll(() => indexer.events(), 6000);
  const inv = usePoll(() => indexer.invoices(), 6000);
  const flags = usePoll(() => indexer.flags(), 15000);
  const [filter, setFilter] = useState<Kind | "all">("all");
  const [q, setQ] = useState("");
  const [shown, setShown] = useState(PAGE);

  const extra = [...(flags.data?.unknownId ?? []), ...(flags.data?.beforeCreation ?? []), ...(flags.data?.unattributed ?? [])];
  const all = ledgerOf(ev.data ?? [], inv.data ?? [], extra);
  const count = (k: Kind | "all") => (k === "all" ? all.length : all.filter((e) => e.kind === k).length);
  const needle = q.trim().replace(/^#/, "").toUpperCase();
  const rows = all.filter((e) =>
    (filter === "all" || e.kind === filter) &&
    (!needle || e.invoiceId === needle || e.tx.toUpperCase().startsWith(needle) || e.parties.some((p) => p.toUpperCase().includes(needle))),
  );
  const loading = !ev.data || !inv.data;
  const latest = all[0];

  return (
    <>
      <header className="ph">
        <div>
          <h1 data-lines>Activity</h1>
          <p>The lockbox&apos;s full on-chain history: every contract event and every USDC payment, each linked to its transaction.</p>
        </div>
        <div className="ph-meta">
          <span className="eyebrow">Last entry</span>
          <b>{latest ? ago(latest.at) : "…"}</b>
        </div>
      </header>
      {ev.error || inv.error ? <p className="err">The indexer could not be reached: {ev.error ?? inv.error}</p> : null}

      <div className="toolbar">
        <div className="seg" role="tablist" aria-label="Filter activity">
          {FILTERS.map((f) => (
            <button key={f.key} type="button" role="tab" aria-selected={filter === f.key} className={filter === f.key ? "on" : ""}
              onClick={() => { setFilter(f.key); setShown(PAGE); }} data-testid={`filter-${f.key}`}>
              {f.label} <span className="count">{loading ? "" : count(f.key)}</span>
            </button>
          ))}
        </div>
        <label className="search">
          <span className="sr-only">Search</span>
          <input value={q} onChange={(e) => { setQ(e.target.value); setShown(PAGE); }} placeholder="Invoice number, address or tx hash" />
        </label>
      </div>

      <section className="card">
        <div className="table-wrap">
          <table data-testid="activity">
            <thead><tr><th>When</th><th>Event</th><th>What happened</th><th className="num">USDC</th><th>Invoice</th><th>Transaction</th></tr></thead>
            <tbody>
              {rows.slice(0, shown).map((e) => (
                <tr key={e.key}>
                  <td className="small nowrap">{when(e.at)}<div className="cell-sub">ledger {e.ledger.toLocaleString("en-US")}</div></td>
                  <td><Pill tone={e.tone}>{e.title}</Pill></td>
                  <td className="small wrap">{e.text}</td>
                  <td className="num">{e.amount ? usdc(BigInt(e.amount)) : <span className="muted">–</span>}</td>
                  <td>{e.invoiceId ? <Link className="idchip" href={`/invoices/${e.invoiceId}`}>{e.invoiceId}</Link> : <span className="muted">–</span>}</td>
                  <td><TxLink hash={e.tx} /></td>
                </tr>
              ))}
              {!rows.length ? <tr><td colSpan={6} className="muted">{loading ? "Loading history from the indexer…" : "Nothing matches."}</td></tr> : null}
            </tbody>
          </table>
        </div>
        {rows.length > shown ? (
          <div className="more">
            <button type="button" className="btn btn-secondary" onClick={() => setShown(shown + PAGE)}>Show {Math.min(PAGE, rows.length - shown)} more</button>
            <span className="muted small">{shown} of {rows.length}</span>
          </div>
        ) : null}
      </section>

      {extra.length ? (
        <div className="warnbox" style={{ marginTop: 18 }}>
          <Icon.Shield size={18} />
          <div><b>{extra.length} payment{extra.length === 1 ? "" : "s"} without a known invoice.</b> USDC reached the lockbox without a valid invoice id. It still counts toward the balance, and repays a financier first while an advance is open.</div>
        </div>
      ) : null}
    </>
  );
}
