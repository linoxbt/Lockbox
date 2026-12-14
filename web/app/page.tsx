"use client";
// The front page. The seal and the route below it are live: they read this
// deployment's lockbox from the chain and its recent events from the indexer.
import Link from "next/link";
import type { ReactNode } from "react";
import { toW } from "@lockbox/core";
import { Microprint, Rosette, Seal } from "@/components/guilloche.tsx";
import { Icon } from "@/components/icons.tsx";
import { Brand, describe, loadLockState, SyncChip, type LockState } from "@/components/shell.tsx";
import { Addr, Pill, TxLink } from "@/components/ui.tsx";
import { usdc } from "@/lib/chain.ts";
import { CONFIG, explorerContract } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer, type IndexedEvent } from "@/lib/indexer.ts";

const L = CONFIG.lockbox;

const EVENT: Record<string, { label: string; tone: "neutral" | "good" | "warn" | "info" | "bad"; amount?: (d: Record<string, string>) => string | undefined }> = {
  invoice_created: { label: "Invoice issued", tone: "neutral", amount: (d) => d.amount },
  acknowledged: { label: "Acknowledged by the client", tone: "neutral" },
  invoice_cancelled: { label: "Invoice cancelled", tone: "bad" },
  advance_requested: { label: "Advance requested", tone: "warn", amount: (d) => d.principal },
  request_revoked: { label: "Request withdrawn", tone: "neutral" },
  advanced: { label: "Advance paid to the business", tone: "info", amount: (d) => d.principal },
  swept: { label: "Swept to the financier", tone: "good", amount: (d) => d.repaid },
  repaid: { label: "Repaid by the business", tone: "good", amount: (d) => d.amount },
  settled: { label: "Financing settled", tone: "good" },
  released: { label: "Released by the financier", tone: "warn", amount: (d) => d.repaid },
  withdrawn: { label: "Withdrawn by the business", tone: "neutral", amount: (d) => d.amount },
};

export default function Home() {
  const st = usePoll(loadLockState, 8000);
  const s = st.data;
  const d = s ? describe(s) : null;
  const micro = `LOCKBOX CONTRACT ${L}   STELLAR TESTNET   USDC   `;

  return (
    <div>
      <section className="hero">
        <div className="hero-nav">
          <Brand />
          <nav>
            <a href="#route">Where payments go</a>
            <a href="#steps">How an advance works</a>
            <a href="#desks">Desks</a>
          </nav>
          <Link className="btn btn-primary" href="/business">Open the app</Link>
        </div>
        <div className="hero-in">
          <div>
            <h1>The client pays a normal Stellar address.</h1>
            <p className="second">The lender is repaid from that address before the business can touch the money.</p>
            <div className="hero-cta">
              <Link className="btn btn-primary btn-lg" href="/business">Issue an invoice</Link>
              <Link className="btn btn-ghost btn-lg" href="/financier">Review an advance</Link>
            </div>
          </div>
          <div className="hero-seal">
            <Rosette size={460} color="rgba(159, 176, 255, 0.5)">
              <Microprint size={460} text={micro + micro} color="rgba(170, 182, 240, 0.75)" />
              <div className={`seal-core${d?.locked ? " locked" : ""}`}>
                <div>
                  {d?.locked ? <Icon.Lock size={22} /> : <Icon.Unlock size={22} />}
                  <b>{d ? d.word : "Reading"}</b>
                  <span>{!s ? "the chain" : s.active ? "repaying the financier first" : s.request ? "an advance is requested" : "payments go to the business"}</span>
                </div>
              </div>
            </Rosette>
          </div>
        </div>
      </section>

      <section className="sec" id="route">
        <h2>Where the next payment goes</h2>
        <p className="lede">Read live from the demo lockbox on Stellar testnet. <SyncChip /></p>
        <Route s={s ?? null} />
        <Ledger />
      </section>

      <section className="sec" id="steps">
        <h2>How an advance works</h2>
        <ol className="sequence">
          <Step n="1" title="Invoice">
            The business issues an invoice. The client gets a pay link with its own address and a QR code.
          </Step>
          <Step n="2" title="Acknowledge">
            The client confirms on-chain that the invoice is owed. Only acknowledged invoices can be financed.
          </Step>
          <Step n="3" title="Advance">
            The business names a financier and terms. The financier runs the pre-advance checks and pays out.
          </Step>
          <Step n="4" title="Repaid by sweep">
            The client pays as usual. Until the advance plus fee is covered, every payment is swept to the financier.
          </Step>
        </ol>
      </section>

      <section className="lock-rule">
        <div className="lock-rule-in">
          <span className="err-code">Error #5 FinancingOpen</span>
          <p>
            While an advance is open, the business cannot withdraw. Not by policy or promise: the contract refuses the
            call until the financier has been repaid or releases the financing.
          </p>
        </div>
      </section>

      <section className="sec" id="desks">
        <h2>One contract, three desks</h2>
        <div className="desks">
          <Desk title="Business" href="/business" cta="Open the invoice desk">
            <p>Get paid early on invoices your clients have already confirmed.</p>
            <ul>
              <li>Issue invoices with their own pay links</li>
              <li>Request an advance on one, naming the terms</li>
              <li>Withdraw whatever isn&apos;t owed to a financier</li>
            </ul>
          </Desk>
          <Desk title="Financier" href="/financier" cta="Open the financier desk">
            <p>Lend against an invoice whose payments can&apos;t be diverted.</p>
            <ul>
              <li>Check the invoice, the client and the payment history</li>
              <li>Advance only when every check passes</li>
              <li>Watch repayments arrive as the keeper sweeps them</li>
            </ul>
          </Desk>
          <Desk title="Client" cta="Opened from the pay link on an invoice">
            <p>Pay an ordinary Stellar address. Nothing new to learn.</p>
            <ul>
              <li>Acknowledge the invoice with one signature</li>
              <li>Pay from any wallet or exchange that sends USDC</li>
              <li>A forged lockbox shows a warning not to pay</li>
            </ul>
          </Desk>
        </div>
      </section>

      <footer className="foot" id="contracts">
        <div className="foot-in">
          <div>
            <Brand />
            <p>Testnet only. No mainnet assets, ever.</p>
          </div>
          <dl>
            <dt>Lockbox</dt><dd><a href={explorerContract(L)} target="_blank" rel="noreferrer">{L}</a></dd>
            <dt>Factory</dt><dd><a href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">{CONFIG.factory}</a></dd>
            <dt>USDC</dt><dd>{CONFIG.usdcSac}</dd>
          </dl>
        </div>
      </footer>
    </div>
  );
}

