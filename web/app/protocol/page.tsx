"use client";
// The rules the contracts enforce, written out: lifecycle, roles, entry
// points with who signs and what can reject them, error codes, events and
// the financier's pre-advance checklist. Kept in step with contracts/.
import Link from "next/link";
import { CHECK_LABELS, FACTORY_ERRORS, LOCKBOX_ERRORS } from "@lockbox/core";
import { CONFIG, explorerContract } from "@/lib/config.ts";

const ERROR_MEANING: Record<number, string> = {
  1: "No invoice has that id.",
  2: "The invoice is not Open: it is financed, settled, released or cancelled.",
  3: "The client has not acknowledged the invoice on-chain.",
  4: "The invoice was financed once already. An invoice is never financed twice.",
  5: "A financing is open. Withdrawals and new requests wait until it closes.",
  6: "The principal is above the lockbox's cap as a share of the invoice, or principal plus fee is more than the invoice.",
  7: "An amount is zero or negative, a fee is negative, a sum overflows, or a withdrawal is more than the balance.",
  8: "There is no open financing to repay or release.",
  9: "There is no open advance request.",
  10: "The terms or request number signed by the financier differ from the open request.",
  11: "The due date has passed (or, when creating, is not in the future).",
  12: "An advance request is open. Withdrawals and cancelling that invoice wait.",
  13: "The financier named is the business itself, the lockbox, or the invoice's own client.",
  14: "The client named on an invoice is the business itself or the lockbox.",
  15: "A USDC transfer was refused by the token: not enough balance, no trustline, or a frozen account.",
  16: "claim() by a financier with nothing held for it.",
  17: "Another live invoice in this lockbox already has this reference (the same document or invoice number). Cancelling an invoice frees its reference.",
  18: "acknowledge() quoted a reference that isn't this invoice's: the client's document is not the one the business registered.",
  19: "claim() named the lockbox itself as the recipient, which would hand the financier's USDC to the business.",
};
const FACTORY_MEANING: Record<number, string> = {
  1: "This business already has a lockbox; there is one per business.",
  2: "The advance cap is above 10,000 basis points (100%).",
};

const ENTRY: Array<{ fn: string; who: string; does: string; errors: number[] }> = [
  { fn: "create_invoice(amount, due, debtor, reference)", who: "Business", does: "Issues an invoice with the next id. Its payment address is W(lockbox, id). The reference is the SHA-256 of the invoice document (or number); no two live invoices in a lockbox share one.", errors: [7, 11, 14, 17] },
  { fn: "acknowledge(id, reference)", who: "Client", does: "The client's notice of assignment: they will pay this invoice to its address. Quoting the reference proves which document they acknowledge. Repeating it is a no-op.", errors: [1, 2, 18] },
  { fn: "cancel_invoice(id)", who: "Business", does: "Withdraws an invoice that was never financed and is not under an open request.", errors: [1, 4, 2, 12] },
  { fn: "request_advance(id, financier, principal, fee)", who: "Business", does: "Names a financier and the terms. Locks withdrawals until the request is revoked or the financing closes.", errors: [1, 4, 2, 3, 11, 5, 12, 7, 6, 13] },
  { fn: "revoke_request()", who: "Business", does: "Withdraws the open request and unlocks withdrawals.", errors: [9] },
  { fn: "advance(id, principal, fee, seq)", who: "Financier named in the request", does: "Accepts the request, repeating its terms and request number, so the signature covers exactly the request that was checked. The principal moves from the financier straight to the business.", errors: [9, 10, 1, 4, 2, 3, 11, 5, 15] },
  { fn: "sweep()", who: "Anyone", does: "Pays the lockbox balance to the financier, up to what is owed. The payee comes from contract state, so a caller can only make the right payment happen sooner. If USDC refuses the payout because of the financier's account, the amount is held for the financier and still counts as repaid. If the lockbox itself is frozen, it fails and nothing changes.", errors: [15] },
  { fn: "repay(amount)", who: "Business", does: "Sweeps first, then moves up to what is still owed from the business's wallet into the lockbox and on to the financier (or holds it for them). The business can always close a financing this way.", errors: [8, 7, 15] },
  { fn: "release()", who: "Financier of the open financing", does: "Sweeps first, then closes the financing. The invoice ends Released if anything is unpaid, Settled if not.", errors: [8, 15] },
  { fn: "withdraw(to, amount)", who: "Business", does: "The only way money leaves the lockbox to the business. Locked while a request or financing is open, and never touches USDC held for a financier.", errors: [5, 12, 7, 15] },
  { fn: "claim(financier, to)", who: "That financier", does: "Sends the USDC the lockbox held for this financier (after USDC refused a payout) to an address they choose. If the issuer clawed back part of the lockbox's USDC, it pays what is there and keeps the rest held; shortfall() reports the gap. It refuses the lockbox itself as the recipient.", errors: [19, 16, 15] },
  { fn: "extend(id)", who: "Anyone", does: "Keeps an invoice's storage and the lockbox alive on the ledger (Soroban storage expires unless extended).", errors: [1] },
];

