"use client";
// The financier's screen. Advance stays disabled until every check in the
// pre-advance checklist passes (packages/core/src/checklist.ts), the request
// names the connected wallet, and that wallet holds the principal.
import { useEffect, useState } from "react";
import { preAdvanceChecklist, type Check } from "@lockbox/core";
import { Addr, financingTone, Pill, paymentTone, TxButton, TxLink, WalletBar } from "@/components/ui.tsx";
import { read, sc, send, server, STATUS, usdc, usdcBalance, type ChainInvoice, type Financing, type Request } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer, type IndexedEvent, type IndexedInvoice } from "@/lib/indexer.ts";
import { useWallet } from "@/lib/wallet.tsx";

const L = CONFIG.lockbox;

interface Snapshot {
  business: string;
  maxBps: number;
  balance: bigint;
  active: Financing | null;
  request: Request | null;
  owed: bigint;
  invoices: Map<string, ChainInvoice>;
}

async function load(): Promise<Snapshot> {
  const [business, maxBps, balance, active, request, owed, nextId] = await Promise.all([
    read<string>(L, "business"),
    read<number>(L, "max_advance_bps"),
    usdcBalance(L),
    read<Financing | undefined>(L, "get_active"),
    read<Request | undefined>(L, "get_request"),
    read<bigint>(L, "owed"),
    read<bigint>(L, "next_id"),
  ]);
  const ids: bigint[] = [];
  for (let i = BigInt(nextId) - 1n; i >= 1n && ids.length < 50; i--) ids.push(i);
  const rows = await Promise.all(ids.map(async (id) => [String(id), await read<ChainInvoice>(L, "get_invoice", [sc.u64(id)])] as const));
  return { business, maxBps: Number(maxBps), balance, active: active ?? null, request: request ?? null, owed: BigInt(owed), invoices: new Map(rows) };
}

export default function FinancierPage() {
  const { address } = useWallet();
  const chain = usePoll(load, 5000);
  const idx = usePoll(() => indexer.invoices(), 5000);
  const events = usePoll(() => indexer.events(), 6000);
  const s = chain.data;
  const refresh = () => { void chain.reload(); void idx.reload(); void events.reload(); };

  return (
    <>
      <h1>Financier</h1>
      <p className="lede">
        Lockbox <Addr value={L} /> of business {s ? <Addr value={s.business} /> : "…"}. Advance against an acknowledged
        invoice; from then on every inflow to the lockbox repays you first.
      </p>
      <WalletBar role="financier" />
      {chain.error ? <p className="err">Chain read failed: {chain.error}</p> : null}

      {s?.request ? <RequestCard s={s} onDone={refresh} /> : null}
      {s?.active ? <ActiveCard s={s} events={events.data ?? []} onDone={refresh} /> : null}
      {s && !s.request && !s.active ? (
        <div className="card" data-testid="no-request">
          <h2>No open request</h2>
          <p className="muted">
            The business asks for an advance on one invoice from its screen, naming you and the terms. It appears here;
            you check it and advance.
          </p>
        </div>
      ) : null}

      <Book s={s} idx={idx.data ?? null} idxError={idx.error} />
      <History events={events.data ?? []} />
    </>
  );
}

