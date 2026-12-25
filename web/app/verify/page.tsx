"use client";
// Check a lockbox, a pay link or an invoice address before paying into it or
// lending against it. Every check is a read of the chain, nothing is signed.
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { ContractError, fromW, isW, toW } from "@lockbox/core";
import { Icon } from "@/components/icons.tsx";
import { Addr, financingTone, Pill } from "@/components/ui.tsx";
import { read, sc, STATUS, usdc, type ChainInvoice } from "@/lib/chain.ts";
import { CONFIG, explorerContract, withNetwork, isNetwork, networkValues, type Network } from "@/lib/config.ts";
import { day } from "@/lib/describe.ts";
import { withTimeout } from "@/lib/hooks.ts";
import { otherNetworkOf } from "@/lib/trust.ts";

const FORGED = "CAOWBIPICUQGLVGHZ5VUUEISTVWCGAWNYGDOG2MVSXPPFDDIWQQFIR6Z";

interface Target { lockbox: string; invoice: bigint | null; via: string }
interface Check { key: string; label: string; ok: boolean; detail: string }
/** The input belongs to the other network this app serves: it is checked there, not called forged here (D-056). */
class Elsewhere extends Error {
  readonly network: Network;
  readonly label: string;
  constructor(network: Network, label: string) {
    super(`On ${label}`);
    this.network = network;
    this.label = label;
  }
}

interface Result {
  target: Target;
  checks: Check[];
  business: string | null;
  bps: number | null;
  invoices: number | null;
  invoice: ChainInvoice | null;
}

/** A pay link, a W invoice address, a lockbox C address or a business G address. */
async function parse(raw: string): Promise<Target> {
  const s = raw.trim();
  // A link made on the other network is checked there, not against this network's factory (D-056).
  const linkNet = /[?&]network=(testnet|mainnet)\b/.exec(s)?.[1];
  if (linkNet && linkNet !== CONFIG.network && isNetwork(linkNet)) throw new Elsewhere(linkNet, networkValues(linkNet)!.networkLabel);
  const link = /\/pay\/(C[A-Z2-7]{55})\/(\d+)/.exec(s);
  if (link) return { lockbox: link[1]!, invoice: BigInt(link[2]!), via: "pay link" };
  if (isW(s)) {
    const m = fromW(s);
    return { lockbox: m.contractId, invoice: m.id, via: "invoice address" };
  }
  if (/^C[A-Z2-7]{55}$/.test(s)) return { lockbox: s, invoice: null, via: "lockbox address" };
  if (/^G[A-Z2-7]{55}$/.test(s)) {
    const lb = await read<string | undefined>(CONFIG.factory, "lockbox_of", [sc.addr(s)]);
    if (!lb) throw new Error("No lockbox for this account");
    return { lockbox: lb, invoice: null, via: "business account" };
  }
  throw new Error("Invalid address");
}

