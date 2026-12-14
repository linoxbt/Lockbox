"use client";
// The front page. The "app preview" frame is live: it reads this deployment's
// lockbox from the chain and its recent events from the indexer.
import Link from "next/link";
import type { ReactNode } from "react";
import { Icon } from "@/components/icons.tsx";
import { Brand, SyncChip } from "@/components/shell.tsx";
import { Pill, short, TxLink } from "@/components/ui.tsx";
import { read, usdc, usdcBalance, type Financing, type Request } from "@/lib/chain.ts";
import { CONFIG, explorerContract } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer, type IndexedEvent } from "@/lib/indexer.ts";

const L = CONFIG.lockbox;

const EVENT: Record<string, { label: string; tone: "neutral" | "good" | "warn" | "info" | "bad"; amount?: (d: Record<string, string>) => string | undefined }> = {
  invoice_created: { label: "Invoice issued", tone: "neutral", amount: (d) => d.amount },
  acknowledged: { label: "Acknowledged by client", tone: "neutral" },
  invoice_cancelled: { label: "Invoice cancelled", tone: "bad" },
  advance_requested: { label: "Advance requested", tone: "warn", amount: (d) => d.principal },
  request_revoked: { label: "Request revoked", tone: "neutral" },
  advanced: { label: "Advance paid out", tone: "info", amount: (d) => d.principal },
  swept: { label: "Swept to financier", tone: "good", amount: (d) => d.repaid },
  repaid: { label: "Repaid by business", tone: "good", amount: (d) => d.amount },
  settled: { label: "Financing settled", tone: "good" },
  released: { label: "Released by financier", tone: "warn", amount: (d) => d.repaid },
  withdrawn: { label: "Withdrawn by business", tone: "neutral", amount: (d) => d.amount },
};

