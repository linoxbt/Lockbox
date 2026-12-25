"use client";
import Link from "next/link";
import { useState } from "react";
import { fromHex, toStroops, toW } from "@lockbox/core";
import { ReferenceFields, refHex, shortRef, useReference } from "@/components/reference.tsx";
import { Icon } from "@/components/icons.tsx";
import { Addr, financingTone, Pill, paymentTone, Qr, TxButton, WalletBar } from "@/components/ui.tsx";
import { sc, send, STATUS, usdc, usdcTransfer } from "@/lib/chain.ts";
import { CONFIG, withNetwork } from "@/lib/config.ts";
import { useClientValue, usePoll } from "@/lib/hooks.ts";
import { indexer, type IndexedInvoice } from "@/lib/indexer.ts";
import { isAccount, isAddress, L, loadLockbox, PAGE, type Snapshot } from "@/lib/lockbox.ts";
import { useWallet } from "@/lib/wallet.tsx";
import { useWorkspace } from "@/lib/workspace.tsx";
import { Start } from "@/components/start.tsx";
import { RestoreButton, SweepButton } from "@/components/upkeep.tsx";

const DAY = 86_400;
const date = (secs: bigint | number) => new Date(Number(secs) * 1000).toLocaleDateString(undefined, { month: "short", day: "numeric", year: "numeric" });

const parse = (v: string): bigint | null => {
  try {
    return toStroops(v);
  } catch {
    return null;
  }
};

export default function BusinessPage() {
  const ws = useWorkspace();
  if (ws.status !== "ready") {
    return (
      <>
        <header className="ph"><div><h1>Business</h1></div><WalletBar role="business" /></header>
        <Start />
      </>
    );
  }
  return <BusinessDesk key={ws.lockbox!} />;
}

