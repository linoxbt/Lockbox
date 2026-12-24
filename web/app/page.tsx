"use client";
// The front page, in the order of a modern finance product page: a centred promise over a star field, the live app
// tilted back beneath it, then the platform, the rules, one real invoice, the steps, the three parties, an advance
// calculator, the proof and the questions. Every number is real: the dashboard and the story read this network's
// lockbox and indexer, the refusals are the contract's own error codes, the checks are the lender desk's own list,
// and the proof figures come from evidence/ (web/lib/proof-data.json, which `pnpm verify` keeps in step).
import Link from "next/link";
import { useMemo, useState, type CSSProperties, type ReactNode } from "react";
import { CHECK_LABELS } from "@lockbox/core";
import { PaymentFlow } from "@/components/flow.tsx";
import { SiteFooter } from "@/components/footer.tsx";
import { Icon } from "@/components/icons.tsx";
import { DashChrome, Stars, TiltFrame, useReveal } from "@/components/landing.tsx";
import { Logo } from "@/components/logo.tsx";
import { SiteMenu } from "@/components/menu.tsx";
import { NetworkSwitch } from "@/components/network.tsx";
import { describe, loadLockState } from "@/components/shell.tsx";
import { Pill, TxLink } from "@/components/ui.tsx";
import { usdc } from "@/lib/chain.ts";
import { CONFIG, explorerContract } from "@/lib/config.ts";
import { financings } from "@/lib/describe.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer, type IndexedEvent, type IndexedInvoice } from "@/lib/indexer.ts";
import { L, loadCore } from "@/lib/lockbox.ts";
import proof from "@/lib/proof-data.json";
import { pickStory, type Story, type StoryStep } from "@/lib/story.ts";
import "./landing.css";

const n = (v: bigint) => Number(v) / 1e7;
const delay = (s: number) => ({ "--d": `${s}s` }) as CSSProperties;

/** Totals for the hero's dashboard, from the indexer's invoices and events. */
function totals(invoices: IndexedInvoice[], events: IndexedEvent[]) {
  const live = invoices.filter((i) => i.status !== "Cancelled");
  const invoiced = live.reduce((t, i) => t + BigInt(i.amount), 0n);
  // The same reconstruction the overview uses (lib/describe.ts), so the two pages always agree.
  const fin = financings(events);
  const advanced = fin.reduce((t, f) => t + f.principal, 0n);
  const owed = fin.reduce((t, f) => t + f.principal + f.fee, 0n);
  const repaid = fin.reduce((t, f) => t + f.repaid, 0n);
  const pays = invoices.flatMap((i) => i.payments).sort((a, b) => (a.eventId < b.eventId ? -1 : 1));
  let run = 0;
  const series = pays.map((p) => (run += n(BigInt(p.amount))));
  const byState = STATES.map((s) => ({ s, v: invoices.filter((i) => i.status === s).length }));
  const latest = [...invoices].sort((a, b) => Number(b.id) - Number(a.id))[0] ?? null;
  return { count: live.length, invoiced, advances: fin.length, advanced, owed, repaid, collected: run, series, byState, latest };
}

