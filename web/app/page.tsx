"use client";
// The front page, for a business owner deciding whether to use Lockbox. It shows the product by showing one real
// invoice: the payment order animates its money (components/flow.tsx), and the ledger below lists the transactions
// that moved it. Nothing here needs a graphics card, and every number comes from this network's chain and indexer.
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
            <a href="#rules">Guarantees</a>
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
            <p className="lead">
              Every invoice gets its own Stellar address. A lender advances you the money now, and when your client pays,
              the lender is repaid from that payment before you can touch it. The rest is yours.
            </p>
            <div className="row">
              <Link className="cta cta-light btn-lg" href="/business">Open the business desk</Link>
              <a className="cta cta-dark btn-lg" href="#how">See a real invoice</a>
            </div>
            <p className="note">
              {CONFIG.mainnet
                ? "You're on Stellar mainnet with real USDC. The contracts have had no outside security audit: use small amounts."
                : "You're on Stellar testnet with test money. The same app runs on mainnet: switch at the top."}
            </p>
          </div>
          <PaymentFlow story={story} loading={loading} />
        </div>
      </section>

      <section className="l-sec" id="how">
        <div className="l-wrap l-split">
          <div>
            <h2>{story ? `Invoice ${story.invoice}, start to finish` : "One invoice, start to finish"}</h2>
            <p className="intro">
              {story
                ? `These are the transactions that moved invoice ${story.invoice} on Stellar ${net}, oldest first. Each one opens in the public explorer.`
                : loading
                  ? "Reading this network's history…"
                  : `No financing on Stellar ${net} has been repaid by a client's payment yet. The steps are the same for every invoice.`}
            </p>
          </div>
          <Trail story={story} />
        </div>
      </section>

      <section className="l-sec">
        <div className="l-wrap">
          <h2>Three people, one address</h2>
          <p className="intro">Your client never sees the financing. They pay an invoice like any other; the contract decides where the money goes.</p>
          <div className="people">
            <div className="person">
              <h3><i aria-hidden />Your client</h3>
              <p>Gets a pay link with a QR code and pays from any Stellar wallet or exchange. Nothing to install, one signature to confirm the invoice is owed.</p>
              <Link href="/verify">Check a pay link</Link>
            </div>
            <div className="person lender">
              <h3><i aria-hidden />The lender</h3>
              <p>Sees your request, runs six checks against the chain, and advances the money. Repaid automatically from your client&apos;s payment, fee included.</p>
              <Link href="/financier">Lender desk</Link>
            </div>
            <div className="person business">
              <h3><i aria-hidden />You, the business</h3>
              <p>Issue invoices, ask for an advance on one, and withdraw whatever the lockbox holds once no lender is owed.</p>
              <Link href="/business">Business desk</Link>
            </div>
          </div>
        </div>
      </section>

      <section className="l-sec" id="rules">
        <div className="l-wrap l-split">
          <div>
            <h2>What the contract guarantees</h2>
            <p className="intro">These rules are enforced by the lockbox contract itself, not by this website. Each refusal has a fixed error name.</p>
          </div>
          <dl className="rules">
            <div><dt>Asking locks withdrawals</dt><dd>From the advance request until the lender is repaid, your withdrawals are refused. <code>RequestPending, FinancingOpen</code></dd></div>
            <div><dt>The lender is repaid first</dt><dd>Every payment into the lockbox, for any invoice, goes to the lender until the advance and fee are covered. <code>sweep()</code></dd></div>
            <div><dt>Checked before money moves</dt><dd>The lender&apos;s desk checks the lockbox is genuine, uses real USDC, and the invoice is acknowledged, unpaid and not past due.</dd></div>
            <div><dt>Anyone can move the money</dt><dd>Sweeping needs no signature. If the keeper stops, the lender or anyone else can call it.</dd></div>
            <div><dt>Only the lender can let go</dt><dd>A financing ends early only if the lender releases it. <code>release()</code></dd></div>
            <div><dt>No one can change the rules</dt><dd>The contracts can&apos;t be upgraded and have no admin key over the money.</dd></div>
          </dl>
        </div>
      </section>

      <section className="l-sec">
        <div className="l-wrap">
          <h2>This lockbox right now</h2>
          <p className="intro">Read live from Stellar {net} as you look at it.</p>
          <div className="now">
            <div><span>State</span><b className={d ? (d.locked ? "locked" : "unlocked") : ""}>{d ? d.word : "…"}</b></div>
            <div><span>In the lockbox</span><b>{state.data ? `${usdc(state.data.balance)} USDC` : "…"}</b></div>
            <div><span>Invoices issued</span><b>{state.data ? state.data.invoices : "…"}</b></div>
            <div><span>Latest ledger</span><b>{ledger ? ledger.toLocaleString("en-US") : health.error ? "offline" : "…"}</b></div>
          </div>
          <div className="mini-links"><Link href="/status">System status</Link><Link href="/proof">Proof: every mainnet transaction</Link><Link href="/activity">All activity</Link></div>
        </div>
      </section>

      <section className="l-sec">
        <div className="l-wrap l-split">
          <h2>Questions</h2>
          <div className="faq">
            {FAQ.map(([q, a]) => (
              <details key={q}><summary>{q}</summary><p>{a}</p></details>
            ))}
          </div>
        </div>
      </section>

      <footer className="l-foot">
        <div className="l-wrap">
          <div className="l-foot-top">
            <div>
              <Logo size={22} />
              <p>Invoice financing where the lender is repaid by the contract, from the client&apos;s payment.</p>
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
            <span>{CONFIG.mainnet ? "Stellar mainnet, real USDC. Unaudited contracts: use small amounts." : "Stellar testnet. Test money only."}</span>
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
          <li key={t}><span className="n">{i + 1}</span><div><div className="t">{t}</div><div className="d">{d}</div></div><span /></li>
        ))}
      </ol>
    );
  }
  return (
    <div>
      <ol className="trail">
        {story.steps.map((st, i) => {
          const [t, d, tone] = describeStep(st, story);
          return (
            <li key={`${st.key}-${st.tx}-${i}`}>
              <span className="n">{i + 1}</span>
              <div><div className="t">{t}</div><div className="d">{d}</div></div>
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
        <span>Advance {usdc(story.principal)} + fee {usdc(story.fee)} = {usdc(story.repaid)} USDC repaid to the lender.</span>
        <Link className="link" href={`/invoices/${story.invoice}`}>Invoice {story.invoice}&apos;s full history</Link>
      </div>
    </div>
  );
}

function describeStep(st: StoryStep, s: Story): [string, string, string] {
  switch (st.key) {
    case "created": return ["Invoice issued", `The business issues invoice ${s.invoice}. It gets its own payment address.`, ""];
    case "acknowledged": return ["Client confirms it's owed", "One signature from the client. Only an acknowledged invoice can be financed.", ""];
    case "requested": return ["Business asks for an advance", `${usdc(s.principal)} USDC now for a ${usdc(s.fee)} USDC fee. Withdrawals lock from here.`, ""];
    case "advanced": return ["Lender pays the business", "After six checks against the chain, the lender sends the advance.", "lender"];
    case "paid": return ["Client pays the invoice", "From an ordinary Stellar wallet, to the invoice's address.", ""];
    case "swept": return ["Lender repaid first", "The keeper moves the payment to the lender until advance and fee are covered.", "lender"];
    case "settled": return ["Financing settled", "Nothing is owed any more. The lockbox unlocks.", ""];
    case "withdrawn": return ["Business takes the rest", "What was left after the lender, withdrawn to the business's wallet.", "business"];
  }
}

const GENERIC: [string, string][] = [
  ["Invoice issued", "The business issues an invoice. It gets its own payment address and a pay link with a QR code."],
  ["Client confirms it's owed", "One signature from the client. Only an acknowledged invoice can be financed."],
  ["Business asks for an advance", "An amount now and a fee. Withdrawals lock from here."],
  ["Lender pays the business", "After six checks against the chain, the lender sends the advance."],
  ["Client pays the invoice", "From an ordinary Stellar wallet, to the invoice's address."],
  ["Lender repaid first", "Every payment goes to the lender until advance and fee are covered."],
  ["The rest is the business's", "The lockbox unlocks and the business withdraws what is left."],
];

const FAQ: [string, string][] = [
  ["What is Lockbox?", "Invoice financing on Stellar. A business gets one contract, its lockbox, and every invoice gets its own payment address. When a lender advances money against an invoice, the lockbox repays the lender from incoming payments before the business can withdraw."],
  ["Why does every invoice have its own address?", "Each address is a muxed contract address (W…) made from the lockbox and the invoice number. Payments land in the lockbox and the transfer carries the invoice number, so the client pays an ordinary address and every payment is attributed."],
  ["Does my client need anything new?", "No. Any wallet or exchange that sends USDC on Stellar can pay. The client signs one transaction to acknowledge the invoice, which is what makes it financeable."],
  ["Can I withdraw while an advance is open?", "No. The contract refuses with error #5, FinancingOpen, until the advance and its fee are repaid or the lender releases the financing. Asking for an advance already locks withdrawals."],
  ["Who moves the money to the lender?", "Anyone. sweep() is permissionless and balance-based; a keeper calls it after each payment. The business can also repay from its own wallet."],
  CONFIG.mainnet
    ? ["Is this real money?", "Yes. This network is Stellar mainnet with Circle's USDC. The contracts have not had an outside security audit, so use small amounts. Switch to testnet at the top to try it with free test money."]
    : ["Is this real money?", "No. This network is Stellar testnet with Circle's testnet USDC. Switch to mainnet at the top for the deployment that uses real USDC."],
];
