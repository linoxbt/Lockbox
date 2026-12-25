"use client";
// One invoice on its own page: the card, where to pay it, every event and
// payment in order, and how its financing went. Read-only; actions live on
// the business and lender desks.
import Link from "next/link";
import { useParams } from "next/navigation";
import { toW, U64_MAX } from "@lockbox/core";
import { refHex, shortRef } from "@/components/reference.tsx";
import { Icon } from "@/components/icons.tsx";
import { InvoiceSlip } from "@/components/invoice-card.tsx";
import { Addr, financingTone, Pill, paymentTone, Qr, TxLink } from "@/components/ui.tsx";
import { read, sc, STATUS, usdc, type ChainInvoice } from "@/lib/chain.ts";
import { CONFIG, withNetwork } from "@/lib/config.ts";
import { StrKey } from "@stellar/stellar-sdk";
import { Start } from "@/components/start.tsx";
import { useWorkspace } from "@/lib/workspace.tsx";
import { checkLockbox } from "@/lib/trust.ts";
import { day, eventEntry, financings, paymentEntry, when, type Entry } from "@/lib/describe.ts";
import { useClientValue, usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";


/**
 * The connected business's invoice, or, with ?lockbox=C…, any lockbox's (the proof page links the demo lockbox's
 * invoices that way, D-074).
 */
/** Where the breadcrumb goes back to: the page that linked here (`?from=`), else the lockbox's own list. */
const BACK: Record<string, { href: string; label: string }> = {
  book: { href: "/financier#book", label: "Book" },
  verify: { href: "/verify", label: "Verify" },
};

export default function InvoicePage() {
  const ws = useWorkspace();
  const query = useClientValue(() => {
    const u = new URLSearchParams(window.location.search);
    return { named: u.get("lockbox") ?? "", from: u.get("from") ?? "" };
  });
  if (query === null) return null;
  const { named, from } = query;
  const lb = StrKey.isValidContract(named) ? named : ws.lockbox;
  if (!lb) return <><header className="ph"><div><h1>Invoice</h1></div></header><Start /></>;
  const back = BACK[from] ?? (lb === ws.lockbox ? { href: "/business", label: "Invoices" } : { href: "/proof#demo", label: "Invoices" });
  const q = (lb === ws.lockbox ? "" : `?lockbox=${lb}`) + (BACK[from] ? `${lb === ws.lockbox ? "?" : "&"}from=${from}` : "");
  // A lockbox named in the URL is shown only once the factory vouches for it: this page has a QR code and a payment
  // address, and a crafted link must not put a stranger's contract behind them (audit, Dec 25).
  if (lb === ws.lockbox || lb === CONFIG.lockbox) return <InvoiceView key={lb} L={lb} q={q} back={back} />;
  return <Vouched key={lb} lockbox={lb} q={q} back={back} />;
}

function Vouched({ lockbox, q, back }: { lockbox: string; q: string; back: { href: string; label: string } }) {
  const t = usePoll(() => checkLockbox(lockbox), 60_000, [lockbox]);
  if (t.error && !t.data) return <div className="card empty-state"><h2>Invoice</h2><p className="err">Can&apos;t check this lockbox. Don&apos;t pay.</p></div>;
  if (!t.data) return <div className="card empty-state"><h2>Invoice</h2><p className="muted">Checking…</p></div>;
  if (!t.data.trusted) {
    return (
      <div className="card empty-state" data-testid="untrusted">
        <h2>Don&apos;t pay this link</h2>
        <p className="err">{t.data.why}</p>
      </div>
    );
  }
  return <InvoiceView L={lockbox} q={q} back={back} />;
}

function InvoiceView({ L, q, back }: { L: string; q: string; back: { href: string; label: string } }) {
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
  const idx = usePoll(() => indexer.invoice(id, L).catch((e: unknown) => {
    if (e instanceof Error && e.message.endsWith("HTTP 404")) return null;
    throw e;
  }), 6000, [params.id]);

  const notFound = !valid || (!!chain.error && !chain.data && /Error\(Contract, #1\)/.test(chain.error));
  if (valid && chain.error && !chain.data && !notFound) {
    return (
      <div className="card empty-state">
        <h2>Invoice {params.id}</h2>
        <p className="err">{chain.error}</p>
        <Link className="btn btn-secondary" href="/business">Invoices</Link>
      </div>
    );
  }
  if (notFound) {
    return (
      <div className="card empty-state">
        <h2>Invoice {params.id}: not found</h2>
        <Link className="btn btn-secondary" href="/business">Invoices</Link>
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
          <p className="crumbs"><Link href={back.href}>{back.label}</Link><span aria-hidden>/</span><span>No. {String(id)}</span></p>
          <h1>Invoice {String(id)}</h1>
        </div>
        <div className="ph-actions">
          {c && id > 1n ? <Link className="btn btn-secondary" href={`/invoices/${id - 1n}${q}`} aria-label="Previous invoice">← {String(id - 1n)}</Link> : null}
          {c && id < c.last ? <Link className="btn btn-secondary" href={`/invoices/${id + 1n}${q}`} aria-label="Next invoice">{String(id + 1n)} →</Link> : null}
          <Link className="btn btn-primary" href={payPath}><Icon.Qr /> Pay page</Link>
        </div>
      </header>

      <div className="cols">
        <div className="stack">
          <InvoiceSlip>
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
              <div className="due">{c ? (status === "Open" || status === "Financed" ? (daysLeft > 0 ? `Due ${day(c.inv.due)}` : `Past due ${day(c.inv.due)}`) : `Due ${day(c.inv.due)}`) : ""}</div>
              <div className="bar" style={{ marginTop: 18 }} aria-label={`${progress}% paid`}><span style={{ width: `${progress}%` }} /></div>
            </div>
          </InvoiceSlip>

          <section className="card">
            <div className="card-h"><h2>Timeline</h2></div>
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
              {!timeline.length ? <li className="muted">{idx.error ? `Indexer offline: ${idx.error}` : x === null ? "Not indexed" : "Loading…"}</li> : null}
            </ol>
          </section>
        </div>

        <div className="stack">
          <section className="card">
            <div className="card-h"><h2>Pay</h2></div>
            <div style={{ display: "grid", justifyItems: "center", marginBottom: 16 }}><Qr text={w} size={176} /></div>
            <span className="eyebrow">Address</span>
            <div style={{ margin: "8px 0 14px" }}><Addr value={w} full /></div>
          </section>

          <section className="card">
            <div className="card-h"><h2>Details</h2></div>
            <dl className="kv">
              <dt>Amount</dt><dd>{c ? `${usdc(amount)} USDC` : "…"}</dd>
              <dt>Paid</dt><dd>{x ? `${usdc(paid)} USDC` : "–"}</dd>
              <dt>Outstanding</dt><dd>{x ? `${usdc(BigInt(x.outstanding))} USDC` : "–"}</dd>
              <dt>Payments</dt><dd>{x ? x.payments.length : "–"}</dd>
              <dt>Acknowledged</dt><dd>{c ? (c.inv.acknowledged ? <Pill tone="good">Yes</Pill> : <Pill>No</Pill>) : "…"}</dd>
              <dt>Financed</dt><dd>{c ? (c.inv.ever_financed ? "Yes" : "No") : "…"}</dd>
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
                  <dt>Lender</dt><dd><Addr value={fin.financier} /></dd>
                  <dt>Advance</dt><dd>{usdc(fin.principal)} USDC</dd>
                  <dt>Fee</dt><dd>{usdc(fin.fee)} USDC</dd>
                  <dt>Repaid</dt><dd>{usdc(fin.repaid)} of {usdc(fin.principal + fin.fee)} USDC</dd>
                  <dt>Advance tx</dt><dd><TxLink hash={fin.advancedTx} /></dd>
                  {fin.closedTx ? <><dt>Closing tx</dt><dd><TxLink hash={fin.closedTx} /></dd></> : null}
                </dl>
                <div className="bar" style={{ marginTop: 16 }}><span style={{ width: `${fin.principal + fin.fee > 0n ? Number((fin.repaid * 1000n) / (fin.principal + fin.fee)) / 10 : 0}%` }} /></div>
              </>
            ) : (
              <p className="small muted" style={{ margin: 0 }}>
                {status === "Cancelled" ? "Cancelled" : c?.inv.ever_financed ? "Loading…" : "None"}
              </p>
            )}
          </section>
        </div>
      </div>
    </>
  );
}
