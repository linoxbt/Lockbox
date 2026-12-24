"use client";
// The front page. Every section shows something real rather than describing it: one real invoice from this network
// (the payment order animates where its money went, the ledger lists the transactions that moved it), the lockbox's
// live state and advance cap, the contract's own refusal codes, the lender's checklist as the lender desk runs it, and
// the verified numbers from evidence/ (web/lib/proof-data.json, which `pnpm verify` keeps in step). Copy stays short:
// the protocol page has the full rules.
import Link from "next/link";
import { useMemo } from "react";
import { CHECK_LABELS } from "@lockbox/core";
import { PaymentFlow } from "@/components/flow.tsx";
import { Logo } from "@/components/logo.tsx";
import { SiteMenu } from "@/components/menu.tsx";
import { NetworkSwitch } from "@/components/network.tsx";
import { describe, loadLockState } from "@/components/shell.tsx";
import { TxLink } from "@/components/ui.tsx";
import { usdc } from "@/lib/chain.ts";
import { CONFIG, explorerContract } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";
import { L, loadCore } from "@/lib/lockbox.ts";
import proof from "@/lib/proof-data.json";
import { pickStory, type Story, type StoryStep } from "@/lib/story.ts";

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
  const loading = !events.data || !invoices.data;
  const d = state.data ? describe(state.data) : null;
  const ledger = health.data?.lastPoll?.latestLedger ?? health.data?.cursorLedger ?? null;
  const net = CONFIG.mainnet ? "mainnet" : "testnet";
  const cap = core.data ? `${core.data.maxBps / 100}%` : "…";

  return (
    <div className="l">
      <header className="l-nav">
        <div className="l-nav-in">
          <Link href="/" aria-label="Lockbox home" className="brand"><Logo size={24} /></Link>
          <nav aria-label="Front page">
            <a href="#how">How it works</a>
            <a href="#rules">Guarantees</a>
            <a href="#proof">Proof</a>
            <a href="#questions">Questions</a>
          </nav>
          <div className="l-nav-right">
            <NetworkSwitch compact />
            <Link className="cta cta-light" href="/business">Open the app</Link>
            <SiteMenu />
          </div>
        </div>
      </header>

      <section className="l-hero">
        <div className="l-wrap l-hero-in">
          <div>
            <h1>Get paid today for an invoice your client pays next month.</h1>
            <p className="lead">The lender is repaid from your client&apos;s payment. The rest is yours.</p>
            <div className="row">
              <Link className="cta cta-light btn-lg" href="/business">Open the business desk</Link>
              <Link className="cta cta-dark btn-lg" href="/proof">See the proof</Link>
            </div>
            {CONFIG.mainnet ? <p className="note">Mainnet: real USDC, unaudited contracts.</p> : null}
          </div>
          <PaymentFlow story={story} loading={loading} />
        </div>
        <div className="l-wrap">
          <dl className="facts">
            <div><dt>Advance</dt><dd>up to {cap} of the invoice</dd></div>
            <div><dt>Repayment</dt><dd>out of the client&apos;s payment, first</dd></div>
            <div><dt>Settlement</dt><dd>USDC on Stellar, in seconds</dd></div>
            <div><dt>Control</dt><dd>no admin key, contracts can&apos;t be changed</dd></div>
          </dl>
        </div>
      </section>

      <section className="l-sec">
        <div className="l-wrap l-split">
          <div>
            <h2>An invoice is money you can&apos;t spend yet.</h2>
            <p className="intro">Lockbox turns it into cash on the day you send it, with a repayment that runs itself.</p>
          </div>
          <Timeline />
        </div>
      </section>

      <section className="l-sec" id="how">
        <div className="l-wrap">
          <h2>How it works</h2>
          <ol className="steps4">
            {STEPS.map(([who, title, line], i) => (
              <li key={title} className={who}>
                <span className="n">{i + 1}</span>
                <span className="who">{WHO[who]}</span>
                <b>{title}</b>
                <p>{line}</p>
              </li>
            ))}
          </ol>
          <div className="l-split trail-row">
            <div>
              <h3 className="h3">{story ? `Invoice ${story.invoice}, on chain` : "One invoice, start to finish"}</h3>
              <p className="intro small-intro">Every step is a Stellar transaction you can open.</p>
            </div>
            <Trail story={story} />
          </div>
        </div>
      </section>

      <section className="l-sec" id="people">
        <div className="l-wrap">
          <h2>Three parties, one contract</h2>
          <div className="people">
            {PEOPLE.map((p) => (
              <div key={p.name} className={`person ${p.tone}`}>
                <h3><i aria-hidden />{p.name}</h3>
                <dl className="person-dl">
                  <dt>Does</dt><dd>{p.does}</dd>
                  <dt>Gets</dt><dd>{p.gets}</dd>
                  <dt>Never has to</dt><dd>{p.never}</dd>
                </dl>
                {p.href ? <Link href={p.href}>{p.link}</Link> : <span className="muted small">{p.link}</span>}
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="l-sec" id="rules">
        <div className="l-wrap">
          <h2>What the contract refuses</h2>
          <p className="intro">These are rules in the code, not policies. Each one fails the transaction with its own error.</p>
          <dl className="rules rules-3">
            {RULES.map(([title, code, n]) => (
              <div key={code}>
                <dt>{title}</dt>
                <dd><code>Error #{n} {code}</code></dd>
              </div>
            ))}
          </dl>
          <div className="mini-links"><Link href="/protocol">All 19 errors and the order they are checked</Link></div>
        </div>
      </section>

      <section className="l-sec" id="lender">
        <div className="l-wrap l-split">
          <div>
            <h2>Before a lender pays, six checks</h2>
            <p className="intro">The lender desk runs them against the chain. The Advance button stays disabled until all six pass.</p>
            <div className="row l-row"><Link className="cta cta-dark" href="/financier">Open the lender desk</Link><Link className="link" href="/verify">Check a pay link</Link></div>
          </div>
          <ol className="checks">
            {(Object.keys(CHECK_LABELS) as (keyof typeof CHECK_LABELS)[]).map((k) => (
              <li key={k}><span className="tick" aria-hidden>✓</span>{CHECK_LABELS[k]}</li>
            ))}
          </ol>
        </div>
      </section>

      <section className="l-sec" id="compare">
        <div className="l-wrap">
          <h2>What changes</h2>
          <div className="compare" role="table" aria-label="A typical invoice advance compared with Lockbox">
            <div className="compare-h" role="row"><span role="columnheader" /><span role="columnheader">A typical invoice advance</span><span role="columnheader">Lockbox</span></div>
            {COMPARE.map(([row, before, after]) => (
              <div key={row} className="compare-r" role="row">
                <span role="rowheader">{row}</span><span role="cell">{before}</span><span role="cell"><b>{after}</b></span>
              </div>
            ))}
          </div>
        </div>
      </section>

      <section className="l-sec" id="proof">
        <div className="l-wrap">
          <h2>Proven on mainnet with real USDC</h2>
          <p className="intro">Every number here is re-checked against the chain by one command, <code>pnpm verify</code>.</p>
          <div className="proofnums">
            {PROOF.map(([n, label]) => (
              <div key={label}><b>{n}</b><span>{label}</span></div>
            ))}
          </div>
          <div className="mini-links"><Link href="/proof">Replay every transaction</Link><a href={proof.repo} target="_blank" rel="noreferrer">Source and evidence</a></div>
        </div>
      </section>

      <section className="l-sec" id="parts">
        <div className="l-wrap">
          <h2>Under the hood</h2>
          <div className="parts">
            <div><b>Factory contract</b><p>Deploys one lockbox per business and vouches for it.</p><a href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">View contract</a></div>
            <div><b>Lockbox contract</b><p>Holds the payments, the invoices and the one open advance.</p><a href={explorerContract(L)} target="_blank" rel="noreferrer">View contract</a></div>
            <div><b>USDC on Stellar</b><p>Circle&apos;s USDC, moved by its Stellar asset contract.</p><a href={explorerContract(CONFIG.usdcSac)} target="_blank" rel="noreferrer">View contract</a></div>
            <div><b>Indexer and keeper</b><p>Rebuild history from chain events and trigger each repayment.</p><Link href="/status">System status</Link></div>
          </div>
        </div>
      </section>

      <section className="l-sec">
        <div className="l-wrap">
          <h2>Live on Stellar {net}</h2>
          <div className="now">
            <div><span>State</span><b className={d ? (d.locked ? "locked" : "unlocked") : ""}>{d ? d.word : "…"}</b></div>
            <div><span>In the lockbox</span><b>{state.data ? `${usdc(state.data.balance)} USDC` : "…"}</b></div>
            <div><span>Invoices issued</span><b>{state.data ? state.data.invoices : "…"}</b></div>
            <div><span>Latest ledger</span><b>{ledger ? ledger.toLocaleString("en-US") : health.error ? "offline" : "…"}</b></div>
          </div>
          {d ? <p className="now-line">{d.text}</p> : null}
          <div className="mini-links"><Link href="/overview">Overview</Link><Link href="/activity">All activity</Link><Link href="/status">System status</Link></div>
        </div>
      </section>

      <section className="l-sec" id="questions">
        <div className="l-wrap l-split">
          <h2>Questions</h2>
          <div className="faq">
            {FAQ.map(([q, a]) => (
              <details key={q}><summary>{q}</summary><p>{a}</p></details>
            ))}
          </div>
        </div>
      </section>

      <section className="l-end">
        <div className="l-wrap l-end-in">
          <h2>Send an invoice. Get paid today.</h2>
          <div className="row">
            <Link className="cta cta-light btn-lg" href="/business">Open the business desk</Link>
            <Link className="cta cta-dark btn-lg" href="/financier">Lend against invoices</Link>
          </div>
        </div>
      </section>

      <footer className="l-foot">
        <div className="l-wrap">
          <div className="l-foot-top">
            <div>
              <Logo size={22} />
            </div>
            <div className="l-foot-cols">
              <div><span>App</span><Link href="/overview">Overview</Link><Link href="/business">Business desk</Link><Link href="/financier">Lender desk</Link><Link href="/activity">Activity</Link></div>
              <div><span>Check</span><Link href="/verify">Verify a link</Link><Link href="/protocol">Protocol</Link><Link href="/proof">Proof</Link><Link href="/status">Status</Link></div>
              <div><span>Contracts</span>
                <a href={explorerContract(L)} target="_blank" rel="noreferrer">Lockbox</a>
                <a href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">Factory</a>
                <a href={explorerContract(CONFIG.usdcSac)} target="_blank" rel="noreferrer">USDC</a>
              </div>
              <div><span>Network</span><span>{CONFIG.networkLabel}</span><span>{health.error ? "Indexer offline" : "Indexer online"}</span></div>
            </div>
          </div>
          <div className="l-foot-bottom">
            <span>{CONFIG.mainnet ? "Stellar mainnet, real USDC" : "Stellar testnet"}</span>
            <span>Built for Stellar Hacks: Full Orbit</span>
          </div>
        </div>
      </footer>
    </div>
  );
}

/** Waiting for the client versus cash on day one: the same 30 days, two ways. */
function Timeline() {
  return (
    <div className="tl" role="img" aria-label="Thirty days: without Lockbox the business waits for the client; with Lockbox it has the advance on day 0 and the lender is repaid when the client pays.">
      <div className="tl-scale" aria-hidden><span>Day 0</span><span>Day 15</span><span>Day 30</span></div>
      <div className="tl-row">
        <span className="tl-name">Without</span>
        <div className="tl-bar">
          <i className="tl-wait"><em>Waiting for the client</em></i>
          <i className="tl-dot end">Paid</i>
        </div>
      </div>
      <div className="tl-row">
        <span className="tl-name">With Lockbox</span>
        <div className="tl-bar">
          <i className="tl-dot start business">Advance</i>
          <i className="tl-run"><em>Working capital in hand</em></i>
          <i className="tl-dot end lender">Lender repaid, rest to you</i>
        </div>
      </div>
    </div>
  );
}

const WHO = { business: "Business", client: "Client", lender: "Lender", contract: "Contract" } as const;

const STEPS: [keyof typeof WHO, string, string][] = [
  ["business", "Issue the invoice", "It gets its own payment address in your lockbox."],
  ["client", "Client confirms it", "One signature, naming the invoice number."],
  ["lender", "Lender advances", "After six checks, USDC goes straight to the business."],
  ["contract", "Payment repays the lender", "When the client pays, the lender is paid first. The rest is the business's."],
];

const PEOPLE: { name: string; tone: string; does: string; gets: string; never: string; href?: string; link: string }[] = [
  { name: "Business", tone: "business", does: "Issues invoices, asks for an advance, withdraws when nothing is owed.", gets: "Cash today, and whatever the client pays beyond the advance and fee.", never: "Chase repayments or forward money to the lender.", href: "/business", link: "Business desk" },
  { name: "Lender", tone: "lender", does: "Checks one acknowledged invoice and advances against it for a fixed fee.", gets: "Repaid from the client's payment before the business is.", never: "Trust the business to pass the payment on.", href: "/financier", link: "Lender desk" },
  { name: "Client", tone: "", does: "Acknowledges the invoice once, then pays its address.", gets: "A normal invoice, paid from any Stellar wallet or exchange.", never: "Know there is an advance, or change how it pays.", link: "Pays from a link the business sends" },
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

const COMPARE: [string, string, string][] = [
  ["Where the client pays", "Into the business's account", "Into the invoice's own address in the lockbox"],
  ["How the lender is repaid", "The business passes it on", "Automatically, first, from that payment"],
  ["What the lender checks", "Paperwork the business sends", "The chain: the invoice, its history, the contract"],
  ["Who can change the rules", "Whoever runs the platform", "Nobody: no admin key, immutable contracts"],
  ["How the advance arrives", "A bank transfer, after underwriting", "One Stellar transaction, settled in seconds"],
];

const lead = (id: string) => proof.claims.find((c) => c.id === id)?.claim.match(/\d[\d,]*/)?.[0] ?? "…";

const PROOF: [string | number, string][] = [
  [proof.ledger.total, "mainnet transactions, every one successful"],
  [proof.live.summary.runTransactions, "real-USDC transactions in live browser runs"],
  [proof.live.summary.signedInVarial, "of them signed in a real wallet extension"],
  [lead("contract-tests"), "contract tests pass"],
  [lead("browser-e2e"), "browser steps pass on live testnet"],
  [lead("mainnet-demo"), "transactions in the mainnet demo, all successful"],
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

function Trail({ story }: { story: Story | null }) {
  if (!story) {
    return (
      <ol className="trail">
        {GENERIC.map(([t], i) => (
          <li key={t}><span className="n">{i + 1}</span><div className="t">{t}</div><span /></li>
        ))}
      </ol>
    );
  }
  return (
    <div>
      <ol className="trail">
        {story.steps.map((st, i) => {
          const [t, tone] = describeStep(st);
          return (
            <li key={`${st.key}-${st.tx}-${i}`}>
              <span className="n">{i + 1}</span>
              <div className="t">{t}</div>
              <div className="v">
                {st.amount !== null ? <b className={tone}>{usdc(st.amount)} USDC</b> : null}
                <span className="muted small" suppressHydrationWarning>{WHEN(st.at)}</span>
                <TxLink hash={st.tx} />
              </div>
            </li>
          );
        })}
      </ol>
      <div className="trail-foot">
        <span>Advance {usdc(story.principal)} + fee {usdc(story.fee)}</span>
        <Link className="link" href={`/invoices/${story.invoice}`}>Full history</Link>
      </div>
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
    case "settled": return ["Settled", ""];
    case "withdrawn": return ["Business keeps the rest", "business"];
  }
}

const GENERIC: [string, string][] = [
  ["Invoice issued", ""], ["Client confirms it", ""], ["Advance requested", ""], ["Lender advances", ""],
  ["Client pays", ""], ["Lender repaid first", ""], ["Business keeps the rest", ""],
];