function RequestCard({ s, onDone }: { s: Snapshot; onDone: () => void }) {
  const { address } = useWallet();
  const r = s.request!;
  const inv = s.invoices.get(String(r.invoice_id));
  const key = `${r.invoice_id}-${r.financier}-${r.principal}-${r.fee}-${address ?? ""}`;
  const [checks, setChecks] = useState<{ key: string; list: Check[] } | null>(null);
  const [running, setRunning] = useState(false);
  const [runError, setRunError] = useState<string | null>(null);
  const balance = usePoll(() => (address ? usdcBalance(address) : Promise.resolve(null)), 8000, [address]);

  const run = async () => {
    setRunning(true);
    setRunError(null);
    try {
      const list = await preAdvanceChecklist({
        server, passphrase: CONFIG.passphrase, factory: CONFIG.factory, usdcSac: CONFIG.usdcSac, lockbox: L,
        invoiceId: BigInt(r.invoice_id), financier: address ?? r.financier, principal: BigInt(r.principal), fee: BigInt(r.fee),
        indexerUrl: CONFIG.indexerUrl, fromLedger: CONFIG.deployLedger,
      });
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
    <div className="card" style={{ marginTop: 16 }} data-testid="request-card">
      <h2>Advance requested on invoice {String(r.invoice_id)}</h2>
      <div className="grid2">
        <dl className="kv">
          <dt>Invoice</dt><dd>{inv ? `${usdc(inv.amount)} USDC, due ${new Date(Number(inv.due) * 1000).toLocaleDateString()}` : "…"}</dd>
          <dt>Debtor</dt><dd>{inv ? <Addr value={inv.debtor} /> : "…"}</dd>
          <dt>Financier</dt><dd><Addr value={r.financier} /> {address && !forMe ? <Pill tone="warn">not you</Pill> : null}</dd>
          <dt>You pay now</dt><dd><b>{usdc(BigInt(r.principal))} USDC</b> to the business</dd>
          <dt>You are repaid</dt><dd><b>{usdc(BigInt(r.principal) + BigInt(r.fee))} USDC</b> ({usdc(BigInt(r.fee))} fee)</dd>
        </dl>
        <div>
          <h3>Pre-advance checklist</h3>
          <ul className="checks" data-testid="checklist">
            {current ? current.map((c) => (
              <li key={c.key} className={c.ok ? "pass" : "fail"} data-testid={`check-${c.key}`} data-ok={c.ok}>
                <span className="mark" aria-hidden>{c.ok ? "✓" : "✗"}</span>
                <div><b>{c.label}</b><div className="muted small">{c.detail}</div></div>
              </li>
            )) : <li className="muted">{running ? "Checking the chain and the indexer…" : "Not run yet"}</li>}
          </ul>
          {runError ? <p className="err">{runError}</p> : null}
          <button type="button" className="link" onClick={() => void run()} disabled={running}>re-run checks</button>
        </div>
      </div>
      <p className="muted small">
        Both history checks look for an earlier payment to this invoice&apos;s address, or a debtor payment with no
        invoice id or an unknown one. Either would mean the money may already have gone to the business.
      </p>
      <TxButton
        label={`Advance ${usdc(BigInt(r.principal))} USDC`}
        testId="advance"
        disabledReason={reason}
        run={() => send(address!, L, "advance", [sc.u64(BigInt(r.invoice_id)), sc.i128(BigInt(r.principal)), sc.i128(BigInt(r.fee))])}
        onDone={onDone}
      />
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

  return (
    <div className="card" style={{ marginTop: 16 }} data-testid="active-card">
      <h2>Financing open: invoice {id}</h2>
      <div className="grid2">
        <div>
          <dl className="kv">
            <dt>Financier</dt><dd><Addr value={a.financier} /></dd>
            <dt>Advanced</dt><dd>{usdc(BigInt(a.principal))} USDC + {usdc(BigInt(a.fee))} fee</dd>
            <dt>Repaid</dt><dd data-testid="repaid">{usdc(repaid)} of {usdc(total)} USDC</dd>
            <dt>Still owed</dt><dd><b data-testid="owed">{usdc(s.owed)} USDC</b></dd>
            <dt>In the lockbox</dt><dd>{usdc(s.balance)} USDC {s.balance > 0n ? <span className="muted small">(the keeper sweeps it to you)</span> : null}</dd>
          </dl>
          <div className="bar" aria-label={`${pct}% repaid`}><span style={{ width: `${Math.min(100, pct)}%` }} /></div>
        </div>
        <div>
          <h3>Repayments</h3>
          {trail.length ? (
            <table>
              <tbody>
                {trail.map((e) => (
                  <tr key={e.eventId}>
                    <td>{e.name === "advanced" ? "advanced" : e.name === "swept" ? "swept from lockbox" : "repaid by business"}</td>
                    <td className="num">{usdc(BigInt(e.name === "advanced" ? e.data.principal ?? "0" : e.name === "swept" ? e.data.repaid ?? "0" : e.data.amount ?? "0"))}</td>
                    <td><TxLink hash={e.txHash} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="muted small">Nothing yet. Payments into the lockbox are swept to you by the keeper.</p>}
        </div>
      </div>
      <h3 style={{ marginTop: 12 }}>Release</h3>
      <p className="muted small">
        Closes the financing early: the lockbox balance is swept to you first, then you give up the rest
        ({usdc(s.owed > s.balance ? s.owed - s.balance : 0n)} USDC if nothing else arrives). Use it for forgiveness or a
        settlement made off-chain. The business can withdraw again afterwards.
      </p>
      <TxButton
        label="Release the financing"
        testId="release"
        variant="danger"
        disabledReason={!address ? "Connect the financier wallet first" : !forMe ? "Only the financier of this financing can release it" : null}
        run={() => send(address!, L, "release")}
        onDone={onDone}
      />
    </div>
  );
}

function Book({ s, idx, idxError }: { s: Snapshot | null; idx: IndexedInvoice[] | null; idxError: string | null }) {
  if (!s) return null;
  const rows = [...s.invoices.entries()].filter(([, inv]) => STATUS[inv.status] === "Open" && inv.acknowledged && !inv.ever_financed);
  const pay = (id: string) => idx?.find((i) => i.id === id);
  const debtorHistory = (debtor: string) => {
    if (!idx) return null;
    const theirs = idx.filter((i) => i.debtor === debtor);
    const paid = theirs.filter((i) => i.paymentStatus === "Paid" || i.paymentStatus === "Overpaid").length;
    return `${paid} of ${theirs.length} invoice(s) paid in full`;
  };
  return (
    <div className="card" style={{ marginTop: 16 }} data-testid="book">
      <h2>Financeable invoices</h2>
      <p className="muted small">
        Acknowledged by the debtor, open and never financed. The business decides which one to request an advance on
        {idxError ? <span className="err"> (payment history unavailable: {idxError})</span> : null}.
      </p>
      <table>
        <thead><tr><th>#</th><th className="num">Amount</th><th className="num">Max advance</th><th>Due</th><th>Debtor</th><th>Debtor history</th><th>Payment</th></tr></thead>
        <tbody>
          {rows.map(([id, inv]) => {
            const p = pay(id);
            const past = Number(inv.due) <= Date.now() / 1000;
            return (
              <tr key={id}>
                <td>{id}</td>
                <td className="num">{usdc(inv.amount)}</td>
                <td className="num">{usdc((inv.amount * BigInt(s.maxBps)) / 10_000n)}</td>
                <td>{new Date(Number(inv.due) * 1000).toLocaleDateString()} {past ? <Pill tone="bad">past due</Pill> : null}</td>
                <td><Addr value={inv.debtor} /></td>
                <td className="small">{debtorHistory(inv.debtor) ?? "–"}</td>
                <td>
                  {p ? <Pill tone={paymentTone(p.paymentStatus)}>{p.paymentStatus}</Pill> : "–"}
                  {p && p.paymentStatus !== "Unpaid" ? <span className="muted small"> already paid in part: the checklist will refuse it</span> : null}
                </td>
              </tr>
            );
          })}
          {rows.length === 0 ? <tr><td colSpan={7} className="muted">None right now.</td></tr> : null}
        </tbody>
      </table>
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
    <div className="card" style={{ marginTop: 16 }} data-testid="history">
      <h2>Financing history</h2>
      <table>
        <thead><tr><th>Ledger</th><th>Invoice</th><th>Event</th><th className="num">USDC</th><th>Tx</th></tr></thead>
        <tbody>
          {rows.map((e) => (
            <tr key={e.eventId}>
              <td>{e.ledger}</td>
              <td>{e.invoiceId}</td>
              <td><Pill tone={financingTone(e.name === "settled" ? "Settled" : e.name === "released" ? "Released" : e.name === "advanced" ? "Financed" : "")}>{LABEL[e.name]}</Pill></td>
              <td className="num">{e.data.principal ? usdc(BigInt(e.data.principal)) : e.data.unpaid ? `${usdc(BigInt(e.data.unpaid))} unpaid` : ""}</td>
              <td><TxLink hash={e.txHash} /></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
