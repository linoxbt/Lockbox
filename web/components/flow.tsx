"use client";
// The payment order, drawn from one real invoice (lib/story.ts): the lender advances the business, the client pays
// the invoice's address, the lockbox repays the lender first and only then is the rest the business's. It is the one
// thing on the front page that moves; it pauses off screen and stands still with reduced motion.
import Link from "next/link";
import { useEffect, useRef, useState } from "react";
import { usdc } from "@/lib/chain.ts";
import { reducedMotion } from "@/lib/motion.tsx";
import type { Story } from "@/lib/story.ts";

type Phase = 0 | 1 | 2 | 3 | 4;

/** When each move starts in the loop (s); each coin travels for TRAVEL s. */
const START = [0, 0.9, 3.3, 5.7, 8.1] as const;
const TRAVEL = 1.5;
const LOOP = 11.6;

const PATHS = {
  advance: "M532 110 L532 270",
  pay: "M92 110 C92 176 150 196 218 196",
  sweep: "M382 174 C420 174 404 70 428 70",
  rest: "M382 214 C420 214 404 316 428 316",
} as const;
const MOVE: Record<1 | 2 | 3 | 4, { path: keyof typeof PATHS; who: "lender" | "business" | "client" }> = {
  1: { path: "advance", who: "lender" },
  2: { path: "pay", who: "client" },
  3: { path: "sweep", who: "lender" },
  4: { path: "rest", who: "business" },
};