export default function Home() {
  const events = usePoll(() => indexer.events(), 20000);
  const invoices = usePoll(() => indexer.invoices(), 20000);
  const health = usePoll(() => indexer.health(), 10000);
  const state = usePoll(loadLockState, 10000);
  const core = usePoll(loadCore, 30000);
  const story = useMemo(
    () => (events.data && invoices.data ? pickStory(events.data, invoices.data) : null),
    [events.data, invoices.data],
  );
  const t = useMemo(() => (events.data && invoices.data ? totals(invoices.data, events.data) : null), [events.data, invoices.data]);
  const loading = !events.data || !invoices.data;
  const d = state.data ? describe(state.data) : null;
  const ledger = health.data?.lastPoll?.latestLedger ?? health.data?.cursorLedger ?? null;
  const net = CONFIG.mainnet ? "mainnet" : "testnet";
  const capBps = core.data?.maxBps ?? 8000;
  const cap = `${capBps / 100}%`;
  useReveal(loading);

  return (
    <div className="l">
      <header className="l-nav">
        <div className="l-nav-in">
          <Link href="/" aria-label="Lockbox home" className="brand"><Logo size={22} /></Link>
          <nav aria-label="Front page">
            <a href="#platform">Platform</a>
            <a href="#how">How it works</a>
            <a href="#proof">Proof</a>
            <a href="#questions">Questions</a>
          </nav>
          <div className="l-nav-right">
            <NetworkSwitch compact />
            <Link className="btn btn-secondary nav-login" href="/financier"><span className="chev">Lender desk</span></Link>
            <Link className="btn btn-primary nav-open" href="/overview"><span className="chev">Open the app</span></Link>
            <SiteMenu />
          </div>
        </div>
      </header>

      <section className="hero">
        <Stars />
        <div className="hero-glow" aria-hidden />
        <div className="l-wrap hero-in">
          <span className="kicker">Invoice financing on Stellar</span>
          <h1>Get paid today for an invoice your client pays next month</h1>
          <p className="hero-sub">A lender advances up to {cap} of the invoice now. Your client&apos;s payment repays the lender first, and the rest is yours.</p>
          <div className="hero-cta">
            <Link className="btn btn-primary btn-lg" href="/business"><span className="chev">Open the business desk</span></Link>
            <Link className="btn btn-secondary btn-lg" href="/proof"><span className="chev">See it on mainnet</span></Link>
          </div>
          <ul className="hero-notes">
            <li><Icon.Check size={14} />Settles in USDC on Stellar</li>
            <li><Icon.Check size={14} />No admin key</li>
            {CONFIG.mainnet ? <li className="warn"><Icon.Shield size={14} />Mainnet: real USDC, unaudited</li> : null}
          </ul>
        </div>
        <div className="l-wrap">
          <TiltFrame>
            <DashChrome net={net}>
              <HeroDash t={t} balance={state.data?.balance ?? null} word={d?.word ?? null} locked={!!d?.locked} />
            </DashChrome>
          </TiltFrame>
        </div>
      </section>

      <section className="built" data-reveal>
        <div className="l-wrap">
          <p>Built on open Stellar infrastructure</p>
          <ul>
            <li>Stellar</li><li>Soroban</li><li>Circle USDC</li><li>Horizon</li><li>Stellar Wallets Kit</li>
          </ul>
        </div>
      </section>

      <section className="sec" id="platform">
        <div className="l-wrap">
          <div className="sec-h split" data-reveal>
            <div>
              <span className="kicker">The platform</span>
              <h2>Everything an invoice advance needs, in one contract</h2>
            </div>
            <Link className="btn btn-secondary" href="/protocol"><span className="chev">Read the protocol</span></Link>
          </div>
          <div className="feat2">
            <article className="fcard" data-reveal>
              <FHead icon={<Icon.Invoice size={18} />} chip="Business" />
              <h3>Every invoice has its own address</h3>
              <p>Clients pay it from any Stellar wallet. The money lands in your lockbox, tagged with the invoice.</p>
              <div className="fvis">
                {t?.latest ? (
                  <div className="frow">
                    <span className="idchip">{t.latest.id}</span>
                    <span className="mono fpath">/pay/{L.slice(0, 6)}…{L.slice(-4)}/{t.latest.id}</span>
                    <b>{usdc(BigInt(t.latest.amount))} USDC</b>
                    <Pill tone={t.latest.paymentStatus === "Paid" ? "good" : t.latest.paymentStatus === "Unpaid" ? "neutral" : "warn"}>{t.latest.paymentStatus}</Pill>
                  </div>
                ) : <div className="frow muted">Reading the latest invoice…</div>}
              </div>
            </article>
            <article className="fcard" data-reveal style={delay(0.08)}>
              <FHead icon={<Icon.Lock size={18} />} chip="Contract" />
              <h3>The lender is repaid first, automatically</h3>
              <p>While an advance is open, every payment into the lockbox goes to the lender until principal and fee are covered.</p>
              <div className="fvis">
                {story ? (
                  <div className="frepay">
                    <div className="top"><span>Invoice {story.invoice}, repaid to the lender</span><b>{usdc(story.repaid)} of {usdc(story.principal + story.fee)} USDC</b></div>
                    <div className="bar"><span style={{ width: `${Math.min(100, (n(story.repaid) / Math.max(1e-9, n(story.principal + story.fee))) * 100)}%` }} /></div>
                  </div>
                ) : <div className="frow muted">{loading ? "Reading the chain…" : "No repaid advance on this network yet."}</div>}
              </div>
            </article>
            <article className="fcard" data-reveal>
              <FHead icon={<Icon.Shield size={18} />} chip="Lender" />
              <h3>Six checks before any advance</h3>
              <p>The lender desk runs them against the chain. Advance stays disabled until every one passes.</p>
              <div className="fvis">
                <ul className="fchecks">
                  {Object.values(CHECK_LABELS).slice(0, 3).map((c) => <li key={c}><span><Icon.Check size={12} /></span>{c}</li>)}
                  <li className="more">and 3 more</li>
                </ul>
              </div>
            </article>
            <article className="fcard" data-reveal style={delay(0.08)}>
              <FHead icon={<Icon.Qr size={18} />} chip="Client" />
              <h3>Anyone can check a pay link</h3>
              <p>The pay page confirms the factory made the lockbox and that it pays in the known USDC, before anyone pays.</p>
              <div className="fvis">
                <div className="fverify">
                  <span className="mono">/pay/{L.slice(0, 6)}…{L.slice(-4)}/1</span>
                  <Pill tone="good">Genuine lockbox</Pill>
                </div>
              </div>
            </article>
          </div>
          <ul className="badges" data-reveal>
            <li><Icon.Shield size={15} />No admin key</li>
            <li><Icon.Lock size={15} />Immutable contracts</li>
            <li><Icon.Check size={15} />{lead("contract-tests")} contract tests</li>
            <li><Icon.Trend size={15} />{proof.ledger.total} mainnet transactions</li>
            <li><Icon.Invoice size={15} />Open source</li>
          </ul>
        </div>
      </section>

      <section className="sec" id="rules">
        <div className="l-wrap">
          <div className="sec-h center" data-reveal>
            <span className="kicker">Guarantees</span>
            <h2>What the contract refuses</h2>
            <p>Rules in the code, not policies. Each one fails the transaction with its own error.</p>
          </div>
          <div className="feat3">
            {RULES.map(([title, code, num], i) => {
              const I = RULE_ICONS[i % RULE_ICONS.length]!;
              return (
                <div key={code} className="rcard" data-reveal style={delay((i % 3) * 0.06)}>
                  <span className="ricon"><I size={18} /></span>
                  <h3>{title}</h3>
                  <code>Error #{num} {code}</code>
                </div>
              );
            })}
          </div>
          <div className="sec-more" data-reveal><Link className="link" href="/protocol">All 19 errors and the order they are checked</Link></div>
        </div>
      </section>

      <section className="sec" id="story">
        <div className="l-wrap">
          <div className="sec-h center" data-reveal>
            <span className="kicker">One real invoice</span>
            <h2>{story ? `Invoice ${story.invoice}, from advance to repayment` : "One invoice, from advance to repayment"}</h2>
            <p>Every step below is a Stellar {net} transaction you can open.</p>
          </div>
          <div className="story" data-reveal>
            <div className="story-flow"><PaymentFlow story={story} loading={loading} /></div>
            <div className="story-side">
              <div className="stiles">
                <div><span>Advance</span><b>{story ? usdc(story.principal) : "…"}</b><em>USDC to the business</em></div>
                <div><span>Fee</span><b>{story ? usdc(story.fee) : "…"}</b><em>agreed up front</em></div>
                <div><span>Repaid first</span><b className="lender">{story ? usdc(story.repaid) : "…"}</b><em>USDC to the lender</em></div>
                <div><span>Kept</span><b className="business">{story ? usdc(story.rest) : "…"}</b><em>USDC for the business</em></div>
              </div>
              <Trail story={story} loading={loading} />
            </div>
          </div>
        </div>
      </section>

      <section className="sec" id="how">
        <div className="l-wrap">
          <div className="sec-h split" data-reveal>
            <div>
              <span className="kicker">How it works</span>
              <h2>Four steps, three signatures</h2>
            </div>
            <Link className="btn btn-secondary" href="/business"><span className="chev">Start with an invoice</span></Link>
          </div>
          <ol className="steps">
            {STEPS.map(([who, title, line], i) => (
              <li key={title} data-reveal style={delay(i * 0.07)}>
                <span className="step-check"><Icon.Check size={14} /></span>
                <span className="step-n">Step {i + 1}</span>
                <b>{title}</b>
                <p>{line}</p>
                <span className={`who ${who}`}>{WHO[who]}</span>
              </li>
            ))}
          </ol>
        </div>
      </section>

      <section className="sec" id="people">
        <div className="l-wrap">
          <div className="sec-h center" data-reveal>
            <span className="kicker">Three parties</span>
            <h2>One contract, three people</h2>
            <p>Each signs only what is theirs to sign. Nobody has to trust anybody to pass money on.</p>
          </div>
          <div className="plans">
            {PEOPLE.map((p, i) => (
              <article key={p.name} className={`plan ${p.tone}${p.tone === "lender" ? " hot" : ""}`} data-reveal style={delay(i * 0.07)}>
                <div className="plan-h"><h3>{p.name}</h3>{p.tone === "lender" ? <span className="hot-chip">Repaid first</span> : null}</div>
                <p className="plan-does">{p.does}</p>
                <div className="plan-gets"><span>Gets</span><b>{p.gets}</b></div>
                <ul>
                  <li className="yes"><Icon.Check size={14} />{p.yes1}</li>
                  <li className="yes"><Icon.Check size={14} />{p.yes2}</li>
                  <li className="no"><Icon.X size={14} />Never has to {p.never}</li>
                </ul>
                <Link className={`btn ${p.tone === "lender" ? "btn-primary" : "btn-secondary"}`} href={p.href}><span className="chev">{p.link}</span></Link>
              </article>
            ))}
          </div>
        </div>
      </section>

      <section className="sec" id="calc">
        <div className="l-wrap">
          <div className="sec-h center" data-reveal>
            <span className="kicker">Work it out</span>
            <h2>What an advance looks like</h2>
            <p>The cap comes from this lockbox. The fee is whatever the business and lender agree.</p>
          </div>
          <Calculator capBps={capBps} />
        </div>
      </section>

      <section className="sec" id="proof">
        <div className="l-wrap">
          <div className="sec-h split" data-reveal>
            <div>
              <span className="kicker">Proof</span>
              <h2>Proven on mainnet with real USDC</h2>
            </div>
            <Link className="btn btn-secondary" href="/proof"><span className="chev">Replay every transaction</span></Link>
          </div>
          <div className="cases">
            {CASES.map(([num, tag, title, href], i) => (
              <Link key={title} href={href} className="case" data-reveal style={delay(i * 0.07)}>
                <span className="case-tag">{tag}</span>
                <b>{num}</b>
                <span className="case-t">{title}</span>
                <span className="case-go chev">Open</span>
              </Link>
            ))}
          </div>
          <p className="sec-note" data-reveal>Every figure is re-checked against the chain by one command, <code>pnpm verify</code>.</p>
          <div className="parts" data-reveal>
            <a href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer"><b>Factory</b><span>One lockbox per business</span></a>
            <a href={explorerContract(L)} target="_blank" rel="noreferrer"><b>Lockbox</b><span>Payments, invoices, the open advance</span></a>
            <a href={explorerContract(CONFIG.usdcSac)} target="_blank" rel="noreferrer"><b>USDC</b><span>Circle&apos;s Stellar asset contract</span></a>
            <Link href="/status"><b>Indexer and keeper</b><span>History from events, repayments on time</span></Link>
          </div>
          <div className="live" data-reveal>
            <span className="live-h"><i className={d ? (d.locked ? "locked" : "unlocked") : ""} />Live on Stellar {net}</span>
            <div><span>State</span><b className={d ? (d.locked ? "locked" : "unlocked") : ""}>{d ? d.word : "…"}</b></div>
            <div><span>In the lockbox</span><b>{state.data ? `${usdc(state.data.balance)} USDC` : "…"}</b></div>
            <div><span>Invoices issued</span><b>{state.data ? state.data.invoices : "…"}</b></div>
            <div><span>Latest ledger</span><b>{ledger ? ledger.toLocaleString("en-US") : health.error ? "offline" : "…"}</b></div>
          </div>
        </div>
      </section>

      <section className="sec" id="questions">
        <div className="l-wrap faq-wrap">
          <div className="sec-h center" data-reveal>
            <span className="kicker">Questions</span>
            <h2>Frequently asked</h2>
          </div>
          <div className="faq" data-reveal>
            {FAQ.map(([q, a]) => (
              <details key={q}><summary>{q}</summary><p>{a}</p></details>
            ))}
          </div>
        </div>
      </section>

      <SiteFooter />
    </div>
  );
}

