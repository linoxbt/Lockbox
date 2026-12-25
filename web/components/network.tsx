"use client";
// One app, two networks (D-056). NetworkGate applies the visitor's network when the page loads; NetworkSwitch is the
// Testnet / Mainnet control in the header and the menu.
//
// Pages are prerendered on the build's default network. When the visitor wants the other one, the <head> script
// (BOOT_NETWORK) hides the page before it paints; the gate then switches the configuration in a layout effect, before
// any effect reads the chain, and mounts the app again on the new network before the browser shows anything.
import { usePathname } from "next/navigation";
import { Fragment, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { applyNetwork, CONFIG, NETWORK_KEY, NETWORKS, SESSION_NETWORK_KEY, wantedNetwork, type Network } from "@/lib/config.ts";

const useIsoLayoutEffect = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function NetworkGate({ children }: { children: ReactNode }) {
  const [network, setNetwork] = useState<Network>(CONFIG.network);
  useIsoLayoutEffect(() => {
    const want = wantedNetwork();
    // A link that names its network keeps this tab on it for the rest of the visit (session storage), so a reload or
    // a full page load stays there, but it never changes the visitor's saved choice: only the switch below does
    // (audit). A pay link doesn't even do that: paying one invoice shouldn't move the visitor's desk (audit B5).
    if (new URLSearchParams(window.location.search).get("network") === want && !window.location.pathname.startsWith("/pay/")) {
      try { window.sessionStorage.setItem(SESSION_NETWORK_KEY, want); } catch { /* storage blocked */ }
    }
    if (applyNetwork(want)) setNetwork(want);
    document.documentElement.dataset.network = want;
    document.documentElement.removeAttribute("data-net-pending");
  }, []);
  // A new key mounts the whole app again, so nothing keeps state read on the other network.
  return <Fragment key={network}>{children}</Fragment>;
}

/** Where a switch lands: the same page, except pages about one network's invoice or lockbox. */
function target(path: string, n: Network) {
  const page = path.startsWith("/invoices/") ? "/business" : path.startsWith("/pay/") ? "/" : path;
  return `${page}?network=${n}`;
}

export function NetworkSwitch({ compact = false }: { compact?: boolean }) {
  const path = usePathname() ?? "/";
  if (NETWORKS.length < 2) {
    return <span className={`netchip${CONFIG.mainnet ? " netchip-live" : ""}`}>{compact ? (CONFIG.mainnet ? "Mainnet" : "Testnet") : CONFIG.networkLabel}</span>;
  }
  const pick = (n: Network) => {
    if (n === CONFIG.network) return;
    try {
      window.localStorage.setItem(NETWORK_KEY, n);
      window.sessionStorage.setItem(SESSION_NETWORK_KEY, n);
    } catch { /* storage blocked: the address carries it */ }
    // A full load: every client, cache and wallet session starts clean on the new network.
    window.location.assign(target(path, n));
  };
  return (
    <div className={`netswitch${compact ? " compact" : ""}`} role="group" aria-label="Network">
      {NETWORKS.map((n) => (
        <button
          key={n}
          type="button"
          className={`${n}${n === CONFIG.network ? " on" : ""}`}
          aria-pressed={n === CONFIG.network}
          onClick={() => pick(n)}
          title={n === "mainnet" ? "Stellar mainnet: real USDC. The contracts have not had an outside security audit: use small amounts." : "Stellar testnet: test money only"}
          data-testid={`network-${n}`}
          data-short={n === "mainnet" ? "M" : "T"}
        >
          {n === "mainnet" ? "Mainnet" : "Testnet"}
        </button>
      ))}
    </div>
  );
}
