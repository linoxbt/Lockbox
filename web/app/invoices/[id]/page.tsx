"use client";
// One invoice on its own page: the card, where to pay it, every event and
// payment in order, and how its financing went. Read-only; actions live on
// the business and financier desks.
import Link from "next/link";
import { useParams } from "next/navigation";
import { toW, U64_MAX } from "@lockbox/core";
import { refHex, shortRef } from "@/components/reference.tsx";
import { Icon } from "@/components/icons.tsx";
import { TiltCard } from "@/components/invoice-card.tsx";
import { Addr, financingTone, Pill, paymentTone, Qr, TxLink } from "@/components/ui.tsx";
import { read, sc, STATUS, usdc, type ChainInvoice } from "@/lib/chain.ts";
import { CONFIG, withNetwork } from "@/lib/config.ts";
import { L } from "@/lib/lockbox.ts";
import { day, eventEntry, financings, paymentEntry, when, type Entry } from "@/lib/describe.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";


export default function InvoicePage() {
  const params = useParams<{ id: string }>();
  const valid = /^[1-9]\d{0,19}$/.test(params.id) && BigInt(params.id) <= U64_MAX;
  const id = valid ? BigInt(params.id) : 0n;

  const chain = usePoll(async () => {
    const [inv, next, business, bps] = await Promise.all([
      read<ChainInvoice>(L, "get_invoice", [sc.u64(id)]),
      read<bigint>(L, "next_id"),
      read<string>(L, "business"),
      read<number>(L, "max_advance_bps"),
    ]);
    return { inv, last: BigInt(next) - 1n, business, bps: Number(bps) };
  }, 8000, [params.id]);
  const idx = usePoll(() => indexer.invoice(id).catch((e: unknown) => {
    if (e instanceof Error && e.message.endsWith("HTTP 404")) return null;
    throw e;
  }), 6000, [params.id]);

  const notFound = !valid || (!!chain.error && !chain.data && /Error\(Contract, #1\)/.test(chain.error));
  if (valid && chain.error && !chain.data && !notFound) {
    return (
      <div className="card empty-state">
        <h2>Invoice {params.id} couldn&apos;t be loaded</h2>
        <p className="err">{chain.error}</p>
        <p className="muted">The network didn&apos;t answer. This page retries on its own.</p>
        <Link className="btn btn-secondary" href="/business">Back to invoices</Link>
      </div>
    );
  }
  if (notFound) {
    return (
      <div className="card empty-state">
        <h2>Invoice {params.id} was not found</h2>
        <p className="muted">{valid ? "This lockbox has not issued an invoice with that number." : "Invoice numbers are whole numbers from 1."}</p>
        <Link className="btn btn-secondary" href="/business">Back to invoices</Link>
      </div>
    );
  }

  const c = chain.data;
  const x = idx.data;
  const status = c ? STATUS[c.inv.status] ?? "" : "";
  const w = toW(L, id);
  const payPath = withNetwork(`/pay/${L}/${id}`);
  const paid = x ? BigInt(x.paid) : 0n;
  const amount = c?.inv.amount ?? 0n;
  const progress = amount > 0n ? Math.min(100, Number((paid * 1000n) / amount) / 10) : 0;
  const fin = x ? financings(x.events).at(-1) ?? null : null;
  const timeline: Entry[] = x
    ? [...x.events.map(eventEntry), ...x.payments.map(paymentEntry)].sort((a, b) => (a.key < b.key ? -1 : 1))
    : [];
  const daysLeft = c ? Math.ceil((Number(c.inv.due) * 1000 - Date.now()) / 86_400_000) : 0;

  return (
    <>
      <header className="ph">
        <div>
          <p className="crumbs"><Link href="/business">Invoices</Link><span aria-hidden>/</span><span>No. {String(id)}</span></p>
          <h1 data-lines>Invoice {String(id)}</h1>
          <p>{c ? <>Billed to <Addr value={c.inv.debtor} />, due {day(c.inv.due)}.</> : "Reading the chain…"}</p>
        </div>
        <div className="ph-actions">
          {c && id > 1n ? <Link className="btn btn-secondary" href={`/invoices/${id - 1n}`} aria-label="Previous invoice">← {String(id - 1n)}</Link> : null}
          {c && id < c.last ? <Link className="btn btn-secondary" href={`/invoices/${id + 1n}`} aria-label="Next invoice">{String(id + 1n)} →</Link> : null}
          <Link className="btn btn-primary" href={payPath}><Icon.Qr /> Open pay page</Link>
        </div>
      </header>

      <div className="cols">
        <div className="stack">
          <TiltCard>
            <div className="top">
              <div>
                <div className="label">Invoice</div>
                <div className="cheque-no">No. {String(id)}</div>
              </div>
              <div className="pills">
                {status ? <Pill tone={financingTone(status)}>{status}</Pill> : null}
                {x ? <Pill tone={paymentTone(x.paymentStatus)}>{x.paymentStatus}</Pill> : null}
              </div>
            </div>
            <div>
              <div className="amount">{c ? usdc(amount) : "…"}<small>USDC</small></div>
              <div className="due">{c ? (status === "Open" || status === "Financed" ? (daysLeft > 0 ? `Due ${day(c.inv.due)}, in ${daysLeft} days` : `Was due ${day(c.inv.due)}`) : `Due ${day(c.inv.due)}`) : ""}</div>
              <div className="bar" style={{ marginTop: 18 }} aria-label={`${progress}% paid`}><span style={{ width: `${progress}%` }} /></div>
            </div>
          </TiltCard>

          <section className="card">
            <div className="card-h"><h2>Timeline</h2><span className="eyebrow">{timeline.length} entries, oldest first</span></div>
            <ol className="timeline" data-testid="timeline">
              {timeline.map((e) => (
                <li key={e.key} className={`t-${e.tone}`}>
                  <span className="dot" aria-hidden />
                  <div>
                    <div className="t-head"><b>{e.title}</b><span className="cell-sub">{when(e.at)}</span></div>
                    <p>{e.text}</p>
                    <div className="meta"><span>Ledger {e.ledger.toLocaleString("en-US")}</span><TxLink hash={e.tx} /></div>
                  </div>
                </li>
              ))}
              {!timeline.length ? <li className="muted">{idx.error ? `The indexer could not be reached: ${idx.error}` : x === null ? "The indexer has not seen this invoice yet." : "Loading…"}</li> : null}
            </ol>
          </section>
        </div>

        <div className="stack">
          <section className="card">
            <div className="card-h"><h2>Pay this invoice</h2></div>
            <div style={{ display: "grid", justifyItems: "center", marginBottom: 16 }}><Qr text={w} size={176} /></div>
            <span className="eyebrow">Payment address, unique to this invoice</span>
            <div style={{ margin: "8px 0 14px" }}><Addr value={w} full /></div>
            <p className="small muted" style={{ margin: 0 }}>USDC sent to this address lands in lockbox <Addr value={L} />, tagged with invoice {String(id)}.</p>
          </section>

          <section className="card">
            <div className="card-h"><h2>Details</h2></div>
            <dl className="kv">
              <dt>Amount</dt><dd>{c ? `${usdc(amount)} USDC` : "…"}</dd>
              <dt>Paid</dt><dd>{x ? `${usdc(paid)} USDC` : "–"}</dd>
              <dt>Outstanding</dt><dd>{x ? `${usdc(BigInt(x.outstanding))} USDC` : "–"}</dd>
              <dt>Payments</dt><dd>{x ? x.payments.length : "–"}</dd>
              <dt>Acknowledged</dt><dd>{c ? (c.inv.acknowledged ? <Pill tone="good">yes, on-chain</Pill> : <Pill>not yet</Pill>) : "…"}</dd>
              <dt>Ever financed</dt><dd>{c ? (c.inv.ever_financed ? "yes" : "no") : "…"}</dd>
              <dt>Business</dt><dd>{c ? <Addr value={c.business} /> : "…"}</dd>
              <dt>Client</dt><dd>{c ? <Addr value={c.inv.debtor} /> : "…"}</dd>
              <dt>Reference</dt><dd className="mono" title={c ? refHex(c.inv.reference) : undefined}>{c ? shortRef(refHex(c.inv.reference)) : "…"}</dd>
            </dl>
          </section>

          <section className="card">
            <div className="card-h"><h2>Financing</h2>{fin ? <Pill tone={fin.outcome === "Settled" ? "good" : fin.outcome === "Released" ? "warn" : "info"}>{fin.outcome}</Pill> : null}</div>
            {fin ? (
              <>
                <dl className="kv">
                  <dt>Financier</dt><dd><Addr value={fin.financier} /></dd>
                  <dt>Advanced</dt><dd>{usdc(fin.principal)} USDC</dd>
                  <dt>Fee</dt><dd>{usdc(fin.fee)} USDC</dd>
                  <dt>Repaid</dt><dd>{usdc(fin.repaid)} of {usdc(fin.principal + fin.fee)} USDC</dd>
                  <dt>Advance tx</dt><dd><TxLink hash={fin.advancedTx} /></dd>
                  {fin.closedTx ? <><dt>Closing tx</dt><dd><TxLink hash={fin.closedTx} /></dd></> : null}
                </dl>
                <div className="bar" style={{ marginTop: 16 }}><span style={{ width: `${fin.principal + fin.fee > 0n ? Number((fin.repaid * 1000n) / (fin.principal + fin.fee)) / 10 : 0}%` }} /></div>
              </>
            ) : (
              <p className="small muted" style={{ margin: 0 }}>
                {status === "Cancelled" ? "Cancelled invoices can't be financed." : c?.inv.ever_financed ? "Financed before; details are loading." : `Not financed. The business can request an advance of up to ${c ? c.bps / 100 : "…"}% of the amount once the client has acknowledged it.`}
              </p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
