"use client";
// The client's checkout: the invoice as a metal card that tilts towards the
// pointer, its details beneath, and the address to pay on the right. The client
// never sees the business's back office.
import { useParams } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { rpc, StrKey } from "@stellar/stellar-sdk";
import { ContractError, fromHex, indexerCoverageProblem, toStroops, toW, U64_MAX, view } from "@lockbox/core";
import { ReferenceFields, refHex, shortRef, useReference } from "@/components/reference.tsx";
import { InvoiceSlip } from "@/components/invoice-card.tsx";
import { Icon } from "@/components/icons.tsx";
import { Addr, financingTone, Pill, paymentTone, Qr, TxButton, TxLink, WalletBar } from "@/components/ui.tsx";
import { read, sc, send, SendError, server, STATUS, usdc, usdcBalance, type ChainInvoice } from "@/lib/chain.ts";
import { CONFIG, NETWORKS, networkValues } from "@/lib/config.ts";
import { usePoll } from "@/lib/hooks.ts";
import { indexer, IndexerError, type IndexedEvent, type IndexedInvoice } from "@/lib/indexer.ts";
import { useWallet } from "@/lib/wallet.tsx";

type Loaded =
  /** Not a lockbox this factory made, or not using the known USDC: nothing on it is shown. */
  | { trusted: false; why: string; elsewhere?: { network: string; label: string } }
  /** A genuine lockbox with no invoice under this number. */
  | { trusted: true; business: string; invoice: null }
  | { trusted: true; business: string; invoice: ChainInvoice };

/** The invoice id from the URL, or null if it isn't one (1 to u64 max, digits only). */
function parseId(raw: string): bigint | null {
  if (!/^[1-9]\d{0,19}$/.test(raw)) return null;
  const v = BigInt(raw);
  return v <= U64_MAX ? v : null;
}

/** The invoice's payment history, and why it can't be trusted right now (null if it can). */
interface History {
  inv: (IndexedInvoice & { events: IndexedEvent[] }) | null;
  problem: string | null;
  /** The history is fine but a few ledgers behind (a brand-new invoice): clears on its own. */
  catchingUp: boolean;
}

/** A payment this browser signed whose result isn't in the payment history yet. */
interface PendingPay { hash: string; at: number }
const pendingKey = (lockbox: string, id: bigint) => `lockbox.pay.${lockbox}.${id}`;

/**
 * After this long, a signed payment that a fresh, complete history still
 * doesn't show never landed (transactions expire after two minutes).
 */
const NEVER_LANDED_MS = 10 * 60_000;
/** Ledgers the indexer may trail the network by and still vouch for "nothing more was paid". */
const MAX_LAG = 12;

/**
 * The other network this app serves, if its factory made `lockbox`: a pay link opened on the wrong network then
 * says where it belongs instead of calling a genuine invoice forged (audit B5). A read that fails says nothing.
 */
async function otherNetworkOf(lockbox: string): Promise<{ network: string; label: string } | undefined> {
  for (const n of NETWORKS) {
    if (n === CONFIG.network) continue;
    const v = networkValues(n);
    if (!v?.factory || !v.rpcUrl) continue;
    try {
      const ok = await view<boolean>(new rpc.Server(v.rpcUrl), v.passphrase, v.factory, "is_lockbox", [sc.addr(lockbox)]);
      if (ok === true) return { network: n, label: v.networkLabel };
    } catch { /* unknown there either */ }
  }
  return undefined;
}

const longDate = (secs: bigint) => new Date(Number(secs) * 1000).toLocaleDateString(undefined, { day: "numeric", month: "long", year: "numeric" });

export default function PayPage() {
  const params = useParams<{ lockbox: string; id: string }>();
  let lockbox = "";
  try { lockbox = decodeURIComponent(params.lockbox); } catch { /* malformed escape: rejected below */ }
  const id = parseId(params.id);
  if (!StrKey.isValidContract(lockbox) || id === null) {
    return (
      <div className="card" data-testid="bad-link">
        <h2>Invalid pay link</h2>
        <p className="err" style={{ marginTop: 10 }}>Don&apos;t pay</p>
      </div>
    );
  }
  return <Pay lockbox={lockbox} id={id} />;
}

