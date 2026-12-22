"use client";
// Page frames. The front page draws its own. /pay/... is a checkout: a client
// sees an invoice, not the business's back office. Every other page shares the
// app frame: a top bar (the main desks as tabs, every page behind the menu
// button), then the state band, which says on every screen
// whether the lockbox is open or locked to a financier.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useLayoutEffect, useRef, type ReactNode } from "react";
import { Activity } from "./activity.tsx";
import { Icon } from "./icons.tsx";
import { Logo } from "./logo.tsx";
import { SiteMenu } from "./menu.tsx";
import { Addr } from "./ui.tsx";
import { read, usdc, usdcBalance, type Financing, type Request } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";
import { gsap, reducedMotion, useReveal } from "@/lib/motion.tsx";

const L = CONFIG.lockbox;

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
  const h = usePoll(() => indexer.health(), 5000);
  const at = h.data?.lastPoll?.at ? Date.parse(h.data.lastPoll.at) : null;
  if (h.error || (h.data && h.data.lockbox !== L)) {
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

let lockCache: { at: number; p: Promise<LockState> } | null = null;

/**
 * The lockbox's state, shared: the header, the overview and the front page
 * all ask for it, so calls within 3 seconds of each other share one read.
 */
export function loadLockState(): Promise<LockState> {
  if (lockCache && Date.now() - lockCache.at < 3000) return lockCache.p;
  const p = readLockState();
  lockCache = { at: Date.now(), p };
  p.catch(() => { if (lockCache?.p === p) lockCache = null; });
  return p;
}

async function readLockState(): Promise<LockState> {
  const [balance, nextId, active, request, owed] = await Promise.all([
    usdcBalance(L),
    read<bigint>(L, "next_id"),
    read<Financing | undefined>(L, "get_active"),
    read<Request | undefined>(L, "get_request"),
    read<bigint>(L, "owed"),
  ]);
  return { balance, invoices: Number(nextId) - 1, active: active ?? null, request: request ?? null, owed: BigInt(owed) };
}

/** What the lockbox does with the next payment, in one line. */
export function describe(s: LockState): { word: string; text: string; locked: boolean; pct: number | null } {
  if (s.active) {
    const total = BigInt(s.active.principal) + BigInt(s.active.fee);
    const repaid = BigInt(s.active.repaid);
    const pct = total > 0n ? Number((repaid * 1000n) / total) / 10 : 0;
    return { word: "Locked", locked: true, pct, text: `Repaying the financier on invoice ${s.active.invoice_id}: ${usdc(repaid)} of ${usdc(total)} USDC. Withdrawals wait until it is paid.` };
  }
  if (s.request) {
    return { word: "Locked", locked: true, pct: null, text: `An advance of ${usdc(BigInt(s.request.principal))} USDC on invoice ${s.request.invoice_id} is waiting for the financier. Withdrawals wait until it is decided.` };
  }
  return { word: "Open", locked: false, pct: null, text: "No advance outstanding: payments into the lockbox belong to the business." };
}

function AppShell({ path, children }: { path: string; children: ReactNode }) {
  const st = usePoll(loadLockState, 6000);
  const s = st.data;
  const d = s ? describe(s) : null;
  const main = useRef<HTMLElement>(null);
  useEntrance(main, path);
  const tab = (href: string, label: string, extra?: ReactNode, also: string[] = []) => (
    <Link href={href} className={[href, ...also].some((p) => path.startsWith(p)) ? "active" : ""}>{label} {extra}</Link>
  );

  return (
    <>
      <header className="topbar">
        <div className="topbar-in">
          <Brand />
          <nav className="tabs">
            {tab("/overview", "Overview")}
            {tab("/business", "Invoices", s ? <span className="count">{s.invoices}</span> : null, ["/invoices"])}
            {tab("/financier", "Financier", s?.request ? <span className="badge" title="An advance request is waiting">1</span> : null)}
          </nav>
          <div className="topbar-right">
            <SyncChip />
            {CONFIG.mainnet ? <>
              <span className="netchip netchip-live" title="Real USDC. The contracts have not had an outside security audit: use small amounts.">Mainnet · real USDC</span>
              <span className="netchip netchip-live netchip-short" title="Stellar mainnet: real USDC, unaudited contracts">Mainnet</span>
            </> : <>
              <span className="netchip">Stellar testnet</span>
              <span className="netchip netchip-short" title="Stellar testnet: no real money">Testnet</span>
            </>}
            <SiteMenu />
          </div>
        </div>
      </header>
      <div className={`band${d?.locked ? " locked" : ""}`}>
        <div className="band-in">
          <div className="who">
            <div><b>Demo lockbox</b><Addr value={L} /></div>
          </div>
          <div className="state">
            {d?.locked ? <Icon.Lock size={18} /> : <Icon.Unlock size={18} />}
            <span className="state-word">{d ? d.word : "Reading the chain"}</span>
            {d?.pct != null ? <span className="meter" aria-label={`${d.pct}% repaid`}><span style={{ width: `${Math.min(100, d.pct)}%` }} /></span> : null}
            <span className="state-text">{d?.text ?? ""}</span>
          </div>
          <div className="bal">In the lockbox<b>{s ? usdc(s.balance) : "…"} USDC</b></div>
        </div>
      </div>
      <main className="page" ref={main}>
        {children}
        <Activity />
      </main>
    </>
  );
}

/** Each screen arrives the same way: its title rises line by line, then its blocks settle in. */
function useEntrance(ref: React.RefObject<HTMLElement | null>, key: string) {
  useReveal(ref, { immediate: true, deps: [key] });
  useLayoutEffectSafe(() => {
    const el = ref.current;
    if (!el || reducedMotion()) return;
    const blocks = el.querySelectorAll(":scope > *:not(.ph), :scope > .cols > *, .cheque > *");
    const t = gsap.from(blocks, { y: 30, autoAlpha: 0, duration: 1.1, ease: "power3.out", stagger: 0.07, delay: 0.15, clearProps: "transform,opacity,visibility" });
    return () => { t.kill(); };
  }, [key]);
}

function CheckoutShell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? "";
  const main = useRef<HTMLElement>(null);
  useEntrance(main, path);
  return (
    <>
      <div className="checkout-top">
        <Brand />
        <Link className="secure" href={`/verify?q=${encodeURIComponent(path)}`} title="Check this link against the Lockbox factory">
          <Icon.Shield size={15} /> {CONFIG.networkLabel}. <u>Check this link</u>
        </Link>
      </div>
      <main className="checkout" ref={main}>
        {children}
        <Activity />
      </main>
    </>
  );
}

const useLayoutEffectSafe = typeof window === "undefined" ? useEffect : useLayoutEffect;