async function verify(t: Target): Promise<Result> {
  const checks: Check[] = [];
  // A failed simulation is the chain's answer (no such contract, no such invoice): the check fails. A request
  // that got no answer is not: the whole check stops with an error rather than call a genuine lockbox forged
  // (audit B4).
  const attempt = async <T,>(fn: () => Promise<T>): Promise<T | null> => {
    try { return await fn(); } catch (e) {
      if (e instanceof ContractError) return null;
      throw new Error(`Couldn't reach Stellar ${CONFIG.network} to check this (${e instanceof Error ? e.message : String(e)}). Nothing was checked; try again.`);
    }
  };

  const genuine = await attempt(() => read<boolean>(CONFIG.factory, "is_lockbox", [sc.addr(t.lockbox)]));
  checks.push({ key: "factory", label: "Factory", ok: genuine === true,
    detail: genuine ? "" : "Not from the factory" });
  // Like the pay page: a contract the factory didn't make could report any
  // business, token or invoice, so none of it is read or shown (final review).
  const untrusted = (): Result => ({ target: t, checks, business: null, bps: null, invoices: null, invoice: null });
  if (genuine !== true) {
    // A genuine lockbox of the other network isn't forged, just elsewhere (like the pay page, audit B5).
    const other = await otherNetworkOf(t.lockbox);
    if (other) throw new Elsewhere(other.network, other.label);
    return untrusted();
  }

  const [token, factoryToken, business, bps, next] = await Promise.all([
    attempt(() => read<string>(t.lockbox, "usdc")),
    attempt(() => read<string>(CONFIG.factory, "usdc")),
    attempt(() => read<string>(t.lockbox, "business")),
    attempt(() => read<number>(t.lockbox, "max_advance_bps")),
    attempt(() => read<bigint>(t.lockbox, "next_id")),
  ]);
  const usdcOk = !!token && token === factoryToken && token === CONFIG.usdcSac;
  checks.push({ key: "usdc", label: CONFIG.usdcLabel, ok: usdcOk,
    detail: usdcOk ? "" : token ? `Token ${token.slice(0, 6)}…` : "Not a lockbox" });
  if (!usdcOk) return untrusted();

  const registered = business ? await attempt(() => read<string | undefined>(CONFIG.factory, "lockbox_of", [sc.addr(business)])) : null;
  checks.push({ key: "owner", label: "Registered", ok: !!business && registered === t.lockbox,
    detail: business ? (registered === t.lockbox ? "" : "Not registered") : "No business" });
  if (!business || registered !== t.lockbox) return untrusted();

  let invoice: ChainInvoice | null = null;
  if (t.invoice !== null) {
    invoice = await attempt(() => read<ChainInvoice>(t.lockbox, "get_invoice", [sc.u64(t.invoice!)]));
    const status = invoice ? STATUS[invoice.status] : null;
    checks.push({ key: "invoice", label: `Invoice ${t.invoice}`, ok: !!invoice,
      detail: invoice ? `${usdc(BigInt(invoice.amount))} USDC, ${status?.toLowerCase()}, due ${day(invoice.due)}` : "Not found" });
    if (invoice) {
      const live = status !== "Cancelled";
      checks.push({ key: "live", label: "Not cancelled", ok: live,
        detail: live ? "" : "Cancelled" });
    }
  }
  return { target: t, checks, business, bps: bps === null ? null : Number(bps), invoices: next === null ? null : Number(next) - 1, invoice };
}

