"use client";
// The client's checkout: the invoice as a metal card that tilts towards the
// pointer, its details beneath, and the address to pay on the right. The client
// never sees the business's back office.
import { useParams } from "next/navigation";
import { useEffect, useState } from "react";
import { StrKey } from "@stellar/stellar-sdk";
import { toStroops, toW, U64_MAX } from "@lockbox/core";
import { TiltCard } from "@/components/invoice-card.tsx";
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
  /** The factory's record for this business points back at this lockbox. */
  registered: boolean;
  invoice: ChainInvoice;
}

/** The invoice id from the URL, or null if it isn't one (1 to u64 max, digits only). */
function parseId(raw: string): bigint | null {
  if (!/^[1-9]\d{0,19}$/.test(raw)) return null;
  const v = BigInt(raw);
  return v <= U64_MAX ? v : null;
}

/** How long Pay stays disabled after a payment, waiting for the indexer to show it. */
const SETTLE_MS = 90_000;

const longDate = (secs: bigint) => new Date(Number(secs) * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

export default function PayPage() {
  const params = useParams<{ lockbox: string; id: string }>();
  const lockbox = decodeURIComponent(params.lockbox);
  const id = parseId(params.id);
  if (!StrKey.isValidContract(lockbox) || id === null) {
    return (
      <div className="card" data-testid="bad-link">
        <h2>This isn&apos;t a valid pay link</h2>
        <p className="err" style={{ marginTop: 10 }}>
          {!StrKey.isValidContract(lockbox) ? "The lockbox part of the link is not a contract address." : "The invoice number in the link is not valid."}
          {" "}Ask the business to send the link again. Don&apos;t pay an address you can&apos;t verify.
        </p>
      </div>
    );
  }
  return <Pay lockbox={lockbox} id={id} />;
}

function Pay({ lockbox, id }: { lockbox: string; id: bigint }) {
  const { address } = useWallet();

  const chain = usePoll<Loaded>(async () => {
    const [genuine, invoice] = await Promise.all([
      read<boolean>(CONFIG.factory, "is_lockbox", [sc.addr(lockbox)]),
      read<ChainInvoice>(lockbox, "get_invoice", [sc.u64(id)]),
    ]);
    // Only a factory-made lockbox's own views are worth reading further.
    if (!genuine) return { business: "", genuine, usdcOk: false, registered: false, invoice };
    const [business, token] = await Promise.all([read<string>(lockbox, "business"), read<string>(lockbox, "usdc")]);
    const registered = (await read<string | undefined>(CONFIG.factory, "lockbox_of", [sc.addr(business)])) === lockbox;
    return { business, genuine, usdcOk: token === CONFIG.usdcSac, registered, invoice };
  }, 6000, [lockbox, id]);

  // Payment history comes from the indexer, if it follows this lockbox.
  const pay = usePoll(async () => {
    const h = await indexer.health();
    if (h.lockbox !== lockbox) return null;
    return indexer.invoice(id).catch((e: unknown) => {
      // A brand-new invoice: the indexer hasn't seen its creation yet.
      if (e instanceof Error && e.message.endsWith("HTTP 404")) return null;
      throw e;
    });
  }, 5000, [lockbox, id]);

  const balance = usePoll(() => (address ? usdcBalance(address) : Promise.resolve(null)), 8000, [address]);
  const [amount, setAmount] = useState<string>("");
  const [lastPay, setLastPay] = useState<{ hash: string; at: number } | null>(null);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!lastPay) return;
    const t = setInterval(() => setNow(Date.now()), 3000);
    return () => clearInterval(t);
  }, [lastPay]);

  if (chain.error && !chain.data) {
    return (
      <div className="card">
        <h2>Invoice {String(id)}</h2>
        <p className="err" style={{ marginTop: 10 }}>Could not load this invoice: {chain.error}</p>
      </div>
    );
  }
  const c = chain.data;
  if (!c) return <p className="muted">Loading invoice…</p>;
  const inv = c.invoice;
  const w = toW(lockbox, id);
  const paid = pay.data ? BigInt(pay.data.paid) : null;
  const due = paid === null ? null : inv.amount > paid ? inv.amount - paid : 0n;
  let value: bigint | null = null;
  try { value = amount ? toStroops(amount) : due; } catch { value = null; }
  const status = STATUS[inv.status] ?? String(inv.status);
  const trusted = c.genuine && c.usdcOk && c.registered;
  // Pay stays off after a payment until the indexer has it, so a slow update can't invite a second payment.
  const settling = !!lastPay && now - lastPay.at < SETTLE_MS && !pay.data?.payments.some((p) => p.txHash === lastPay.hash);
  const isDebtor = address === inv.debtor;
  const pastDue = Number(inv.due) <= Date.now() / 1000;

  const ackReason = !trusted ? "This lockbox failed the safety check above" : !address ? "Connect your wallet first" :
    !isDebtor ? "Only the invoiced client can acknowledge" :
    inv.acknowledged ? "Already acknowledged" : status !== "Open" ? `Invoice is ${status}` : null;
  const payReason = !trusted ? "This lockbox failed the safety check above" : !address ? "Connect your wallet first" :
    status === "Cancelled" ? "This invoice was cancelled" :
    settling ? "Payment sent. Waiting for it to show in the payment history…" :
    due === 0n ? "This invoice is already paid in full" :
    due === null && !amount ? "Payment history is unavailable: enter the amount you owe" :
    value === null || value <= 0n ? "Enter an amount" :
    due !== null && value > due ? `More than the ${usdc(due)} USDC still due` :
    balance.data !== null && balance.data !== undefined && value > balance.data ? "Not enough USDC in this wallet" : null;

  return (
    <>
      {!trusted ? (
        <div className="warnbox" data-testid="untrusted" style={{ marginBottom: 16 }}>
          <Icon.Shield size={18} />
          <div>
            <b>Don&apos;t pay this link.</b>{" "}
            {!c.genuine ? "This contract was not created by the Lockbox factory." :
              !c.usdcOk ? "This lockbox does not use the known USDC contract." :
              "The factory doesn't list this lockbox as its business's lockbox."}
          </div>
        </div>
      ) : null}

      <article className="cheque">
        <div className="cheque-body">
          <TiltCard>
            <div className="top">
              <div>
                <div className="label">Invoice</div>
                <div className="cheque-no">No. {String(id)}</div>
              </div>
              <Pill tone={financingTone(status)}>{status}</Pill>
            </div>
            <div>
              <div className="amount">{usdc(inv.amount)}<small>USDC</small></div>
              <div className="due">
                Due {longDate(inv.due)} {pastDue && status === "Open" ? <Pill tone="bad">past due</Pill> : null}
              </div>
              {paid !== null && inv.amount > 0n ? (
                <div className="bar" style={{ marginTop: 18, position: "relative" }}><span style={{ width: `${Math.min(100, Number((paid * 1000n) / inv.amount) / 10)}%` }} /></div>
              ) : null}
            </div>
          </TiltCard>
          <div className="cheque-details">
          <dl className="kv">
            <dt>From</dt><dd>{c.business ? <><Addr value={c.business} /> <span className="muted small">business{trusted ? ", verified by the Lockbox factory" : ""}</span></> : <span className="muted">unknown</span>}</dd>
            <dt>Billed to</dt><dd><Addr value={inv.debtor} /> {isDebtor ? <Pill tone="good">you</Pill> : null}</dd>
            <dt>Paid so far</dt>
            <dd data-testid="pay-status">
              {pay.data ? <><Pill tone={paymentTone(pay.data.paymentStatus)}>{pay.data.paymentStatus}</Pill> <span className="fig">{usdc(BigInt(pay.data.paid))} of {usdc(inv.amount)} paid</span></>
                : <span className="muted">{pay.error ? `history unavailable (${pay.error})` : "no indexed payments yet"}</span>}
            </dd>
            <dt>Acknowledged</dt><dd>{inv.acknowledged ? <Pill tone="good">yes, on-chain</Pill> : <Pill>not yet</Pill>}</dd>
          </dl>

          {!inv.acknowledged ? (
            <div className="rule" style={{ marginTop: 20 }}>
              <h3>Acknowledge this invoice</h3>
              <p style={{ margin: "6px 0 12px" }}>
                Confirm on-chain that you owe it. That lets the business finance it; you still pay the same address.
              </p>
              <TxButton label="Acknowledge invoice" testId="ack" disabledReason={ackReason}
                run={() => send(address!, lockbox, "acknowledge", [sc.u64(id)])} onDone={() => void chain.reload()} />
            </div>
          ) : null}

          <hr />
          <p className="muted small" style={{ margin: 0, maxWidth: 560 }}>
            This invoice is paid into a Lockbox contract. If the business has taken an advance on it, your payment repays
            the financier first. Either way, paying this address settles your invoice.
          </p>
          </div>
        </div>

        <aside className="cheque-stub">
          <h2 style={{ margin: 0 }}>Pay with USDC</h2>
          <div className="stub-qr"><Qr text={w} size={176} /></div>
          <div className="muted small">Payment address, unique to this invoice</div>
          <div style={{ marginTop: 6 }}><Addr value={w} full /></div>
          <p className="muted small" style={{ margin: "8px 0 16px" }}>
            A normal Stellar address. Pay it from any wallet or exchange that sends USDC on Stellar.
          </p>

          <WalletBar role="client" />

          <form className="form" onSubmit={(e) => e.preventDefault()} style={{ marginTop: 14 }}>
            <label>Amount (USDC)
              <input value={amount} placeholder={due !== null ? usdc(due) : "amount owed"} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" data-testid="pay-amount" />
            </label>
            {address && balance.data !== null && balance.data !== undefined ? <span className="muted small">Wallet balance <span className="fig">{usdc(balance.data)}</span> USDC</span> : null}
          </form>
          <div style={{ marginTop: 12 }}>
            <TxButton
              label={`Pay ${value !== null ? usdc(value) : "…"} USDC`}
              testId="pay"
              disabledReason={payReason}
              run={() => send(address!, CONFIG.usdcSac, "transfer", [sc.addr(address!), sc.addr(w), sc.i128(value!)])}
              onDone={(s) => { setLastPay({ hash: s.hash, at: Date.now() }); setNow(Date.now()); setAmount(""); void pay.reload(); void balance.reload(); }}
            />
          </div>
          {lastPay ? <p className="ok small">Paid. The lockbox credits it at once; the invoice updates when the indexer sees it.</p> : null}
        </aside>
      </article>

      {pay.data && pay.data.payments.length ? (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-h"><h2>Payments received</h2><span className="muted small">Indexed from the chain</span></div>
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

/** The invoice as a physical card: it leans towards the pointer and catches the light. */
