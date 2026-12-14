"use client";
// Page frames. The front page draws its own. /pay/... is a checkout: a client
// sees an invoice, not the business's back office. /business and /financier
// share the app frame: a top bar, then the state band, which says on every
// screen whether the lockbox is open or locked to a financier.
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Activity } from "./activity.tsx";
import { Seal } from "./guilloche.tsx";
import { Icon } from "./icons.tsx";
import { Addr } from "./ui.tsx";
import { read, usdc, usdcBalance, type Financing, type Request } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";

const L = CONFIG.lockbox;

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? "/";
  if (path === "/") return <>{children}</>;
  if (path.startsWith("/pay/")) return <CheckoutShell>{children}</CheckoutShell>;
  return <AppShell path={path}>{children}</AppShell>;
}

export function Brand() {
  return (
    <Link href="/" className="brand">
      <Seal size={30} /> <span className="word">Lockbox</span>
    </Link>
  );
}

/** "Synced 4s ago" from the indexer's last poll; brass when it can't be reached. */
export function SyncChip() {
  const h = usePoll(() => indexer.health(), 5000);
  const at = h.data?.lastPoll?.at ? Date.parse(h.data.lastPoll.at) : null;
  if (h.error || (h.data && h.data.lockbox !== L)) {
    return <span className="sync off" title={h.error ?? "indexer follows another lockbox"}>Indexer offline</span>;
  }
  if (!at) return <span className="sync off">Syncing</span>;
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return <span className="sync" title={`ledger ${h.data?.cursorLedger}`}>Synced {s < 60 ? `${s}s` : `${Math.round(s / 60)} min`} ago</span>;
}

export interface LockState {
  balance: bigint;
  invoices: number;
  active: Financing | null;
  request: Request | null;
  owed: bigint;
}

export async function loadLockState(): Promise<LockState> {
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
  const tab = (href: string, label: string, extra?: ReactNode) => (
    <Link href={href} className={path.startsWith(href) ? "active" : ""}>{label} {extra}</Link>
  );

  return (
    <>
      <header className="topbar">
        <div className="topbar-in">
          <Brand />
          <nav className="tabs">
            {tab("/business", "Invoices", s ? <span className="count">{s.invoices}</span> : null)}
            {tab("/financier", "Financier", s?.request ? <span className="badge" title="An advance request is waiting">1</span> : null)}
          </nav>
          <div className="topbar-right">
            <SyncChip />
            <span className="netchip">Stellar testnet</span>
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
      <main className="page">
        {children}
        <Activity />
      </main>
    </>
  );
}

function CheckoutShell({ children }: { children: ReactNode }) {
  return (
    <>
      <div className="checkout-top">
        <Brand />
        <span className="secure"><Icon.Shield size={15} /> Payment to a Lockbox contract on Stellar testnet</span>
      </div>
      <main className="checkout">
        {children}
        <Activity />
      </main>
    </>
  );
}
