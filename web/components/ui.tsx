"use client";
import { useCallback, useEffect, useId, useRef, useState, type ReactNode } from "react";
import type { Sent } from "@lockbox/core";
import { followTx, reportPhasesTo, SendError, type Pending, type Phase } from "@/lib/chain.ts";
import { explorerTx } from "@/lib/config.ts";
import { useWallet } from "@/lib/wallet.tsx";
import { useActivity } from "./activity.tsx";
import { Icon } from "./icons.tsx";

export const short = (a: string, n = 6) => (a.length > 2 * n + 1 ? `${a.slice(0, n)}…${a.slice(-n)}` : a);

export function Addr({ value, full = false }: { value: string; full?: boolean }) {
  // "copied" only once the clipboard took it: a payment address that silently failed to copy could leave the
  // clipboard holding something else (audit B7).
  const [copied, setCopied] = useState<"yes" | "no" | null>(null);
  return (
    <button
      type="button"
      className={full ? "addr block" : "addr"}
      title={`${value} (click to copy)`}
      onClick={async () => {
        let ok = false;
        try { await navigator.clipboard.writeText(value); ok = true; } catch { /* no clipboard permission, or none at all */ }
        setCopied(ok ? "yes" : "no");
        setTimeout(() => setCopied(null), ok ? 1200 : 4000);
      }}
    >
      {full ? value : short(value)}
      <span className={`copied${copied === "no" ? " copy-failed" : ""}`} aria-live="polite">{copied === "yes" ? " copied" : copied === "no" ? " copy failed" : ""}</span>
    </button>
  );
}

export function Pill({ children, tone = "neutral" }: { children: ReactNode; tone?: "neutral" | "good" | "warn" | "bad" | "info" }) {
  return <span className={`pill pill-${tone}`}>{children}</span>;
}

export const financingTone = (s: string) =>
  s === "Settled" ? "good" : s === "Financed" ? "info" : s === "Released" ? "warn" : s === "Cancelled" ? "bad" : "neutral";
export const paymentTone = (s: string) =>
  s === "Paid" ? "good" : s === "Partial" ? "warn" : s === "Overpaid" ? "warn" : "neutral";

export function Qr({ text, size = 168 }: { text: string; size?: number }) {
  const [src, setSrc] = useState<string>("");
  useEffect(() => {
    // Loaded on first use: only the invoice, business and pay pages draw one.
    let live = true;
    void import("qrcode").then((q) => q.default.toDataURL(text, { margin: 1, width: size, errorCorrectionLevel: "M" })).then((u) => { if (live) setSrc(u); });
    return () => { live = false; };
  }, [text, size]);
  return src ? <img className="qr" src={src} width={size} height={size} alt={`QR code for ${text}`} /> : null;
}

export function TxLink({ hash }: { hash: string }) {
  return (
    <a className="tx" href={explorerTx(hash)} target="_blank" rel="noreferrer" data-tx={hash}>
      {short(hash, 8)} ↗
    </a>
  );
}

const PHASE: Record<Phase, string> = { prepare: "Preparing…", wallet: "Wallet…", submit: "Submitting…", confirm: "Confirming…" };

/**
 * A button that runs one signed transaction and reports the result: the tx
 * hash on success, the contract error name or wallet message on failure.
 * When `disabledReason` is set the button is disabled and the reason shown.
 * While it runs, the label names the phase (Preparing, Wallet, Submitting,
 * Confirming). A transaction that was sent but not confirmed keeps the button
 * locked and is followed until the network applies it, fails it, or its time
 * bound passes on the network's clock: only then may it be sent again (audit).
 * `onFailed` runs when such a transaction turns out not to have been applied.
 */