function FHead({ icon, chip }: { icon: ReactNode; chip: string }) {
  return <div className="fhead"><span className="ficon">{icon}</span><span className="fchip">{chip}</span></div>;
}

const STATES = ["Open", "Financed", "Settled", "Released"] as const;

/** The live numbers inside the hero's dashboard. */
function HeroDash({ t, balance, word, locked }: { t: ReturnType<typeof totals> | null; balance: bigint | null; word: string | null; locked: boolean }) {
  const pct = t && t.owed > 0n ? Math.round((n(t.repaid) / n(t.owed)) * 1000) / 10 : null;
  const rows = t?.byState ?? STATES.map((s) => ({ s, v: 0 }));
  const max = Math.max(1, ...rows.map((b) => b.v));
  return (
    <>
      <div className="dash-tiles">
        <div><span>Invoiced</span><b>{t ? usdc(t.invoiced) : "…"}<small>USDC</small></b><em className="good">{t ? `${t.count} invoices` : "…"}</em></div>
        <div><span>Advanced to the business</span><b>{t ? usdc(t.advanced) : "…"}<small>USDC</small></b><em>{t ? `${t.advances} advances` : "…"}</em></div>
        <div><span>Repaid to lenders</span><b>{t ? usdc(t.repaid) : "…"}<small>USDC</small></b><em className="good">{pct !== null ? `${pct}% of what was owed` : "…"}</em></div>
      </div>
      <div className="dash-grid">
        <div className="dash-panel">
          <div className="dash-ph"><b>USDC received</b><span>{t ? `${t.collected.toLocaleString("en-US", { maximumFractionDigits: 2 })} USDC in total` : "…"}</span></div>
          <Spark values={t?.series ?? []} />
        </div>
        <div className="dash-panel">
          <div className="dash-ph"><b>Invoices by state</b><span className={locked ? "lockedtxt" : "unlockedtxt"}>{word ? `${word}, ${balance !== null ? usdc(balance) : "…"} USDC held` : "…"}</span></div>
          <ul className="dash-bars">
            {rows.map((b) => (
              <li key={b.s} className={b.s.toLowerCase()}>
                <span>{b.s}</span><b>{t ? b.v : "…"}</b>
                <i><em style={{ width: `${(b.v / max) * 100}%` }} /></i>
              </li>
            ))}
          </ul>
        </div>
      </div>
    </>
  );
}