const EVENTS: Array<[string, string, string]> = [
  ["invoice_created", "id", "amount, due, debtor, reference"],
  ["acknowledged", "id", "debtor"],
  ["invoice_cancelled", "id", "none"],
  ["advance_requested", "id", "financier, principal, fee, seq"],
  ["request_revoked", "id", "seq"],
  ["advanced", "id", "financier, principal, fee"],
  ["swept", "id", "paid, repaid, owed"],
  ["repaid", "id", "amount, repaid, owed"],
  ["settled", "id", "none"],
  ["released", "id", "repaid, unpaid"],
  ["withdrawn", "to", "amount"],
  ["held", "financier", "amount, held"],
  ["claimed", "financier", "to, amount, held"],
];

const CHECKLIST: Array<[string, string]> = [
  [CHECK_LABELS.factory, "factory.is_lockbox(lockbox) is true, so the contract runs the published code."],
  [CHECK_LABELS.usdc, "lockbox.usdc() is the USDC contract the factory fixes."],
  [CHECK_LABELS.terms, "The request names this financier, this invoice, this principal, this fee and the request number about to be signed."],
  [CHECK_LABELS.invoice, "The same conditions advance() re-checks on-chain."],
  [CHECK_LABELS.rpc, "From Stellar RPC events: what already reached this invoice, plus the client's payments with no or an unknown invoice id, is subtracted from the invoice amount. What is left must cover principal plus fee. Fails if RPC no longer holds the invoice's whole history."],
  [CHECK_LABELS.indexer, "The same sum from the indexer's history, which outlives RPC retention. Fails if the indexer is not ready, has a gap, is behind, or doesn't cover the invoice from its creation."],
];

