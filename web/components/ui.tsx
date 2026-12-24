"use client";
import { useEffect, useId, useState, type ReactNode } from "react";
import QRCode from "qrcode";
import type { Sent } from "@lockbox/core";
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
      <span className={`copied${copied === "no" ? " copy-failed" : ""}`} aria-live="polite">{copied === "yes" ? " copied" : copied === "no" ? " couldn’t copy: select and copy it by hand" : ""}</span>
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
    void QRCode.toDataURL(text, { margin: 1, width: size, errorCorrectionLevel: "M" }).then(setSrc);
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

/**
 * A button that runs one signed transaction and reports the result: the tx
 * hash on success, the contract error name or wallet message on failure.
 * When `disabledReason` is set the button is disabled and the reason shown.
 */
export function TxButton({
  label, run, onDone, disabledReason, variant = "primary", testId,
}: {
  label: string;
  run: () => Promise<Sent>;
  onDone?: (s: Sent) => void;
  disabledReason?: string | null;
  variant?: "primary" | "secondary" | "danger";
  testId?: string;
}) {
  const activity = useActivity();
  const [busy, setBusy] = useState(false);
  const reasonId = useId();
  const [result, setResult] = useState<{ ok: true; sent: Sent } | { ok: false; error: string } | null>(null);
  return (
    <div className="txbutton">
      <button
        type="button"
        className={`btn btn-${variant}`}
        disabled={busy || !!disabledReason}
        aria-describedby={disabledReason ? reasonId : undefined}
        aria-busy={busy}
        data-testid={testId}
        onClick={async () => {
          setBusy(true);
          setResult(null);
          let sent: Sent;
          try {
            sent = await run();
          } catch (e) {
            setResult({ ok: false, error: e instanceof Error ? e.message : String(e) });
            setBusy(false);
            return;
          }
          // The transaction landed: a failure in the follow-up (a refresh) must not read as a failed transaction.
          setResult({ ok: true, sent });
          setBusy(false);
          activity?.push({ label, hash: sent.hash, testId });
          try { onDone?.(sent); } catch (e) { console.error("after transaction", e); }
        }}
      >
        {busy ? "Waiting for wallet / network…" : label}
      </button>
      {disabledReason ? <span className="reason" id={reasonId} data-testid={testId ? `${testId}-reason` : undefined}>{disabledReason}</span> : null}
      <span aria-live="polite" role="status" className="txstatus">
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
          {expect && address !== expect ? <Pill tone="warn">not the {role} of this lockbox: read-only</Pill> : null}
          <button type="button" className="link" onClick={disconnect}>disconnect</button>
        </>
      ) : (
        <button type="button" className="btn btn-primary" onClick={() => void connect()} disabled={connecting} data-testid="connect">
          <Icon.Wallet /> {connecting ? "Connecting…" : `Connect ${role} wallet`}
        </button>
      )}
      {error ? <span className="err">{error}</span> : null}
    </div>
  );
}