/** A small area line of cumulative USDC received; it draws itself in once. */
function Spark({ values }: { values: number[] }) {
  const W = 520, H = 150, P = 6;
  if (values.length < 2) return <div className="spark spark-empty">{values.length ? "One payment so far" : "Reading payments…"}</div>;
  const max = Math.max(...values);
  const pts = values.map((v, i) => [P + (i / (values.length - 1)) * (W - 2 * P), H - P - (v / max) * (H - 2 * P)] as const);
  const line = pts.map(([x, y], i) => `${i ? "L" : "M"}${x.toFixed(1)} ${y.toFixed(1)}`).join(" ");
  const area = `${line} L${(W - P).toFixed(1)} ${H - P} L${P} ${H - P} Z`;
  const last = pts[pts.length - 1]!;
  return (
    <svg className="spark" viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="none" role="img" aria-label={`Cumulative USDC received, rising to ${max.toFixed(2)} USDC`}>
      <defs>
        <linearGradient id="spark-fill" x1="0" y1="0" x2="0" y2="1"><stop offset="0" stopColor="#3d8ef0" stopOpacity="0.32" /><stop offset="1" stopColor="#3d8ef0" stopOpacity="0" /></linearGradient>
      </defs>
      {[0.25, 0.5, 0.75].map((g) => <line key={g} x1={0} x2={W} y1={H * g} y2={H * g} className="spark-grid" />)}
      <path d={area} fill="url(#spark-fill)" />
      <path d={line} className="spark-line" pathLength={1} />
      <circle cx={last[0]} cy={last[1]} r={4} className="spark-dot" />
    </svg>
  );
}

