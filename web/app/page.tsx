"use client";
// The front page. A preloader, then a lit 3D scene of the Lockbox mark on a
// plinth; below it, scroll-driven scenes that each show one idea, using this
// deployment's real chain and indexer data throughout.
import Link from "next/link";
import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { NetworkSwitch } from "@/components/network.tsx";
import { Logo, Mark } from "@/components/logo.tsx";
import { SiteMenu } from "@/components/menu.tsx";
import { Preloader } from "@/components/landing/preloader.tsx";
import { FieldScene, GlobeScene, HeroScene, NumbersScene, VaultScene } from "@/components/landing/scenes.tsx";
import { describe, loadLockState } from "@/components/shell.tsx";
import type { Hero } from "@/components/three/hero.ts";
import { usdc } from "@/lib/chain.ts";
import { CONFIG, explorerContract } from "@/lib/config.ts";
import { L } from "@/lib/lockbox.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";
import { gsap, reducedMotion, ScrollTrigger, useReveal } from "@/lib/motion.tsx";

const HERO_WAIT_MS = 3000;

export default function Home() {
  const [hero, setHero] = useState<Hero | null>(null);
  const [entered, setEntered] = useState(false);
  const health = usePoll(() => indexer.health(), 6000);
  const events = usePoll(() => indexer.events(), 10000);
  const invoices = usePoll(() => indexer.invoices(), 15000);
  const state = usePoll(loadLockState, 8000);
  const d = state.data ? describe(state.data) : null;
  const ledger = health.data?.lastPoll?.latestLedger ?? health.data?.cursorLedger ?? null;

  const page = useRef<HTMLDivElement>(null);
  const heroRef = useRef<HTMLElement>(null);
  const globeRef = useRef<HTMLElement>(null);
  const fieldRef = useRef<HTMLElement>(null);
  const numbersRef = useRef<HTMLElement>(null);
  const vaultRef = useRef<HTMLElement>(null);

  // The opening screen waits for the 3D hero, but never for long: a slow
  // device or one without WebGL gets the page after HERO_WAIT_MS, and a hero
  // that turns up later still plays its intro (D-044).
  const [heroDown, setHeroDown] = useState(false);
  useEffect(() => {
    const t = window.setTimeout(() => setHeroDown(true), HERO_WAIT_MS);
    return () => window.clearTimeout(t);
  }, []);
  const start = useCallback(() => setEntered(true), []);
  const introduced = useRef(false);
  useEffect(() => {
    if (!entered || !hero || introduced.current) return;
    introduced.current = true;
    if (reducedMotion()) hero.settle(); else hero.intro();
  }, [entered, hero]);

  // The hero copy waits for the intro; everything else reveals on scroll.
  useReveal(heroRef, { delay: 1.5, deps: [entered], immediate: true });
  useReveal(page, { deps: [] });

  // The nav reads dark on the light sections, and the field's closing line
  // fades up as its card tunnel ends. Both follow the scroll, both scrubbed.
  useEffect(() => {
    if (!entered) return;
    const ctx = gsap.context(() => {
      const nav = document.querySelector(".m-nav");
      for (const el of gsap.utils.toArray<HTMLElement>(".m .light, .m-numbers")) {
        ScrollTrigger.create({
          trigger: el, start: "top 40px", end: "bottom 40px",
          onToggle: (st) => nav?.classList.toggle("on-light", st.isActive),
        });
      }
      const copy = heroRef.current?.querySelector(".m-hero-copy");
      if (copy && !reducedMotion()) gsap.to(copy, {
        autoAlpha: 0, y: -80, ease: "none",
        scrollTrigger: { trigger: heroRef.current, start: "top top", end: "45% top", scrub: 1 },
      });
      const end = fieldRef.current?.querySelector(".m-field-end");
      if (end) {
        if (reducedMotion()) gsap.set(end, { autoAlpha: 1 });
        else gsap.fromTo(end, { autoAlpha: 0, y: 40 }, {
          autoAlpha: 1, y: 0, ease: "none",
          scrollTrigger: { trigger: fieldRef.current, start: "bottom 145%", end: "bottom 108%", scrub: 1 },
        });
      }
    }, page);
    return () => ctx.revert();
  }, [entered]);

  const amounts = (events.data ?? [])
    .map((e) => e.data.amount ?? e.data.paid ?? e.data.principal)
    .filter((a): a is string => !!a && a !== "0")
    .map((a) => usdc(BigInt(a)));

  return (
    <div className="m" ref={page}>
      <Preloader ready={!!hero || heroDown} onDone={start} ledger={ledger} />
      {/* Without scripts there is no intro to wait for. */}
      <noscript><style>{".preloader{display:none}"}</style></noscript>

      <header className={`m-nav${entered ? " in" : ""}`}>
        <Link href="/" aria-label="Lockbox home"><Logo size={22} /></Link>
        <nav>
          <Link href="/overview">Overview</Link>
          <Link href="/business">Business</Link>
          <Link href="/financier">Financier</Link>
        </nav>
        <div className="m-nav-right">
          <NetworkSwitch compact />
          <Link className="cta cta-dark" href="/business">Open the app</Link>
          <SiteMenu />
        </div>
      </header>

      <section className="m-hero" ref={heroRef}>
        <div className="sticky">
          <HeroScene section={heroRef} onReady={setHero} onFail={() => setHeroDown(true)} />
          {entered ? (
            <div className="m-hero-copy">
              <h1 className="h1" data-lines>Invoices that repay<br />the lender first</h1>
              <p className="lead" data-rise="0.35">The client pays a normal Stellar address. The lender is repaid from that address before the business can touch the money.</p>
              <Link className="cta cta-light" href="/business" data-rise="0.6">Open the app</Link>
            </div>
          ) : null}
        </div>
      </section>

      <section className="m-globe" ref={globeRef}>
        <div className="sticky">
          <div className="m-center">
            <h2 className="h1" data-lines>Every invoice has<br />its own address</h2>
            <p className="body grey" data-rise>Clients pay from any Stellar wallet or exchange, anywhere. Each payment lands in the lockbox, tagged with its invoice.</p>
            <Link className="cta cta-light" href="/business" data-rise="0.1">Issue an invoice</Link>
          </div>
          <GlobeScene section={globeRef} events={events.data ?? []} />
        </div>
      </section>

      <section className="m-field" ref={fieldRef}>
        <div className="sticky">
          <FieldScene section={fieldRef} invoices={invoices.data ?? []}>
            <div className="m-field-end">
              <h2 className="h2">The invoice is<br />the address</h2>
              <Link className="cta cta-light" href="/business">See the invoices</Link>
            </div>
          </FieldScene>
        </div>
      </section>

      <section className="m-numbers" ref={numbersRef}>
        <div className="sticky">
          <NumbersScene section={numbersRef} amounts={amounts} />
          <div className="m-numbers-copy">
            <h2 className="h2" data-lines>Repaid before<br />release</h2>
            <ul className="m-numbers-list">
              <li data-rise="0">Swept by the keeper</li>
              <li data-rise="0.08">Financier first</li>
              <li data-rise="0.16">Then the business</li>
            </ul>
          </div>
        </div>
      </section>

      <section className="m-vault" ref={vaultRef}>
        <div className="sticky">
          <VaultScene section={vaultRef} locked={!!d?.locked} />
          <div className="m-vault-top">
            <h2 className="h1" data-lines>Locked until<br />the lender<br />is repaid</h2>
            <ul className="m-vault-small">
              <li data-rise="0">A request locks withdrawals</li>
              <li data-rise="0.06">Anyone can trigger the sweep</li>
              <li data-rise="0.12">Only the financier can release</li>
            </ul>
          </div>
          <ul className="m-vault-right">
            {["Financier first", "Permissionless sweep", "Six-point checklist", "No admin key", CONFIG.mainnet ? "Unaudited: small amounts" : "Testnet only"].map((t, i) => (
              <li key={t} data-rise={String(i * 0.08)}>{t}</li>
            ))}
          </ul>
          <div className="m-ticker">
            <span><i className={health.error ? "off" : ""} />{ledger ? `Ledger ${ledger.toLocaleString("en-US")}` : "Ledger"}</span>
            <span>Lockbox {d ? d.word.toLowerCase() : "…"}</span>
            <span>Next payment to the {d?.locked ? "financier" : "business"}</span>
            <span>Holding {state.data ? usdc(state.data.balance) : "…"} USDC</span>
            <span>{state.data ? `${state.data.invoices} invoices` : "…"}</span>
          </div>
        </div>
      </section>

      <section className="m-steps light" id="how">
        <div className="wrap">
          <h2 className="h2" data-lines>How an advance<br />works</h2>
          <ol>
            <Step n="01" title="Invoice">The business issues an invoice. The client gets a pay link with its own Stellar address and a QR code.</Step>
            <Step n="02" title="Acknowledge">The client confirms on-chain that the invoice is owed. Only acknowledged invoices can be financed.</Step>
            <Step n="03" title="Request">The business names a financier, an advance and a fee. From that moment withdrawals are locked.</Step>
            <Step n="04" title="Advance">The financier runs six checks against the chain and the indexer, then pays the business.</Step>
            <Step n="05" title="Repaid by sweep">The client pays as usual. Every payment is swept to the financier until the advance and fee are covered.</Step>
          </ol>
        </div>
      </section>

      <section className="m-desks">
        <div className="m-desks-light" aria-hidden />
        <div className="m-center">
          <span className="eyebrow" data-rise>Two desks, one contract</span>
          <h2 className="h1" data-lines>Open<br />a desk</h2>
          <p className="body grey" data-rise="0.1">The business issues invoices and asks for advances. The financier checks and pays. Clients only ever see a pay link.</p>
          <div className="row" data-rise="0.2">
            <Link className="cta cta-light" href="/business">Business desk</Link>
            <Link className="cta cta-dark" href="/financier">Financier desk</Link>
          </div>
        </div>
      </section>

      <section className="m-faq light" id="faq">
        <div className="wrap">
          <h2 className="h2" data-lines>Frequently<br />asked questions</h2>
          <div className="m-faq-groups">
            <Faq group="About Lockbox" items={[
              ["What is Lockbox?", "Invoice collection on Stellar. A business gets one contract, its lockbox, and every invoice gets its own payment address. When a financier advances money against an invoice, the lockbox repays the financier from incoming payments before the business can withdraw."],
              ["Why does every invoice have its own address?", "Each address is a muxed contract address (W…) made from the lockbox and the invoice number. Payments land in the lockbox and the transfer carries the invoice number, so the client pays an ordinary address and every payment is attributed."],
              ["Do clients need anything new?", "No. Any wallet or exchange that sends USDC on Stellar can pay. The client signs one transaction to acknowledge the invoice, which is what makes it financeable."],
            ]} />
            <Faq group="Financing" items={[
              ["Can the business withdraw while an advance is open?", "No. The contract refuses with error #5, FinancingOpen, until the advance and its fee are repaid or the financier releases the financing. Requesting an advance already locks withdrawals."],
              ["Who moves the money to the financier?", "Anyone. sweep() is permissionless and balance-based; a keeper calls it after each payment. The business can also repay from its own wallet."],
              ["What does the financier check before advancing?", "Six things: the lockbox came from the factory, it uses the known USDC, the request matches the terms, the invoice is acknowledged, open, never financed and not past due, and nothing was paid to it before. Advance stays disabled until all six pass."],
            ]} />
            <Faq group="Safety" items={[
              CONFIG.mainnet
                ? ["Is this real money?", "Yes. This deployment runs on Stellar mainnet with Circle's USDC. The contracts have not had an outside security audit, so use small amounts. The same app also runs on testnet with free test money."]
                : ["Is this real money?", "No. This deployment runs on Stellar testnet, with Circle's testnet USDC. A separate mainnet deployment uses real USDC."],
              ["Can anyone change the rules after deployment?", "No. The contracts are not upgradeable and there is no admin key over funds. The indexer and keeper can read and sweep, but sweeping only ever pays the financier what is owed."],
            ]} />
          </div>
        </div>
      </section>

      <footer className="m-foot">
        <div className="m-foot-top">
          <div>
            <h2 className="h2" data-lines>A safer way<br />to get paid early</h2>
            <Link className="cta cta-light" href="/business" data-rise>Open the app</Link>
          </div>
          <div className="m-foot-cols">
            <div><span>App</span><Link href="/overview">Overview</Link><Link href="/business">Business desk</Link><Link href="/financier">Financier desk</Link><Link href="/activity">Activity</Link></div>
            <div><span>Trust</span><Link href="/verify">Verify a link</Link><Link href="/protocol">Protocol</Link><Link href="/status">Status</Link><a href="#how">How it works</a></div>
            <div><span>Contracts</span>
              <a href={explorerContract(L)} target="_blank" rel="noreferrer">Lockbox</a>
              <a href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">Factory</a>
              <a href={explorerContract(CONFIG.usdcSac)} target="_blank" rel="noreferrer">USDC</a>
            </div>
            <div><span>Network</span><span className="v">{CONFIG.networkLabel}</span><span className="v">{health.error ? "Indexer offline" : "Indexer online"}</span></div>
          </div>
        </div>
        <div className="m-foot-mark" aria-hidden><Mark size={520} /></div>
        <div className="m-foot-bottom">
          <Logo size={18} />
          <span>{CONFIG.mainnet ? "Stellar mainnet, real USDC. Unaudited contracts: use small amounts." : "Stellar testnet. Test money only."}</span>
          <span>Built for Stellar Hacks: Full Orbit</span>
        </div>
      </footer>
    </div>
  );
}

function Step({ n, title, children }: { n: string; title: string; children: ReactNode }) {
  return (
    <li data-rise>
      <span className="n">{n}</span>
      <span className="t">{title}</span>
      <span className="d">{children}</span>
    </li>
  );
}

function Faq({ group, items }: { group: string; items: [string, string][] }) {
  const [open, setOpen] = useState<number | null>(null);
  const toggle = (i: number, el: HTMLElement | null) => {
    const next = open === i ? null : i;
    setOpen(next);
    if (el && next === i && !reducedMotion()) {
      requestAnimationFrame(() => gsap.from(el.querySelector(".a p"), { y: 14, autoAlpha: 0, duration: 0.6, ease: "power3.out" }));
    }
  };
  return (
    <div className="m-faq-group">
      <span className="g">{group}</span>
      <div>
        {items.map(([q, a], i) => (
          <div className={`q${open === i ? " open" : ""}`} key={q}>
            <button type="button" aria-expanded={open === i} onClick={(e) => toggle(i, e.currentTarget.parentElement)}>
              {q}<span className="plus" aria-hidden />
            </button>
            <div className="a"><p>{a}</p></div>
          </div>
        ))}
      </div>
    </div>
  );
}