function Pay({ lockbox, id }: { lockbox: string; id: bigint }) {
  const { address } = useWallet();

  // Nothing an unknown contract returns is read or shown: its "invoice" could say
  // anything. Only a factory-made lockbox on the known USDC gets this far.
  // A contract the factory didn't make never becomes one it did, so that answer is kept rather than polled again.
  const final = useRef<Loaded | null>(null);
  const chain = usePoll<Loaded>(async () => {
    if (final.current) return final.current;
    const genuine = await read<boolean>(CONFIG.factory, "is_lockbox", [sc.addr(lockbox)]);
    if (!genuine) {
      final.current = { trusted: false, why: "Not a Lockbox contract", elsewhere: await otherNetworkOf(lockbox) };
      return final.current;
    }
    const [business, token] = await Promise.all([read<string>(lockbox, "business"), read<string>(lockbox, "usdc")]);
    if (token !== CONFIG.usdcSac) return { trusted: false, why: "Wrong token" };
    const registered = (await read<string | undefined>(CONFIG.factory, "lockbox_of", [sc.addr(business)])) === lockbox;
    if (!registered) return { trusted: false, why: "Not registered" };
    const invoice = await read<ChainInvoice>(lockbox, "get_invoice", [sc.u64(id)]).catch((e: unknown) => {
      if (e instanceof ContractError && e.code === 1) return null; // NotFound
      throw e;
    });
    return { trusted: true, business, invoice };
  }, 6000, [lockbox, id]);

  // Payment history comes from the indexer. Pay is only offered while that
  // history is provably complete and current, so it can't invite a second payment.
  // Waits for the on-chain read, and never asks the indexer about an invoice
  // the chain says doesn't exist (or a contract we don't trust).
  const onChain = chain.data === null ? "wait" : chain.data.trusted && chain.data.invoice ? "yes" : "no";
  const pay = usePoll<History | null>(async () => {
    if (onChain !== "yes") return null;
    let h: Awaited<ReturnType<typeof indexer.health>>;
    let latest: Awaited<ReturnType<typeof server.getLatestLedger>>;
    try {
      [h, latest] = await Promise.all([indexer.health(lockbox), server.getLatestLedger()]);
    } catch (e) {
      // A lockbox the indexer hasn't started following: asking just now made it check the factory (D-074).
      if (e instanceof IndexerError && e.status === 404) return { inv: null, catchingUp: true, problem: "indexer is adding this lockbox" };
      throw e;
    }
    if (h.lockbox !== lockbox) {
      return {
        inv: null, catchingUp: false,
        problem: "this site tracks the payments of one lockbox only, and this invoice belongs to another. The invoice and its address are genuine, but this page can't show what's already been paid",
      };
    }
    const inv = await indexer.invoice(id, lockbox).catch((e: unknown) => {
      // A brand-new invoice: the indexer hasn't seen its creation yet.
      if (e instanceof Error && e.message.endsWith("HTTP 404")) return null;
      throw e;
    });
    const created = inv?.events.find((e) => e.name === "invoice_created")?.ledger ?? null;
    const problem = indexerCoverageProblem(h, lockbox, created, latest.sequence, MAX_LAG);
    // Not yet indexed, or the indexer is still syncing but healthy: transient, so say so calmly.
    const catchingUp = problem !== null && !h.historyGap && (inv === null || !h.ready ||
      latest.sequence - (h.cursorLedger ?? 0) > MAX_LAG);
    return { inv, problem, catchingUp };
  }, 5000, [lockbox, id, onChain]);

  const [ref, refCtl] = useReference();
  const balance = usePoll(() => (address ? usdcBalance(address) : Promise.resolve(null)), 8000, [address]);
  const [amount, setAmount] = useState<string>("");
  // Kept in localStorage so a reload can't re-open Pay before the history shows the payment.
  const [pending, setPendingState] = useState<PendingPay | null>(null);
  const [paidHash, setPaidHash] = useState<string | null>(null);
  const setPending = (p: PendingPay | null) => {
    setPendingState(p);
    try {
      if (p) localStorage.setItem(pendingKey(lockbox, id), JSON.stringify(p));
      else localStorage.removeItem(pendingKey(lockbox, id));
    } catch { /* storage unavailable: the in-memory guard still holds */ }
  };
  useEffect(() => {
    try {
      const raw = localStorage.getItem(pendingKey(lockbox, id));
      const p = raw ? (JSON.parse(raw) as PendingPay) : null;
      setPendingState(p && typeof p.hash === "string" && typeof p.at === "number" ? p : null);
    } catch { setPendingState(null); }
  }, [lockbox, id]);
  // Another tab that signs a payment for this invoice locks Pay here too, so two tabs can't pay it twice (audit B9).
  useEffect(() => {
    const key = pendingKey(lockbox, id);
    const onStorage = (e: StorageEvent) => {
      if (e.key !== key) return;
      try {
        const p = e.newValue ? (JSON.parse(e.newValue) as PendingPay) : null;
        setPendingState(p && typeof p.hash === "string" && typeof p.at === "number" ? p : null);
      } catch { /* ignore a malformed value */ }
    };
    window.addEventListener("storage", onStorage);
    return () => window.removeEventListener("storage", onStorage);
  }, [lockbox, id]);
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!pending) return;
    const t = setInterval(() => setNow(Date.now()), 3000);
    return () => clearInterval(t);
  }, [pending]);

  // History is trustworthy only if the latest poll succeeded and covers the invoice up to now.
  const hist = pay.data;
  const historyOk = !!hist && !pay.error && hist.problem === null && !!hist.inv;
  const shown = !!pending && !!hist?.inv?.payments.some((p) => p.txHash === pending.hash);
  const neverLanded = !!pending && historyOk && now - pending.at > NEVER_LANDED_MS;
  useEffect(() => {
    if (pending && (shown || neverLanded)) setPending(null);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [shown, neverLanded]);

  if (chain.error && !chain.data) {
    return (
      <div className="card">
        <h2>Invoice {String(id)}</h2>
        <p className="err" style={{ marginTop: 10 }}>
          Can&apos;t check this invoice. Don&apos;t pay. <span className="muted small">({chain.error})</span>
        </p>
      </div>
    );
  }
  const c = chain.data;
  if (!c) return <p className="muted">Loading invoice…</p>;
  if (!c.trusted) {
    // A blocking page: no amount, no address, no QR code, nothing to copy.
    return (
      <div className="warnbox" data-testid="untrusted" role="alert" style={{ padding: 24 }}>
        <Icon.Shield size={22} />
        <div>
          <h2 style={{ margin: "0 0 8px" }}>{c.elsewhere ? `On ${c.elsewhere.label}` : "Don\u2019t pay this link"}</h2>
          {c.elsewhere ? (
            <p style={{ margin: 0 }} data-testid="other-network">
              <a href={`${window.location.pathname}?network=${c.elsewhere.network}`}>Open on {c.elsewhere.label}</a>
            </p>
          ) : (
            <p style={{ margin: 0 }}>{c.why}</p>
          )}
        </div>
      </div>
    );
  }
  if (!c.invoice) {
    return (
      <div className="card" data-testid="no-invoice">
        <h2>Invoice {String(id)}: not found</h2>
        <p className="err" style={{ marginTop: 10 }}>Don&apos;t pay</p>
      </div>
    );
  }
  const inv = c.invoice;
  const w = toW(lockbox, id);
  const indexed = hist?.inv ?? null;
  const paid = historyOk && indexed ? BigInt(indexed.paid) : null;
  const due = paid === null ? null : inv.amount > paid ? inv.amount - paid : 0n;
  let value: bigint | null = null;
  let amountProblem: string | null = null;
  try { value = amount ? toStroops(amount) : due; } catch {
    value = null;
    amountProblem = /\.\d{8,}$/.test(amount.trim()) ? "Max 7 decimals" : "Invalid amount";
  }
  const status = STATUS[inv.status] ?? String(inv.status);
  const onChainRef = refHex(inv.reference);
  // Pay stays off after a payment until the history shows it, however long that takes.
  const settling = !!pending && !shown && !neverLanded;
  const historyWhy = pay.error ? `indexer offline (${pay.error})` :
    !hist ? "loading" : hist.problem ?? (!hist.inv ? "syncing" : null);
  const isDebtor = address === inv.debtor;
  const pastDue = Number(inv.due) <= Date.now() / 1000;

  const ackReason = !address ? "Connect wallet" :
    !isDebtor ? "Client only" :
    inv.acknowledged ? "Acknowledged" : status !== "Open" ? status :
    !ref.hex ? "Enter the invoice number" :
    ref.hex !== onChainRef ? "No match (ReferenceMismatch)" : null;
  const payReason = status === "Cancelled" ? "Cancelled" :
    due === 0n && !settling ? "Paid" :
    !address ? "Connect wallet" :
    settling ? `Confirming ${pending!.hash.slice(0, 10)}…` :
    due === null && !pay.error && (!hist || hist.catchingUp) ? "Syncing…" :
    due === null ? `Unknown balance: ${historyWhy ?? "indexer offline"}` :
    due === 0n ? "Paid" :
    amountProblem ? amountProblem :
    value === null || value <= 0n ? "Enter an amount" :
    value > inv.amount ? `Max ${usdc(inv.amount)} USDC` :
    value > due ? `Max ${usdc(due)} USDC` :
    balance.data === 0n ? "No USDC" :
    balance.data !== null && balance.data !== undefined && value > balance.data ? "Not enough USDC" : null;

  return (
    <>
      <div className="infobox" data-testid="identity-note" style={{ marginBottom: 16 }}>
        <Icon.Shield size={18} />
        <div>Verified Lockbox, {CONFIG.mainnet ? "USDC" : "testnet USDC"}</div>
      </div>

      <article className="cheque">
        <div className="cheque-body">
          <InvoiceSlip>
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
          </InvoiceSlip>
          <div className="cheque-details">
          <dl className="kv">
            <dt>From</dt><dd><Addr value={c.business} /></dd>
            <dt>Billed to</dt><dd><Addr value={inv.debtor} /> {isDebtor ? <Pill tone="good">you</Pill> : null}</dd>
            <dt>Paid</dt>
            <dd data-testid="pay-status">
              {indexed ? <><Pill tone={paymentTone(indexed.paymentStatus)}>{indexed.paymentStatus}</Pill> <span className="fig">{usdc(BigInt(indexed.paid))} of {usdc(inv.amount)} paid</span>{historyOk ? null : <span className="muted small"> ({historyWhy})</span>}</>
                : <span className="muted">Unknown: {historyWhy ?? "indexer offline"}</span>}
            </dd>
            <dt>Reference</dt><dd className="mono" title={onChainRef}>{shortRef(onChainRef)}</dd>
            <dt>Acknowledged</dt><dd>{inv.acknowledged ? <Pill tone="good">Yes</Pill> : <Pill>No</Pill>}</dd>
          </dl>

          {!inv.acknowledged ? (
            <div className="rule" style={{ marginTop: 20 }}>
              <h3 style={{ marginBottom: 12 }}>Acknowledge</h3>
              <form className="form" onSubmit={(e) => e.preventDefault()} style={{ marginBottom: 12 }}>
                <ReferenceFields ctl={refCtl} testId="ack-ref" label="Invoice number" />
                {ref.hex ? (ref.hex === onChainRef
                  ? <span className="ok small" data-testid="ack-ref-ok">Match</span>
                  : <span className="err small">No match</span>) : null}
              </form>
              <TxButton label="Acknowledge" testId="ack" disabledReason={ackReason}
                run={() => send(address!, lockbox, "acknowledge", [sc.u64(id), sc.bytes(fromHex(ref.hex!))])} onDone={() => void chain.reload()} />
            </div>
          ) : null}

          </div>
        </div>

        <aside className="cheque-stub">
          <h2 style={{ margin: 0 }}>Pay</h2>
          <div className="stub-qr"><Qr text={w} size={176} /></div>
          <div className="muted small">Address</div>
          <div style={{ marginTop: 6 }}><Addr value={w} full /></div>
          <div style={{ height: 16 }} />

          <WalletBar role="client" />

          <form className="form" onSubmit={(e) => e.preventDefault()} style={{ marginTop: 14 }}>
            <label>Amount
              <input value={amount} placeholder={due !== null ? usdc(due) : ""} onChange={(e) => setAmount(e.target.value)} inputMode="decimal" data-testid="pay-amount" />
            </label>
            {address && balance.data !== null && balance.data !== undefined ? <span className="muted small">Balance <span className="fig">{usdc(balance.data)}</span> USDC</span> : null}
          </form>
          <div style={{ marginTop: 12 }}>
            <TxButton
              label={due === 0n && !settling ? "Paid" : `Pay ${value !== null ? usdc(value) : "…"} USDC`}
              testId="pay"
              disabledReason={payReason}
              run={async () => {
                try {
                  return await send(address!, CONFIG.usdcSac, "transfer", [sc.addr(address!), sc.addr(w), sc.i128(value!)], [],
                    { onSigned: (hash) => { setPending({ hash, at: Date.now() }); setNow(Date.now()); } });
                } catch (e) {
                  // Keep Pay locked if the payment may still land; otherwise nothing was paid.
                  if (!(e instanceof SendError && e.outcome === "unknown")) setPending(null);
                  throw e;
                }
              }}
              onDone={(s) => { setPaidHash(s.hash); setAmount(""); void pay.reload(); void balance.reload(); }}
            />
          </div>
          {paidHash ? <p className="ok small">Paid</p> : null}
        </aside>
      </article>

      {indexed && indexed.payments.length ? (
        <div className="card" style={{ marginTop: 16 }}>
          <div className="card-h"><h2>Payments</h2></div>
          <div className="table-wrap">
            <table>
              <thead><tr><th>Ledger</th><th>From</th><th className="num">USDC</th><th className="num">Tx</th></tr></thead>
              <tbody>
                {indexed.payments.map((p) => (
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
