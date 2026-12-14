"use client";
import { useState } from "react";
import { toStroops, toW } from "@lockbox/core";
import { Addr, financingTone, Pill, paymentTone, Qr, TxButton, WalletBar } from "@/components/ui.tsx";
import { read, sc, send, STATUS, usdc, usdcBalance, type ChainInvoice, type Financing, type Request } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer, type IndexedInvoice } from "@/lib/indexer.ts";
import { useWallet } from "@/lib/wallet.tsx";

const L = CONFIG.lockbox;
const DAY = 86_400;

interface Snapshot {
  business: string;
  maxBps: number;
  balance: bigint;
  active: Financing | null;
  request: Request | null;
  owed: bigint;
  invoices: Array<{ id: bigint } & ChainInvoice>;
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
  const ids = [];
  for (let i = BigInt(nextId) - 1n; i >= 1n && ids.length < 50; i--) ids.push(i);
  const invoices = await Promise.all(ids.map(async (id) => ({ id, ...(await read<ChainInvoice>(L, "get_invoice", [sc.u64(id)])) })));
  return { business, maxBps: Number(maxBps), balance, active: active ?? null, request: request ?? null, owed: BigInt(owed), invoices };
}

const parse = (v: string): bigint | null => {
  try {
    return toStroops(v);
  } catch {
    return null;
  }
};

export default function BusinessPage() {
  const { address } = useWallet();
  const chain = usePoll(load, 5000);
  const idx = usePoll(() => indexer.invoices(), 5000);
  const s = chain.data;
  const isBusiness = !!address && !!s && address === s.business;
  const notBusiness = !address ? "Connect the business wallet first" : s && !isBusiness ? "Only the business can do this" : null;
  const refresh = () => {
    void chain.reload();
    void idx.reload();
  };
  const paymentOf = (id: bigint): IndexedInvoice | undefined => idx.data?.find((i) => BigInt(i.id) === id);
  const [selected, setSelected] = useState<bigint | null>(null);

  return (
    <>
      <h1>Business</h1>
      <p className="lede">
        Lockbox <Addr value={L} /> belongs to {s ? <Addr value={s.business} /> : "…"}. Clients pay each invoice&apos;s own
        address; the money lands here.
      </p>
      <WalletBar expect={s?.business} role="business" />
      {chain.error ? <p className="err">Chain read failed: {chain.error}</p> : null}

      <div className="grid">
        <Balance s={s} notBusiness={notBusiness} onDone={refresh} />
        <FinancingCard s={s} notBusiness={notBusiness} onDone={refresh} />
        <CreateInvoice notBusiness={notBusiness} onDone={(id) => { refresh(); setSelected(id); }} />
      </div>

      <div className="card" style={{ marginTop: 16 }}>
        <h2>Invoices</h2>
        <p className="muted small">
          Financing status is read from the contract. Payment status comes from the indexer
          {idx.error ? <span className="err"> (unavailable: {idx.error})</span> : null}: a paid invoice that was never
          financed stays Open on-chain.
        </p>
        <table data-testid="invoices">
          <thead>
            <tr>
              <th>#</th><th className="num">Amount</th><th>Due</th><th>Debtor</th><th>Financing</th><th>Payment</th><th></th>
            </tr>
          </thead>
          <tbody>
            {s?.invoices.map((inv) => {
              const p = paymentOf(inv.id);
              const busy = (s.active && s.active.invoice_id !== inv.id) || (s.request && s.request.invoice_id !== inv.id);
              return (
                <tr key={String(inv.id)} className={selected === inv.id ? "selected" : ""} data-testid={`invoice-${inv.id}`}>
                  <td>{String(inv.id)}</td>
                  <td className="num">{usdc(inv.amount)}</td>
                  <td>{new Date(Number(inv.due) * 1000).toLocaleDateString()}</td>
                  <td>
                    <Addr value={inv.debtor} /> {inv.acknowledged ? <Pill tone="good">acknowledged</Pill> : <Pill>not acknowledged</Pill>}
                  </td>
                  <td>
                    <Pill tone={financingTone(STATUS[inv.status] ?? "")}>{STATUS[inv.status]}</Pill>
                    {s.request?.invoice_id === inv.id ? <> <Pill tone="info">advance requested</Pill></> : null}
                    {busy && STATUS[inv.status] === "Open" ? <> <Pill>lockbox busy</Pill></> : null}
                  </td>
                  <td data-testid={`payment-${inv.id}`}>
                    {p ? <><Pill tone={paymentTone(p.paymentStatus)}>{p.paymentStatus}</Pill> <span className="muted small">{usdc(BigInt(p.paid))} paid</span></> : <span className="muted">–</span>}
                  </td>
                  <td>
                    <button type="button" className="link" onClick={() => setSelected(selected === inv.id ? null : inv.id)}>
                      {selected === inv.id ? "close" : "details"}
                    </button>
                  </td>
                </tr>
              );
            })}
            {s && s.invoices.length === 0 ? <tr><td colSpan={7} className="muted">No invoices yet.</td></tr> : null}
          </tbody>
        </table>
      </div>

      {s && selected !== null && s.invoices.some((i) => i.id === selected) ? (
        <InvoiceDetail key={String(selected)} s={s} id={selected} notBusiness={notBusiness} onDone={refresh} />
      ) : null}
    </>
  );
}

