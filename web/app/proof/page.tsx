"use client";
// Proof: a replay of every mainnet transaction, every claim with its record, and the live mainnet runs step by
// step, generated from
// evidence/ by scripts/tools/proof-data.ts (pnpm verify fails if this data drifts from the records).
// The transactions can be re-checked against Stellar mainnet from this page.
import { Fragment, useState, type ReactNode } from "react";
import { MAINNET } from "@lockbox/core";
import { Pill, short } from "@/components/ui.tsx";
import { Replay, type LedgerTx } from "@/components/replay.tsx";
import { DemoLockbox } from "@/components/demo-lockbox.tsx";
import data from "@/lib/proof-data.json";

type Step = (typeof data.live.runs)[number]["attempts"][number]["steps"][number];
// Evidence links name the commit this page was built from, so a record always opens as the page showed it, even
// after main moves on (audit). Without a known commit they fall back to main.
const BUILD = process.env.NEXT_PUBLIC_BUILD_COMMIT;
const REF = BUILD && /^[0-9a-f]{7,40}$/.test(BUILD) ? BUILD : "main";
const GH = `${data.repo}/blob/${REF}/`;
// Screenshots too: a raw link to `main` would show a later run's image under this page's record.
const RAW = `${data.repo.replace("https://github.com/", "https://raw.githubusercontent.com/")}/${REF}/`;
const txUrl = (h: string) => `https://stellar.expert/explorer/public/tx/${h}`;
const acct = (a: string) => `https://stellar.expert/explorer/public/account/${a}`;
const xlm = (stroops: number) => (stroops / 1e7).toFixed(4);
const S = data.live.summary;

type Check = { ok: boolean; fee: number } | "error";