export default function Home() {
  return (
    <div className="mk">
      <header className="mk-nav">
        <Brand />
        <nav>
          <a href="#how">How it works</a>
          <a href="#roles">Who it&apos;s for</a>
          <a href="#deployment">Contracts</a>
        </nav>
        <Link className="btn btn-primary" href="/business">Open the desk <Icon.Arrow size={15} /></Link>
      </header>

      <section className="mk-hero">
        <span className="chip-new"><b>NEW</b> Muxed contract addresses (CAP-67) on Stellar testnet</span>
        <h1>Invoice finance that&apos;s <span className="hl">repaid first</span>, by design.</h1>
        <p className="lede">
          The client pays a normal Stellar address. The lender is repaid from that address before the business can
          touch the money.
        </p>
        <div className="mk-cta">
          <Link className="btn btn-primary btn-lg" href="/business">Issue an invoice <span className="arrow"><Icon.Arrow size={16} /></span></Link>
          <Link className="btn btn-secondary btn-lg" href="/financier">Review an advance</Link>
        </div>
        <div className="mk-roles">
          <span className="avatars"><span className="avatar">BU</span><span className="avatar amber">FI</span><span className="avatar ink">CL</span></span>
          One contract between a business, its financier and its clients.
        </div>
      </section>

      <LivePreview />
      <p className="frame-note">Live: this deployment&apos;s lockbox on Stellar testnet, read from the chain and the indexer.</p>

      <section className="mk-sec center" id="how">
        <span className="eyebrow">How it works</span>
        <h2>Four steps, one payment address.</h2>
        <p className="lede">Every invoice gets its own address, <code>W(lockbox, invoice id)</code>. Whatever arrives there lands in the business&apos;s lockbox contract.</p>
        <div className="steps">
          <Step n="01" icon={<Icon.Invoice size={18} />} title="Invoice">
            The business issues an invoice. The client gets a pay link with a QR code and a normal address.
          </Step>
          <Step n="02" icon={<Icon.Check size={18} />} title="Acknowledge">
            The client confirms on-chain that the invoice is owed. Only acknowledged invoices can be financed.
          </Step>
          <Step n="03" icon={<Icon.Bank size={18} />} title="Advance">
            The business asks for an advance; the financier runs the pre-advance checklist and pays out.
          </Step>
          <Step n="04" icon={<Icon.Return size={18} />} title="Repaid by sweep">
            The client pays as usual. While the advance is open, every inflow is swept to the financier first.
          </Step>
        </div>
      </section>

      <section className="mk-sec">
        <span className="eyebrow">The rule</span>
        <p className="statement">
          While a financing is open, the business can&apos;t withdraw. <span className="soft">Not by policy or by a
          promise in a contract on paper: the lockbox simply refuses, with error <code>FinancingOpen</code>, until the
          financier has been paid principal plus fee or releases it.</span>
        </p>
      </section>

      <section className="mk-sec center" id="roles">
        <span className="eyebrow">Who it&apos;s for</span>
        <h2>Three desks, one ledger.</h2>
        <div className="roles">
          <Role who="BU" tone="" title="Business" href="/business" cta="Open the invoice desk">
            <p>Get paid early on invoices your clients have already confirmed.</p>
            <ul>
              <li>Issue invoices with their own pay links</li>
              <li>Request an advance on one, naming the terms</li>
              <li>Withdraw whatever isn&apos;t owed to a financier</li>
            </ul>
          </Role>
          <Role who="FI" tone="amber" title="Financier" href="/financier" cta="Open the financier desk">
            <p>Lend against an invoice whose payments can&apos;t be diverted.</p>
            <ul>
              <li>Check the invoice, debtor and payment history first</li>
              <li>Advance only when every check passes</li>
              <li>Watch repayments arrive by sweep, event by event</li>
            </ul>
          </Role>
          <Role who="CL" tone="ink" title="Client" cta="Open a pay link from an invoice">
            <p>Pay an ordinary Stellar address. Nothing new to learn.</p>
            <ul>
              <li>Acknowledge the invoice in one signature</li>
              <li>Pay from any wallet or exchange that sends USDC</li>
              <li>A forged lockbox shows a &quot;Don&apos;t pay&quot; warning</li>
            </ul>
          </Role>
        </div>
      </section>

      <section className="deploy" id="deployment">
        <span className="eyebrow">Deployment · Stellar testnet</span>
        <div className="card" style={{ marginTop: 12 }}>
          <dl><dt className="eyebrow">Lockbox</dt><dd><a href={explorerContract(L)} target="_blank" rel="noreferrer">{L}</a></dd></dl>
          <dl><dt className="eyebrow">Factory</dt><dd><a href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">{CONFIG.factory}</a></dd></dl>
          <dl><dt className="eyebrow">USDC (SAC)</dt><dd>{CONFIG.usdcSac}</dd></dl>
        </div>
      </section>
      <footer className="mk-foot">Lockbox · testnet only · no mainnet assets, ever.</footer>
    </div>
  );
}

function Step({ n, icon, title, children }: { n: string; icon: ReactNode; title: string; children: ReactNode }) {
  return (
    <div className="step">
      <div style={{ display: "flex", justifyContent: "space-between", alignItems: "center" }}>
        <span className="n">{n}</span><span style={{ color: "var(--brand)" }}>{icon}</span>
      </div>
      <h3>{title}</h3>
      <p>{children}</p>
    </div>
  );
}

function Role({ who, tone, title, href, cta, children }: { who: string; tone: string; title: string; href?: string; cta: string; children: ReactNode }) {
  return (
    <div className="role">
      <span className={`avatar ${tone}`}>{who}</span>
      <h3>{title}</h3>
      {children}
      {href ? <Link className="btn btn-secondary" href={href}>{cta} <Icon.Arrow size={14} /></Link> : <span className="muted small" style={{ marginTop: "auto" }}>{cta}</span>}
    </div>
  );
}