export default function VerifyPage() {
  const [input, setInput] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [elsewhere, setElsewhere] = useState<{ network: Network; label: string; q: string } | null>(null);
  const [result, setResult] = useState<Result | null>(null);
  // Only the latest check's answer is shown: an earlier, slower one finishing later is dropped (audit B9).
  const latest = useRef(0);

  const run = async (value: string) => {
    const n = ++latest.current;
    setInput(value);
    setBusy(true);
    setError(null);
    setElsewhere(null);
    setResult(null);
    try {
      const r = await withTimeout(verify(await parse(value)), 30_000, `Stellar ${CONFIG.network}`);
      if (n === latest.current) setResult(r);
    } catch (e) {
      if (n !== latest.current) return;
      if (e instanceof Elsewhere) setElsewhere({ network: e.network, label: e.label, q: value.trim() });
      else setError(e instanceof Error ? e.message : String(e));
    } finally {
      if (n === latest.current) setBusy(false);
    }
  };

  useEffect(() => {
    const q = new URLSearchParams(window.location.search).get("q");
    if (q) void run(q);
  }, []);

  const passed = result ? result.checks.every((c) => c.ok) : false;
  const examples = [
    { label: "The demo lockbox", value: CONFIG.lockbox },
    { label: "A demo pay link", value: `${typeof window === "undefined" ? "" : window.location.origin}${withNetwork(`/pay/${CONFIG.lockbox}/1`)}` },
    { label: "A forged lockbox", value: FORGED },
  ];

  return (
    <>
      <header className="ph">
        <div>
          <h1>Verify</h1>
        </div>
      </header>

      <section className="card verify-box">
        <form onSubmit={(e) => { e.preventDefault(); void run(input); }} className="verify-form">
          <label htmlFor="verify-input" className="eyebrow">Link or address</label>
          <div className="verify-row">
            <input id="verify-input" className="mono" value={input} onChange={(e) => setInput(e.target.value)} placeholder="Pay link, W…, C… or G…" data-testid="verify-input" />
            <button type="submit" className="btn btn-primary" disabled={busy || !input.trim()} data-testid="verify">{busy ? "Checking…" : "Verify"}</button>
          </div>
        </form>
        <div className="examples">
          <span className="muted small">Try</span>
          {examples.map((x) => <button key={x.label} type="button" className="chip-btn" onClick={() => void run(x.value)}>{x.label}</button>)}
        </div>
      </section>

      {error ? <div className="warnbox" style={{ marginTop: 18 }}><Icon.X size={18} /><div>{error}</div></div> : null}
      {elsewhere ? (
        <div className="infobox" style={{ marginTop: 18 }} data-testid="other-network">
          <Icon.Shield size={18} />
          <div>
            <b>On {elsewhere.label}</b>{" "}
            {/* A full load: the network is chosen when a page loads (D-056). */}
            <a className="link" href={`/verify?q=${encodeURIComponent(elsewhere.q)}&network=${elsewhere.network}`}>Open on {elsewhere.network === "mainnet" ? "Mainnet" : "Testnet"}</a>
          </div>
        </div>
      ) : null}

      {result ? (
        <div className="cols" style={{ marginTop: 18 }} data-testid="verdict" data-ok={passed}>
          <section className={`card verdict ${passed ? "pass" : "fail"}`}>
            <div className="verdict-head">
              <span className="verdict-mark">{passed ? <Icon.Shield size={26} /> : <Icon.X size={26} />}</span>
              <div>
                <h2>{passed ? "Genuine" : "Don\u2019t pay"}</h2>
                <p className="muted small"><Addr value={result.target.lockbox} />{result.target.invoice !== null ? `, invoice ${result.target.invoice}` : ""}</p>
              </div>
            </div>
            <ul className="checks">
              {result.checks.map((c) => (
                <li key={c.key} className={c.ok ? "pass" : "fail"} data-testid={`vcheck-${c.key}`} data-ok={c.ok}>
                  <span className="mark">{c.ok ? <Icon.Check size={14} /> : <Icon.X size={14} />}</span>
                  <div><b>{c.label}</b>{c.ok ? null : <div className="small muted">{c.detail}</div>}</div>
                </li>
              ))}
            </ul>
          </section>

          <section className="card">
            <div className="card-h"><h2>Details</h2></div>
            <dl className="kv">
              <dt>Lockbox</dt><dd><a href={explorerContract(result.target.lockbox)} target="_blank" rel="noreferrer" className="tx">{result.target.lockbox.slice(0, 8)}… ↗</a></dd>
              <dt>Business</dt><dd>{result.business ? <Addr value={result.business} /> : <span className="muted">Unknown</span>}</dd>
              <dt>Cap</dt><dd>{result.bps !== null ? `${result.bps / 100}%` : "–"}</dd>
              <dt>Invoices</dt><dd>{result.invoices ?? "–"}</dd>
              {result.invoice && result.target.invoice !== null ? (
                <>
                  <dt>Invoice</dt><dd>{usdc(BigInt(result.invoice.amount))} USDC <Pill tone={financingTone(STATUS[result.invoice.status] ?? "")}>{STATUS[result.invoice.status]}</Pill></dd>
                  <dt>Pays to</dt><dd><Addr value={toW(result.target.lockbox, result.target.invoice)} /></dd>
                </>
              ) : null}
            </dl>
            {passed && result.target.invoice !== null ? (
              <div className="row-actions">
                <Link className="btn btn-primary" href={withNetwork(`/pay/${result.target.lockbox}/${result.target.invoice}`)}>Pay page</Link>
                <Link className="btn btn-secondary" href={`/invoices/${result.target.invoice}?lockbox=${result.target.lockbox}&from=verify`}>Invoice</Link>
              </div>
            ) : null}
          </section>
        </div>
      ) : null}

    </>
  );
}
