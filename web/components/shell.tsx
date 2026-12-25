"use client";
// Page frames. The front page draws its own. /pay/... is a checkout: a client
// sees an invoice, not the business's back office. Every other page shares the
// app frame: a sidebar with every page (on phones, a top bar with the menu
// button), then the lock strip, which says on every screen who the next
// payment belongs to: the lender while the lockbox is locked, else the business.
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Activity } from "./activity.tsx";
import { SiteFooter } from "./footer.tsx";
import { Icon } from "./icons.tsx";
import { Logo } from "./logo.tsx";
import { MENU, SiteMenu } from "./menu.tsx";
import { NetworkSwitch } from "./network.tsx";
import { Addr } from "./ui.tsx";
import { usdc, type Financing, type Request } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import { loadCore } from "@/lib/lockbox.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer, IndexerError } from "@/lib/indexer.ts";
import { useWorkspace } from "@/lib/workspace.tsx";


export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? "/";
  if (path === "/") return <>{children}</>;
  if (path.startsWith("/pay/")) return <CheckoutShell>{children}</CheckoutShell>;
  return <AppShell path={path}>{children}</AppShell>;
}

function Brand() {
  return (
    <Link href="/" className="brand" aria-label="Lockbox home">
      <Logo size={22} />
    </Link>
  );
}

/** "Synced 4s ago" from the indexer's last poll; amber when it can't be reached. */
function SyncChip() {
  const ws = useWorkspace();
  const lb = ws.lockbox ?? CONFIG.lockbox;
  // A lockbox created moments ago answers 404 until the indexer picks it up: that is syncing, not offline.
  const h = usePoll(() => indexer.health(lb).catch((e: unknown) => {
    if (e instanceof IndexerError && e.status === 404) return null;
    throw e;
  }), 5000, [lb]);
  const at = h.data?.lastPoll?.at ? Date.parse(h.data.lastPoll.at) : null;
  if (h.error || (h.data && h.data.lockbox !== lb)) {
    return <Link href="/status" className="sync off" title={h.error ?? "indexer follows another lockbox"}>Indexer offline</Link>;
  }
  if (!at) return <Link href="/status" className="sync off">Syncing</Link>;
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return <Link href="/status" className="sync" title={`Indexed to ledger ${h.data?.cursorLedger}. Open system status.`}>Synced {s < 60 ? `${s}s` : `${Math.round(s / 60)} min`} ago</Link>;
}

export interface LockState {
  balance: bigint;
  invoices: number;
  active: Financing | null;
  request: Request | null;
  owed: bigint;
}

/** The header's view of the lockbox: one shared storage read (lib/lockbox.ts loadCore). */
export async function loadLockState(lb?: string): Promise<LockState> {
  const c = await loadCore(lb);
  return { balance: c.balance, invoices: c.total, active: c.active, request: c.request, owed: c.owed };
}

/** The lockbox state as a word and a short figure line. */
export function describe(s: LockState): { word: string; text: string; locked: boolean; pct: number | null } {
  if (s.active) {
    const total = BigInt(s.active.principal) + BigInt(s.active.fee);
    const repaid = BigInt(s.active.repaid);
    const pct = total > 0n ? Number((repaid * 1000n) / total) / 10 : 0;
    return { word: "Locked", locked: true, pct, text: `Invoice ${s.active.invoice_id}, ${usdc(repaid)} of ${usdc(total)} USDC repaid` };
  }
  if (s.request) {
    return { word: "Locked", locked: true, pct: null, text: `Request, invoice ${s.request.invoice_id}, ${usdc(BigInt(s.request.principal))} USDC` };
  }
  return { word: "Unlocked", locked: false, pct: null, text: "" };
}

// One icon per page in the sidebar.
const ICONS: Record<string, (p: { size?: number }) => ReactNode> = {
  "/overview": Icon.Overview, "/business": Icon.Invoice, "/financier": Icon.Bank, "/activity": Icon.Clock,
  "/verify": Icon.Shield, "/protocol": Icon.Lock, "/proof": Icon.Check, "/status": Icon.Trend,
};

function AppShell({ path, children }: { path: string; children: ReactNode }) {
  const ws = useWorkspace();
  const st = usePoll(() => (ws.lockbox ? loadLockState() : Promise.resolve(null)), 6000, [ws.lockbox]);
  const s = ws.lockbox ? st.data : null;
  const d = s ? describe(s) : null;
  const extra = (href: string) => {
    if (href === "/business" && s) return <span className="count" title="Invoices issued">{s.invoices}</span>;
    return null;
  };

  return (
    <div className="app">
      <aside className="side">
        <Brand />
        <nav className="side-nav" aria-label="Pages">
          {MENU.map((g) => (
            <div key={g.title} className="side-group">
              <div className="side-h">{g.title}</div>
              {g.items.map((i) => {
                const on = [i.href, ...(i.also ?? [])].some((p) => path.startsWith(p));
                const I = ICONS[i.href];
                return (
                  <Link key={i.href} href={i.href} className={on ? "active" : ""} aria-current={on ? "page" : undefined}>
                    {I ? <I size={17} /> : null}{i.label}{extra(i.href)}
                  </Link>
                );
              })}
            </div>
          ))}
        </nav>
        <div className="side-foot">
          {ws.lockbox ? <div className="side-box">Lockbox<Addr value={ws.lockbox} /></div> : null}
          <SyncChip />
          <NetworkSwitch />
        </div>
      </aside>
      <div className="main">
        <header className="mtop">
          <Brand />
          <SyncChip />
          <SiteMenu />
        </header>
        {ws.lockbox ? <div className={`lockstrip${d?.locked ? " locked" : ""}`}>
          <span className="lock-word">
            {d?.locked ? <Icon.Lock size={15} /> : <Icon.Unlock size={15} />}
            {d ? d.word : "…"}
          </span>
          <div className="lock-text">
            {d?.pct != null ? <span className="meter" aria-label={`${d.pct}% repaid`}><span style={{ width: `${Math.min(100, d.pct)}%` }} /></span> : null}
            <span>{d?.text ?? ""}</span>
          </div>
          <div className="lock-bal">Balance<b>{s ? usdc(s.balance) : "…"} USDC</b></div>
        </div> : null}
        <main className="page">
          {children}
          <Activity />
        </main>
        <SiteFooter inApp />
      </div>
    </div>
  );
}

function CheckoutShell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? "";
  return (
    <>
      <div className="checkout-top">
        <Brand />
        <Link className="secure" href={`/verify?q=${encodeURIComponent(path)}`} title="Verify">
          <Icon.Shield size={15} /> {CONFIG.networkLabel} <u>Verify</u>
        </Link>
      </div>
      <main className="checkout">
        {children}
        <Activity />
      </main>
    </>
  );
}