function Balance({ s, notBusiness, onDone }: { s: Snapshot | null; notBusiness: string | null; onDone: () => void }) {
  const { address } = useWallet();
  const [amount, setAmount] = useState("");
  const value = amount ? parse(amount) : s?.balance ?? null;
  const reason =
    notBusiness ??
    (!s ? "Loading…" :
      s.active ? "Locked: a financing is open (FinancingOpen)" :
      s.request ? "Locked: an advance request is pending (RequestPending)" :
      s.balance <= 0n ? "Nothing to withdraw" :
      value === null || value <= 0n ? "Enter an amount" :
      value > s.balance ? "More than the lockbox holds" : null);
  return (
    <div className="card">
      <h2>Lockbox balance</h2>
      <div className="stat" data-testid="balance">{s ? usdc(s.balance) : "…"} <small>USDC</small></div>
      <form className="inline" onSubmit={(e) => e.preventDefault()} style={{ marginTop: 10 }}>
        <label>Amount (blank = all)<input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={s ? usdc(s.balance) : ""} inputMode="decimal" /></label>
      </form>
      <TxButton
        label="Withdraw to my wallet"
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
    const value = amount ? parse(amount) : s.owed;
    return (
      <div className="card" data-testid="financing">
        <h2>Financing open: invoice {String(a.invoice_id)}</h2>
        <dl className="kv">
          <dt>Financier</dt><dd><Addr value={a.financier} /></dd>
          <dt>Advanced</dt><dd>{usdc(a.principal)} USDC + {usdc(a.fee)} fee</dd>
          <dt>Repaid</dt><dd>{usdc(a.repaid)} USDC</dd>
          <dt>Still owed</dt><dd><b>{usdc(s.owed)} USDC</b></dd>
        </dl>
        <p className="muted small" style={{ marginTop: 8 }}>Payments into the lockbox repay this first. You can also repay from your wallet.</p>
        <form className="inline" onSubmit={(e) => e.preventDefault()}>
          <label>Repay (blank = all owed)<input value={amount} onChange={(e) => setAmount(e.target.value)} placeholder={usdc(s.owed)} inputMode="decimal" /></label>
        </form>
        <TxButton
          label="Repay from my wallet"
          testId="repay"
          variant="secondary"
          disabledReason={notBusiness ?? (value === null || value <= 0n ? "Enter an amount" : null)}
          run={() => send(address!, L, "repay", [sc.i128(value!)])}
          onDone={() => { setAmount(""); onDone(); }}
        />
      </div>
    );
  }
  if (s.request) {
    const r = s.request;
    return (
      <div className="card" data-testid="financing">
        <h2>Advance requested: invoice {String(r.invoice_id)}</h2>
        <dl className="kv">
          <dt>Financier</dt><dd><Addr value={r.financier} /></dd>
          <dt>Terms</dt><dd>{usdc(r.principal)} USDC now, {usdc(r.principal + r.fee)} repaid</dd>
        </dl>
        <p className="muted small" style={{ marginTop: 8 }}>Withdrawals are locked until the financier advances or you revoke.</p>
        <TxButton label="Revoke request" testId="revoke" variant="danger" disabledReason={notBusiness}
          run={() => send(address!, L, "revoke_request")} onDone={onDone} />
      </div>
    );
  }
  return (
    <div className="card" data-testid="financing">
      <h2>Financing</h2>
      <p className="muted">None open. Pick an acknowledged invoice below to request an advance (up to {s.maxBps / 100}% of its amount).</p>
    </div>
  );
}

