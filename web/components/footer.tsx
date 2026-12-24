"use client";
// The site footer: the same on the front page and under every app page.
import Link from "next/link";
import { Logo } from "./logo.tsx";
import { CONFIG, explorerContract } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";
import { L } from "@/lib/lockbox.ts";

export function SiteFooter({ inApp = false }: { inApp?: boolean }) {
  const health = usePoll(() => indexer.health(), 30000);
  return (
    <footer className={`l-foot${inApp ? " in-app" : ""}`}>
      <div className="l-wrap">
        {inApp ? null : (
          <div className="l-foot-ready">
            <b>Get paid today</b>
            <Link className="btn btn-primary" href="/business"><span className="chev">Open the app</span></Link>
          </div>
        )}
        <div className="l-foot-top">
          <div>
            <Logo size={22} />
            <Link href="/status" className={`l-foot-status${health.error ? " off" : ""}`}>{health.error ? "Indexer offline" : health.data ? "Indexer online" : "Indexer"}</Link>
          </div>
          <div className="l-foot-cols">
            <div><span>App</span><Link href="/overview">Overview</Link><Link href="/business">Business</Link><Link href="/financier">Lender</Link><Link href="/activity">Activity</Link></div>
            <div><span>Check</span><Link href="/verify">Verify</Link><Link href="/protocol">Protocol</Link><Link href="/proof">Proof</Link><Link href="/status">Status</Link></div>
            <div><span>Contracts</span>
              <a href={explorerContract(L)} target="_blank" rel="noreferrer">Lockbox</a>
              <a href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">Factory</a>
              <a href={explorerContract(CONFIG.usdcSac)} target="_blank" rel="noreferrer">USDC</a>
            </div>
            <div><span>Network</span><span>{CONFIG.networkLabel}</span><span>{health.error ? "Indexer offline" : health.data ? "Indexer online" : "Indexer"}</span><Link href="/">Home</Link></div>
          </div>
        </div>
        <div className="l-foot-bottom">
          <span>{CONFIG.networkLabel}</span>
          <span>Built for Stellar Hacks: Full Orbit</span>
        </div>
      </div>
    </footer>
  );
}