export default function ProtocolPage() {
  return (
    <>
      <header className="ph">
        <div>
          <h1 data-lines>Protocol</h1>
          <p>The rules the two Soroban contracts enforce. Nothing here is a policy someone could change: there is no admin key, and both contracts are immutable once deployed.</p>
        </div>
      </header>

      <nav className="toc" aria-label="On this page">
        {[["lifecycle", "Lifecycle"], ["roles", "Roles"], ["entry", "Entry points"], ["errors", "Error codes"], ["events", "Events"], ["checklist", "Checklist"], ["contracts", "Contracts"]].map(([id, label]) => (
          <a key={id} href={`#${id}`}>{label}</a>
        ))}
      </nav>

      <section className="card doc" id="lifecycle">
        <div className="card-h"><h2>Invoice lifecycle</h2><span className="eyebrow">InvoiceStatus in contracts/lockbox/src/types.rs</span></div>
        <Lifecycle />
        <div className="three">
          <div><b>Paid while Open</b><p className="small muted">Payments land in the lockbox and belong to the business, which can withdraw them.</p></div>
          <div><b>Paid while Financed</b><p className="small muted">Any payment into the lockbox, for any invoice, is swept to the financier until principal and fee are covered.</p></div>
          <div><b>Closed</b><p className="small muted">Settled means repaid in full. Released means the financier closed it with something unpaid. Neither can be financed again.</p></div>
        </div>
      </section>

      <section className="card doc" id="roles">
        <div className="card-h"><h2>Roles</h2></div>
        <div className="roles">
          <div><span className="role-tag">Business</span><p>Owns the lockbox. Issues and cancels invoices, asks for advances, repays early, and withdraws when no financing is open.</p></div>
          <div><span className="role-tag">Client</span><p>Owes the invoice. Acknowledges it once, then pays its address from any Stellar wallet or exchange. Never needs to know about the financing.</p></div>
          <div><span className="role-tag">Financier</span><p>Advances money against one acknowledged invoice for a fixed fee, after running the checklist. Is repaid from the lockbox before the business.</p></div>
          <div><span className="role-tag">Anyone</span><p>Can call sweep(). The keeper in this repository does so after each payment, but nobody's permission is needed.</p></div>
        </div>
      </section>

      <section className="card doc" id="entry">
        <div className="card-h"><h2>Entry points</h2><span className="eyebrow">Errors in the order they are checked</span></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Function</th><th>Signed by</th><th>What it does</th><th>Can reject with</th></tr></thead>
            <tbody>
              {ENTRY.map((e) => (
                <tr key={e.fn}>
                  <td className="mono small nowrap">{e.fn}</td>
                  <td className="small nowrap">{e.who}</td>
                  <td className="small wrap">{e.does}</td>
                  <td className="small">{e.errors.length ? e.errors.map((c) => <span key={c} className="code-chip" title={ERROR_MEANING[c]}>{c} {LOCKBOX_ERRORS[c]}</span>) : <span className="muted">never fails</span>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <p className="small muted table-note">Read-only views: get_invoice, get_active, get_request, owed, business, usdc, max_advance_bps, next_id.</p>
      </section>

      <section className="card doc" id="errors">
        <div className="card-h"><h2>Error codes</h2><span className="eyebrow">Stable: never renumbered</span></div>
        <div className="grid-2 tight">
          <div className="table-wrap flat">
            <table>
              <thead><tr><th>Lockbox</th><th>Name</th><th>Meaning</th></tr></thead>
              <tbody>{Object.entries(LOCKBOX_ERRORS).map(([c, name]) => <tr key={c}><td className="num">{c}</td><td className="mono small">{name}</td><td className="small wrap">{ERROR_MEANING[Number(c)]}</td></tr>)}</tbody>
            </table>
          </div>
          <div className="table-wrap flat">
            <table>
              <thead><tr><th>Factory</th><th>Name</th><th>Meaning</th></tr></thead>
              <tbody>{Object.entries(FACTORY_ERRORS).map(([c, name]) => <tr key={c}><td className="num">{c}</td><td className="mono small">{name}</td><td className="small wrap">{FACTORY_MEANING[Number(c)]}</td></tr>)}</tbody>
            </table>
          </div>
        </div>
      </section>

      <section className="card doc" id="events">
        <div className="card-h"><h2>Events</h2><span className="eyebrow">What the indexer reads to rebuild history</span></div>
        <div className="table-wrap">
          <table>
            <thead><tr><th>Name</th><th>Second topic</th><th>Data</th></tr></thead>
            <tbody>{EVENTS.map(([n, t, d]) => <tr key={n}><td className="mono small">{n}</td><td className="mono small">{t}</td><td className="mono small">{d}</td></tr>)}</tbody>
          </table>
        </div>
        <p className="small muted table-note">Payments themselves are USDC transfer events from the token contract; the invoice id travels in the muxed W address they were sent to.</p>
      </section>

      <section className="card doc" id="checklist">
        <div className="card-h"><h2>Pre-advance checklist</h2><span className="eyebrow">Run on the financier desk; Advance stays disabled until all pass</span></div>
        <ol className="numbered">
          {CHECKLIST.map(([t, d]) => <li key={t}><b>{t}</b><p className="small muted">{d}</p></li>)}
        </ol>
      </section>

      <section className="card doc" id="contracts">
        <div className="card-h"><h2>This deployment</h2><span className="eyebrow">{CONFIG.networkLabel}</span></div>
        <dl className="kv wide">
          <dt>Factory</dt><dd><a className="tx" href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">{CONFIG.factory} ↗</a></dd>
          <dt>Demo lockbox</dt><dd><a className="tx" href={explorerContract(CONFIG.lockbox)} target="_blank" rel="noreferrer">{CONFIG.lockbox} ↗</a></dd>
          <dt>USDC</dt><dd><a className="tx" href={explorerContract(CONFIG.usdcSac)} target="_blank" rel="noreferrer">{CONFIG.usdcSac} ↗</a></dd>
          <dt>Deployed at</dt><dd>ledger {CONFIG.deployLedger.toLocaleString("en-US")}</dd>
        </dl>
        <div className="row-actions">
          <Link className="btn btn-secondary" href="/verify">Verify a lockbox</Link>
          <Link className="btn btn-secondary" href="/status">System status</Link>
        </div>
      </section>
    </>
  );
}

/** Open → Financed → Settled | Released, and Open → Cancelled. */
function Lifecycle() {
  const node = (x: number, y: number, label: string, sub: string, tone = "") => (
    <g transform={`translate(${x} ${y})`} className={`lc-node ${tone}`}>
      <rect x={-78} y={-30} width={156} height={60} rx={30} />
      <text y={-4} textAnchor="middle" className="lc-label">{label}</text>
      <text y={15} textAnchor="middle" className="lc-sub">{sub}</text>
    </g>
  );
  const edge = (d: string, label: string, lx: number, ly: number) => (
    <g className="lc-edge">
      <path d={d} markerEnd="url(#arrow)" />
      <text x={lx} y={ly} textAnchor="middle">{label}</text>
    </g>
  );
  return (
    <div className="lifecycle">
      <svg viewBox="0 0 900 260" role="img" aria-label="Invoice states: Open goes to Financed by advance, or to Cancelled. Financed goes to Settled when repaid in full, or to Released by the financier.">
        <defs>
          <marker id="arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">
            <path d="M0,0 L10,5 L0,10 z" className="lc-arrow" />
          </marker>
        </defs>
        {edge("M188,92 H352", "advance()", 270, 80)}
        {edge("M110,124 V188", "cancel_invoice()", 175, 165)}
        {edge("M508,80 C590,60 640,50 712,52", "repaid in full", 610, 40)}
        {edge("M508,104 C590,128 640,160 712,172", "release()", 610, 168)}
        {node(110, 92, "Open", "payments to business")}
        {node(430, 92, "Financed", "payments to financier", "accent")}
        {node(790, 52, "Settled", "closed, nothing owed", "good")}
        {node(790, 172, "Released", "closed by financier", "warn")}
        {node(110, 218, "Cancelled", "never financed", "bad")}
      </svg>
    </div>
  );
}