/** An advance worked out from an invoice amount and an agreed fee, against this lockbox's cap. */
function Calculator({ capBps }: { capBps: number }) {
  const [amount, setAmount] = useState(10000);
  const [feePct, setFeePct] = useState(2);
  const advance = amount * (capBps / 10000);
  const fee = Math.min(advance * (feePct / 100), amount - advance);
  const f = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return (
    <div className="calc" data-reveal>
      <div className="calc-in">
        <label>
          <span className="calc-l">Invoice amount<b>{f(amount)} USDC</b></span>
          <input type="range" min={100} max={50000} step={100} value={amount} onChange={(e) => setAmount(Number(e.target.value))} aria-label="Invoice amount in USDC" />
        </label>
        <label>
          <span className="calc-l">Lender&apos;s fee<b>{feePct.toFixed(1)}% of the advance</b></span>
          <input type="range" min={0} max={5} step={0.5} value={feePct} onChange={(e) => setFeePct(Number(e.target.value))} aria-label="Lender's fee as a percentage of the advance" />
        </label>
        <p className="calc-note">Network fees are paid separately, in XLM. The contract also refuses an advance plus fee above the invoice.</p>
      </div>
      <dl className="calc-out">
        <div className="big"><dt>Advance today, up to {capBps / 100}%</dt><dd className="business">{f(advance)} <small>USDC</small></dd></div>
        <div><dt>Lender&apos;s fee</dt><dd>{f(fee)} USDC</dd></div>
        <div><dt>Repaid to the lender first, from the client&apos;s payment</dt><dd className="lender">{f(advance + fee)} USDC</dd></div>
        <div><dt>Left for the business when the client pays</dt><dd>{f(amount - advance - fee)} USDC</dd></div>
        <div className="sum"><dt>The business receives in all</dt><dd>{f(amount - fee)} USDC</dd></div>
      </dl>
    </div>
  );
}