export function TxButton({
  label, run, onDone, onFailed, disabledReason, variant = "primary", testId,
}: {
  label: string;
  run: () => Promise<Sent>;
  onDone?: (s: Sent) => void;
  onFailed?: () => void;
  disabledReason?: string | null;
  variant?: "primary" | "secondary" | "danger";
  testId?: string;
}) {
  const activity = useActivity();
  const [phase, setPhase] = useState<Phase | null>(null);
  const [pending, setPending] = useState<Pending | null>(null);
  const reasonId = useId();
  const [result, setResult] = useState<{ ok: true; sent: Sent } | { ok: false; error: string } | null>(null);
  const after = useRef({ onDone, onFailed, label, testId });
  after.current = { onDone, onFailed, label, testId };

  // The transaction landed: a failure in the follow-up (a refresh) must not read as a failed transaction.
  const landed = useCallback((sent: Sent) => {
    const a = after.current;
    setResult({ ok: true, sent });
    activity?.push({ label: a.label, hash: sent.hash, testId: a.testId });
    try { a.onDone?.(sent); } catch (e) { console.error("after transaction", e); }
  }, [activity]);

  useEffect(() => {
    if (!pending) return;
    const stop = new AbortController();
    followTx(pending, stop.signal).then((f) => {
      if (stop.signal.aborted) return;
      setPending(null);
      if (f.status === "success") return landed(f.sent);
      setResult({ ok: false, error: f.status === "failed" ? f.error : `Expired, not applied (tx ${pending.hash.slice(0, 10)}…). Try again.` });
      try { after.current.onFailed?.(); } catch (e) { console.error("after transaction", e); }
    }, () => { /* stopped */ });
    return () => stop.abort();
  }, [pending, landed]);

  const busy = phase !== null || pending !== null;
  return (
    <div className="txbutton">
      <button
        type="button"
        className={`btn btn-${variant}`}
        disabled={busy || !!disabledReason}
        aria-describedby={disabledReason ? reasonId : undefined}
        aria-busy={busy}
        data-testid={testId}
        data-phase={pending ? "confirm" : phase ?? undefined}
        onClick={async () => {
          if (busy) return;
          setPhase("prepare");
          setResult(null);
          const unreport = reportPhasesTo(setPhase);
          let sent: Sent;
          try {
            sent = await run();
          } catch (e) {
            if (e instanceof SendError && e.outcome === "unknown" && e.pending) setPending(e.pending);
            else setResult({ ok: false, error: e instanceof Error ? e.message : String(e) });
            return;
          } finally {
            unreport();
            setPhase(null);
          }
          landed(sent);
        }}
      >
        {pending ? PHASE.confirm : phase ? PHASE[phase] : label}
      </button>
      {disabledReason && disabledReason !== label ? <span className="reason" id={reasonId} data-testid={testId ? `${testId}-reason` : undefined}>{disabledReason}</span> : null}
      <span aria-live="polite" role="status" className="txstatus">
        {pending ? <span className="muted" data-testid={testId ? `${testId}-pending` : undefined}>Unconfirmed <TxLink hash={pending.hash} /></span> : null}
        {result?.ok ? <span className="ok" data-testid={testId ? `${testId}-ok` : undefined}>Confirmed <TxLink hash={result.sent.hash} /></span> : null}
        {result && !result.ok ? <span className="err" role="alert" data-testid={testId ? `${testId}-err` : undefined}>{result.error}</span> : null}
      </span>
    </div>
  );
}

export function WalletBar({ expect, role }: { expect?: string; role: string }) {
  const { address, connect, disconnect, connecting, error } = useWallet();
  return (
    <div className="walletbar">
      {address ? (
        <>
          <span className="muted">Signed in as</span> <Addr value={address} />
          {expect && address !== expect ? <Pill tone="warn">Not the {role}</Pill> : null}
          <button type="button" className="link" onClick={disconnect}>disconnect</button>
        </>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => void connect()} disabled={connecting} data-testid="connect">
          <Icon.Wallet /> {connecting ? "Connecting…" : "Connect wallet"}
        </button>
      )}
      {error ? <span className="err">{error}</span> : null}
    </div>
  );
}