function Route({ s }: { s: LockState | null }) {
  const last = s && s.invoices > 0 ? BigInt(s.invoices) : null;
  const active = !!s?.active;
  const pending = !active && !!s?.request;
  return (
    <>
      <div className="route">
        <div className="node">
          <div className="k">The client pays</div>
          <div className="v">Any Stellar wallet</div>
        </div>
        <div className="wire" />
        <div className="node">
          <div className="k">To the invoice&apos;s own address</div>
          <div className="v">{last ? `Invoice ${last}` : "…"}</div>
          {last ? <Addr value={toW(L, last)} /> : null}
        </div>
        <div className="wire" />
        <div className="node vault">
          <Seal size={26} />
          <div className="k">Which lands in the lockbox</div>
          <div className="v">{s ? usdc(s.balance) : "…"} <span className="muted" style={{ fontSize: 15 }}>USDC</span></div>
        </div>
        <div className="split">
          <div className={`leg brass ${active ? "on" : "off"}`}>
            <div className={`wire ${active ? "brass" : "idle"}`} />
            <div className="node">
              <div className="k">First, the financier</div>
              <div className="v">{active ? `${usdc(s!.owed)} USDC still owed` : pending ? "Once the advance is paid" : "Only while an advance is open"}</div>
            </div>
          </div>
          <div className={`leg ${!active && !pending && s ? "on" : "off"}`}>
            <div className={`wire ${!active && !pending && s ? "" : "idle"}`} />
            <div className="node">
              <div className="k">Then, the business</div>
              <div className="v">{active ? "After the financier is repaid" : pending ? "Held while the request is open" : "Free to withdraw"}</div>
            </div>
          </div>
        </div>
      </div>
      <p className="route-note">
        The same address works before, during and after an advance. The lockbox, not the client, decides whose money it is.
      </p>
    </>
  );
}

function Ledger() {
  const events = usePoll(() => indexer.events(), 8000);
  const recent: IndexedEvent[] = (events.data ?? []).filter((e) => EVENT[e.name]).slice(-6).reverse();
  return (
    <div className="card events">
      <div className="card-h"><h2>Latest from the lockbox</h2><span className="eyebrow">Contract events, newest first</span></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Invoice</th><th>What happened</th><th className="num">USDC</th><th className="num">Transaction</th></tr></thead>
          <tbody>
            {recent.map((e) => {
              const ev = EVENT[e.name]!;
              const amt = ev.amount?.(e.data);
              return (
                <tr key={e.eventId}>
                  <td>{e.invoiceId ? <span className="idchip">{e.invoiceId}</span> : <span className="muted">none</span>}</td>
                  <td><Pill tone={ev.tone}>{ev.label}</Pill></td>
                  <td className="num cell-main">{amt && BigInt(amt) > 0n ? usdc(BigInt(amt)) : ""}</td>
                  <td className="num"><TxLink hash={e.txHash} /></td>
                </tr>
              );
            })}
            {!recent.length ? <tr><td colSpan={4} className="muted">{events.error ? "The indexer isn't reachable right now." : "No events yet."}</td></tr> : null}
          </tbody>
        </table>
      </div>
    </div>
  );
}

function Step({ n, title, children }: { n: string; title: string; children: ReactNode }) {
  return (
    <li>
      <span className="n">{n}</span>
      <h3>{title}</h3>
      <p>{children}</p>
    </li>
  );
}

function Desk({ title, href, cta, children }: { title: string; href?: string; cta: string; children: ReactNode }) {
  return (
    <div className="desk">
      <h3>{title}</h3>
      {children}
      {href ? <Link className="btn btn-secondary" href={href}>{cta}</Link> : <span className="muted small">{cta}</span>}
    </div>
  );
}