const RULE_ICONS = [Icon.Lock, Icon.Return, Icon.Check, Icon.Trend, Icon.Clock, Icon.Shield, Icon.Invoice, Icon.Qr, Icon.X];

const WHO = { business: "Business", client: "Client", lender: "Lender", contract: "Contract" } as const;

const STEPS: [keyof typeof WHO, string, string][] = [
  ["business", "Issue the invoice", "It gets its own payment address in your lockbox."],
  ["client", "Client confirms it", "One signature, naming the invoice number."],
  ["lender", "Lender advances", "After six checks, USDC goes straight to the business."],
  ["contract", "Payment repays the lender", "When the client pays, the lender is paid first. The rest is the business's."],
];

const PEOPLE: { name: string; tone: string; does: string; gets: string; yes1: string; yes2: string; never: string; href: string; link: string }[] = [
  { name: "Business", tone: "business", does: "Issues invoices, asks for an advance, withdraws when nothing is owed.", gets: "Cash today, and what the client pays beyond the advance and fee.", yes1: "One lockbox for every invoice", yes2: "Withdraw any time nothing is owed", never: "chase repayments", href: "/business", link: "Business desk" },
  { name: "Lender", tone: "lender", does: "Checks one acknowledged invoice and advances against it for a fixed fee.", gets: "Repaid from the client's payment, before the business.", yes1: "Six on-chain checks first", yes2: "Release an advance at any time", never: "trust the business to pass money on", href: "/financier", link: "Lender desk" },
  { name: "Client", tone: "client", does: "Acknowledges the invoice once, then pays its address.", gets: "A normal invoice, paid from any Stellar wallet or exchange.", yes1: "One confirmation, by invoice number", yes2: "Check any pay link first", never: "know there is an advance", href: "/verify", link: "Verify a pay link" },
];