export default function ProofPage() {
  const [checks, setChecks] = useState<Record<string, Check>>({});
  const [busy, setBusy] = useState(false);
  const all = data.ledger.transactions;
  const L = data.ledger;

  async function recheck() {
    setBusy(true);
    setChecks({});
    for (let i = 0; i < all.length; i += 6) {
      const batch = all.slice(i, i + 6);
      const got = await Promise.all(batch.map(async (t) => {
        try {
          const r = await fetch(`${MAINNET.horizonUrl}/transactions/${t.hash}`, { signal: AbortSignal.timeout(15_000) });
          if (!r.ok) return [t.hash, "error"] as const;
          const j = await r.json() as { successful: boolean; fee_charged: string };
          return [t.hash, { ok: j.successful && Number(j.fee_charged) === t.feeStroops, fee: Number(j.fee_charged) }] as const;
        } catch { return [t.hash, "error"] as const; }
      }));
      setChecks((c) => ({ ...c, ...Object.fromEntries(got) }));
    }
    setBusy(false);
  }

  const done = Object.values(checks);
  const good = done.filter((c) => c !== "error" && c.ok).length;
  const mark = (h: string) => {
    const c = checks[h];
    if (!c) return null;
    return c === "error" ? <span className="proof-mark warn" title="Horizon did not answer">?</span>
      : c.ok ? <span className="proof-mark good" title={`Successful on mainnet, fee ${xlm(c.fee)} XLM as recorded`}>✓</span>
      : <span className="proof-mark bad" title="Not successful, or a different fee">✗</span>;
  };

  return (
    <>
      <header className="ph">
        <div>
          <h1>Proof</h1>
        </div>
      </header>

      <nav className="toc" aria-label="On this page">
        {[["replay", "Replay"], ["demo", "Demo"], ["claims", "Claims"], ["runs", "Live runs"], ["found", "Findings"], ["wallets", "Wallets"], ["yourself", "Verify"]].map(([id, label]) => (
          <a key={id} href={`#${id}`}>{label}</a>
        ))}
      </nav>

      <div className="stats">
        <div className="stat"><div className="label">Mainnet transactions</div><div className="value">{L.total}</div><div className="sub">All successful</div></div>
        <div className="stat"><div className="label">Live runs</div><div className="value">{data.live.runs.filter((r) => r.passed).length}<small>of {data.live.runs.length} pass</small></div><div className="sub">{S.signedInVarial} signed in Varial</div></div>
        <div className="stat"><div className="label">Payments</div><div className="value">{L.transactions.filter((t) => t.function === "transfer").length}</div><div className="sub">Real USDC</div></div>
        <div className="stat"><div className="label">Network fees</div><div className="value">{xlm(L.totalFeeStroops)}<small>XLM</small></div><div className="sub">{L.total} transactions</div></div>
      </div>

      <section className="card doc proof-check">
        <div className="card-h">
          <h2>Check on Horizon</h2>
        </div>
        <div className="row-actions">
          <button type="button" className="btn btn-primary" onClick={() => void recheck()} disabled={busy} data-testid="proof-recheck">
            {busy ? `Checking… ${done.length} of ${all.length}` : done.length ? "Check again" : `Check all ${all.length} transactions`}
          </button>
          {done.length && !busy ? (
            <span data-testid="proof-result">
              {good === all.length ? <Pill tone="good">{good} of {all.length} successful, fees as recorded</Pill> : <Pill tone="warn">{good} of {all.length} confirmed</Pill>}
            </span>
          ) : null}
        </div>
      </section>

      <section className="card doc" id="replay">
        <div className="card-h"><h2>Replay</h2></div>
        <Replay txs={L.transactions as LedgerTx[]} explorer={txUrl} receipts={data.live.receipts as Record<string, string>} repoBlob={GH} checks={mark} />
      </section>

      <DemoLockbox />

      <section className="card doc" id="claims">
        <div className="card-h"><h2>Claims</h2></div>
        <div className="table-wrap flat">
          <table>
            <thead><tr><th>Claim</th><th>Record</th></tr></thead>
            <tbody>
              {data.claims.map((c) => (
                <tr key={c.id}>
                  <td className="small wrap">{c.claim}</td>
                  <td className="small"><a className="tx" href={GH + c.evidence} target="_blank" rel="noreferrer">{c.evidence.replace(/^evidence\//, "")} ↗</a></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section id="runs">
        <div className="proof-intro card doc">
          <div className="card-h"><h2>Live runs</h2><Pill tone="info">{data.live.wallet}</Pill></div>
          <a className="tx small" href={GH + data.live.report} target="_blank" rel="noreferrer">Report ↗</a>
        </div>
        {data.live.runs.map((run) => (
          <article key={run.name} className="card doc proof-run" id={`run-${run.name}`}>
            <div className="card-h">
              <h2>{run.name[0]!.toUpperCase() + run.name.slice(1)}</h2>
              {run.passed ? <Pill tone="good">passed</Pill> : <Pill tone="bad">not passed</Pill>}
            </div>
            {run.attempts.map((a) => {
              const head = (
                <>
                  <a className="tx small" href={GH + a.record} target="_blank" rel="noreferrer">{a.record.split("/").pop()} ↗</a>
                  <Pill tone={a.result === "PASS" ? "good" : "warn"}>{a.result} {a.passed}/{a.total}</Pill>
                </>
              );
              const table = (
                <div className="table-wrap flat">
                  <table>
                    <thead><tr><th>#</th><th>Who</th><th>Step</th><th>Transactions</th><th>Screens</th></tr></thead>
                    <tbody>{a.steps.map((s) => <StepRow key={`${a.record}-${s.n}`} s={s} mark={mark} />)}</tbody>
                  </table>
                </div>
              );
              // The passing record is open; earlier attempts are kept, folded, with the step that stopped them.
              return a.result === "PASS" ? (
                <div key={a.record} className="proof-attempt"><div className="proof-attempt-h">{head}</div>{table}</div>
              ) : (
                <details key={a.record} className="proof-attempt">
                  <summary className="proof-attempt-h">{head}<span className="small muted proof-why">{a.why ?? a.error ?? ""}</span></summary>
                  {table}
                </details>
              );
            })}
          </article>
        ))}
      </section>

      <section className="card doc" id="found">
        <div className="card-h"><h2>Findings</h2></div>
        <ol className="numbered">
          <li><b>Pay offered to a wallet with no USDC: fixed</b></li>
          <li><b>Closed accounts prefilled: fixed</b></li>
          <li><b>Wallet flags Lockbox domains</b>
            <div className="table-wrap flat"><table><thead><tr><th>Site</th><th>Verdict</th><th>First scanned</th></tr></thead><tbody>
              {Object.entries(data.live.siteScan).map(([site, r]) => <tr key={site}><td className="mono small">{site.replace("https://", "")}</td><td>{r.is_malicious ? <Pill tone="bad">malicious</Pill> : <Pill tone="good">not flagged</Pill>}</td><td className="small">{r.scan_start_time?.slice(0, 10)}</td></tr>)}
            </tbody></table></div>
          </li>
          <li><b>Look-alike addresses</b>
            <div className="table-wrap flat"><table><thead><tr><th>From</th><th>Poses as</th><th>Paid to</th><th>Transaction</th></tr></thead><tbody>
              {data.live.poisoning.map((p) => <tr key={p.hash}><td className="mono small">{short(p.from, 5)}</td><td className="small">{p.looksLike} <span className="mono muted">{p.looksLikeAddress ? short(p.looksLikeAddress, 5) : ""}</span></td><td className="small">{p.to}</td><td><a className="tx small" href={txUrl(p.hash)} target="_blank" rel="noreferrer">{p.hash.slice(0, 10)}… ↗</a></td></tr>)}
            </tbody></table></div>
          </li>
        </ol>
      </section>

      <section className="card doc" id="wallets">
        <div className="card-h"><h2>Wallets</h2></div>
        <dl className="kv wide">
          {Object.entries(data.live.wallets).map(([name, a]) => (
            <Fragment key={name}><dt>{name}</dt><dd><a className="tx" href={acct(a)} target="_blank" rel="noreferrer">{a} ↗</a></dd></Fragment>
          ))}
        </dl>
        <details className="proof-setup">
          <summary className="small">Setup ({S.setupTransactions})</summary>
          <div className="table-wrap flat"><table><thead><tr><th>When (UTC)</th><th>Signed by</th><th>What</th><th>Transaction</th></tr></thead><tbody>
            {all.filter((t) => t.phase === "live-setup").map((t) => <tr key={t.hash}><td className="small nowrap">{t.at.slice(11, 19)}</td><td className="small">{t.signedBy}</td><td className="small">{t.label}</td><td className="nowrap">{mark(t.hash)} <a className="tx small" href={txUrl(t.hash)} target="_blank" rel="noreferrer">{t.hash.slice(0, 10)}… ↗</a></td></tr>)}
          </tbody></table></div>
        </details>
      </section>

      <section className="card doc" id="yourself">
        <div className="card-h"><h2>Verify</h2></div>
        <pre className="code">pnpm i && pnpm verify</pre>
      </section>
    </>
  );
}

function StepRow({ s, mark }: { s: Step; mark: (h: string) => ReactNode }) {
  return (
    <tr className={s.ok ? "" : "proof-failed"}>
      <td className="num">{s.n}</td>
      <td className="small nowrap">{s.actor}</td>
      <td className="small wrap">
        {s.ok ? null : <Pill tone="warn">failed</Pill>} {s.name}
        {s.note ? <div className="muted proof-note">{s.note}</div> : null}
      </td>
      <td className="nowrap">{s.txs.map((h) => {
        const receipt = (data.live.receipts as Record<string, string>)[h];
        return (
          <div key={h}>
            {mark(h)} <a className="tx small" href={txUrl(h)} target="_blank" rel="noreferrer">{h.slice(0, 10)}… ↗</a>
            {receipt ? <> <a className="tx small muted" href={GH + receipt} target="_blank" rel="noreferrer" title="This transaction's receipt in the repository">receipt</a></> : null}
          </div>
        );
      })}</td>
      <td className="proof-shots">
        {s.shot ? <a href={GH + s.shot} target="_blank" rel="noreferrer" title="The app after this step"><img src={RAW + s.shot} alt={`App after: ${s.name}`} loading="lazy" /></a> : null}
        {s.wallet ? <a href={GH + s.wallet} target="_blank" rel="noreferrer" title="The wallet prompt approved in this step"><img src={RAW + s.wallet} alt={`Wallet prompt: ${s.name}`} loading="lazy" /></a> : null}
      </td>
    </tr>
  );
}