function BusinessDesk() {
  const { address } = useWallet();
  const [limit, setLimit] = useState(PAGE);
  const chain = usePoll(() => loadLockbox(limit), 5000, [limit]);
  const [shown, setShown] = useState<Snapshot | null>(null);
  // Keep the last snapshot on screen while a bigger page loads.
  if (chain.data && chain.data !== shown) setShown(chain.data);
  // Payment status for the rows on screen only; the full list (every payment of every invoice) is read once a minute,
  // for the Collected total (audit).
  const idx = usePoll(async () => {
    const page = await indexer.recentInvoices(limit);
    // The invoice behind an open request or financing is always in the table, even when older than the page.
    const extra = [shown?.active?.invoice_id, shown?.request?.invoice_id]
      .filter((x) => x !== undefined && !page.some((i) => BigInt(i.id) === BigInt(x)))
      .map((x): Promise<IndexedInvoice | null> => indexer.invoice(x!).catch(() => null));
    return [...page, ...(await Promise.all(extra)).filter((x): x is IndexedInvoice => !!x)];
  }, 5000, [limit, String(shown?.active?.invoice_id ?? ""), String(shown?.request?.invoice_id ?? "")]);
  const all = usePoll(() => indexer.invoices(), 60_000);
  const s = chain.data ?? shown;
  const isBusiness = !!address && !!s && address === s.business;
  const notBusiness = !address ? "Connect wallet" : !s ? "Loading…" : !isBusiness ? "Business only" : null;
  const refresh = () => {
    void chain.reload();
    void idx.reload();
    void all.reload();
  };
  const paymentOf = (id: bigint): IndexedInvoice | undefined => idx.data?.find((i) => BigInt(i.id) === id);
  const [selected, setSelected] = useState<bigint | null>(null);

  // Header figures.
  const open = s?.invoices.filter((i) => STATUS[i.status] === "Open" || STATUS[i.status] === "Financed") ?? [];
  const outstanding = open.reduce((t, i) => {
    const p = paymentOf(i.id);
    return t + (p ? BigInt(p.outstanding) : i.amount);
  }, 0n);
  const collected = all.data?.reduce((t, i) => t + BigInt(i.paid), 0n) ?? null;
  const locked = !!s && (!!s.active || !!s.request);
  const month = useClientValue(() => new Date().toLocaleDateString(undefined, { month: "long", year: "numeric" }));

  return (
    <>
      <header className="ph">
        <div>
          <h1>Business <small suppressHydrationWarning>{month ?? ""}</small></h1>
        </div>
        <WalletBar expect={s?.business} role="business" />
      </header>
      {chain.error ? <p className="err">Chain read failed: {chain.error}</p> : null}
      {s?.blocked.length ? (
        <div className="warnbox" data-testid="blocked">
          {s.blocked.map((id) => (
            <div key={String(id)} className="archived-row"><b>Invoice {String(id)} archived</b><RestoreButton lb={L} id={id} onDone={refresh} /></div>
          ))}
        </div>
      ) : null}

      <div className="stats">
        <div className="stat dark">
          <div className="label">{locked ? <Icon.Lock size={14} /> : <Icon.Unlock size={14} />} Balance</div>
          <div className="value" data-testid="balance">{s ? usdc(s.balance) : "…"} <small>USDC</small></div>
          <div className="sub">{!s ? "…" : s.active || s.request ? "Locked" : s.held > 0n ? `${usdc(s.free)} free, ${usdc(s.held)} held` : "Free"}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Invoice size={14} /> Outstanding</div>
          <div className="value">{s ? usdc(outstanding) : "…"} <small>USDC</small></div>
          <div className="sub">{s ? `${open.length} open` : "…"}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Bank size={14} /> Financing</div>
          <div className="value">{!s ? "…" : s.active ? <>{usdc(s.owed)} <small>owed</small></> : s.request ? "Requested" : "None"}</div>
          <div className="sub">{!s ? "…" : s.active ? `Invoice ${s.active.invoice_id}` : s.request ? `Invoice ${s.request.invoice_id}` : `Cap ${s.maxBps / 100}%`}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Trend size={14} /> Collected</div>
          <div className="value">{collected !== null ? usdc(collected) : "–"} <small>USDC</small></div>
          <div className="sub">{idx.error || all.error ? "Indexer offline" : "Paid"}</div>
        </div>
      </div>

      <div className="cols">
        <div className="stack">
          <div className="card">
            <div className="card-h">
              <h2>Invoices</h2>
            </div>
            <div className="table-wrap">
              <table data-testid="invoices">
                <thead>
                  <tr><th>#</th><th>Client</th><th className="num">Amount</th><th>Due</th><th>Financing</th><th>Payment</th><th></th></tr>
                </thead>
                <tbody>
                  {s?.invoices.map((inv) => {
                    const p = paymentOf(inv.id);
                    const busy = (s.active && s.active.invoice_id !== inv.id) || (s.request && s.request.invoice_id !== inv.id);
                    return (
                      <tr key={String(inv.id)} className={selected === inv.id ? "selected" : ""} data-testid={`invoice-${inv.id}`}>
                        <td><Link className="idchip" href={`/invoices/${inv.id}`} title={`Open invoice ${inv.id}`}>{String(inv.id)}</Link></td>
                        <td>
                          <Addr value={inv.debtor} />
                          <div className="cell-sub">{inv.acknowledged ? "Acknowledged" : "Not acknowledged"}</div>
                        </td>
                        <td className="num cell-main">{usdc(inv.amount)}</td>
                        <td className="small">{date(inv.due)}</td>
                        <td>
                          <Pill tone={financingTone(STATUS[inv.status] ?? "")}>{STATUS[inv.status]}</Pill>
                          {s.request?.invoice_id === inv.id ? <> <Pill tone="info">Requested</Pill></> : null}
                          {busy && STATUS[inv.status] === "Open" ? <div className="cell-sub">Busy</div> : null}
                        </td>
                        <td data-testid={`payment-${inv.id}`}>
                          {p ? <><Pill tone={paymentTone(p.paymentStatus)}>{p.paymentStatus}</Pill> <div className="cell-sub">{usdc(BigInt(p.paid))}</div></> : <span className="muted">–</span>}
                        </td>
                        <td className="num">
                          <button type="button" className="link" onClick={() => setSelected(selected === inv.id ? null : inv.id)}>
                            {selected === inv.id ? "close" : "details"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {s && s.invoices.length === 0 && s.archived.length === 0 ? <tr><td colSpan={7} className="muted">No invoices</td></tr> : null}
                  {s && s.archived.length > 0 ? (
                    <tr data-testid="archived-invoices"><td colSpan={7}>
                      <div className="archived-list">
                        <span className="muted">Archived</span>
                        {s.archived.map((id) => (
                          <span key={String(id)} className="archived-row"><span className="idchip">{String(id)}</span><RestoreButton lb={L} id={id} onDone={refresh} /></span>
                        ))}
                      </div>
                    </td></tr>
                  ) : null}
                  {!s ? <tr><td colSpan={7} className="muted">Loading…</td></tr> : null}
                </tbody>
              </table>
            </div>
            {s && s.total > limit ? (
              <div className="table-more">
                <span className="muted small">{Math.min(limit, s.total)} of {s.total}</span>
                <button type="button" className="link" disabled={chain.loading} onClick={() => setLimit((n) => n + PAGE)}>
                  {chain.loading ? "Loading…" : "Load older"}
                </button>
              </div>
            ) : null}
          </div>
          {s && selected !== null && s.invoices.some((i) => i.id === selected) ? (
            <InvoiceDetail key={String(selected)} s={s} id={selected} notBusiness={notBusiness} onDone={refresh} />
          ) : null}
        </div>

        <div className="stack">
          <FinancingCard s={s} notBusiness={notBusiness} onDone={refresh} />
          <Withdraw s={s} notBusiness={notBusiness} onDone={refresh} />
          <CreateInvoice notBusiness={notBusiness} onDone={(id) => { refresh(); setSelected(id); }} />
        </div>
      </div>
    </>
  );
}

function Withdraw({ s, notBusiness, onDone }: { s: Snapshot | null; notBusiness: string | null; onDone: () => void }) {
  const { address } = useWallet();
  const [amount, setAmount] = useState("");
  const value = amount ? parse(amount) : s?.free ?? null;
  const reason =
    notBusiness ??
    (!s ? "Loading…" :
      s.active ? "Locked (FinancingOpen)" :
      s.request ? "Locked (RequestPending)" :
      s.free <= 0n ? "Nothing to withdraw" :
      value === null || value <= 0n ? "Enter an amount" :
      value > s.free ? `Max ${usdc(s.free)} USDC` : null);
  return (
    <div className="card">
      <div className="card-h"><h2>Withdraw</h2></div>
      <div className="form">
        <label>Amount<input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={s ? usdc(s.free) : ""} inputMode="decimal" /></label>
      </div>
      <TxButton
        label="Withdraw"
        testId="withdraw"
        variant="secondary"
        disabledReason={reason}
        run={() => send(address!, L, "withdraw", [sc.addr(address!), sc.i128(value!)])}
        onDone={() => { setAmount(""); onDone(); }}
      />
    </div>
  );
}

function FinancingCard({ s, notBusiness, onDone }: { s: Snapshot | null; notBusiness: string | null; onDone: () => void }) {
  const { address } = useWallet();
  const [amount, setAmount] = useState("");
  if (!s) return <div className="card"><h2>Financing</h2><p className="muted">Loading…</p></div>;
  if (s.active) {
    const a = s.active;
    const total = BigInt(a.principal) + BigInt(a.fee);
    const pct = total > 0n ? Number((BigInt(a.repaid) * 1000n) / total) / 10 : 0;
    const value = amount ? parse(amount) : s.owed;
    return (
      <div className="card" data-testid="financing">
        <div className="card-h"><h2>Financing</h2><Pill tone="info">invoice {String(a.invoice_id)}</Pill></div>
        <div className="bar-row">
          <div className="top"><span>Repaid <b className="fig">{usdc(BigInt(a.repaid))}</b></span><span className="muted fig">of {usdc(total)} USDC</span></div>
          <div className="bar"><span style={{ width: `${Math.min(100, pct)}%` }} /></div>
        </div>
        <dl className="kv" style={{ marginTop: 12 }}>
          <dt>Lender</dt><dd><Addr value={a.financier} /></dd>
          <dt>Advance</dt><dd className="fig">{usdc(BigInt(a.principal))} + {usdc(BigInt(a.fee))} fee</dd>
          <dt>Owed</dt><dd><b className="fig">{usdc(s.owed)} USDC</b></dd>
        </dl>
        <div className="form">
          <label>Repay<input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={usdc(s.owed)} inputMode="decimal" /></label>
        </div>
        <TxButton
          label="Repay"
          testId="repay"
          variant="secondary"
          disabledReason={notBusiness ?? (value === null || value <= 0n ? "Enter an amount" : null)}
          run={() => send(address!, L, "repay", [sc.i128(value!)], [usdcTransfer(address!, L, (v) => v > 0n && v <= value!)])}
          onDone={() => { setAmount(""); onDone(); }}
        />
        <SweepButton lb={L} financed free={s.free} owed={s.owed} onDone={onDone} />
      </div>
    );
  }
  if (s.request) {
    const r = s.request;
    return (
      <div className="card" data-testid="financing">
        <div className="card-h"><h2>Request</h2><Pill tone="warn">pending</Pill></div>
        <div className="big-amount">{usdc(BigInt(r.principal))}<small>USDC</small></div>
        <dl className="kv" style={{ marginTop: 12 }}>
          <dt>Invoice</dt><dd className="fig">{String(r.invoice_id)}</dd>
          <dt>Repay</dt><dd className="fig">{usdc(BigInt(r.principal) + BigInt(r.fee))} USDC</dd>
          <dt>Lender</dt><dd><Addr value={r.financier} /></dd>
        </dl>
        <TxButton label="Revoke" testId="revoke" variant="danger" disabledReason={notBusiness}
          run={() => send(address!, L, "revoke_request")} onDone={onDone} />
      </div>
    );
  }
  return (
    <div className="card" data-testid="financing">
      <div className="card-h"><h2>Financing</h2><Pill>none</Pill></div>
    </div>
  );
}

function CreateInvoice({ notBusiness, onDone }: { notBusiness: string | null; onDone: (id: bigint) => void }) {
  const { address } = useWallet();
  // A sample amount on testnet; on mainnet the business types its own.
  const [amount, setAmount] = useState(CONFIG.mainnet ? "" : "10");
  const [days, setDays] = useState("30");
  // The demo accounts fill the form only for the demo business itself (the scripted run); anyone else starts empty,
  // so a real invoice can't go to the demo client by mistake (D-078).
  const [debtor, setDebtor] = useState(address && address === CONFIG.demo.business ? CONFIG.demo.client : "");
  const [ref, refCtl] = useReference();
  const value = parse(amount);
  const dueDays = /^\d{1,4}$/.test(days.trim()) ? Number(days) : NaN;
  const reason = notBusiness ?? (
    value === null || value <= 0n ? "Enter an amount" :
    !(dueDays >= 1 && dueDays <= 3650) ? "Due: 1 to 3650 days" :
    !isAccount(debtor) ? "Enter the client" :
    debtor === address ? "Client is the business (InvalidDebtor)" :
    !ref.hex ? "Enter the invoice number" : null);
  return (
    <div className="card">
      <div className="card-h"><h2>New invoice</h2><Icon.Plus /></div>
      <form className="form" onSubmit={(e) => e.preventDefault()}>
        <div className="row">
          <label>Amount<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" data-testid="new-amount" /></label>
          <label>Due (days)<input value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" data-testid="new-days" /></label>
        </div>
        <label>Client<input className="mono" value={debtor} onChange={(e) => setDebtor(e.target.value.trim())} data-testid="new-debtor" /></label>
        <ReferenceFields ctl={refCtl} testId="new-ref" label="Invoice number" />
        {ref.hex ? <span className="muted small">Reference <span className="mono">{shortRef(ref.hex)}</span></span> : null}
      </form>
      <TxButton
        label="Create"
        testId="create"
        disabledReason={reason}
        run={() => send(address!, L, "create_invoice", [
          sc.i128(value!), sc.u64(Math.floor(Date.now() / 1000) + dueDays * DAY), sc.addr(debtor), sc.bytes(fromHex(ref.hex!)),
        ])}
        onDone={(sent) => onDone(BigInt(sent.result as bigint))}
      />
    </div>
  );
}

function InvoiceDetail({ s, id, notBusiness, onDone }: { s: Snapshot; id: bigint; notBusiness: string | null; onDone: () => void }) {
  const { address } = useWallet();
  const inv = s.invoices.find((i) => i.id === id);
  const cap = inv ? (inv.amount * BigInt(s.maxBps)) / 10_000n : 0n;
  const [financier, setFinancier] = useState(address && address === CONFIG.demo.business ? CONFIG.demo.financier : "");
  const [principal, setPrincipal] = useState(usdc(cap));
  const [fee, setFee] = useState(inv ? usdc(inv.amount / 50n) : "0");
  const [confirmCancel, setConfirmCancel] = useState(false);
  if (!inv) return null;
  const w = toW(L, id);
  const payLink = typeof window === "undefined" ? "" : `${window.location.origin}${withNetwork(`/pay/${L}/${id}`)}`;
  const p = parse(principal);
  const f = parse(fee);
  const status = STATUS[inv.status];
  // The contract's own order of checks for cancel_invoice (AlreadyFinanced, NotOpen, RequestPending).
  const cancelReason =
    inv.ever_financed ? "Financed before (AlreadyFinanced)" :
    status !== "Open" ? `${status} (NotOpen)` :
    s.request?.invoice_id !== undefined && BigInt(s.request.invoice_id) === id ? "Requested (RequestPending)" : null;
  const reason =
    notBusiness ??
    (inv.ever_financed ? "Financed before (AlreadyFinanced)" :
      status !== "Open" ? `${status} (NotOpen)` :
      !inv.acknowledged ? "Not acknowledged (NotAcknowledged)" :
      Number(inv.due) <= Date.now() / 1000 ? "Past due (PastDue)" :
      s.active ? "Financing open (FinancingOpen)" :
      s.request ? "Request pending (RequestPending)" :
      !isAddress(financier) ? "Enter the lender" :
      financier === s.business || financier === L ? "Invalid lender (InvalidFinancier)" :
      financier === inv.debtor ? "Invalid lender (InvalidFinancier)" :
      p === null || p <= 0n || f === null || f < 0n ? "Enter the terms" :
      p > cap ? `Max ${usdc(cap)} USDC (AdvanceTooLarge)` :
      p + f > inv.amount ? `Over the invoice (AdvanceTooLarge)` : null);

  return (
    <div className="card" data-testid="detail">
      <div className="card-h">
        <h2>Invoice {String(id)}: {usdc(inv.amount)} USDC</h2>
        <div className="pills">
          <Pill tone={financingTone(status ?? "")}>{status}</Pill>
          <Link className="link" href={`/invoices/${id}`}>History</Link>
        </div>
      </div>
      <div className="paybox">
        <Qr text={w} />
        <div>
          <span className="eyebrow">Address</span>
          <div style={{ margin: "6px 0 8px" }}><Addr value={w} full /></div>
          <dl className="kv">
            <dt>Reference</dt><dd className="mono" data-testid="detail-ref">{shortRef(refHex(inv.reference))}</dd>
          </dl>
          <span className="eyebrow">Pay link</span>
          <a href={payLink} data-testid="paylink" className="mono small" style={{ wordBreak: "break-all" }}>{payLink}</a>
        </div>
      </div>

      <div style={{ borderTop: "1px solid var(--line)", margin: "18px -18px 0", padding: "16px 18px 0" }}>
        <div className="card-h"><h2>Advance</h2><span className="eyebrow">Max {usdc(cap)} USDC</span></div>
        <p className="small muted" data-testid="inflow-rule"><Icon.Lock size={13} /> All inflows repay the lender first</p>
        {s.free > 0n && !s.active && !s.request ? (
          <div className="warnbox" data-testid="balance-warning">
            Withdraw <b>{usdc(s.free)} USDC</b> first — otherwise it goes to the lender
          </div>
        ) : null}
        <form className="form" onSubmit={(e) => e.preventDefault()}>
          <label>Lender<input className="mono" value={financier} onChange={(e) => setFinancier(e.target.value.trim())} /></label>
          <div className="row">
            <label>Advance<input value={principal} onChange={(e) => setPrincipal(e.target.value)} data-testid="principal" /></label>
            <label>Fee<input value={fee} onChange={(e) => setFee(e.target.value)} data-testid="fee" /></label>
          </div>
        </form>
        <dl className="kv" style={{ marginTop: 10 }}>
          <dt>You get</dt><dd className="fig">{p !== null ? usdc(p) : "…"} USDC</dd>
          <dt>Lender gets</dt><dd className="fig">{p !== null && f !== null ? usdc(p + f) : "…"} USDC</dd>
        </dl>
        <TxButton
          label="Request"
          testId="request"
          disabledReason={reason}
          run={() => send(address!, L, "request_advance", [sc.u64(id), sc.addr(financier), sc.i128(p!), sc.i128(f!)])}
          onDone={onDone}
        />
      </div>

      <div style={{ borderTop: "1px solid var(--line)", margin: "18px -18px 0", padding: "16px 18px 0" }}>
        <h3>Cancel</h3>
        <label className="check small" style={{ margin: "10px 0" }}>
          <input type="checkbox" checked={confirmCancel} onChange={(e) => setConfirmCancel(e.target.checked)} data-testid="cancel-confirm" />
          {" "}Confirm
        </label>
        <TxButton
          label="Cancel"
          testId="cancel"
          variant="danger"
          disabledReason={notBusiness ?? cancelReason ?? (!confirmCancel ? "Confirm first" : null)}
          run={() => send(address!, L, "cancel_invoice", [sc.u64(id)])}
          onDone={() => { setConfirmCancel(false); onDone(); }}
        />
      </div>
    </div>
  );
}
