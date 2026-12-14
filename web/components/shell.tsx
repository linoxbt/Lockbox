"use client";
// Page frames. The marketing page draws its own; /pay/... gets a checkout
// frame (a client should see an invoice, not the business's back office);
// everything else gets the app frame: workspace sidebar, mono breadcrumb and
// the indexer's sync state.
import Link from "next/link";
import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { Activity } from "./activity.tsx";
import { Icon } from "./icons.tsx";
import { short } from "./ui.tsx";
import { read } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";
import { useWallet } from "@/lib/wallet.tsx";

export function Shell({ children }: { children: ReactNode }) {
  const path = usePathname() ?? "/";
  if (path === "/") return <>{children}</>;
  if (path.startsWith("/pay/")) return <CheckoutShell>{children}</CheckoutShell>;
  return <AppShell path={path}>{children}</AppShell>;
}

export function Brand() {
  return (
    <Link href="/" className="brand">
      <span className="brand-mark"><Icon.Mark size={18} /></span> Lockbox
    </Link>
  );
}

/** "Synced 4s ago" from the indexer's last poll; amber when it can't be reached. */
export function SyncChip() {
  const h = usePoll(() => indexer.health(), 5000);
  const at = h.data?.lastPoll?.at ? Date.parse(h.data.lastPoll.at) : null;
  if (h.error || (h.data && h.data.lockbox !== CONFIG.lockbox)) {
    return <span className="sync off" title={h.error ?? "indexer follows another lockbox"}>Indexer offline</span>;
  }
  if (!at) return <span className="sync off">Syncing…</span>;
  const s = Math.max(0, Math.round((Date.now() - at) / 1000));
  return <span className="sync" title={`ledger ${h.data?.cursorLedger}`}>Synced {s < 60 ? `${s}s` : `${Math.round(s / 60)} min`} ago</span>;
}

/** Initials-style avatar for an account: the demo roles get their own. */
export function roleOf(address: string | null): { label: string; initials: string; tone: string } {
  if (!address) return { label: "No wallet connected", initials: "–", tone: "ink" };
  if (address === CONFIG.demo.business) return { label: "Demo business", initials: "BU", tone: "" };
  if (address === CONFIG.demo.financier) return { label: "Demo financier", initials: "FI", tone: "amber" };
  if (address === CONFIG.demo.client) return { label: "Demo client", initials: "CL", tone: "ink" };
  return { label: "Connected wallet", initials: address.slice(1, 3), tone: "ink" };
}

function AppShell({ path, children }: { path: string; children: ReactNode }) {
  const { address } = useWallet();
  const side = usePoll(async () => {
    const [nextId, request, active] = await Promise.all([
      read<bigint>(CONFIG.lockbox, "next_id"),
      read<unknown>(CONFIG.lockbox, "get_request"),
      read<unknown>(CONFIG.lockbox, "get_active"),
    ]);
    return { invoices: Number(nextId) - 1, request: !!request, active: !!active };
  }, 8000);
  const who = roleOf(address);
  const page = path.startsWith("/financier") ? "financier" : path.startsWith("/business") ? "invoices" : path.slice(1);
  const nav = (href: string, label: string, icon: ReactNode, extra?: ReactNode) => (
    <Link href={href} className={path.startsWith(href) ? "active" : ""}>{icon} {label} {extra}</Link>
  );

  return (
    <div className="app">
      <aside className="side">
        <Brand />
        <div className="workspace" title={CONFIG.lockbox}>
          <span className="ws-icon">LB</span>
          <div><b>Demo lockbox</b><span>{short(CONFIG.lockbox, 5)}</span></div>
        </div>
        <nav className="nav">
          <Link href="/"><Icon.Overview /> Overview</Link>
          {nav("/business", "Invoices", <Icon.Invoice />, side.data ? <span className="count">{side.data.invoices}</span> : null)}
          {nav("/financier", "Financier", <Icon.Bank />, side.data?.request
            ? <span className="badge" title="An advance request is waiting">1</span>
            : side.data?.active ? <span className="count" title="A financing is open"><Icon.Lock size={13} /></span> : null)}
        </nav>
        <div className="nav-sep" />
        <div className="side-foot">
          <span className="netchip">Stellar testnet</span>
          <div className="who">
            <span className={`avatar ${who.tone}`}>{who.initials}</span>
            <div><b>{who.label}</b><span>{address ? short(address, 5) : "read-only"}</span></div>
          </div>
        </div>
      </aside>
      <div className="main">
        <div className="crumbs">
          <span>lockbox</span><span className="sep">/</span><span>{short(CONFIG.lockbox, 4)}</span><span className="sep">/</span><b>{page}</b>
          <span className="right"><SyncChip /></span>
        </div>
        <div className="page">
          {children}
          <Activity />
        </div>
      </div>
    </div>
  );
}

function CheckoutShell({ children }: { children: ReactNode }) {
  return (
    <div className="mk" style={{ minHeight: "100vh" }}>
      <div className="checkout-top">
        <Brand />
        <span className="secure"><Icon.Shield size={14} /> PAYMENT TO A LOCKBOX CONTRACT · STELLAR TESTNET</span>
      </div>
      <div className="checkout">
        {children}
        <Activity />
      </div>
    </div>
  );
}
