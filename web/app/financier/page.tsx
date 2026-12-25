"use client";
// The lender's desk. Advance stays disabled until every check in the
// pre-advance checklist passes (packages/core/src/checklist.ts), the request
// names the connected wallet, and that wallet holds the principal.
import { useEffect, useState } from "react";
import Link from "next/link";
import { preAdvanceChecklist, type Check } from "@lockbox/core";
import { Icon } from "@/components/icons.tsx";
import { Addr, financingTone, Pill, TxButton, TxLink, WalletBar } from "@/components/ui.tsx";
import { Start } from "@/components/start.tsx";
import { read, sc, send, server, usdc, usdcBalance, usdcTransfer, type Request } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import { usePoll, withTimeout } from "@/lib/hooks.ts";
import { checklistIndexer, indexer, type BookEntry, type FollowedLockbox, type IndexedEvent } from "@/lib/indexer.ts";
import { financings } from "@/lib/describe.ts";
import { isAddress, loadCore, loadLockbox, type Core, type Snapshot } from "@/lib/lockbox.ts";
import { useWallet } from "@/lib/wallet.tsx";
import { RestoreButton, SweepButton } from "@/components/upkeep.tsx";

const date = (secs: bigint | number) => new Date(Number(secs) * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

/** The checklist reads RPC and the indexer; a hung answer fails it after this long instead of spinning (audit). */
const CHECKLIST_TIMEOUT_MS = 45_000;

/** Runs the pre-advance checklist for `r` as `financier`, on lockbox `lb`. */
const checklistFor = (r: Request, financier: string, lb: string, fromLedger: number) =>
  withTimeout(preAdvanceChecklist({
    server, passphrase: CONFIG.passphrase, factory: CONFIG.factory, usdcSac: CONFIG.usdcSac, lockbox: lb,
    invoiceId: BigInt(r.invoice_id), financier, principal: BigInt(r.principal), fee: BigInt(r.fee), seq: BigInt(r.seq),
    ...checklistIndexer(lb), fromLedger,
  }), CHECKLIST_TIMEOUT_MS, "The checks");

/** Where this browser keeps the lockboxes the indexer last named for a lender, to read them from the chain when the
 * indexer can't be reached (audit). Public addresses only. */
const knownKey = (address: string) => `lockbox.lender.${CONFIG.network}.${address}`;
function known(address: string): FollowedLockbox[] {
  try {
    const v = JSON.parse(localStorage.getItem(knownKey(address)) ?? "[]") as unknown;
    return Array.isArray(v) ? v.filter((x): x is FollowedLockbox => !!x && typeof x.lockbox === "string" && /^C[A-Z2-7]{55}$/.test(x.lockbox)) : [];
  } catch {
    return [];
  }
}
function remember(address: string, list: FollowedLockbox[]): void {
  try {
    localStorage.setItem(knownKey(address), JSON.stringify(list.map((b) => ({ lockbox: b.lockbox, business: b.business, deployLedger: b.deployLedger }))));
  } catch { /* storage off */ }
}

export default function FinancierPage() {
  const { address } = useWallet();
  if (!address) {
    return (
      <>
        <header className="ph"><div><h1>Lender</h1></div><WalletBar role="lender" /></header>
        <Start lender />
      </>
    );
  }
  return <LenderDesk key={address} address={address} />;
}

/**
 * Everything that names the connected wallet, in every lockbox the indexer follows: requests addressed to it,
 * financings it funded, USDC held for it. Other lenders' business never shows here (D-074). One indexer request
 * finds the lockboxes that name this wallet, with their events; only those are read from the chain (D-078).
 */
function LenderDesk({ address }: { address: string }) {
  const boxes = usePoll(async () => {
    const l = await indexer.lender(address);
    remember(address, l);
    return l;
  }, 8000, [address]);
  // With the indexer down, the lockboxes it named for this wallet before are still read from the chain.
  const [fallback, setFallback] = useState<FollowedLockbox[]>([]);
  useEffect(() => { setFallback(known(address)); }, [address]);
  const indexerDown = !!boxes.error;
  const list: FollowedLockbox[] = boxes.data ?? (indexerDown ? fallback : []);
  const ids = list.map((b) => b.lockbox).join(",");
  const cores = usePoll(
    () => Promise.all(list.map(async (b) => ({ info: b as FollowedLockbox, core: await loadCore(b.lockbox).catch(() => null) }))),
    5000, [ids],
  );
  const events = { data: boxes.data ? boxes.data.map((b) => ({ lb: b.lockbox, ev: b.events })) : null };
  const refresh = () => { void cores.reload(); void boxes.reload(); };

  // Loaded: the list came from the indexer (or, with it down, from this browser's memory) and was read on chain.
  const loaded = (!!boxes.data || indexerDown) && !!cores.data;
  const mine = (cores.data ?? []).filter((x): x is { info: FollowedLockbox; core: Core } =>
    !!x.core && (x.core.request?.financier === address || x.core.active?.financier === address || x.core.held > 0n));
  const open = mine.filter((x) => x.core.request?.financier === address || x.core.active?.financier === address);
  const fins = (events.data ?? []).flatMap(({ lb, ev }) => financings(ev).filter((f) => f.financier === address).map((f) => ({ ...f, lb })));
  const requests = mine.filter((x) => x.core.request?.financier === address).length;
  const owed = mine.reduce((t, x) => t + (x.core.active?.financier === address ? x.core.owed : 0n), 0n);
  const advanced = fins.reduce((t, f) => t + f.principal, 0n);
  const settled = fins.filter((f) => f.outcome === "Settled").length;

  return (
    <>
      <header className="ph">
        <div>
          <h1>Lender</h1>
        </div>
        <WalletBar role="lender" />
      </header>
      {boxes.error ? <p className="err">Indexer offline: {boxes.error}</p> : null}

      <div className="stats">
        <div className="stat dark">
          <div className="label"><Icon.Clock size={14} /> Requests</div>
          <div className="value">{loaded ? requests : "…"}</div>
          <div className="sub">{!loaded ? "…" : requests ? "Waiting" : "None"}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Bank size={14} /> Owed</div>
          <div className="value">{loaded ? usdc(owed) : "…"} <small>USDC</small></div>
          <div className="sub">{!loaded ? "…" : `${mine.filter((x) => x.core.active?.financier === address).length} open`}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Trend size={14} /> Advanced</div>
          <div className="value">{events.data ? usdc(advanced) : "–"} <small>USDC</small></div>
          <div className="sub">{fins.length} advances</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Check size={14} /> Settled</div>
          <div className="value">{events.data ? settled : "–"}</div>
        </div>
      </div>

      <div className="stack">
        {mine.map((x) => (
          <LockboxCards key={x.info.lockbox} info={x.info} address={address} onDone={refresh}
            events={events.data?.find((e) => e.lb === x.info.lockbox)?.ev ?? []} />
        ))}
        {loaded && !open.length && !indexerDown ? (
          <div className="card" data-testid="no-request">
            <div className="card-h"><h2>Requests</h2><Pill>none</Pill></div>
          </div>
        ) : null}
        {indexerDown && !open.length ? (
          <div className="card" data-testid="requests-unknown">
            <div className="card-h"><h2>Requests</h2><Pill tone="warn">unknown</Pill></div>
            <p className="err small">Indexer offline{fallback.length ? `: ${fallback.length} known lockbox${fallback.length === 1 ? "" : "es"} read on chain` : ""}</p>
          </div>
        ) : null}
        <Book />
        <History address={address} sets={events.data ?? []} />
      </div>
    </>
  );
}

/** One lockbox's cards for this lender: held USDC, the request to it, the financing it funded. */
function LockboxCards({ info, address, events, onDone }: { info: FollowedLockbox; address: string; events: IndexedEvent[]; onDone: () => void }) {
  const lb = info.lockbox;
  const snap = usePoll(() => loadLockbox(1, lb), 5000, [lb]);
  const s = snap.data;
  if (!s) return snap.error ? <p className="err">Chain read failed: {snap.error}</p> : null;
  const done = () => { void snap.reload(); onDone(); };
  return (
    <>
      {s.held > 0n ? <HeldCard lb={lb} onDone={done} /> : null}
      {s.blocked.map((id) => (
        <div key={String(id)} className="warnbox archived-row" data-testid="blocked"><b>Invoice {String(id)} archived</b><RestoreButton lb={lb} id={id} onDone={done} /></div>
      ))}
      {s.request?.financier === address ? <RequestCard lb={lb} fromLedger={info.deployLedger ?? CONFIG.deployLedger} s={s} onDone={done} /> : null}
      {s.active?.financier === address ? <ActiveCard lb={lb} s={s} events={events} onDone={done} /> : null}
    </>
  );
}

/**
 * USDC the lockbox is holding for the connected financier because the token
 * refused a payout (no trustline, frozen). It already counts as repaid (D-039).
 */
function HeldCard({ lb, onDone }: { lb: string; onDone: () => void }) {
  const { address } = useWallet();
  const held = usePoll(() => (address ? read<bigint>(lb, "held", [sc.addr(address)]) : Promise.resolve(null)), 8000, [address, lb]);
  const amount = held.data === null || held.data === undefined ? null : BigInt(held.data);
  const [to, setTo] = useState("");
  const dest = to.trim() || address || "";
  if (amount === 0n) return null;
  return (
    <div className="card" data-testid="held">
      <div className="card-h"><h2>Held</h2><Pill tone="warn">{amount !== null ? `${usdc(amount)} USDC` : "…"}</Pill></div>
      <form className="form" onSubmit={(e) => e.preventDefault()} style={{ marginBottom: 12 }}>
        <label>To
          <input className="mono" value={to} onChange={(e) => setTo(e.target.value)} placeholder={address ?? "G… or C…"} data-testid="claim-to" />
        </label>
      </form>
      <TxButton label="Claim" testId="claim"
        disabledReason={!address ? "Connect wallet" : amount === null ? "Loading…" : amount <= 0n ? "Nothing held" :
          !isAddress(dest) ? "Invalid address" : dest === lb ? "Invalid address" : null}
        run={() => send(address!, lb, "claim", [sc.addr(address!), sc.addr(dest)])}
        onDone={() => { void held.reload(); onDone(); }} />
    </div>
  );
}

function RequestCard({ lb, fromLedger, s, onDone }: { lb: string; fromLedger: number; s: Snapshot; onDone: () => void }) {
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
      const list = await checklistFor(r, address ?? r.financier, lb, fromLedger);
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
    !address ? "Connect wallet" :
    !forMe ? "Another lender" :
    running || !current ? "Checking…" :
    !allPass ? "Checks failed" :
    balance.data != null && balance.data < BigInt(r.principal) ? `Wallet: ${usdc(balance.data)} USDC` :
    null;

  return (
    <div className="card request" data-testid="request-card">
      <div className="req-head">
        <span className="avatar">BU</span>
        <div>
          <h2>Request, invoice {String(r.invoice_id)}</h2>
          <div className="cell-sub"><Addr value={s.business} /></div>
        </div>
        <span style={{ marginLeft: "auto" }}>
          {current ? <Pill tone={allPass ? "good" : "bad"}>{passed}/{current.length}</Pill> : <Pill tone="warn">…</Pill>}
        </span>
      </div>
      <div className="req-body">
        <div className="req-terms">
          <span className="eyebrow">Advance</span>
          <div className="big-amount">{usdc(BigInt(r.principal))}<small>USDC</small></div>
          <div className="muted small">Repay <b className="fig" style={{ color: "var(--ink)" }}>{usdc(BigInt(r.principal) + BigInt(r.fee))} USDC</b></div>
          <dl className="kv" style={{ marginTop: 16 }}>
            <dt>Invoice</dt><dd className="fig">{inv ? `${usdc(inv.amount)} USDC` : "…"}</dd>
            <dt>Due</dt><dd className="fig">{inv ? date(inv.due) : "…"}</dd>
            <dt>Client</dt><dd>{inv ? <Addr value={inv.debtor} /> : "…"}</dd>
            <dt>Lender</dt><dd><Addr value={r.financier} /> {address && !forMe ? <Pill tone="warn">not you</Pill> : null}</dd>
          </dl>
        </div>
        <div className="req-checks">
          <div className="card-h" style={{ marginBottom: 4 }}>
            <span className="eyebrow">Checks</span>
            <button type="button" className="link" onClick={() => void run()} disabled={running}>{running ? "…" : "Re-run"}</button>
          </div>
          <ul className="checks" data-testid="checklist">
            {current ? current.map((c) => (
              <li key={c.key} className={c.ok ? "pass" : "fail"} data-testid={`check-${c.key}`} data-ok={c.ok}>
                <span className="mark">{c.ok ? <Icon.Check size={13} /> : <Icon.X size={13} />}</span>
                <div><b>{c.label}</b>{c.ok ? null : <div className="small">{c.detail}</div>}</div>
              </li>
            )) : <li className="muted">{running ? "Checking…" : "Not run"}</li>}
          </ul>
          {runError ? <p className="err">{runError}</p> : null}
        </div>
      </div>
      <div className="req-foot">
        <span />
        <TxButton
          label={`Advance ${usdc(BigInt(r.principal))} USDC`}
          testId="advance"
          disabledReason={reason}
          run={async () => {
            // The chain may have moved since the list above was drawn: check again
            // against the exact request about to be signed.
            const again = await checklistFor(r, address!, lb, fromLedger);
            setChecks({ key, list: again });
            const failed = again.filter((c) => !c.ok);
            if (failed.length) throw new Error(`Failed: ${failed.map((c) => c.label).join("; ")}`);
            return send(
              address!, lb, "advance",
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

function ActiveCard({ lb, s, events, onDone }: { lb: string; s: Snapshot; events: IndexedEvent[]; onDone: () => void }) {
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
      <div className="card-h"><h2>Financing, invoice {id}</h2><Pill tone="info">open</Pill></div>
      <div className="grid2">
        <div>
          <div className="bar-row">
            <div className="top"><span>Repaid <b className="fig" data-testid="repaid">{usdc(repaid)} of {usdc(total)} USDC</b></span><span className="muted fig">{pct}%</span></div>
            <div className="bar"><span style={{ width: `${Math.min(100, pct)}%` }} /></div>
          </div>
          <dl className="kv" style={{ marginTop: 14 }}>
            <dt>Lender</dt><dd><Addr value={a.financier} /></dd>
            <dt>Advance</dt><dd className="fig">{usdc(BigInt(a.principal))} USDC + {usdc(BigInt(a.fee))} fee</dd>
            <dt>Owed</dt><dd><b className="fig" data-testid="owed">{usdc(s.owed)} USDC</b></dd>
            <dt>Balance</dt><dd className="fig">{usdc(s.balance)} USDC</dd>
          </dl>
        </div>
        <div>
          <h3>Repayments</h3>
          {trail.length ? (
            <table style={{ marginTop: 6 }}>
              <tbody>
                {trail.map((e) => (
                  <tr key={e.eventId}>
                    <td><Pill tone={e.name === "advanced" ? "info" : "good"}>{e.name === "advanced" ? "Advanced" : e.name === "swept" ? "Swept" : "Repaid"}</Pill></td>
                    <td className="num cell-main">{usdc(BigInt(e.name === "advanced" ? e.data.principal ?? "0" : e.name === "swept" ? e.data.paid ?? "0" : e.data.amount ?? "0"))}</td>
                    <td className="num"><TxLink hash={e.txHash} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          ) : <p className="muted small">None</p>}
        </div>
      </div>
      <SweepButton lb={lb} financed free={s.free} owed={s.owed} onDone={onDone} />
      <div style={{ borderTop: "1px solid var(--line)", margin: "16px -18px 0", padding: "14px 18px 0" }}>
        <h3>Release</h3>
        <dl className="kv"><dt>Written off</dt><dd className="fig">{usdc(s.owed > s.balance ? s.owed - s.balance : 0n)} USDC</dd></dl>
        <label className="check small" style={{ margin: "10px 0" }}>
          <input type="checkbox" checked={confirmRelease} onChange={(e) => setConfirmRelease(e.target.checked)} data-testid="release-confirm" />
          {" "}Confirm
        </label>
        <TxButton
          label="Release"
          testId="release"
          variant="danger"
          disabledReason={!address ? "Connect wallet" : !forMe ? "Another lender" :
            !confirmRelease ? "Confirm first" : null}
          run={() => send(address!, lb, "release")}
          onDone={onDone}
        />
      </div>
    </div>
  );
}

const HISTORY = new Set(["advance_requested", "request_revoked", "advanced", "settled", "released"]);
const LABEL: Record<string, string> = {
  advance_requested: "advance requested", request_revoked: "request revoked", advanced: "advanced",
  settled: "settled (repaid in full)", released: "released by lender",
};

/** This lender's history: its requests and financings, in every lockbox, newest first. */
function History({ address, sets }: { address: string; sets: Array<{ lb: string; ev: IndexedEvent[] }> }) {
  const rows: Array<IndexedEvent & { lb: string }> = [];
  for (const { lb, ev } of sets) {
    // Whose request or financing each event belongs to, walking the lockbox's events in order.
    const requestOf = new Map<string, string>();
    const financingOf = new Map<string, string>();
    for (const e of [...ev].sort((a, b) => (a.eventId < b.eventId ? -1 : 1))) {
      const id = e.invoiceId ?? "";
      if (e.name === "advance_requested") requestOf.set(id, e.data.financier ?? "");
      if (e.name === "advanced") financingOf.set(id, e.data.financier ?? requestOf.get(id) ?? "");
      const who = e.name === "advance_requested" || e.name === "request_revoked" ? requestOf.get(id) : financingOf.get(id);
      if (HISTORY.has(e.name) && who === address) rows.push({ ...e, lb });
    }
  }
  rows.sort((a, b) => (a.closedAt < b.closedAt ? 1 : a.closedAt > b.closedAt ? -1 : 0));
  if (!rows.length) return null;
  return (
    <div className="card" data-testid="history">
      <div className="card-h"><h2>History</h2></div>
      <div className="table-wrap">
        <table>
          <thead><tr><th>Ledger</th><th>Invoice</th><th>Event</th><th className="num">USDC</th><th className="num">Tx</th><th>Lockbox</th></tr></thead>
          <tbody>
            {rows.slice(0, 20).map((e) => (
              <tr key={`${e.lb}-${e.eventId}`}>
                <td className="mono small">{e.ledger}</td>
                <td>{e.invoiceId}</td>
                <td><Pill tone={financingTone(e.name === "settled" ? "Settled" : e.name === "released" ? "Released" : e.name === "advanced" ? "Financed" : "")}>{LABEL[e.name]}</Pill></td>
                <td className="num cell-main">{e.data.principal ? usdc(BigInt(e.data.principal)) : e.data.unpaid ? `${usdc(BigInt(e.data.unpaid))} unpaid` : ""}</td>
                <td className="num"><TxLink hash={e.txHash} /></td>
                <td><Addr value={e.lb} /></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

const BOOK_ROWS = 5;

/** The book: acknowledged, never-financed, unpaid invoices in every lockbox, with each debtor's raw history (no score). */
function Book() {
  const book = usePoll(() => indexer.book(), 30_000);
  const [all, setAll] = useState(false);
  const rows: BookEntry[] = book.data ?? [];
  const shown = all ? rows : rows.slice(0, BOOK_ROWS);
  return (
    <div className="card" data-testid="book" id="book">
      <div className="card-h"><h2>Book</h2><Pill>{book.data ? rows.length : "…"}</Pill></div>
      {book.error && !book.data ? <p className="err">Indexer offline: {book.error}</p> : null}
      {book.data && !rows.length ? <p className="muted small">None</p> : null}
      {shown.length ? (
        <div className="table-wrap">
          <table>
            <thead><tr><th>Business</th><th>Invoice</th><th className="num">USDC</th><th>Due</th><th>Debtor</th><th className="num">Debtor paid</th><th className="num">Paid in full</th><th /></tr></thead>
            <tbody>
              {shown.map((r) => (
                <tr key={`${r.lockbox}-${r.id}`} data-testid="book-row">
                  <td><Addr value={r.business || r.lockbox} /></td>
                  <td>{r.id}</td>
                  <td className="num cell-main">{usdc(BigInt(r.amount))}</td>
                  <td className="fig">{date(r.due)}</td>
                  <td><Addr value={r.debtor} /></td>
                  <td className="num fig">{usdc(BigInt(r.debtorHistory.paid))} <span className="muted small">({r.debtorHistory.payments})</span></td>
                  <td className="num fig">{r.debtorHistory.paidInFull}/{r.debtorHistory.invoices}</td>
                  <td className="num"><Link className="link" href={`/invoices/${r.id}?lockbox=${r.lockbox}&from=book`}>Open</Link></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
      {rows.length > BOOK_ROWS ? (
        <button type="button" className="link" onClick={() => setAll(!all)} style={{ marginTop: 14 }}>
          {all ? "Less" : `All ${rows.length}`}
        </button>
      ) : null}
    </div>
  );
}
