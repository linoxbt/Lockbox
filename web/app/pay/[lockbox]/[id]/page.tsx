"use client";
// The client's checkout: the invoice on the left, the address to pay on the
// right. The client never sees the business's back office.
import { useParams } from "next/navigation";
import { useState } from "react";
import { toStroops, toW } from "@lockbox/core";
import { Icon } from "@/components/icons.tsx";
import { Addr, financingTone, Pill, paymentTone, Qr, TxButton, TxLink, WalletBar } from "@/components/ui.tsx";
import { read, sc, send, STATUS, usdc, usdcBalance, type ChainInvoice } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer } from "@/lib/indexer.ts";
import { useWallet } from "@/lib/wallet.tsx";

interface Loaded {
  business: string;
  genuine: boolean;
  usdcOk: boolean;
  invoice: ChainInvoice;
}

const longDate = (secs: bigint) => new Date(Number(secs) * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

export default function PayPage() {
  const params = useParams<{ lockbox: string; id: string }>();
  const lockbox = params.lockbox;
  const id = BigInt(params.id);
  const { address } = useWallet();

  const chain = usePoll<Loaded>(async () => {
    const [business, genuine, token, invoice] = await Promise.all([
      read<string>(lockbox, "business"),
      read<boolean>(CONFIG.factory, "is_lockbox", [sc.addr(lockbox)]),
      read<string>(lockbox, "usdc"),
      read<ChainInvoice>(lockbox, "get_invoice", [sc.u64(id)]),
    ]);
    return { business, genuine, usdcOk: token === CONFIG.usdcSac, invoice };
  }, 6000, [lockbox, params.id]);

  // Payment history comes from the indexer, if it follows this lockbox.
  const pay = usePoll(async () => {
    const h = await indexer.health();
    if (h.lockbox !== lockbox) return null;
    return indexer.invoice(id).catch((e: unknown) => {
      // A brand-new invoice: the indexer hasn't seen its creation yet.
      if (e instanceof Error && e.message.endsWith("HTTP 404")) return null;
      throw e;
    });
  }, 5000, [lockbox, params.id]);

  const balance = usePoll(() => (address ? usdcBalance(address) : Promise.resolve(null)), 8000, [address]);
  const [amount, setAmount] = useState<string>("");
  const [lastPay, setLastPay] = useState<string | null>(null);

  if (chain.error && !chain.data) {
    return (
      <div className="card invoice-doc">
        <span className="eyebrow">Invoice {params.id}</span>
        <p className="err" style={{ marginTop: 10 }}>Could not load this invoice: {chain.error}</p>
      </div>
    );
  }
  const c = chain.data;
  if (!c) return <p className="muted">Loading invoice…</p>;
  const inv = c.invoice;
  const w = toW(lockbox, id);
  const paid = pay.data ? BigInt(pay.data.paid) : null;
  const due = paid === null ? inv.amount : inv.amount > paid ? inv.amount - paid : 0n;
  let value: bigint | null = null;
  try { value = amount ? toStroops(amount) : due; } catch { value = null; }
  const status = STATUS[inv.status] ?? String(inv.status);
  const trusted = c.genuine && c.usdcOk;
  const isDebtor = address === inv.debtor;
  const pastDue = Number(inv.due) <= Date.now() / 1000;

  const ackReason = !address ? "Connect your wallet first" : !isDebtor ? "Only the invoiced client can acknowledge" :
    inv.acknowledged ? "Already acknowledged" : status !== "Open" ? `Invoice is ${status}` : null;
  const payReason = !trusted ? "This lockbox failed the safety check above" : !address ? "Connect your wallet first" :
    status === "Cancelled" ? "This invoice was cancelled" : value === null || value <= 0n ? "Enter an amount" :
    balance.data !== null && balance.data !== undefined && value > balance.data ? "Not enough USDC in this wallet" : null;

  return (
    <>
      {!trusted ? (
        <div className="warnbox" data-testid="untrusted" style={{ marginBottom: 16 }}>
          <Icon.Shield size={18} />
          <div>
            <b>Don&apos;t pay this link.</b>{" "}
            {!c.genuine ? "This contract was not created by the Lockbox factory." : "This lockbox does not use the known USDC contract."}
          </div>
        </div>
      ) : null}

      <div className="checkout-grid">
        <div className="card invoice-doc">
          <div className="card-h" style={{ marginBottom: 0 }}>
            <span className="eyebrow">Invoice № {params.id}</span>
            <Pill tone={financingTone(status)}>{status}</Pill>
          </div>
          <div className="amount fig">{usdc(inv.amount)}<small>USDC</small></div>
          <div className="muted">
            due {longDate(inv.due)} {pastDue && status === "Open" ? <Pill tone="bad">past due</Pill> : null}
          </div>
          <hr />
          <dl className="kv">
            <dt>From</dt><dd><Addr value={c.business} /> <span className="muted small">business</span></dd>
            <dt>Billed to</dt><dd><Addr value={inv.debtor} /> {isDebtor ? <Pill tone="good">you</Pill> : null}</dd>
            <dt>Paid so far</dt>
            <dd data-testid="pay-status">
              {pay.data ? <><Pill tone={paymentTone(pay.data.paymentStatus)}>{pay.data.paymentStatus}</Pill> <span className="fig">{usdc(BigInt(pay.data.paid))} of {usdc(inv.amount)} paid</span></>
                : <span className="muted">{pay.error ? `history unavailable (${pay.error})` : "no indexed payments yet"}</span>}
            </dd>
            <dt>Acknowledged</dt><dd>{inv.acknowledged ? <Pill tone="good">yes, on-chain</Pill> : <Pill>not yet</Pill>}</dd>
          </dl>
          {paid !== null && inv.amount > 0n ? (
            <div className="bar" style={{ marginTop: 14 }}><span style={{ width: `${Math.min(100, Number((paid * 1000n) / inv.amount) / 10)}%` }} /></div>
          ) : null}

          {!inv.acknowledged ? (
            <div className="rule" style={{ marginTop: 18 }}>
              <span className="eyebrow">Acknowledge</span>
              <p style={{ margin: "6px 0 10px" }}>
                Confirm on-chain that you owe this invoice. It lets the business finance it; you still pay the same address.
              </p>
              <TxButton label="Acknowledge invoice" testId="ack" disabledReason={ackReason}
                run={() => send(address!, lockbox, "acknowledge", [sc.u64(id)])} onDone={() => void chain.reload()} />
            </div>
          ) : null}

          <hr />
          <p className="muted small" style={{ margin: 0 }}>
            This invoice is paid into a Lockbox contract. If the business has taken an advance on it, your payment repays
            the financier first; either way, paying this address settles your invoice.
          </p>
        </div>

        <div className="card pay-card">
          <div className="card-h"><h2>Pay with USDC</h2><span className="netchip">Stellar testnet</span></div>
          <div className="qr-wrap"><Qr text={w} size={184} /></div>
          <span className="eyebrow">Payment address</span>
          <div style={{ marginTop: 6 }}><Addr value={w} full /></div>
          <p className="muted small" style={{ margin: "8px 0 16px" }}>
            A normal Stellar address, unique to this invoice. You can pay it from any wallet or exchange that sends USDC on Stellar.
          </p>

          <WalletBar role="client" />

          <form className="form" onSubmit={(e) => e.preventDefault()} style={{ marginTop: 14 }}>
            <label>Amount (USDC)
              <input value={amount} placeholder={usdc(due)} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" data-testid="pay-amount" />
            </label>
            {address && balance.data !== null && balance.data !== undefined ? <span className="muted small">wallet balance <span className="fig">{usdc(balance.data)}</span> USDC</span> : null}
          </form>
          <div style={{ marginTop: 12 }}>
            <TxButton
              label={`Pay ${value !== null ? usdc(value) : "…"} USDC`}
              testId="pay"
              disabledReason={payReason}
              run={() => send(address!, CONFIG.usdcSac, "transfer", [sc.addr(address!), sc.addr(w), sc.i128(value!)])}
              onDone={(s) => { setLastPay(s.hash); setAmount(""); void pay.reload(); void balance.reload(); }}
            />
          </div>
          {lastPay ? <p className="ok small">Paid. The lockbox credits it at once; the status on the left updates when the indexer sees it.</p> : null}
          <p className="muted small" style={{ marginTop: 12, marginBottom: 0 }}>
            Your wallet signs one ordinary USDC transfer. The page builds it, so the wallet doesn&apos;t need to understand this address type.
          </p>
        </div>
      </div>

      {pay.data && pay.data.payments.length ? (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-h"><h2>Payments received</h2><span className="eyebrow">indexed from the chain</span></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Ledger</th><th>From</th><th className="num">USDC</th><th className="num">Tx</th></tr></thead>
              <tbody>
                {pay.data.payments.map((p) => (
                  <tr key={p.eventId}><td className="mono small">{p.ledger}</td><td><Addr value={p.from} /></td><td className="num cell-main">{usdc(BigInt(p.amount))}</td><td className="num"><TxLink hash={p.txHash} /></td></tr>
                ))}
              </tbody>
            </table>
          </div>
        </div>
      ) : null}
    </>
  );
}
