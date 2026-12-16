"use client";
// The financier's desk. Advance stays disabled until every check in the
// pre-advance checklist passes (packages/core/src/checklist.ts), the request
// names the connected wallet, and that wallet holds the principal.
import { useEffect, useState } from "react";
import { preAdvanceChecklist, type Check } from "@lockbox/core";
import { Icon } from "@/components/icons.tsx";
import { Addr, financingTone, Pill, paymentTone, TxButton, TxLink, WalletBar } from "@/components/ui.tsx";
import { read, sc, send, server, STATUS, usdc, usdcBalance, usdcTransfer, type Request } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer, type IndexedEvent, type IndexedInvoice } from "@/lib/indexer.ts";
import { isAddress, L, loadLockbox, PAGE, type Snapshot } from "@/lib/lockbox.ts";
import { useWallet } from "@/lib/wallet.tsx";

const date = (secs: bigint | number) => new Date(Number(secs) * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/** Runs the pre-advance checklist for `r` as `financier`. */
const checklistFor = (r: Request, financier: string) =>
  preAdvanceChecklist({
    server, passphrase: CONFIG.passphrase, factory: CONFIG.factory, usdcSac: CONFIG.usdcSac, lockbox: L,
    invoiceId: BigInt(r.invoice_id), financier, principal: BigInt(r.principal), fee: BigInt(r.fee), seq: BigInt(r.seq),
    indexerUrl: CONFIG.indexerUrl, fromLedger: CONFIG.deployLedger,
  });

export default function FinancierPage() {
  const { address } = useWallet();
  const [limit, setLimit] = useState(PAGE);
  const chain = usePoll(() => loadLockbox(limit), 5000, [limit]);
  const idx = usePoll(() => indexer.invoices(), 5000);
  const events = usePoll(() => indexer.events(), 6000);
  const s = chain.data;
  const refresh = () => { void chain.reload(); void idx.reload(); void events.reload(); };

  // Lifetime figures from the indexed events.
  const ev = events.data ?? [];
  const advanced = ev.filter((e) => e.name === "advanced").reduce((t, e) => t + BigInt(e.data.principal ?? "0"), 0n);
  const settledCount = ev.filter((e) => e.name === "settled").length;
  const financedCount = ev.filter((e) => e.name === "advanced").length;

  return (
    <>
      <header className="ph">
        <div>
          <h1 data-lines>Financier desk</h1>
          <p>Advance against an acknowledged invoice. From then on every payment into the lockbox repays you first.</p>
        </div>
        <WalletBar role="financier" />
      </header>
      {chain.error ? <p className="err">Chain read failed: {chain.error}</p> : null}

      <div className="stats">
        <div className="stat dark">
          <div className="label"><Icon.Clock size={14} /> Waiting on you</div>
          <div className="value">{!s ? "…" : s.request && (!address || s.request.financier === address) ? 1 : 0}</div>
          <div className="sub">{!s ? "…" : !s.request ? "no open request" :
            address && s.request.financier !== address ? "the open request names another financier" :
            `${usdc(BigInt(s.request.principal))} USDC requested${address ? "" : " (connect to check it names you)"}`}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Bank size={14} /> Owed to you</div>
          <div className="value">{!s ? "…" : usdc(s.active ? s.owed : 0n)} <small>USDC</small></div>
          <div className="sub">{!s ? "…" : s.active ? `invoice ${s.active.invoice_id}, repaid ${usdc(BigInt(s.active.repaid))}` : "no open financing"}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Trend size={14} /> Advanced to date</div>
          <div className="value">{events.data ? usdc(advanced) : "–"} <small>USDC</small></div>
          <div className="sub">{financedCount} advance{financedCount === 1 ? "" : "s"} on this lockbox</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Check size={14} /> Settled</div>
          <div className="value">{events.data ? settledCount : "–"}</div>
          <div className="sub">repaid in full, principal + fee</div>
        </div>
      </div>

      <div className="stack">
        {s && s.held > 0n ? <HeldCard onDone={refresh} /> : null}
        {s?.request ? <RequestCard s={s} onDone={refresh} /> : null}
        {s?.active ? <ActiveCard s={s} events={ev} onDone={refresh} /> : null}
        {s && !s.request && !s.active ? (
          <div className="card" data-testid="no-request">
            <div className="card-h"><h2>No open request</h2><Pill>queue empty</Pill></div>
            <p className="muted small" style={{ margin: 0 }}>
              The business asks for an advance on one invoice from its desk, naming you and the terms. It appears here,
              you run the checks, and you advance.
            </p>
          </div>
        ) : null}
        <Book s={s} idx={idx.data ?? null} idxError={idx.error} more={s && s.total > limit ? { loading: chain.loading, next: () => setLimit((n) => n + PAGE) } : null} />
        <History events={ev} />
      </div>
    </>
  );
}

/**
 * USDC the lockbox is holding for the connected financier because the token
 * refused a payout (no trustline, frozen). It already counts as repaid (D-039).
 */
function HeldCard({ onDone }: { onDone: () => void }) {
  const { address } = useWallet();
  const held = usePoll(() => (address ? read<bigint>(L, "held", [sc.addr(address)]) : Promise.resolve(null)), 8000, [address]);
  const amount = held.data === null || held.data === undefined ? null : BigInt(held.data);
  const [to, setTo] = useState("");
  const dest = to.trim() || address || "";
  return (
    <div className="card" data-testid="held">
      <div className="card-h"><h2>Held for you in the lockbox</h2><Pill tone="warn">{amount !== null ? `${usdc(amount)} USDC` : "connect to see"}</Pill></div>
      <p className="muted small" style={{ margin: "0 0 12px" }}>
        A payout to you was refused by USDC (missing trustline or a frozen account), so the lockbox kept it for you. It
        already counts as repaid. Fix the account and claim it, or claim it to another account you control.
      </p>
      <form className="form" onSubmit={(e) => e.preventDefault()} style={{ marginBottom: 12 }}>
        <label>Send to (optional, defaults to this wallet)
          <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder={address ?? "G… or C… address"} data-testid="claim-to" />
        </label>
      </form>
      <TxButton label="Claim" testId="claim"
        disabledReason={!address ? "Connect your wallet first" : amount === null ? "Loading…" : amount <= 0n ? "Nothing is held for this wallet" :
          !isAddress(dest) ? "Enter a valid Stellar address to send it to" : dest === L ? "Can't claim into the lockbox itself" : null}
        run={() => send(address!, L, "claim", [sc.addr(address!), sc.addr(dest)])}
        onDone={() => { void held.reload(); onDone(); }} />
    </div>
  );
}

function RequestCard({ s, onDone }: { s: Snapshot; onDone: () => void }) {
  const { address } = useWallet();
  const r = s.request!;
  const inv = s.invoices.find((i) => i.id === BigInt(r.invoice_id));
  const key = `${r.invoice_id}-${r.seq}-${r.financier}-${r.principal}-${r.fee}-${address ?? ""}`;
  const [checks, setChecks] = useState<{ key: string; list: Check[] } | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const balance = usePoll(() => (address ? usdcBalance(address) : Promise.resolve(null)), 8000, [address]);

  const run = async () => {
    setRunning(true);
    setRunError(null);
    try {
      const list = await checklistFor(r, address ?? r.financier);
      setChecks({ key, list });
    } catch (e) {
      setRunError(e instanceof Error ? e.message : String(e));
    } finally {
      setRunning(false);
    }
  };
  // Re-run whenever the request or the connected wallet changes.
  useEffect(() => { void run(); }, [key]); // eslint-disable-line react-hooks/exhaustive-deps

  const current = checks?.key === key ? checks.list : null;
  const passed = current?.filter((c) => c.ok).length ?? 0;
  const allPass = !!current && current.every((c) => c.ok);
  const forMe = address === r.financier;
  const reason =
    !address ? "Connect the financier wallet first" :
    !forMe ? "This request names another financier" :
    running || !current ? "Running the checklist…" :
    !allPass ? "Every check must pass" :
    balance.data != null && balance.data < BigInt(r.principal) ? `Your wallet holds ${usdc(balance.data)} USDC; the advance is ${usdc(BigInt(r.principal))}` :
    null;

  return (
    <div className="card request" data-testid="request-card">
      <div className="req-head">
        <span className="avatar">BU</span>
        <div>
          <h2>Advance requested on invoice {String(r.invoice_id)}</h2>
          <div className="cell-sub">from business <Addr value={s.business} /></div>
        </div>
        <span style={{ marginLeft: "auto" }}>
          {current ? <Pill tone={allPass ? "good" : "bad"}>{passed} of {current.length} checks pass</Pill> : <Pill tone="warn">checking…</Pill>}
        </span>
      </div>
      <div className="req-body">
        <div className="req-terms">
          <span className="eyebrow">You pay the business now</span>
          <div className="big-amount">{usdc(BigInt(r.principal))}<small>USDC</small></div>
          <div className="muted small">repaid as <b className="fig" style={{ color: "var(--ink)" }}>{usdc(BigInt(r.principal) + BigInt(r.fee))} USDC</b> ({usdc(BigInt(r.fee))} fee)</div>
          <dl className="kv" style={{ marginTop: 16 }}>
            <dt>Invoice</dt><dd className="fig">{inv ? `${usdc(inv.amount)} USDC, due ${date(inv.due)}` : "…"}</dd>
            <dt>Debtor</dt><dd>{inv ? <Addr value={inv.debtor} /> : "…"}</dd>
            <dt>Financier</dt><dd><Addr value={r.financier} /> {address && !forMe ? <Pill tone="warn">not you</Pill> : null}</dd>
          </dl>
        </div>
        <div className="req-checks">
          <div className="card-h" style={{ marginBottom: 4 }}>
            <span className="eyebrow">Pre-advance checklist</span>
            <button type="button" className="link" onClick={() => void run()} disabled={running}>{running ? "checking…" : "re-run"}</button>
          </div>
          <ul className="checks" data-testid="checklist">
            {current ? current.map((c) => (
              <li key={c.key} className={c.ok ? "pass" : "fail"} data-testid={`check-${c.key}`} data-ok={c.ok}>
                <span className="mark">{c.ok ? <Icon.Check size={13} /> : <Icon.X size={13} />}</span>
                <div><b>{c.label}</b><div className="small">{c.detail}</div></div>
              </li>
            )) : <li className="muted">{running ? "Checking the chain and the indexer…" : "Not run yet"}</li>}
          </ul>
          {runError ? <p className="err">{runError}</p> : null}
        </div>
      </div>
      <div className="req-foot">
        <span className="muted small" style={{ maxWidth: "62ch" }}>
          Both history checks add up what already reached this invoice, including the client&apos;s payments that carry
          no invoice id or an unknown one. What is still to come must cover the advance plus its fee.
        </span>
        <TxButton
          label={`Advance ${usdc(BigInt(r.principal))} USDC`}
          testId="advance"
          disabledReason={reason}
          run={async () => {
            // The chain may have moved since the list above was drawn: check again
            // against the exact request about to be signed.
            const again = await checklistFor(r, address!);
            setChecks({ key, list: again });
            const failed = again.filter((c) => !c.ok);
            if (failed.length) throw new Error(`Not sent: ${failed.map((c) => c.label).join("; ")} failed on a final check.`);
            return send(
              address!, L, "advance",
              [sc.u64(BigInt(r.invoice_id)), sc.i128(BigInt(r.principal)), sc.i128(BigInt(r.fee)), sc.u64(BigInt(r.seq))],
              [usdcTransfer(address!, s.business, BigInt(r.principal))],
            );
          }}
          onDone={onDone}
        />
      </div>
    </div>
  );
}

function ActiveCard({ s, events, onDone }: { s: Snapshot; events: IndexedEvent[]; onDone: () => void }) {
  const { address } = useWallet();
  const a = s.active!;
  const total = BigInt(a.principal) + BigInt(a.fee);
  const repaid = BigInt(a.repaid);
  const pct = total > 0n ? Number((repaid * 1000n) / total) / 10 : 0;
  const id = String(a.invoice_id);
  // This financing's trail: everything since the last `advanced` for this invoice.
  const start = events.findLastIndex((e) => e.name === "advanced" && e.invoiceId === id);
  const trail = start < 0 ? [] : events.slice(start).filter((e) => e.invoiceId === id && ["advanced", "swept", "repaid"].includes(e.name));
  const forMe = address === a.financier;
  const [confirmRelease, setConfirmRelease] = useState(false);

  return (
    <div className="card" data-testid="active-card">
      <div className="card-h"><h2>Financing open: invoice {id}</h2><Pill tone="info">repaying</Pill></div>
      <div className="grid2">
        <div>
          <div className="bar-row">
            <div className="top"><span>Repaid <b className="fig" data-testid="repaid">{usdc(repaid)} of {usdc(total)} USDC</b></span><span className="muted fig">{pct}%</span></div>
            <div className="bar"><span style={{ width: `${Math.min(100, pct)}%` }} /></div>
          </div>
          <dl className="kv" style={{ marginTop: 14 }}>
            <dt>Financier</dt><dd><Addr value={a.financier} /></dd>
            <dt>Advanced</dt><dd className="fig">{usdc(BigInt(a.principal))} USDC + {usdc(BigInt(a.fee))} fee</dd>
            <dt>Still owed</dt><dd><b className="fig" data-testid="owed">{usdc(s.owed)} USDC</b></dd>
            <dt>In the lockbox</dt><dd className="fig">{usdc(s.balance)} USDC {s.balance > 0n ? <span className="muted small">(the keeper sweeps it to you)</span> : null}</dd>
          </dl>
        </div>
        <div>
          <h3>Repayment trail</h3>
          {trail.length ? (
            <table style={{ marginTop: 6 }}>
              <tbody>
                {trail.map((e) => (
                  <tr key={e.eventId}>
                    <td><Pill tone={e.name === "advanced" ? "info" : "good"}>{e.name === "advanced" ? "advanced" : e.name === "swept" ? "swept from lockbox" : "repaid by business"}</Pill></td>
                    <td className="num cell-main">{usdc(BigInt(e.name === "advanced" ? e.data.principal ?? "0" : e.name === "swept" ? e.data.paid ?? "0" : e.data.amount ?? "0"))}</td>
                    <td className="num"><TxLink hash={e.txHash} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="muted small">Nothing yet. Payments into the lockbox are swept to you by the keeper.</p>}
        </div>
      </div>
      <div style={{ borderTop: "1px solid var(--line)", margin: "16px -18px 0", padding: "14px 18px 0" }}>
        <h3>Release</h3>
        <p className="muted small" style={{ margin: 0 }}>
          Closes the financing early: the lockbox balance is swept to you first, then you give up the rest
          ({usdc(s.owed > s.balance ? s.owed - s.balance : 0n)} USDC if nothing else arrives). For forgiveness or a
          settlement made off-chain. The business can withdraw again afterwards.
        </p>
        <label className="check small" style={{ margin: "10px 0" }}>
          <input type="checkbox" checked={confirmRelease} onChange={(e) => setConfirmRelease(e.target.checked)} data-testid="release-confirm" />
          {" "}I understand this gives up what is still owed after the sweep. It can&apos;t be undone.
        </label>
        <TxButton
          label="Release the financing"
          testId="release"
          variant="danger"
          disabledReason={!address ? "Connect the financier wallet first" : !forMe ? "Only the financier of this financing can release it" :
            !confirmRelease ? "Tick the box above to confirm" : null}
          run={() => send(address!, L, "release")}
          onDone={onDone}
        />
      </div>
    </div>
  );
}

function Book({ s, idx, idxError, more }: {
  s: Snapshot | null; idx: IndexedInvoice[] | null; idxError: string | null; more: { loading: boolean; next: () => void } | null;
}) {
  if (!s) return null;
  const rows = s.invoices
    .filter((inv) => STATUS[inv.status] === "Open" && inv.acknowledged && !inv.ever_financed)
    .map((inv) => [String(inv.id), inv] as const);
  const pay = (id: string) => idx?.find((i) => i.id === id);
  const debtorHistory = (debtor: string) => {
    if (!idx) return null;
    const theirs = idx.filter((i) => i.debtor === debtor);
    const paid = theirs.filter((i) => i.paymentStatus === "Paid" || i.paymentStatus === "Overpaid").length;
    return `${paid} of ${theirs.length} paid in full`;
  };
  return (
    <div className="card" data-testid="book">
      <div className="card-h">
        <h2>Financeable invoices</h2>
        <span className="eyebrow">Acknowledged, open and never financed</span>
      </div>
      {idxError ? <p className="err">Payment history unavailable: {idxError}</p> : null}
      <div className="table-wrap">
        <table>
          <thead><tr><th>#</th><th>Debtor</th><th className="num">Amount</th><th className="num">Max advance</th><th>Due</th><th>Debtor record</th><th>Payment</th></tr></thead>
          <tbody>
            {rows.map(([id, inv]) => {
              const p = pay(id);
              const past = Number(inv.due) <= Date.now() / 1000;
              return (
                <tr key={id}>
                  <td><span className="idchip">{id}</span></td>
                  <td><Addr value={inv.debtor} /></td>
                  <td className="num cell-main">{usdc(inv.amount)}</td>
                  <td className="num">{usdc((inv.amount * BigInt(s.maxBps)) / 10_000n)}</td>
                  <td className="small">{date(inv.due)} {past ? <Pill tone="bad">past due</Pill> : null}</td>
                  <td className="small">{debtorHistory(inv.debtor) ?? "–"}</td>
                  <td>
                    {p ? <Pill tone={paymentTone(p.paymentStatus)}>{p.paymentStatus}</Pill> : "–"}
                    {p && p.paymentStatus !== "Unpaid" ? <div className="cell-sub">already paid in part: the checklist will refuse it</div> : null}
                  </td>
                </tr>
              );
            })}
            {rows.length === 0 ? <tr><td colSpan={7} className="muted">None right now.</td></tr> : null}
          </tbody>
        </table>
      </div>
      {more ? (
        <div className="table-more">
          <span className="muted small">Checked the newest {s.invoices.length} of {s.total} invoices.</span>
          <button type="button" className="link" disabled={more.loading} onClick={more.next}>{more.loading ? "Loading…" : "Load older"}</button>
        </div>
      ) : null}
      <p className="muted small" style={{ margin: "26px 0 0" }}>The business chooses which invoice to request an advance on.</p>
    </div>
  );
}

const HISTORY = new Set(["advance_requested", "request_revoked", "advanced", "settled", "released"]);
const LABEL: Record<string, string> = {
  advance_requested: "advance requested", request_revoked: "request revoked", advanced: "advanced",
  settled: "settled (repaid in full)", released: "released by financier",
};

function History({ events }: { events: IndexedEvent[] }) {
  const rows = events.filter((e) => HISTORY.has(e.name)).slice(-12).reverse();
  if (!rows.length) return null;
  return (
    <div className="card" data-testid="history">
      <div className="card-h"><h2>Financing history</h2></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Ledger</th><th>Invoice</th><th>Event</th><th className="num">USDC</th><th className="num">Tx</th></tr></thead>
          <tbody>
            {rows.map((e) => (
              <tr key={e.eventId}>
                <td className="mono small">{e.ledger}</td>
                <td>{e.invoiceId}</td>
                <td><Pill tone={financingTone(e.name === "settled" ? "Settled" : e.name === "released" ? "Released" : e.name === "advanced" ? "Financed" : "")}>{LABEL[e.name]}</Pill></td>
                <td className="num cell-main">{e.data.principal ? usdc(BigInt(e.data.principal)) : e.data.unpaid ? `${usdc(BigInt(e.data.unpaid))} unpaid` : ""}</td>
                <td className="num"><TxLink hash={e.txHash} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}
