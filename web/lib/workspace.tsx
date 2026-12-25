"use client";
// Whose lockbox the app shows. A connected wallet's lockbox is the one the factory deployed for it
// (factory.lockbox_of); without a wallet, or for a wallet that has none yet, the desks show the start screen instead
// of anyone else's data (D-074). The answer is written to lib/active.ts, which the readers use.
import { createContext, useCallback, useContext, useEffect, useLayoutEffect, useState, type ReactNode } from "react";
import { setActiveLockbox } from "./active.ts";
import { read, sc } from "./chain.ts";
import { CONFIG } from "./config.ts";
import { useWallet } from "./wallet.tsx";

export type WorkspaceStatus = "disconnected" | "loading" | "none" | "ready" | "error";

interface Workspace {
  status: WorkspaceStatus;
  /** The connected wallet's lockbox, once status is "ready". */
  lockbox: string | null;
  error: string | null;
  /**
   * Looks the lockbox up again. After a create, pass the new lockbox (the deploy call returns it): it is used at once,
   * since RPC may take a while to show it to lockbox_of.
   */
  refresh: (created?: string) => void;
}

const Ctx = createContext<Workspace | null>(null);

export function WorkspaceProvider({ children }: { children: ReactNode }) {
  const { address } = useWallet();
  const [found, setFound] = useState<{ address: string; lockbox: string | null; error: string | null } | null>(null);
  const [tries, setTries] = useState(0);

  useEffect(() => {
    if (!address) return;
    let live = true;
    void (async () => {
      // A new lockbox can take a while to show in RPC's view: after a create, keep asking for a minute rather than
      // offer Create again (audit).
      for (let i = 0; ; i++) {
        try {
          const lb = await read<string | null | undefined>(CONFIG.factory, "lockbox_of", [sc.addr(address)]);
          if (!live) return;
          if (lb || i >= (tries > 0 ? 30 : 0)) {
            setFound({ address, lockbox: lb ?? null, error: null });
            return;
          }
        } catch (e) {
          if (!live) return;
          if (i >= 2) {
            setFound({ address, lockbox: null, error: e instanceof Error ? e.message : String(e) });
            return;
          }
        }
        await new Promise((r) => setTimeout(r, 2000));
        if (!live) return;
      }
    })();
    return () => { live = false; };
  }, [address, tries]);

  const refresh = useCallback((created?: string) => {
    // The deploy transaction succeeded and returned the lockbox: no need to wait for RPC to show it.
    if (address && created && /^C[A-Z2-7]{55}$/.test(created)) setFound({ address, lockbox: created, error: null });
    else setTries((n) => n + 1);
  }, [address]);
  const current = found && found.address === address ? found : null;
  const status: WorkspaceStatus = !address ? "disconnected" : !current ? "loading" : current.error ? "error" : current.lockbox ? "ready" : "none";
  const lockbox = status === "ready" ? current!.lockbox : null;
  // A layout effect runs before any page's data effects in the same commit, so a desk never reads with an empty or
  // stale active lockbox (an empty one would mean the demo lockbox's routes; audit, Dec 25).
  useLayoutEffect(() => { setActiveLockbox(lockbox ?? ""); }, [lockbox]);
  return (
    <Ctx.Provider value={{ status, lockbox, error: current?.error ?? null, refresh }}>
      {children}
    </Ctx.Provider>
  );
}

export function useWorkspace(): Workspace {
  const v = useContext(Ctx);
  if (!v) throw new Error("useWorkspace outside WorkspaceProvider");
  return v;
}
