import Link from "next/link";
import { CONFIG, explorerContract } from "@/lib/config.ts";

export default function Home() {
  return (
    <>
      <h1>The client pays a normal Stellar address.</h1>
      <p className="lede">
        The lender is repaid from that address before the business can touch the money. Every invoice gets its own
        payment address, <code>W(lockbox, invoice id)</code>. USDC sent there lands in the business&apos;s lockbox
        contract, and while an advance is open, everything in the lockbox goes to the financier first.
      </p>
      <div className="grid" style={{ marginTop: 20 }}>
        <div className="card">
          <h2>Business</h2>
          <p className="muted">Create invoices, request an advance, withdraw what&apos;s yours.</p>
          <Link className="btn btn-primary" href="/business">Open the business screen</Link>
        </div>
        <div className="card">
          <h2>Financier</h2>
          <p className="muted">Check an invoice before advancing, then watch repayments arrive.</p>
          <Link className="btn btn-secondary" href="/financier">Open the financier screen</Link>
        </div>
        <div className="card">
          <h2>Client</h2>
          <p className="muted">Pay from the link on your invoice: <code>/pay/&lt;lockbox&gt;/&lt;id&gt;</code>.</p>
        </div>
      </div>
      <div className="card" style={{ marginTop: 16 }}>
        <h3>Deployment</h3>
        <dl className="kv">
          <dt>Lockbox</dt><dd><a href={explorerContract(CONFIG.lockbox)} target="_blank" rel="noreferrer">{CONFIG.lockbox}</a></dd>
          <dt>Factory</dt><dd><a href={explorerContract(CONFIG.factory)} target="_blank" rel="noreferrer">{CONFIG.factory}</a></dd>
          <dt>USDC</dt><dd>{CONFIG.usdcSac}</dd>
          <dt>Indexer</dt><dd>{CONFIG.indexerUrl}</dd>
        </dl>
      </div>
    </>
  );
}
