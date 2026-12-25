"use client";
// A replay of every mainnet transaction Lockbox made, from evidence/mainnet/all-transactions.json (read from
// Horizon). Each step lights the account that signed it, draws the contract call it made, and moves every USDC
// and XLM transfer between the parties. Nothing is simulated: each step links to the transaction on chain.
import { useEffect, useMemo, useRef, useState, type ReactNode } from "react";
import { Pill } from "@/components/ui.tsx";

export type Move = { asset: string; amount: string | null; from: string; to: string; fromName: string; toName: string; merge?: boolean };
export type LedgerTx = {
  hash: string; ledger: number; at: string; phase: string; run: string | null; label: string; did: string[];
  signedBy: string; signedWith: string; contract: string | null; function: string | null; moves: Move[]; feeStroops: number;
};

const SHORT: Record<string, string> = {
  deploy: "Deploy", demo: "Demo", "demo-closing": "Demo closed", "live-setup": "Runs funded", "live-run": "Live runs", "live-closing": "Runs closed", running: "Running",
};
const HOW: Record<string, string> = {
  Varial: "approved in the Varial wallet",
  "Stellar CLI": "signed by the deploy and demo scripts",
  keeper: "the hosted keeper, automatically",
  "keeper (no wallet)": "the hosted keeper, automatically",
};
const PHASE: Record<string, string> = {
  deploy: "Deploy, Dec 22",
  demo: "Scripted demo, Dec 22",
  "demo-closing": "Demo wallets closed, Dec 22",
  "live-setup": "Live-run wallets funded, Dec 24",
  "live-run": "Live browser runs, Dec 24",
  "live-closing": "Live-run wallets closed, Dec 24",
  running: "Running, from Dec 24",
};

type Node = { id: string; label: string; x: number; y: number };
const NODES: Node[] = [
  { id: "dex", label: "Stellar DEX", x: 130, y: 70 },
  { id: "business", label: "Business", x: 450, y: 70 },
  { id: "factory", label: "Factory", x: 770, y: 70 },
  { id: "client", label: "Client", x: 130, y: 225 },
  { id: "lockbox", label: "Lockbox", x: 450, y: 225 },
  { id: "lender", label: "Lender", x: 770, y: 225 },
  { id: "stranger", label: "Stranger", x: 130, y: 380 },
  { id: "keeper", label: "Keeper", x: 450, y: 380 },
  { id: "usdc", label: "USDC contract", x: 770, y: 380 },
];
const AT = Object.fromEntries(NODES.map((n) => [n.id, n]));

/** Which box an account or contract name belongs to. */
function group(name: string): string {
  if (name === "Stellar DEX") return "dex";
  if (name === "business") return "business";
  if (name === "factory") return "factory";
  if (name === "lockbox" || name.startsWith("invoice ")) return "lockbox";
  if (name === "USDC" || name.startsWith("Circle")) return "usdc";
  if (name.startsWith("keeper")) return "keeper";
  if (name.includes("client")) return "client";
  if (name.includes("fin")) return "lender";
  if (name.includes("stranger")) return "stranger";
  return "business";
}

/** A curve from a to b that bends to one side, so a → b and b → a don't overlap. */
function curve(a: Node, b: Node): string {
  const mx = (a.x + b.x) / 2, my = (a.y + b.y) / 2;
  const dx = b.x - a.x, dy = b.y - a.y, len = Math.hypot(dx, dy) || 1;
  const bend = 34;
  return `M${a.x},${a.y} Q${mx - (dy / len) * bend},${my + (dx / len) * bend} ${b.x},${b.y}`;
}

const amt = (m: Move) => (m.amount === null ? "" : `${Number(m.amount)} ${m.asset}`);
const time = (iso: string) => iso.slice(11, 19);

