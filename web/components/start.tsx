"use client";
// The first screen of every desk for a wallet that has nothing to show yet: connect, then (for a business) create
// the lockbox. Nothing here reads anyone else's data (D-074).
import Link from "next/link";
import type { ReactNode } from "react";
import { useState } from "react";
import { Icon } from "./icons.tsx";
import { Addr, TxButton } from "./ui.tsx";
import { sc, send, server } from "@/lib/chain.ts";
import { usePoll } from "@/lib/hooks.ts";
import { CONFIG } from "@/lib/config.ts";
import { useWallet } from "@/lib/wallet.tsx";
import { useWorkspace } from "@/lib/workspace.tsx";

const STEPS = ["Connect wallet", "Create lockbox", "Issue invoice"] as const;

/** Shows `children` once the connected wallet has a lockbox; until then, the steps to get one. */
export function NeedsLockbox({ children }: { children: ReactNode }) {
  const ws = useWorkspace();
  if (ws.status === "ready") return <div key={ws.lockbox!}>{children}</div>;
  return <Start />;
}

/** The start screen. `lender`: a lender only needs a wallet. */
export function Start({ lender = false }: { lender?: boolean }) {
  const { address, connect, connecting, error } = useWallet();
  const ws = useWorkspace();
  const step = !address ? 0 : 1;
  const steps = lender ? STEPS.slice(0, 1) : STEPS;
  return (
    <section className="start" data-testid="start">
      <ol className="start-steps" aria-label="Steps">
        {steps.map((s, i) => (
          <li key={s} className={i < step ? "done" : i === step ? "now" : ""}>
            <span className="start-n">{i < step ? <Icon.Check size={13} /> : i + 1}</span>{s}
          </li>
        ))}
      </ol>
      {!address ? (
        <div className="start-body">
          <span className="start-icon"><Icon.Wallet size={22} /></span>
          <h2>Connect wallet</h2>
          <button type="button" className="btn btn-primary btn-lg" onClick={() => void connect()} disabled={connecting} data-testid="start-connect">
            <Icon.Wallet /> {connecting ? "Connecting…" : "Connect wallet"}
          </button>
          {error ? <p className="err">{error}</p> : null}
        </div>
      ) : ws.status === "loading" ? (
        <div className="start-body"><p className="muted">…</p></div>
      ) : ws.status === "error" ? (
        <div className="start-body">
          <h2>Lookup failed</h2>
          <p className="err small">{ws.error}</p>
          <button type="button" className="btn btn-secondary" onClick={() => ws.refresh()}>Retry</button>
        </div>
      ) : (
        <CreateLockbox address={address} />
      )}
      <div className="start-foot">
        <Link className="link" href="/proof">Demo</Link>
      </div>
    </section>
  );
}

function CreateLockbox({ address }: { address: string }) {
  const ws = useWorkspace();
  const [cap, setCap] = useState("80");
  const pct = Number(cap);
  const valid = /^\d{1,3}$/.test(cap) && pct >= 1 && pct <= 100;
  // Stellar creates an account only when it first receives XLM; until then it can't sign anything, so say so first.
  const acct = usePoll(() => server.getAccount(address).then(() => true, (e: unknown) => {
    if (e instanceof Error && /not found/i.test(e.message)) return false;
    throw e;
  }), 6000, [address]);
  if (acct.data === false) return <FundWallet address={address} onFunded={() => void acct.reload()} />;
  return (
    <div className="start-body">
      <span className="start-icon"><Icon.Lock size={22} /></span>
      <h2>Create lockbox</h2>
      <form className="form start-form" onSubmit={(e) => e.preventDefault()}>
        <label>Advance cap (%)
          <input inputMode="numeric" value={cap} onChange={(e) => setCap(e.target.value.trim())} data-testid="lockbox-cap" />
        </label>
      </form>
      <TxButton
        label="Create lockbox"
        testId="create-lockbox"
        disabledReason={!valid ? "1 to 100" : null}
        run={() => send(address, CONFIG.factory, "deploy", [sc.addr(address), sc.u32(pct * 100)])}
        onDone={(sent) => ws.refresh(typeof sent.result === "string" ? sent.result : undefined)}
      />
    </div>
  );
}

/** A wallet Stellar hasn't created yet: it needs XLM before it can create a lockbox. */
function FundWallet({ address, onFunded }: { address: string; onFunded: () => void }) {
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const friendbot = async () => {
    setBusy(true);
    setErr(null);
    try {
      const r = await fetch(`https://friendbot.stellar.org/?addr=${address}`, { signal: AbortSignal.timeout(30_000) });
      if (!r.ok && r.status !== 400) throw new Error(`Friendbot: HTTP ${r.status}`);
      onFunded();
    } catch (e) {
      setErr(e instanceof Error ? e.message : String(e));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="start-body" data-testid="fund-wallet">
      <span className="start-icon"><Icon.Wallet size={22} /></span>
      <h2>Unfunded wallet</h2>
      <div className="start-fund">
        <span className="muted small">{CONFIG.mainnet ? "Send 2 XLM to" : "Address"}</span>
        <Addr value={address} full />
      </div>
      {CONFIG.mainnet ? null : (
        <div className="row-actions">
          <button type="button" className="btn btn-primary" onClick={() => void friendbot()} disabled={busy} data-testid="friendbot">
            {busy ? "Funding…" : "Get test XLM"}
          </button>
          {err ? <span className="err small">{err}</span> : null}
        </div>
      )}
    </div>
  );
}
