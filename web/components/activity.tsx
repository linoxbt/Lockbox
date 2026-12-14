"use client";
// The session's transaction log. Several cards disappear once their action
// succeeds (an acknowledged invoice has nothing left to acknowledge, a closed
// financing has nothing to repay), which would take the tx hash with them.
// Every TxButton success is recorded here too, so each hash stays on screen.
import { createContext, useCallback, useContext, useState, type ReactNode } from "react";
import { TxLink } from "./ui.tsx";

export interface Entry { label: string; hash: string; at: number; testId?: string }
const Ctx = createContext<{ entries: Entry[]; push: (e: Omit<Entry, "at">) => void } | null>(null);

export function ActivityProvider({ children }: { children: ReactNode }) {
  const [entries, setEntries] = useState<Entry[]>([]);
  const push = useCallback((e: Omit<Entry, "at">) => setEntries((l) => [{ ...e, at: Date.now() }, ...l].slice(0, 20)), []);
  return <Ctx.Provider value={{ entries, push }}>{children}</Ctx.Provider>;
}

export const useActivity = () => useContext(Ctx);

export function Activity() {
  const a = useActivity();
  if (!a || a.entries.length === 0) return null;
  return (
    <section className="card activity" data-testid="activity">
      <div className="card-h"><h2>Your transactions this session</h2><span className="eyebrow">signed in this browser</span></div>
      <ul>
        {a.entries.map((e) => (
          <li key={e.hash} data-testid={e.testId ? `activity-${e.testId}` : undefined}>
            <span className="when">{new Date(e.at).toLocaleTimeString([], { hour: "2-digit", minute: "2-digit", second: "2-digit" })}</span>
            <span className="pill pill-good">confirmed</span> {e.label} <TxLink hash={e.hash} />
          </li>
        ))}
      </ul>
    </section>
  );
}
