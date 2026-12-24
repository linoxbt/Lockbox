"use client";
// The front page shows the product with one real invoice from this network: the payment order animates where its
// money went (components/flow.tsx), the ledger below lists the transactions that moved it, then the lockbox's live
// numbers. Kept to the product: no explanatory sections (the protocol page has the rules).
import Link from "next/link";
import { useMemo } from "react";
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
import { L } from "@/lib/lockbox.ts";
import { pickStory, type Story, type StoryStep } from "@/lib/story.ts";

export default function Home() {
  const events = usePoll(() => indexer.events(), 20000);
  const invoices = usePoll(() => indexer.invoices(), 20000);
  const health = usePoll(() => indexer.health(), 10000);
  const state = usePoll(loadLockState, 10000);
  const story = useMemo(
    () => (events.data && invoices.data ? pickStory(events.data, invoices.data) : null),
    [events.data, invoices.data],
  );
  const loading = !events.data || !invoices.data;
  const d = state.data ? describe(state.data) : null;
  const ledger = health.data?.lastPoll?.latestLedger ?? health.data?.cursorLedger ?? null;
  const net = CONFIG.mainnet ? "mainnet" : "testnet";

  return (
    <div className="l">
      <header className="l-nav">
        <div className="l-nav-in">
          <Link href="/" aria-label="Lockbox home" className="brand"><Logo size={24} /></Link>
          <nav aria-label="Front page">
            <a href="#how">How it works</a>
            <Link href="/protocol">Protocol</Link>
            <Link href="/proof">Proof</Link>
            <Link href="/verify">Verify a link</Link>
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
      </section>

      <section className="l-sec" id="how">
        <div className="l-wrap l-split">
          <h2>{story ? `Invoice ${story.invoice}, on chain` : "One invoice, start to finish"}</h2>
          <Trail story={story} />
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
          <div className="mini-links"><Link href="/status">System status</Link><Link href="/proof">Proof</Link><Link href="/activity">All activity</Link></div>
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

const WHEN = (iso: string) => new Date(iso).toLocaleString("en-US", { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit", timeZone: "UTC" }) + " UTC";

function Trail({ story }: { story: Story | null }) {
  if (!story) {
    return (
      <ol className="trail">
        {GENERIC.map(([t, d], i) => (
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
