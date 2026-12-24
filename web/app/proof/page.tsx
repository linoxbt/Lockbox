"use client";
// Proof: a replay of every mainnet transaction, every claim with its record, and the live mainnet runs step by
// step, generated from
// evidence/ by scripts/tools/proof-data.ts (pnpm verify fails if this data drifts from the records).
// The transactions can be re-checked against Stellar mainnet from this page.
import { Fragment, useState, type ReactNode } from "react";
import { MAINNET } from "@lockbox/core";
import { Pill, short } from "@/components/ui.tsx";
import { Replay, type LedgerTx } from "@/components/replay.tsx";
import data from "@/lib/proof-data.json";

type Step = (typeof data.live.runs)[number]["attempts"][number]["steps"][number];
// Evidence links name the commit this page was built from, so a record always opens as the page showed it, even
// after main moves on (audit). Without a known commit they fall back to main.
const BUILD = process.env.NEXT_PUBLIC_BUILD_COMMIT;
const GH = `${data.repo}/blob/${BUILD && /^[0-9a-f]{7,40}$/.test(BUILD) ? BUILD : "main"}/`;
const RAW = data.repo.replace("https://github.com/", "https://raw.githubusercontent.com/") + "/main/";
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
          <h1 data-lines>Proof</h1>
          <p>Every claim Lockbox makes, the record behind it, and a way to check it yourself. The runs, steps and transactions on this page are generated from the repository&apos;s evidence folder, and every transaction can be checked against Stellar mainnet from here.</p>
        </div>
      </header>

      <nav className="toc" aria-label="On this page">
        {[["replay", "Replay"], ["claims", "Claims"], ["runs", "Live runs"], ["found", "What the runs found"], ["wallets", "Wallets"], ["yourself", "Check it yourself"]].map(([id, label]) => (
          <a key={id} href={`#${id}`}>{label}</a>
        ))}
      </nav>

      <div className="stats">
        <div className="stat"><div className="label">Mainnet transactions</div><div className="value">{L.total}</div><div className="sub">every one signed by a Lockbox account, every one successful</div></div>
        <div className="stat"><div className="label">Live runs in a real browser</div><div className="value">{data.live.runs.filter((r) => r.passed).length}<small>of {data.live.runs.length} pass</small></div><div className="sub">{S.signedInVarial} transactions approved in the Varial wallet</div></div>
        <div className="stat"><div className="label">Real-USDC payments</div><div className="value">{L.transactions.filter((t) => t.function === "transfer").length}</div><div className="sub">clients paying invoices, each with its receipt</div></div>
        <div className="stat"><div className="label">Network fees</div><div className="value">{xlm(L.totalFeeStroops)}<small>XLM</small></div><div className="sub">for all {L.total}, from the deploy to the last closing</div></div>
      </div>

      <section className="card doc proof-check">
        <div className="card-h">
          <h2>Check every transaction now</h2>
          <span className="eyebrow">Asks Horizon, Stellar&apos;s public API, from your browser</span>
        </div>
        <p className="small muted">For each of the {all.length} transactions below, this fetches it from {MAINNET.horizonUrl} and checks that it succeeded and paid exactly the fee recorded in the repository. The marks appear in the replay&apos;s list.</p>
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
        <div className="card-h"><h2>Replay every transaction</h2><span className="eyebrow">{L.file}, read from Horizon</span></div>
        <p className="small muted">Every transaction Lockbox&apos;s accounts signed on Stellar mainnet, in the order the network recorded them: the deploy, the scripted demo, the live browser runs, and closing each test wallet. Each step shows who signed, which contract function ran, and where the USDC and XLM went. The owner&apos;s payout to their own address is the only one left out.</p>
        <Replay txs={L.transactions as LedgerTx[]} explorer={txUrl} receipts={data.live.receipts as Record<string, string>} repoBlob={GH} checks={mark} />
      </section>

      <section className="card doc" id="claims">
        <div className="card-h"><h2>Claims</h2><span className="eyebrow">evidence/claims.json, re-checked by pnpm verify</span></div>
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
          <div className="card-h"><h2>Live runs on mainnet</h2><Pill tone="info">{data.live.wallet}</Pill></div>
          <p className="small">Each wallet ran in its own Chromium browser with the {data.live.wallet} extension, installed from its Chrome Web Store package and imported from a recovery phrase. The runs used the hosted mainnet app, then served from Railway at {data.live.app.replace("https://", "")}; it is now the mainnet side of <a className="tx" href="https://lockbox-stellar.netlify.app/?network=mainnet" target="_blank" rel="noreferrer">the one Lockbox app</a>. Every transaction was built by the app, shown in the wallet&apos;s own prompt and approved there. Each one has a receipt in the repository, read back from the chain: who signed it, the contract function and its arguments, and every USDC transfer it made. Each attempt wrote a record, pass or fail; none is edited or removed. <a className="tx" href={GH + data.live.report} target="_blank" rel="noreferrer">Full report ↗</a></p>
        </div>
        {data.live.runs.map((run) => (
          <article key={run.name} className="card doc proof-run" id={`run-${run.name}`}>
            <div className="card-h">
              <h2>{run.name[0]!.toUpperCase() + run.name.slice(1)}</h2>
              {run.passed ? <Pill tone="good">passed</Pill> : <Pill tone="bad">not passed</Pill>}
            </div>
            <p className="small">{run.summary}</p>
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
        <div className="card-h"><h2>What the runs found</h2><span className="eyebrow">DECISIONS.md D-053</span></div>
        <ol className="numbered">
          <li><b>The pay page offered Pay to a wallet with no USDC.</b><p className="small muted">The USDC contract refuses a balance read for an account without a USDC trustline, so the balance check was skipped. That read now counts as zero, and the page says the wallet holds no USDC. The stranger run checks it on the hosted app.</p></li>
          <li><b>The mainnet app prefilled closed accounts.</b><p className="small muted">The default financier and client were demo accounts closed on Dec 22. The financier&apos;s checklist refused the request naming the closed financier, and Advance stayed off. The hosted app no longer prefills either address.</p></li>
          <li><b>The wallet calls every Lockbox domain &ldquo;flagged as malicious&rdquo;.</b><p className="small muted">Varial asks Blockaid about each site. Blockaid answers malicious, with no reason listed, for all three Lockbox domains, and not for a known dapp. Every connect and signature needed &ldquo;Connect anyway&rdquo; or &ldquo;Confirm anyway&rdquo;.</p>
            <div className="table-wrap flat"><table><thead><tr><th>Site</th><th>Verdict</th><th>First scanned</th></tr></thead><tbody>
              {Object.entries(data.live.siteScan).map(([site, r]) => <tr key={site}><td className="mono small">{site.replace("https://", "")}</td><td>{r.is_malicious ? <Pill tone="bad">malicious</Pill> : <Pill tone="good">not flagged</Pill>}</td><td className="small">{r.scan_start_time?.slice(0, 10)}</td></tr>)}
            </tbody></table></div>
          </li>
          <li><b>Look-alike addresses paid the new wallets within two minutes.</b><p className="small muted">Vanity addresses with the same first and last characters as a run wallet sent 0.0001 USDC, so they sit in each wallet&apos;s history looking like a familiar account. Copying an address from history would pay the impostor. None of these is a Lockbox transaction.</p>
            <div className="table-wrap flat"><table><thead><tr><th>From</th><th>Poses as</th><th>Paid to</th><th>Transaction</th></tr></thead><tbody>
              {data.live.poisoning.map((p) => <tr key={p.hash}><td className="mono small">{short(p.from, 5)}</td><td className="small">{p.looksLike} <span className="mono muted">{p.looksLikeAddress ? short(p.looksLikeAddress, 5) : ""}</span></td><td className="small">{p.to}</td><td><a className="tx small" href={txUrl(p.hash)} target="_blank" rel="noreferrer">{p.hash.slice(0, 10)}… ↗</a></td></tr>)}
            </tbody></table></div>
          </li>
        </ol>
      </section>

      <section className="card doc" id="wallets">
        <div className="card-h"><h2>Wallets</h2><span className="eyebrow">Throwaway wallets funded by the owner for these runs, merged back into the owner&apos;s wallet afterwards</span></div>
        <dl className="kv wide">
          {Object.entries(data.live.wallets).map(([name, a]) => (
            <Fragment key={name}><dt>{name}</dt><dd><a className="tx" href={acct(a)} target="_blank" rel="noreferrer">{a} ↗</a></dd></Fragment>
          ))}
        </dl>
        <details className="proof-setup">
          <summary className="small">The {S.setupTransactions} setup transactions</summary>
          <div className="table-wrap flat"><table><thead><tr><th>When (UTC)</th><th>Signed by</th><th>What</th><th>Transaction</th></tr></thead><tbody>
            {all.filter((t) => t.phase === "live-setup").map((t) => <tr key={t.hash}><td className="small nowrap">{t.at.slice(11, 19)}</td><td className="small">{t.signedBy}</td><td className="small">{t.label}</td><td className="nowrap">{mark(t.hash)} <a className="tx small" href={txUrl(t.hash)} target="_blank" rel="noreferrer">{t.hash.slice(0, 10)}… ↗</a></td></tr>)}
          </tbody></table></div>
        </details>
      </section>

      <section className="card doc" id="yourself">
        <div className="card-h"><h2>Check it yourself</h2></div>
        <p className="small">From a clone of the repository, one read-only command re-checks every claim against Horizon, Stellar RPC and the hosted backends, and confirms this page matches the records:</p>
        <pre className="code">pnpm i && pnpm verify</pre>
        <p className="small muted"><code>pnpm verify --tests</code> also re-runs both test suites. The live runs themselves are <code>CONFIRM_MAINNET=yes scripts/live-runs.sh</code>; they spend real USDC.</p>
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