function CreateInvoice({ notBusiness, onDone }: { notBusiness: string | null; onDone: (id: bigint) => void }) {
  const { address } = useWallet();
  const [amount, setAmount] = useState("10");
  const [days, setDays] = useState("30");
  const [debtor, setDebtor] = useState(CONFIG.demo.client);
  const value = parse(amount);
  const reason = notBusiness ?? (value === null || value <= 0n ? "Enter an amount" : !/^G[A-Z2-7]{55}$/.test(debtor) ? "Enter the client's G address" : null);
  return (
    <div className="card">
      <h2>New invoice</h2>
      <form className="inline" onSubmit={(e) => e.preventDefault()}>
        <label>Amount (USDC)<input value={amount} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" size={8} data-testid="new-amount" /></label>
        <label>Due in (days)<input value={days} onChange={(e) => setDays(e.target.value)} inputMode="numeric" size={4} /></label>
        <label style={{ flex: "1 1 100%" }}>Client (debtor)<input className="mono" value={debtor} onChange={(e) => setDebtor(e.target.value.trim())} data-testid="new-debtor" /></label>
      </form>
      <TxButton
        label="Create invoice"
        testId="create"
        disabledReason={reason}
        run={() => send(address!, L, "create_invoice", [
          sc.i128(value!), sc.u64(Math.floor(Date.now() / 1000) + Number(days || 30) * DAY), sc.addr(debtor),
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
  const payLink = typeof window === "undefined" ? "" : `${window.location.origin}/pay/${L}/${id}`;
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
      !/^G[A-Z2-7]{55}$|^C[A-Z2-7]{55}$/.test(financier) ? "Enter the financier's address" :
      p === null || p <= 0n || f === null ? "Enter the terms" :
      p > cap ? `Above the ${s.maxBps / 100}% cap of ${usdc(cap)} USDC (AdvanceTooLarge)` : null);

  return (
    <div className="card" style={{ marginTop: 16 }} data-testid="detail">
      <h2>Invoice {String(id)}: {usdc(inv.amount)} USDC</h2>
      <div className="paybox">
        <Qr text={w} />
        <div>
          <h3>Payment address</h3>
          <Addr value={w} full />
          <p className="muted small" style={{ marginTop: 6 }}>
            Any wallet can send USDC here. It credits lockbox <Addr value={L} /> and carries invoice id {String(id)} in the
            transfer event. Pay link for the client: <a href={payLink} data-testid="paylink">{payLink}</a>
          </p>
        </div>
      </div>

      <h3 style={{ marginTop: 16 }}>Request an advance</h3>
      <div className="rule">
        <b>The rule:</b> from the moment you request until the financing closes, <b>every inflow to this lockbox repays the
        financier first</b>, whichever invoice it was for, and withdrawals are locked.
      </div>
      {s.balance > 0n && !s.active && !s.request ? (
        <div className="warnbox" data-testid="balance-warning">
          The lockbox holds <b>{usdc(s.balance)} USDC</b> right now. Withdraw it first, or it goes to the financier.
        </div>
      ) : null}
      <form className="inline" onSubmit={(e) => e.preventDefault()}>
        <label style={{ flex: "1 1 420px" }}>Financier<input className="mono" value={financier} onChange={(e) => setFinancier(e.target.value.trim())} /></label>
        <label>Advance (USDC)<input value={principal} onChange={(e) => setPrincipal(e.target.value)} size={8} data-testid="principal" /></label>
        <label>Fee (USDC)<input value={fee} onChange={(e) => setFee(e.target.value)} size={6} data-testid="fee" /></label>
      </form>
      <p className="muted small">You receive {p !== null ? usdc(p) : "…"} USDC now; the financier is repaid {p !== null && f !== null ? usdc(p + f) : "…"} USDC.</p>
      <TxButton
        label="Request advance"
        testId="request"
        disabledReason={reason}
        run={() => send(address!, L, "request_advance", [sc.u64(id), sc.addr(financier), sc.i128(p!), sc.i128(f!)])}
        onDone={onDone}
      />
    </div>
  );
}
