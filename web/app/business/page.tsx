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
  const { address } = useWallet();
  const [limit, setLimit] = useState(PAGE);
  const chain = usePoll(() => loadLockbox(limit), 5000, [limit]);
  const [shown, setShown] = useState<Snapshot | null>(null);
  // Keep the last snapshot on screen while a bigger page loads.
  if (chain.data && chain.data !== shown) setShown(chain.data);
  const idx = usePoll(() => indexer.invoices(), 5000);
  const s = chain.data ?? shown;
  const isBusiness = !!address && !!s && address === s.business;
  const notBusiness = !address ? "Connect the business wallet first" : !s ? "Loading the lockbox…" : !isBusiness ? "Only the business can do this" : null;
  const refresh = () => {
    void chain.reload();
    void idx.reload();
  };
  const paymentOf = (id: bigint): IndexedInvoice | undefined => idx.data?.find((i) => BigInt(i.id) === id);
  const [selected, setSelected] = useState<bigint | null>(null);

  // Header figures.
  const open = s?.invoices.filter((i) => STATUS[i.status] === "Open" || STATUS[i.status] === "Financed") ?? [];
  const outstanding = open.reduce((t, i) => {
    const p = paymentOf(i.id);
    return t + (p ? BigInt(p.outstanding) : i.amount);
  }, 0n);
  const collected = idx.data?.reduce((t, i) => t + BigInt(i.paid), 0n) ?? null;
  const locked = !!s && (!!s.active || !!s.request);
  const month = useClientValue(() => new Date().toLocaleDateString(undefined, { month: "long", year: "numeric" }));

  return (
    <>
      <header className="ph">
        <div>
          <h1 data-lines>Invoices <small suppressHydrationWarning>{month ?? ""}</small></h1>
          <p>Each invoice has its own payment address. Clients pay it from any Stellar wallet; the money lands in this lockbox.</p>
        </div>
        <WalletBar expect={s?.business} role="business" />
      </header>
      {chain.error ? <p className="err">Chain read failed: {chain.error}</p> : null}

      <div className="stats">
        <div className="stat dark">
          <div className="label">{locked ? <Icon.Lock size={14} /> : <Icon.Unlock size={14} />} Lockbox balance</div>
          <div className="value" data-testid="balance">{s ? usdc(s.balance) : "…"} <small>USDC</small></div>
          <div className="sub">{!s ? "…" : s.active ? "Locked: repaying the financier" : s.request ? "Locked: advance requested" : s.held > 0n ? `${usdc(s.free)} yours to withdraw; ${usdc(s.held)} held for the financier` : "Yours to withdraw"}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Invoice size={14} /> Outstanding</div>
          <div className="value">{s ? usdc(outstanding) : "…"} <small>USDC</small></div>
          <div className="sub">{s ? `${open.length} open invoice${open.length === 1 ? "" : "s"}` : "…"}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Bank size={14} /> Financing</div>
          <div className="value">{!s ? "…" : s.active ? <>{usdc(s.owed)} <small>owed</small></> : s.request ? "Requested" : "None"}</div>
          <div className="sub">{!s ? "…" : s.active ? `invoice ${s.active.invoice_id}, repaid first` : s.request ? `invoice ${s.request.invoice_id}, awaiting financier` : `advance up to ${s.maxBps / 100}% of an invoice`}</div>
        </div>
        <div className="stat">
          <div className="label"><Icon.Trend size={14} /> Collected</div>
          <div className="value">{collected !== null ? usdc(collected) : "–"} <small>USDC</small></div>
          <div className="sub">{idx.error ? "indexer unavailable" : "paid to invoice addresses"}</div>
        </div>
      </div>

      <div className="cols">
        <div className="stack">
          <div className="card">
            <div className="card-h">
              <h2>Invoice ledger</h2>
              <span className="eyebrow">Financing state from the chain, payments from the indexer</span>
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
                          <div className="cell-sub">{inv.acknowledged ? "acknowledged on-chain" : "not acknowledged yet"}</div>
                        </td>
                        <td className="num cell-main">{usdc(inv.amount)}</td>
                        <td className="small">{date(inv.due)}</td>
                        <td>
                          <Pill tone={financingTone(STATUS[inv.status] ?? "")}>{STATUS[inv.status]}</Pill>
                          {s.request?.invoice_id === inv.id ? <> <Pill tone="info">advance requested</Pill></> : null}
                          {busy && STATUS[inv.status] === "Open" ? <div className="cell-sub">lockbox busy</div> : null}
                        </td>
                        <td data-testid={`payment-${inv.id}`}>
                          {p ? <><Pill tone={paymentTone(p.paymentStatus)}>{p.paymentStatus}</Pill> <div className="cell-sub">{usdc(BigInt(p.paid))} paid</div></> : <span className="muted">–</span>}
                        </td>
                        <td className="num">
                          <button type="button" className="link" onClick={() => setSelected(selected === inv.id ? null : inv.id)}>
                            {selected === inv.id ? "close" : "details"}
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                  {s && s.invoices.length === 0 && s.archived.length === 0 ? <tr><td colSpan={7} className="muted">No invoices yet. Create one on the right.</td></tr> : null}
                  {s && s.archived.length > 0 ? (
                    <tr data-testid="archived-invoices"><td colSpan={7} className="muted">
                      Invoice {s.archived.join(", ")} {s.archived.length === 1 ? "is" : "are"} archived on chain after a long idle time
                      and not shown. Its record is kept; restoring the entry brings it back.
                    </td></tr>
                  ) : null}
                  {!s ? <tr><td colSpan={7} className="muted">Loading from the chain…</td></tr> : null}
                </tbody>
              </table>
            </div>
            {s && s.total > limit ? (
              <div className="table-more">
                <span className="muted small">Showing the newest {Math.min(limit, s.total)} of {s.total} invoices.</span>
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
      s.active ? "Locked: a financing is open (FinancingOpen)" :
      s.request ? "Locked: an advance request is pending (RequestPending)" :
      s.free <= 0n ? (s.held > 0n ? "Nothing to withdraw: the rest is held for the financier" : "Nothing to withdraw") :
      value === null || value <= 0n ? "Enter an amount" :
      value > s.free ? `More than the ${usdc(s.free)} USDC you can withdraw` : null);
  return (
    <div className="card">
      <div className="card-h"><h2>Withdraw to your wallet</h2></div>
      <div className="form">
        <label>Amount in USDC (blank = everything)<input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={s ? usdc(s.free) : ""} inputMode="decimal" /></label>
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
        <div className="card-h"><h2>Financing open</h2><Pill tone="info">invoice {String(a.invoice_id)}</Pill></div>
        <div className="bar-row">
          <div className="top"><span>Repaid <b className="fig">{usdc(BigInt(a.repaid))}</b></span><span className="muted fig">of {usdc(total)} USDC</span></div>
          <div className="bar"><span style={{ width: `${Math.min(100, pct)}%` }} /></div>
        </div>
        <dl className="kv" style={{ marginTop: 12 }}>
          <dt>Financier</dt><dd><Addr value={a.financier} /></dd>
          <dt>Advanced</dt><dd className="fig">{usdc(BigInt(a.principal))} + {usdc(BigInt(a.fee))} fee</dd>
          <dt>Still owed</dt><dd><b className="fig">{usdc(s.owed)} USDC</b></dd>
        </dl>
        <p className="muted small" style={{ margin: "12px 0" }}>Every payment into the lockbox repays this first. You can also close it early from your wallet.</p>
        <div className="form">
          <label>Repay in USDC (blank = all owed)<input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={usdc(s.owed)} inputMode="decimal" /></label>
        </div>
        <TxButton
          label="Repay from my wallet"
          testId="repay"
          variant="secondary"
          disabledReason={notBusiness ?? (value === null || value <= 0n ? "Enter an amount" : null)}
          run={() => send(address!, L, "repay", [sc.i128(value!)], [usdcTransfer(address!, L, (v) => v > 0n && v <= value!)])}
          onDone={() => { setAmount(""); onDone(); }}
        />
      </div>
    );
  }
  if (s.request) {
    const r = s.request;
    return (
      <div className="card" data-testid="financing">
        <div className="card-h"><h2>Advance requested</h2><Pill tone="warn">waiting on financier</Pill></div>
        <div className="big-amount">{usdc(BigInt(r.principal))}<small>USDC now</small></div>
        <p className="muted small" style={{ margin: 0 }}>on invoice {String(r.invoice_id)}, repaid as {usdc(BigInt(r.principal) + BigInt(r.fee))} USDC</p>
        <dl className="kv" style={{ marginTop: 12 }}>
          <dt>Financier</dt><dd><Addr value={r.financier} /></dd>
        </dl>
        <p className="muted small" style={{ margin: "12px 0 0" }}>Withdrawals are locked until the financier advances or you revoke.</p>
        <TxButton label="Revoke request" testId="revoke" variant="danger" disabledReason={notBusiness}
          run={() => send(address!, L, "revoke_request")} onDone={onDone} />
      </div>
    );
  }
  return (
    <div className="card" data-testid="financing">
      <div className="card-h"><h2>Financing</h2><Pill>none open</Pill></div>
      <p className="muted small" style={{ margin: 0 }}>
        Open an acknowledged invoice&apos;s details to request an advance of up to {s.maxBps / 100}% of its amount.
      </p>
    </div>
  );
}