function LivePreview() {
  const chain = usePoll(async () => {
    const [balance, nextId, active, request, owed] = await Promise.all([
      usdcBalance(L),
      read<bigint>(L, "next_id"),
      read<Financing | undefined>(L, "get_active"),
      read<Request | undefined>(L, "get_request"),
      read<bigint>(L, "owed"),
    ]);
    return { balance, invoices: Number(nextId) - 1, active: active ?? null, request: request ?? null, owed: BigInt(owed) };
  }, 8000);
  const events = usePoll(() => indexer.events(), 8000);
  const c = chain.data;
  const recent: IndexedEvent[] = (events.data ?? []).filter((e) => EVENT[e.name]).slice(-6).reverse();
  const locked = !!c?.active || !!c?.request;

  return (
    <div className="frame">
      <div className="frame-bar">
        <span className="dots"><i /><i /><i /></span>
        <span>lockbox / <b>{short(L, 4)}</b> / overview</span>
        <SyncChip />
      </div>
      <div className="frame-body">
        <div className="stats">
          <div className="stat dark">
            <div className="label">{locked ? <Icon.Lock size={14} /> : <Icon.Unlock size={14} />} Lockbox balance</div>
            <div className="value">{c ? usdc(c.balance) : "…"} <small>USDC</small></div>
            <div className="sub">{!c ? "…" : c.active ? "locked: repays the financier first" : c.request ? "locked: an advance is requested" : "the business can withdraw it"}</div>
          </div>
          <div className="stat">
            <div className="label"><Icon.Invoice size={14} /> Invoices issued</div>
            <div className="value">{c ? c.invoices : "…"}</div>
            <div className="sub">each with its own address</div>
          </div>
          <div className="stat">
            <div className="label"><Icon.Bank size={14} /> Financing</div>
            <div className="value">{!c ? "…" : c.active ? <>{usdc(c.owed)} <small>owed</small></> : c.request ? "Requested" : "None open"}</div>
            <div className="sub">{!c ? "…" : c.active ? `invoice ${c.active.invoice_id}` : c.request ? `invoice ${c.request.invoice_id}, ${usdc(BigInt(c.request.principal))} USDC` : "payments go to the business"}</div>
          </div>
          <div className="stat">
            <div className="label"><Icon.Shield size={14} /> Withdrawals</div>
            <div className="value">{!c ? "…" : locked ? "Blocked" : "Open"}</div>
            <div className="sub">{locked ? (c?.active ? "error FinancingOpen" : "error RequestPending") : "nothing owed to a financier"}</div>
          </div>
        </div>
        <div className="frame-cols">
          <div className="card">
            <div className="card-h"><h2>Recent activity</h2><span className="eyebrow">contract events</span></div>
            <div className="table-wrap">
              <table>
                <tbody>
                  {recent.map((e) => {
                    const ev = EVENT[e.name]!;
                    const amt = ev.amount?.(e.data);
                    return (
                      <tr key={e.eventId}>
                        <td><span className="idchip">{e.invoiceId ?? "–"}</span></td>
                        <td><Pill tone={ev.tone}>{ev.label}</Pill></td>
                        <td className="num cell-main">{amt && BigInt(amt) > 0n ? usdc(BigInt(amt)) : ""}</td>
                        <td className="num"><TxLink hash={e.txHash} /></td>
                      </tr>
                    );
                  })}
                  {!recent.length ? <tr><td className="muted">{events.error ? "The indexer isn't running (pnpm indexer)." : "No events yet."}</td></tr> : null}
                </tbody>
              </table>
            </div>
          </div>
          <div className="card">
            <div className="card-h"><h2>Where the next payment goes</h2></div>
            {c?.active ? (
              <>
                <div className="big-amount">{usdc(c.owed)}<small>USDC to the financier first</small></div>
                <div className="bar-row" style={{ marginTop: 12 }}>
                  <div className="bar"><span style={{ width: `${pct(BigInt(c.active.repaid), BigInt(c.active.principal) + BigInt(c.active.fee))}%` }} /></div>
                </div>
                <p className="muted small" style={{ marginTop: 10 }}>
                  Invoice {String(c.active.invoice_id)} is financed. Anything paid into the lockbox is swept to the
                  financier until principal plus fee is covered; only then can the business withdraw.
                </p>
              </>
            ) : (
              <>
                <div className="big-amount">Business<small>no financing open</small></div>
                <p className="muted small" style={{ marginTop: 10 }}>
                  With no advance outstanding, payments into the lockbox belong to the business. Once a financier
                  advances against an invoice, the same addresses start repaying them first.
                </p>
              </>
            )}
            <div className="rule">
              <span className="eyebrow">Same address throughout</span>
              The client never changes how they pay. The lockbox decides who the money belongs to.
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

const pct = (part: bigint, whole: bigint) => (whole > 0n ? Math.min(100, Number((part * 1000n) / whole) / 10) : 0);