const RULES: [string, string, number][] = [
  ["The business can't withdraw while an advance is being repaid", "FinancingOpen", 5],
  ["An invoice is never financed twice", "AlreadyFinanced", 4],
  ["No advance before the client confirms the invoice", "NotAcknowledged", 3],
  ["No advance above the cap, or above the invoice with its fee", "AdvanceTooLarge", 6],
  ["No advance on an invoice that is past due", "PastDue", 11],
  ["The lender can only pay the exact terms asked for", "RequestMismatch", 10],
  ["One invoice number, one live invoice", "DuplicateReference", 17],
  ["The client confirms the invoice by its number", "ReferenceMismatch", 18],
  ["The lender can't be the business, the client or the lockbox", "InvalidFinancier", 13],
];

const lead = (id: string) => proof.claims.find((c) => c.id === id)?.claim.match(/\d[\d,]*/)?.[0] ?? "…";

const CASES: [string | number, string, string, string][] = [
  [proof.ledger.total, "Replay", "Mainnet transactions, every one successful", "/proof"],
  [proof.live.summary.signedInVarial, "Live runs", "Real-USDC transactions signed in a real wallet extension", "/proof#runs"],
  [lead("browser-e2e"), "Tests", "Browser steps passing on live testnet, end to end", "/proof#claims"],
];

const FAQ: [string, string][] = [
  ["What if the client pays only part of the invoice?", "Every payment goes to the lender until the advance and fee are covered. Anything after that is the business's."],
  ["What if the client pays late, or never?", "A late payment still repays the lender first. The business can also repay from its own wallet, and the lender can release the advance."],
  ["Can the business take the money out first?", "No. Withdrawals are locked while an advance is requested or being repaid (FinancingOpen)."],
  ["Who triggers the repayment?", "Anyone can. The hosted keeper does it right after each payment, but no permission is needed."],
  ["How does a client know a pay link is real?", "The pay page checks that the factory created the lockbox and that it pays in the known USDC. Any link can be checked on the Verify page."],
  ["What does it cost?", "Stellar network fees, paid in XLM, plus the fee the business and lender agree for each advance."],
  ["Is it audited?", "Not yet. The contracts are tested and proven live, but unaudited. Start with small amounts."],
];

const WHEN = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";

/** The real invoice's transactions, one per line. */
function Trail({ story, loading }: { story: Story | null; loading: boolean }) {
  if (!story) {
    return <p className="trail-empty muted">{loading ? "Reading the chain…" : "No advance on this network has been repaid by its client yet."}</p>;
  }
  return (
    <div className="trail-box">
      <ol className="trail">
        {story.steps.map((st, i) => {
          const [label, tone] = describeStep(st);
          return (
            <li key={`${st.key}-${st.tx}-${i}`}>
              <span className={`trail-dot ${tone}`} />
              <span className="trail-t">{label}</span>
              <span className="trail-a">{st.amount !== null ? `${usdc(st.amount)} USDC` : ""}</span>
              <span className="trail-w muted" suppressHydrationWarning>{WHEN(st.at)}</span>
              <TxLink hash={st.tx} />
            </li>
          );
        })}
      </ol>
      <Link className="link" href={`/invoices/${story.invoice}`}>Full history of invoice {story.invoice}</Link>
    </div>
  );
}

function describeStep(st: StoryStep): [string, string] {
  switch (st.key) {
    case "created": return ["Invoice issued", ""];
    case "acknowledged": return ["Client confirms it", ""];
    case "requested": return ["Advance requested", ""];
    case "advanced": return ["Lender advances", "lender"];
    case "paid": return ["Client pays", ""];
    case "swept": return ["Lender repaid first", "lender"];
    case "settled": return ["Settled", "good"];
    case "withdrawn": return ["Business keeps the rest", "business"];
  }
}
