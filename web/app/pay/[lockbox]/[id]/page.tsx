"use client";
import { useParams } from "next/navigation";
import { useState } from "react";
import { toStroops, toW } from "@lockbox/core";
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
    return <><h1>Invoice {params.id}</h1><p className="err">Could not load this invoice: {chain.error}</p></>;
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

  const ackReason = !address ? "Connect your wallet first" : !isDebtor ? "Only the invoiced client can acknowledge" :
    inv.acknowledged ? "Already acknowledged" : status !== "Open" ? `Invoice is ${status}` : null;
  const payReason = !trusted ? "This lockbox failed the safety check above" : !address ? "Connect your wallet first" :
    status === "Cancelled" ? "This invoice was cancelled" : value === null || value <= 0n ? "Enter an amount" :
    balance.data !== null && balance.data !== undefined && value > balance.data ? "Not enough USDC in this wallet" : null;

  return (
    <>
      <h1>Invoice {params.id} · {usdc(inv.amount)} USDC</h1>
      <p className="lede">From <Addr value={c.business} />, due {new Date(Number(inv.due) * 1000).toLocaleDateString()}.</p>

      {!trusted ? (
        <div className="warnbox" data-testid="untrusted">
          <b>Don&apos;t pay this link.</b>{" "}
          {!c.genuine ? "This contract was not created by the Lockbox factory." : "This lockbox does not use the known USDC contract."}
        </div>
      ) : null}

      <WalletBar role="client" />

      <div className="grid">
        <div className="card">
          <h2>Pay to</h2>
          <div className="paybox">
            <Qr text={w} />
            <div>
              <Addr value={w} full />
              <p className="muted small" style={{ marginTop: 6 }}>
                A normal Stellar address. You can also pay it from any wallet or exchange that supports USDC on Stellar.
              </p>
            </div>
          </div>
        </div>
        <div className="card">
          <h2>Status</h2>
          <dl className="kv">
            <dt>Payment</dt>
            <dd data-testid="pay-status">
              {pay.data ? <><Pill tone={paymentTone(pay.data.paymentStatus)}>{pay.data.paymentStatus}</Pill> {usdc(BigInt(pay.data.paid))} of {usdc(inv.amount)} paid</>
                : <span className="muted">{pay.error ? `history unavailable (${pay.error})` : "no indexed payments yet"}</span>}
            </dd>
            <dt>Acknowledged</dt><dd>{inv.acknowledged ? <Pill tone="good">yes, on-chain</Pill> : <Pill>not yet</Pill>}</dd>
            <dt>Financing</dt><dd><Pill tone={financingTone(status)}>{status}</Pill></dd>
            <dt>Debtor</dt><dd><Addr value={inv.debtor} /></dd>
          </dl>
        </div>
      </div>

      {!inv.acknowledged ? (
        <div className="card" style={{ marginTop: 16 }}>
          <h2>Acknowledge</h2>
          <p className="muted">Confirms on-chain that you owe this invoice. It lets the business finance it; you still pay the same address.</p>
          <TxButton label="Acknowledge invoice" testId="ack" disabledReason={ackReason}
            run={() => send(address!, lockbox, "acknowledge", [sc.u64(id)])} onDone={() => void chain.reload()} />
        </div>
      ) : null}

      <div className="card" style={{ marginTop: 16 }}>
        <h2>Pay</h2>
        <form className="inline" onSubmit={(e) => e.preventDefault()}>
          <label>Amount (USDC)<input value={amount} placeholder={usdc(due)} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" data-testid="pay-amount" /></label>
          {address && balance.data !== null && balance.data !== undefined ? <span className="muted small">wallet balance {usdc(balance.data)} USDC</span> : null}
        </form>
        <p className="muted small">
          Your wallet signs one ordinary USDC transfer to the address above. The page builds the transfer itself, so the
          wallet doesn&apos;t need to understand this address type.
        </p>
        <TxButton
          label={`Pay ${value !== null ? usdc(value) : "…"} USDC`}
          testId="pay"
          disabledReason={payReason}
          run={() => send(address!, CONFIG.usdcSac, "transfer", [sc.addr(address!), sc.addr(w), sc.i128(value!)])}
          onDone={(s) => { setLastPay(s.hash); setAmount(""); void pay.reload(); void balance.reload(); }}
        />
        {lastPay ? <p className="small">Paid. The lockbox credits it at once; the payment status updates when the indexer sees it.</p> : null}
      </div>

      {pay.data && pay.data.payments.length ? (
        <div className="card" style={{ marginTop: 16 }}>
          <h3>Payments received</h3>
          <table>
            <thead><tr><th>Ledger</th><th>From</th><th className="num">USDC</th><th>Tx</th></tr></thead>
            <tbody>
              {pay.data.payments.map((p) => (
                <tr key={p.eventId}><td>{p.ledger}</td><td><Addr value={p.from} /></td><td className="num">{usdc(BigInt(p.amount))}</td><td><TxLink hash={p.txHash} /></td></tr>
              ))}
            </tbody>
          </table>
        </div>
      ) : null}
    </>
  );
}