function CreateInvoice({ notBusiness, onDone }: { notBusiness: string | null; onDone: (id: bigint) => void }) {
  const { address } = useWallet();
  const [amount, setAmount] = useState("10");
  const [days, setDays] = useState("30");
  const [debtor, setDebtor] = useState(CONFIG.demo.client);
  const [ref, refCtl] = useReference();
  const value = parse(amount);
  const dueDays = /^\d{1,4}$/.test(days.trim()) ? Number(days) : NaN;
  const reason = notBusiness ?? (
    value === null || value <= 0n ? "Enter an amount" :
    !(dueDays >= 1 && dueDays <= 3650) ? "Due in 1 to 3650 days" :
    !isAccount(debtor) ? "Enter the client's G address" :
    debtor === address ? "The client can't be the business itself (InvalidDebtor)" :
    !ref.hex ? "Enter the invoice number (or choose the invoice file)" : null);
  return (
    <div className="card">
      <div className="card-h"><h2>New invoice</h2><Icon.Plus /></div>
      <form className="form" onSubmit={(e) => e.preventDefault()}>
        <div className="row">
          <label>Amount (USDC)<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" data-testid="new-amount" /></label>
          <label>Due in (days)<input value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" data-testid="new-days" /></label>
        </div>
        <label>Client&apos;s Stellar account<input className="mono" value={debtor} onChange={(e) => setDebtor(e.target.value.trim())} data-testid="new-debtor" /></label>
        <ReferenceFields ctl={refCtl} testId="new-ref" label="Invoice number" />
        {ref.hex ? <span className="muted small">Reference <span className="mono">{shortRef(ref.hex)}</span>: the client enters the same {refCtl.file ? "file" : "number"} to acknowledge. A reference can&apos;t be used twice.</span> : null}
      </form>
      <TxButton
        label="Create invoice"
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
  const [financier, setFinancier] = useState(CONFIG.demo.financier);
  const [principal, setPrincipal] = useState(usdc(cap));
  const [fee, setFee] = useState(inv ? usdc(inv.amount / 50n) : "0");
  if (!inv) return null;
  const w = toW(L, id);
  const payLink = typeof window === "undefined" ? "" : `${window.location.origin}${withNetwork(`/pay/${L}/${id}`)}`;
  const p = parse(principal);
  const f = parse(fee);
  const status = STATUS[inv.status];
  const reason =
    notBusiness ??
    (inv.ever_financed ? "Already financed once (AlreadyFinanced)" :
      status !== "Open" ? `Invoice is ${status} (NotOpen)` :
      !inv.acknowledged ? "The client hasn't acknowledged it yet (NotAcknowledged)" :
      Number(inv.due) <= Date.now() / 1000 ? "Past due (PastDue)" :
      s.active ? "Another financing is open (FinancingOpen)" :
      s.request ? "A request is already pending (RequestPending)" :
      !isAddress(financier) ? "Enter the financier's address" :
      financier === s.business || financier === L ? "The financier can't be the business or the lockbox (InvalidFinancier)" :
      financier === inv.debtor ? "The financier can't be the invoice's client (InvalidFinancier)" :
      p === null || p <= 0n || f === null || f < 0n ? "Enter the terms" :
      p > cap ? `Above the ${s.maxBps / 100}% cap of ${usdc(cap)} USDC (AdvanceTooLarge)` :
      p + f > inv.amount ? `Advance plus fee can't exceed the invoice's ${usdc(inv.amount)} USDC (AdvanceTooLarge)` : null);

  return (
    <div className="card" data-testid="detail">
      <div className="card-h">
        <h2>Invoice {String(id)}: {usdc(inv.amount)} USDC</h2>
        <div className="pills">
          <Pill tone={financingTone(status ?? "")}>{status}</Pill>
          <Link className="link" href={`/invoices/${id}`}>Full history</Link>
        </div>
      </div>
      <div className="paybox">
        <Qr text={w} />
        <div>
          <span className="eyebrow">Payment address</span>
          <div style={{ margin: "6px 0 8px" }}><Addr value={w} full /></div>
          <p className="muted small">
            A normal Stellar address. USDC sent here credits lockbox <Addr value={L} /> and carries invoice
            id {String(id)} in the transfer event. Its reference is <span className="mono" data-testid="detail-ref">{shortRef(refHex(inv.reference))}</span>.
            Send the client this link with the invoice:
          </p>
          <a href={payLink} data-testid="paylink" className="mono small" style={{ wordBreak: "break-all" }}>{payLink}</a>
        </div>
      </div>

      <div style={{ borderTop: "1px solid var(--line)", margin: "18px -18px 0", padding: "16px 18px 0" }}>
        <div className="card-h"><h2>Request an advance</h2><span className="eyebrow">Up to {s.maxBps / 100}% of the invoice: {usdc(cap)} USDC</span></div>
        <div className="rule">
          From the moment you request until the financing closes, <b>every inflow to this lockbox repays the financier
          first</b>, whichever invoice it was for, and withdrawals are locked.
        </div>
        {s.free > 0n && !s.active && !s.request ? (
          <div className="warnbox" data-testid="balance-warning">
            The lockbox holds <b>{usdc(s.free)} USDC</b> of yours right now. Withdraw it first, or it goes to the financier.
          </div>
        ) : null}
        <form className="form" onSubmit={(e) => e.preventDefault()}>
          <label>Financier&apos;s Stellar account<input className="mono" value={financier} onChange={(e) => setFinancier(e.target.value.trim())} /></label>
          <div className="row">
            <label>Advance (USDC)<input value={principal} onChange={(e) => setPrincipal(e.target.value)} data-testid="principal" /></label>
            <label>Fee (USDC)<input value={fee} onChange={(e) => setFee(e.target.value)} data-testid="fee" /></label>
          </div>
        </form>
        <p className="muted small" style={{ margin: "10px 0 0" }}>
          You receive <b className="fig">{p !== null ? usdc(p) : "…"} USDC</b> now; the financier is repaid <b className="fig">{p !== null && f !== null ? usdc(p + f) : "…"} USDC</b>.
        </p>
        <TxButton
          label="Request advance"
          testId="request"
          disabledReason={reason}
          run={() => send(address!, L, "request_advance", [sc.u64(id), sc.addr(financier), sc.i128(p!), sc.i128(f!)])}
          onDone={onDone}
        />
      </div>
    </div>
  );
}