export function Replay({ txs, explorer, receipts, repoBlob, checks }: {
  txs: LedgerTx[]; explorer: (h: string) => string; receipts: Record<string, string>; repoBlob: string; checks: (h: string) => ReactNode;
}) {
  const [i, setI] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [speed, setSpeed] = useState(1);
  const [filter, setFilter] = useState<string>("all");
  const [reduced, setReduced] = useState(false);
  const listRef = useRef<HTMLDivElement>(null);
  const t = txs[i]!;

  useEffect(() => {
    const q = window.matchMedia("(prefers-reduced-motion: reduce)");
    setReduced(q.matches);
    const on = () => setReduced(q.matches);
    q.addEventListener("change", on);
    return () => q.removeEventListener("change", on);
  }, []);

  const stepMs = (1500 + 450 * Math.max(0, t.moves.length - 1)) / speed;
  useEffect(() => {
    if (!playing) return;
    if (i >= txs.length - 1) { setPlaying(false); return; }
    const id = setTimeout(() => setI((n) => Math.min(n + 1, txs.length - 1)), stepMs);
    return () => clearTimeout(id);
  }, [playing, i, stepMs, txs.length]);

  // The lockbox's USDC, replayed from the transfers so far.
  const lockboxUsdc = useMemo(() => {
    let held = 0;
    for (const x of txs.slice(0, i + 1)) for (const m of x.moves) {
      if (m.asset !== "USDC" || m.amount === null) continue;
      if (group(m.toName) === "lockbox") held += Number(m.amount);
      if (group(m.fromName) === "lockbox") held -= Number(m.amount);
    }
    return Math.max(0, Math.round(held * 1e7) / 1e7);
  }, [txs, i]);

  // Start this step's coins: SMIL animations begin on demand, each after its own delay.
  const stageRef = useRef<SVGSVGElement>(null);
  useEffect(() => {
    const timers: ReturnType<typeof setTimeout>[] = [];
    stageRef.current?.querySelectorAll<SVGAnimationElement>("animateMotion, set").forEach((el) => {
      timers.push(setTimeout(() => { try { el.beginElement(); } catch { /* not supported: the track and amount still show */ } }, parseFloat(el.dataset.delay ?? "0")));
    });
    return () => timers.forEach(clearTimeout);
  }, [i, speed, reduced]);

  // Keep the current row in view inside the list only. scrollIntoView would also scroll the page, pulling the reader
  // back to the replay on every step while it plays, so they could never scroll past it.
  useEffect(() => {
    const list = listRef.current;
    const row = list?.querySelector<HTMLElement>(`[data-i="${i}"]`);
    if (!list || !row) return;
    const l = list.getBoundingClientRect(), r = row.getBoundingClientRect();
    const head = list.querySelector("thead")?.getBoundingClientRect().height ?? 0;
    if (r.top < l.top + head) list.scrollTop -= l.top + head - r.top;
    else if (r.bottom > l.bottom) list.scrollTop += r.bottom - l.bottom;
  }, [i]);

  const signer = group(t.signedBy);
  const callee = t.contract ? group(t.contract) : null;
  const active = new Set([signer, ...(callee ? [callee] : []), ...t.moves.flatMap((m) => [group(m.fromName), group(m.toName)])]);
  const phases = Object.keys(PHASE).map((p) => ({ p, start: txs.findIndex((x) => x.phase === p), n: txs.filter((x) => x.phase === p).length })).filter((x) => x.n);
  const shown = txs.map((x, k) => [x, k] as const).filter(([x]) => filter === "all" || x.phase === filter);
  const go = (k: number) => { setI(Math.max(0, Math.min(txs.length - 1, k))); };

  return (
    <div className="replay" onKeyDown={(e) => {
      if (e.target instanceof HTMLInputElement || e.target instanceof HTMLSelectElement) return;
      if (e.key === "ArrowRight") { e.preventDefault(); setPlaying(false); go(i + 1); }
      if (e.key === "ArrowLeft") { e.preventDefault(); setPlaying(false); go(i - 1); }
    }}>
      <div className="replay-stage">
        <svg ref={stageRef} viewBox="0 0 900 450" role="img" aria-label={`Step ${i + 1} of ${txs.length}: ${t.signedBy} — ${t.label}`}>
          {callee && callee !== signer ? (
            <g className="rp-call" key={`call-${i}`}>
              <path d={curve(AT[signer]!, AT[callee]!)} />
              <text x={(AT[signer]!.x + AT[callee]!.x) / 2} y={(AT[signer]!.y + AT[callee]!.y) / 2 - 14} textAnchor="middle">{t.function ?? "call"}()</text>
            </g>
          ) : null}
          {t.moves.map((m, k) => {
            const a = AT[group(m.fromName)]!, b = AT[group(m.toName)]!;
            if (a === b) return null;
            const d = curve(a, b);
            const delay = `${(k * 450) / speed}ms`;
            const dur = `${1100 / speed}ms`;
            return (
              <g key={`mv-${i}-${k}`} className={`rp-move ${m.asset === "USDC" ? "usdc" : "xlm"}`}>
                <path d={d} className="rp-track" />
                {reduced ? null : (
                  <circle r={9} className="rp-coin" opacity={0}>
                    <animateMotion dur={dur} begin="indefinite" fill="freeze" path={d} keyPoints="0;1" keyTimes="0;1" calcMode="spline" keySplines="0.45 0 0.2 1" data-delay={delay} />
                    <set attributeName="opacity" to="1" begin="indefinite" fill="freeze" data-delay={delay} />
                  </circle>
                )}
                <text x={(a.x + b.x) / 2} y={(a.y + b.y) / 2 + 26} textAnchor="middle" className="rp-amt">{m.merge ? `closes · ${amt(m)}` : amt(m)}</text>
              </g>
            );
          })}
          {NODES.map((n) => {
            const names = [...new Set([t.signedBy, ...t.moves.flatMap((m) => [m.fromName, m.toName])].filter((x) => group(x) === n.id && x !== n.label.toLowerCase()))];
            const sub = n.id === "lockbox" ? `holds ${lockboxUsdc} USDC` : names.join(", ");
            return (
              <g key={n.id} transform={`translate(${n.x} ${n.y})`} className={`rp-node ${active.has(n.id) ? "on" : ""} ${n.id === signer ? "signer" : ""}`}>
                {n.id === signer ? <rect key={`ring-${i}`} x={-86} y={-34} width={172} height={68} rx={20} className="rp-ring" /> : null}
                <rect x={-78} y={-27} width={156} height={54} rx={16} />
                <text y={sub ? -3 : 5} textAnchor="middle" className="rp-label">{n.label}</text>
                {sub ? <text y={15} textAnchor="middle" className="rp-sub">{sub}</text> : null}
              </g>
            );
          })}
        </svg>
      </div>

      <div className="replay-card" aria-live="polite">
        <div className="replay-card-h">
          <span className="eyebrow">{PHASE[t.phase]}</span>
          <span className="small muted">Step {i + 1} of {txs.length}</span>
        </div>
        <h3>{t.label}</h3>
        <dl className="kv">
          <dt>Signed by</dt><dd>{t.signedBy} <span className="muted">({HOW[t.signedWith] ?? t.signedWith})</span></dd>
          {t.function ? <><dt>Call</dt><dd className="mono small">{t.contract}.{t.function}()</dd></> : null}
          <dt>Moved</dt><dd>{t.moves.length ? t.moves.map((m, k) => <div key={k} className="small">{m.merge ? `${m.fromName} closed into ${m.toName}, ${amt(m)}` : `${amt(m)}: ${m.fromName} → ${m.toName}`}</div>) : <span className="muted small">no funds moved</span>}</dd>
          <dt>On chain</dt><dd className="small">ledger {t.ledger.toLocaleString("en-US")}, {t.at.slice(0, 10)} {time(t.at)} UTC, fee {(t.feeStroops / 1e7).toFixed(7)} XLM</dd>
        </dl>
        <div className="row-actions">
          <a className="btn btn-secondary" href={explorer(t.hash)} target="_blank" rel="noreferrer">stellar.expert ↗</a>
          {receipts[t.hash] ? <a className="btn btn-secondary" href={repoBlob + receipts[t.hash]} target="_blank" rel="noreferrer">Receipt ↗</a> : null}
        </div>
      </div>

      <div className="replay-controls">
        <button type="button" className="btn btn-primary" onClick={() => { if (i >= txs.length - 1) setI(0); setPlaying((p) => !p); }} data-testid="replay-play">
          {playing ? "Pause" : i >= txs.length - 1 ? "Replay" : i === 0 ? "Play" : "Play"}
        </button>
        <button type="button" className="btn btn-secondary" onClick={() => { setPlaying(false); go(i - 1); }} disabled={i === 0} aria-label="Previous transaction">←</button>
        <button type="button" className="btn btn-secondary" onClick={() => { setPlaying(false); go(i + 1); }} disabled={i === txs.length - 1} aria-label="Next transaction" data-testid="replay-next">→</button>
        <label className="small muted replay-speed">Speed
          <select value={speed} onChange={(e) => setSpeed(Number(e.target.value))}>
            {[1, 2, 4, 8].map((s) => <option key={s} value={s}>{s}×</option>)}
          </select>
        </label>
        <input type="range" min={0} max={txs.length - 1} value={i} onChange={(e) => { setPlaying(false); go(Number(e.target.value)); }} aria-label="Transaction" className="replay-range" />
      </div>
      <div className="replay-phases">
        {phases.map(({ p, start, n }) => (
          <button key={p} type="button" className={`replay-phase ${t.phase === p ? "on" : ""}`} onClick={() => { setPlaying(false); go(start); }} style={{ flexGrow: n }}>
            <span title={PHASE[p]}>{SHORT[p]}</span><span className="muted">{n}</span>
          </button>
        ))}
      </div>

      <div className="replay-list-h">
        <h3>All {txs.length} transactions</h3>
        <label className="small muted">Show
          <select value={filter} onChange={(e) => setFilter(e.target.value)}>
            <option value="all">every phase</option>
            {phases.map(({ p }) => <option key={p} value={p}>{PHASE[p]}</option>)}
          </select>
        </label>
      </div>
      <div className="table-wrap flat replay-list" ref={listRef} data-lenis-prevent>
        <table>
          <thead><tr><th>#</th><th>Time (UTC)</th><th>Signed by</th><th>What happened</th><th>Moved</th><th>Transaction</th></tr></thead>
          <tbody>
            {shown.map(([x, k]) => (
              <tr key={x.hash} data-i={k} className={k === i ? "now" : ""} onClick={() => { setPlaying(false); go(k); }}>
                {/* The row is clickable; the number is its keyboard control. */}
                <td className="num">
                  <button type="button" className="replay-go" aria-label={`Show transaction ${k + 1}`} aria-current={k === i ? "step" : undefined}
                    onClick={(e) => { e.stopPropagation(); setPlaying(false); go(k); }}>{k + 1}</button>
                </td>
                <td className="small nowrap">{x.at.slice(5, 10)} {time(x.at)}</td>
                <td className="small nowrap">{x.signedBy}</td>
                <td className="small wrap">{x.label}</td>
                <td className="small">{x.moves.filter((m) => m.amount !== null && m.to !== "DEX").map((m, j) => <div key={j} className="nowrap">{amt(m)} → {m.toName}</div>)}</td>
                <td className="nowrap">{checks(x.hash)} <a className="tx small" href={explorer(x.hash)} target="_blank" rel="noreferrer" onClick={(e) => e.stopPropagation()}>{x.hash.slice(0, 10)}… ↗</a></td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      <p className="small muted table-note"><Pill tone="neutral">{txs.length} transactions</Pill></p>
    </div>
  );
}
