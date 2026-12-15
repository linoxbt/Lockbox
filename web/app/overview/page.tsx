"use client";
// The lockbox at a glance: what was invoiced, collected and advanced, how the
// financings ended, and the latest activity. Chain state for the live figures,
// the indexer for history.
import Link from "next/link";
import { Bars, ChartCard, PairColumns, TimeLine, type Pair, type TimePoint } from "@/components/charts.tsx";
import { Icon } from "@/components/icons.tsx";
import { describe, loadLockState } from "@/components/shell.tsx";
import { Addr, financingTone, Pill, TxLink } from "@/components/ui.tsx";
import { usdc } from "@/lib/chain.ts";
import { financings, ledgerOf, when } from "@/lib/describe.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";

const n = (v: bigint) => Number(v) / 1e7;
const pct = (a: bigint, b: bigint) => (b > 0n ? `${(Number((a * 1000n) / b) / 10).toFixed(1)}%` : "–");

export default function OverviewPage() {
  const inv = usePoll(() => indexer.invoices(), 8000);
  const ev = usePoll(() => indexer.events(), 8000);
  const st = usePoll(loadLockState, 8000);
  const invoices = inv.data ?? [];
  const events = ev.data ?? [];
  const fin = financings(events);
  const d = st.data ? describe(st.data) : null;

  const invoiced = invoices.reduce((t, i) => t + BigInt(i.amount), 0n);
  const live = invoices.filter((i) => i.status !== "Cancelled");
  const due = live.reduce((t, i) => t + BigInt(i.amount), 0n);
  const collected = invoices.reduce((t, i) => t + BigInt(i.paid), 0n);
  const advanced = fin.reduce((t, f) => t + f.principal, 0n);
  const repaid = fin.reduce((t, f) => t + f.repaid, 0n);
  const fees = fin.filter((f) => f.outcome === "Settled").reduce((t, f) => t + f.fee, 0n);
  const settled = fin.filter((f) => f.outcome === "Settled").length;

  // Cumulative USDC received, from every payment to an invoice address.
  const pays = invoices.flatMap((i) => i.payments.map((p) => ({ ...p, invoice: i.id }))).sort((a, b) => (a.eventId < b.eventId ? -1 : 1));
  let run = 0;
  const series: TimePoint[] = pays.map((p) => {
    run += n(BigInt(p.amount));
    return { t: Date.parse(p.closedAt), v: run, note: `${usdc(BigInt(p.amount))} USDC to invoice ${p.invoice}` };
  });
  if (series.length) series.unshift({ t: series[0]!.t - 60_000, v: 0, note: "Before the first payment" });

  const byState = ["Open", "Financed", "Settled", "Released", "Cancelled"].map((s) => ({
    label: s, value: invoices.filter((i) => i.status === s).length,
    note: s === "Open" ? "Issued, not financed" : s === "Financed" ? "An advance is being repaid" : s === "Settled" ? "Financier repaid in full" : s === "Released" ? "Closed by the financier" : "Withdrawn by the business",
  }));
  const byPayment = ["Unpaid", "Partial", "Paid", "Overpaid"].map((s) => ({
    label: s, value: live.filter((i) => i.paymentStatus === s).length,
  }));
  const pairs: Pair[] = fin.map((f) => ({
    label: `#${f.invoiceId}`, a: n(f.principal + f.fee), b: n(f.repaid),
    note: f.outcome === "Open" ? "Still being repaid" : f.outcome === "Settled" ? "Settled in full" : `Released with ${usdc(f.principal + f.fee - f.repaid)} unpaid`,
  }));
  const recent = ledgerOf(events, invoices).slice(0, 6);
  const loading = !inv.data || !ev.data;

  return (
    <>
      <header className="ph">
        <div>
          <h1 data-lines>Overview</h1>
          <p>Everything this lockbox has invoiced, collected and financed, rebuilt from its on-chain history.</p>
        </div>
        <div className="ph-actions">
          <Link className="btn btn-secondary" href="/activity"><Icon.Clock /> Activity</Link>
          <Link className="btn btn-primary" href="/business"><Icon.Plus /> New invoice</Link>
        </div>
      </header>
      {inv.error || ev.error ? <p className="err">The indexer could not be reached: {inv.error ?? ev.error}</p> : null}

      <div className="stats">
        <div className="stat dark">
          <div className="label"><Icon.Invoice size={14} /> Invoiced</div>
          <div className="value">{loading ? "…" : usdc(invoiced)} <small>USDC</small></div>
          <div className="sub">{invoices.length} invoices, {invoices.length - live.length} cancelled</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Trend size={14} /> Collected</div>
          <div className="value">{loading ? "…" : usdc(collected)} <small>USDC</small></div>
          <div className="sub">{pct(collected, due)} of what is due</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Bank size={14} /> Advanced</div>
          <div className="value">{loading ? "…" : usdc(advanced)} <small>USDC</small></div>
          <div className="sub">{fin.length} advances to the business</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Check size={14} /> Repaid to financiers</div>
          <div className="value">{loading ? "…" : usdc(repaid)} <small>USDC</small></div>
          <div className="sub">{settled} settled, {usdc(fees)} USDC in fees</div>
        </div>
      </div>

      <div className="grid-2">
        <ChartCard
          title="USDC received"
          sub="Running total of payments to invoice addresses"
          testId="chart-received"
          table={
            <table>
              <thead><tr><th>Time</th><th>Payment</th><th className="num">Running total</th></tr></thead>
              <tbody>{series.slice(1).map((p, i) => <tr key={i}><td className="small">{when(new Date(p.t).toISOString())}</td><td className="small">{p.note}</td><td className="num">{p.v.toFixed(2)}</td></tr>)}</tbody>
            </table>
          }
        >
          <TimeLine points={series} unit="USDC" />
        </ChartCard>

        <ChartCard
          title="Financings"
          sub="What each advance was owed (principal and fee) against what came back"
          testId="chart-financings"
          table={
            <table>
              <thead><tr><th>Invoice</th><th className="num">Owed</th><th className="num">Repaid</th><th>Outcome</th></tr></thead>
              <tbody>{fin.map((f, i) => (
                <tr key={i}>
                  <td><Link href={`/invoices/${f.invoiceId}`}>#{f.invoiceId}</Link></td>
                  <td className="num">{usdc(f.principal + f.fee)}</td>
                  <td className="num">{usdc(f.repaid)}</td>
                  <td><Pill tone={f.outcome === "Settled" ? "good" : f.outcome === "Released" ? "warn" : "info"}>{f.outcome}</Pill></td>
                </tr>
              ))}</tbody>
            </table>
          }
        >
          <PairColumns groups={pairs} names={["Owed", "Repaid"]} unit="USDC" />
        </ChartCard>

        <ChartCard
          title="Invoices by financing state"
          sub="From the contract's own record of each invoice"
          table={<table><thead><tr><th>State</th><th className="num">Invoices</th></tr></thead><tbody>{byState.map((r) => <tr key={r.label}><td>{r.label}</td><td className="num">{r.value}</td></tr>)}</tbody></table>}
        >
          <Bars rows={byState} unit="invoices" />
        </ChartCard>

        <ChartCard
          title="Invoices by payment"
          sub="Cancelled invoices left out; payment status comes from the indexer"
          table={<table><thead><tr><th>Payment</th><th className="num">Invoices</th></tr></thead><tbody>{byPayment.map((r) => <tr key={r.label}><td>{r.label}</td><td className="num">{r.value}</td></tr>)}</tbody></table>}
        >
          <Bars rows={byPayment} unit="invoices" />
        </ChartCard>
      </div>

      <div className="cols">
        <section className="card">
          <div className="card-h">
            <h2>Latest activity</h2>
            <Link className="link" href="/activity">See all</Link>
          </div>
          <ol className="feed">
            {recent.map((e) => (
              <li key={e.key}>
                <Pill tone={e.tone}>{e.title}</Pill>
                <div>
                  <p>{e.text}</p>
                  <div className="meta"><span>{when(e.at)}</span><span>Ledger {e.ledger.toLocaleString("en-US")}</span><TxLink hash={e.tx} /></div>
                </div>
                {e.invoiceId ? <Link className="link" href={`/invoices/${e.invoiceId}`}>Invoice {e.invoiceId}</Link> : <span />}
              </li>
            ))}
            {!recent.length ? <li className="muted">{loading ? "Loading history…" : "No activity yet."}</li> : null}
          </ol>
        </section>

        <section className="card">
          <div className="card-h"><h2>Right now</h2><Pill tone={d?.locked ? "warn" : "good"}>{d ? d.word : "…"}</Pill></div>
          <p className="small muted" style={{ marginTop: 0 }}>{d?.text ?? "Reading the chain…"}</p>
          <dl className="kv">
            <dt>In the lockbox</dt><dd>{st.data ? `${usdc(st.data.balance)} USDC` : "…"}</dd>
            <dt>Owed</dt><dd>{st.data ? `${usdc(st.data.owed)} USDC` : "…"}</dd>
            <dt>Financier</dt><dd>{st.data?.active ? <Addr value={st.data.active.financier} /> : st.data?.request ? <Addr value={st.data.request.financier} /> : <span className="muted">none</span>}</dd>
            <dt>Invoice</dt><dd>{st.data?.active ? <Link href={`/invoices/${st.data.active.invoice_id}`}>#{String(st.data.active.invoice_id)}</Link> : st.data?.request ? <Link href={`/invoices/${st.data.request.invoice_id}`}>#{String(st.data.request.invoice_id)}</Link> : <span className="muted">none</span>}</dd>
          </dl>
          <div className="mini-links">
            <Link href="/financier">Financier desk</Link>
            <Link href="/status">System status</Link>
          </div>
        </section>
      </div>

      <section className="card" style={{ marginTop: 18 }}>
        <div className="card-h"><h2>Financing history</h2><span className="eyebrow">Rebuilt from advanced, swept, repaid, settled and released events</span></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Invoice</th><th>Financier</th><th className="num">Principal</th><th className="num">Fee</th><th className="num">Repaid</th><th>Outcome</th><th>Advanced</th></tr></thead>
            <tbody>
              {[...fin].reverse().map((f, i) => (
                <tr key={i}>
                  <td><Link className="idchip" href={`/invoices/${f.invoiceId}`}>{f.invoiceId}</Link></td>
                  <td><Addr value={f.financier} /></td>
                  <td className="num">{usdc(f.principal)}</td>
                  <td className="num">{usdc(f.fee)}</td>
                  <td className="num cell-main">{usdc(f.repaid)}</td>
                  <td><Pill tone={financingTone(f.outcome === "Open" ? "Financed" : f.outcome)}>{f.outcome}</Pill></td>
                  <td><TxLink hash={f.advancedTx} /><div className="cell-sub">{when(f.at)}</div></td>
                </tr>
              ))}
              {!fin.length ? <tr><td colSpan={7} className="muted">{loading ? "Loading…" : "No advances yet."}</td></tr> : null}
            </tbody>
          </table>
        </div>
      </section>
    </>
  );
}