export function PaymentFlow({ story, loading }: { story: Story | null; loading: boolean }) {
  const [phase, setPhase] = useState<Phase>(4);
  const svg = useRef<SVGSVGElement>(null);
  const coin = useRef<SVGGElement>(null);

  useEffect(() => {
    if (!story || reducedMotion()) { setPhase(4); return; }
    const el = svg.current, c = coin.current;
    if (!el || !c) return;
    const paths = Object.fromEntries(
      Object.keys(PATHS).map((k) => [k, el.querySelector<SVGPathElement>(`[data-path="${k}"]`)!]),
    ) as Record<keyof typeof PATHS, SVGPathElement>;
    let raf = 0, shown: Phase = 0, visible = true, last = performance.now(), t = 0;
    setPhase(0);
    const io = new IntersectionObserver(([e]) => { visible = !!e?.isIntersecting; });
    io.observe(el);
    const frame = (now: number) => {
      raf = requestAnimationFrame(frame);
      const dt = Math.min(0.1, (now - last) / 1000);
      last = now;
      if (!visible || document.hidden) return;
      t = (t + dt) % LOOP;
      let p: Phase = 0;
      for (let k = 4; k >= 1; k--) if (t >= START[k]!) { p = k as Phase; break; }
      if (p !== shown) { shown = p; setPhase(p); }
      const k = (p === 0 ? 0 : (t - START[p]) / TRAVEL);
      if (p === 0 || k >= 1) { c.style.opacity = "0"; return; }
      const path = paths[MOVE[p as 1 | 2 | 3 | 4].path];
      try {
        const pt = path.getPointAtLength(path.getTotalLength() * easeInOut(k));
        c.setAttribute("transform", `translate(${pt.x} ${pt.y})`);
      } catch { return; } // the drawing is hidden (phones): only the steps follow the clock
      c.style.opacity = String(Math.min(1, k * 8, (1 - k) * 6)); // fades in, and out before it reaches the box
      c.setAttribute("class", `f-coin-g ${MOVE[p as 1 | 2 | 3 | 4].who}`);
    };
    raf = requestAnimationFrame(frame);
    return () => { cancelAnimationFrame(raf); io.disconnect(); };
  }, [story]);

  const s = story;
  const n = (v: bigint) => usdc(v);
  const at = (k: Phase) => phase >= k;
  const locked = !!s && phase >= 1 && phase <= 3;
  const coinAmount = !s ? "" : phase === 1 ? n(s.principal) : phase === 2 ? n(s.paid) : phase === 3 ? n(s.repaid) : phase === 4 ? n(s.rest) : "";
  const label = s
    ? `Invoice ${s.invoice}: the lender advanced ${n(s.principal)} USDC, the client paid ${n(s.paid)} USDC, the lockbox repaid the lender ${n(s.repaid)} USDC first, and ${n(s.rest)} USDC was left for the business.`
    : "How the money moves: the lender advances the business, the client pays the invoice, the lender is repaid first, the business gets the rest.";

  return (
    <figure className="flow" aria-busy={loading}>
      <div className="flow-h">
        <b>{s ? `Invoice ${s.invoice}, as it happened on chain` : loading ? "Reading the chain…" : "How the money moves"}</b>
        {s ? <Link href={`/invoices/${s.invoice}`}>Open invoice {s.invoice}</Link> : null}
      </div>
      <svg ref={svg} viewBox="0 0 600 380" role="img" aria-label={label}>
        {(Object.keys(PATHS) as (keyof typeof PATHS)[]).map((k) => {
          const on = k === "advance" ? at(1) : k === "pay" ? at(2) : k === "sweep" ? at(3) : at(4);
          const who = k === "sweep" || k === "advance" ? "lender" : k === "rest" ? "business" : "";
          return <path key={k} data-path={k} d={PATHS[k]} className={`f-path ${k === "advance" ? "advance " : ""}${who}${on ? " on" : ""}`} />;
        })}
        <text className="f-tag" x={544} y={196}>advance</text>
        <text className="f-tag" x={436} y={132}>repaid first</text>
        <text className="f-tag" x={436} y={262}>then the rest</text>

        <Node x={12} y={24} kind="client" on={phase === 2} title="Client" sub={s && at(2) ? "paid the invoice" : "owes the invoice"}
          amt={s ? `${n(at(2) ? s.paid : s.amount)}` : "…"} />
        <Node x={218} y={146} kind={`box${locked ? " locked" : ""}`} on title="Lockbox" sub={locked ? "locked to the lender" : "unlocked"}
          amt={s ? n(phase === 2 ? s.paid : phase === 3 ? s.rest : 0n) : "…"} />
        <Node x={428} y={26} kind="lender" on={phase === 1 || phase === 3} title="Lender"
          sub={!s ? "advances, is repaid" : at(3) ? `repaid with ${n(s.fee)} fee` : at(1) ? "advanced" : "waiting"}
          amt={!s ? "…" : at(3) ? `${n(s.repaid)} back` : at(1) ? `${n(s.principal)} out` : "–"} />
        <Node x={428} y={272} kind="business" on={phase === 1 || phase === 4} title="Business"
          sub={!s ? "gets paid early" : at(4) ? "advance plus the rest" : at(1) ? "paid today" : "waiting"}
          amt={!s ? "…" : at(4) ? n(s.principal + s.rest) : at(1) ? n(s.principal) : "–"} />

        <g ref={coin} className="f-coin-g" style={{ opacity: 0 }}>
          <circle r={9} className="f-coin" />
          <text className="f-tag" x={14} y={-10}>{coinAmount}</text>
        </g>
      </svg>
      <ol className="flow-steps">
        <li className={`lender${phase === 1 ? " on" : ""}`}><b>Lender advances</b>{s ? `${n(s.principal)} USDC to the business, today` : "money to the business, today"}</li>
        <li className={phase === 2 ? "on" : ""}><b>Client pays</b>{s ? `${n(s.paid)} USDC to the invoice's address` : "the invoice's own address"}</li>
        <li className={`lender${phase === 3 ? " on" : ""}`}><b>Lender repaid first</b>{s ? `${n(s.repaid)} USDC, advance plus fee` : "advance plus fee"}</li>
        <li className={`business${phase === 4 ? " on" : ""}`}><b>Business gets the rest</b>{s ? `${n(s.rest)} USDC, and the lockbox unlocks` : "and the lockbox unlocks"}</li>
      </ol>
    </figure>
  );
}

function Node({ x, y, kind, on, title, sub, amt }: { x: number; y: number; kind: string; on: boolean; title: string; sub: string; amt: string }) {
  return (
    <g className={`f-node ${kind}${on ? " on" : ""}`} transform={`translate(${x} ${y})`}>
      <rect width={160} height={86} rx={6} />
      <text className="f-title" x={14} y={26}>{title}</text>
      <text className="f-sub" x={14} y={45}>{sub}</text>
      <text className="f-amt" x={14} y={74}>{amt}</text>
    </g>
  );
}

const easeInOut = (k: number) => (k < 0.5 ? 2 * k * k : 1 - (-2 * k + 2) ** 2 / 2);
