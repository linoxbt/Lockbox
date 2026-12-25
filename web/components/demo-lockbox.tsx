"use client";
// The demo lockbox: every test invoice, payment and financing the scripted demo and the browser runs made. It lives
// here, on the proof page, and nowhere on the desks (D-074).
import Link from "next/link";
import { useState } from "react";
import { Addr, financingTone, Pill, paymentTone, TxLink } from "./ui.tsx";
import { usdc } from "@/lib/chain.ts";
import { CONFIG, explorerContract } from "@/lib/config.ts";
import { financings, ledgerOf, when } from "@/lib/describe.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";

const PAGE = 15;

export function DemoLockbox() {
  const lb = CONFIG.lockbox;
  const inv = usePoll(() => indexer.invoices(lb), 15_000);
  const ev = usePoll(() => indexer.events(lb), 15_000);
  const [rows, setRows] = useState(PAGE);
  const [acts, setActs] = useState(PAGE);
  const invoices = [...(inv.data ?? [])].reverse();
  const fin = financings(ev.data ?? []);
  const feed = ledgerOf(ev.data ?? [], inv.data ?? [], [], lb);
  const loading = !inv.data || !ev.data;
  const collected = (inv.data ?? []).reduce((t, i) => t + BigInt(i.paid), 0n);
  const q = `?lockbox=${lb}`;

  return (
    <section className="card doc" id="demo" data-testid="demo-lockbox">
      <div className="card-h">
        <h2>Demo lockbox</h2>
        <span className="row-actions">
          <Pill tone={CONFIG.mainnet ? "warn" : "info"}>{CONFIG.mainnet ? "Mainnet" : "Testnet"}</Pill>
          <a className="tx" href={explorerContract(lb)} target="_blank" rel="noreferrer">{lb.slice(0, 6)}…{lb.slice(-4)} ↗</a>
        </span>
      </div>
      {inv.error || ev.error ? <p className="err">Indexer offline: {inv.error ?? ev.error}</p> : null}
      <div className="stats demo-stats">
        <div className="stat"><div className="label">Invoices</div><div className="value">{loading ? "…" : invoices.length}</div></div>
        <div className="stat"><div className="label">Collected</div><div className="value">{loading ? "…" : usdc(collected)} <small>USDC</small></div></div>
        <div className="stat"><div className="label">Advances</div><div className="value">{loading ? "…" : fin.length}</div></div>
        <div className="stat"><div className="label">Settled</div><div className="value">{loading ? "…" : fin.filter((f) => f.outcome === "Settled").length}</div></div>
      </div>

      <h3>Invoices</h3>
      <div className="table-wrap">
        <table>
          <thead><tr><th>#</th><th>Client</th><th className="num">Amount</th><th>Financing</th><th>Payment</th></tr></thead>
          <tbody>
            {invoices.slice(0, rows).map((i) => (
              <tr key={i.id}>
                <td><Link className="idchip" href={`/invoices/${i.id}${q}`}>{i.id}</Link></td>
                <td><Addr value={i.debtor} /></td>
                <td className="num cell-main">{usdc(BigInt(i.amount))}</td>
                <td><Pill tone={financingTone(i.status)}>{i.status}</Pill></td>
                <td><Pill tone={paymentTone(i.paymentStatus)}>{i.paymentStatus}</Pill> <span className="cell-sub">{usdc(BigInt(i.paid))}</span></td>
              </tr>
            ))}
            {!invoices.length ? <tr><td colSpan={5} className="muted">{loading ? "Loading…" : "None"}</td></tr> : null}
          </tbody>
        </table>
      </div>
      {invoices.length > rows ? (
        <div className="table-more"><span className="muted small">{rows} of {invoices.length}</span>
          <button type="button" className="link" onClick={() => setRows(rows + PAGE * 2)}>More</button></div>
      ) : null}

      <h3>Activity</h3>
      <div className="table-wrap">
        <table>
          <thead><tr><th>When</th><th>Event</th><th>Details</th><th>Invoice</th><th>Tx</th></tr></thead>
          <tbody>
            {feed.slice(0, acts).map((e) => (
              <tr key={e.key}>
                <td className="small nowrap">{when(e.at)}</td>
                <td><Pill tone={e.tone}>{e.title}</Pill></td>
                <td className="small wrap">{e.text}</td>
                <td>{e.invoiceId ? <Link className="idchip" href={`/invoices/${e.invoiceId}${q}`}>{e.invoiceId}</Link> : <span className="muted">–</span>}</td>
                <td><TxLink hash={e.tx} /></td>
              </tr>
            ))}
            {!feed.length ? <tr><td colSpan={5} className="muted">{loading ? "Loading…" : "None"}</td></tr> : null}
          </tbody>
        </table>
      </div>
      {feed.length > acts ? (
        <div className="table-more"><span className="muted small">{acts} of {feed.length}</span>
          <button type="button" className="link" onClick={() => setActs(acts + PAGE * 2)}>More</button></div>
      ) : null}
    </section>
  );
}
