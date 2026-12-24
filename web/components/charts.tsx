"use client";
// Small SVG charts for the overview. One axis per chart, thin marks, a hover
// tooltip on every mark, and a table view of the same numbers. Colours are the
// two series slots validated on the sheet surface (#f7f9f6): lender blue first,
// ledger green second. Text always uses the text tokens, never a series colour.
import { useEffect, useRef, useState, type ReactNode } from "react";

const SERIES = ["#3b62b3", "#1b8d5c"] as const;

function useWidth<T extends HTMLElement>() {
  const ref = useRef<T>(null);
  const [w, setW] = useState(0);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const ro = new ResizeObserver(([e]) => setW(Math.floor(e?.contentRect.width ?? 0)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  return [ref, w] as const;
}

/** Clean ticks from 0 to a rounded maximum. */
function ticks(max: number, n = 4): number[] {
  if (max <= 0) return [0, 1];
  const raw = max / n;
  const mag = 10 ** Math.floor(Math.log10(raw));
  const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= raw) ?? raw;
  const out: number[] = [];
  for (let v = 0; v <= max + step * 0.999; v += step) out.push(Number(v.toFixed(6)));
  return out;
}
const fmt = (v: number) => (v >= 10_000 ? `${(v / 1000).toFixed(v >= 100_000 ? 0 : 1)}K` : v.toLocaleString("en-US", { maximumFractionDigits: 2 }));

/** A card with a chart and a table of the same data behind a toggle. */
export function ChartCard({ title, sub, table, children, testId }: { title: string; sub?: string; table: ReactNode; children: ReactNode; testId?: string }) {
  const [view, setView] = useState<"chart" | "table">("chart");
  return (
    <section className="card chart-card" data-testid={testId}>
      <div className="card-h">
        <div>
          <h2>{title}</h2>
          {sub ? <p className="chart-sub">{sub}</p> : null}
        </div>
        <div className="seg" role="tablist" aria-label={`${title}: view`}>
          <button type="button" role="tab" aria-selected={view === "chart"} className={view === "chart" ? "on" : ""} onClick={() => setView("chart")}>Chart</button>
          <button type="button" role="tab" aria-selected={view === "table"} className={view === "table" ? "on" : ""} onClick={() => setView("table")}>Table</button>
        </div>
      </div>
      {view === "chart" ? children : <div className="table-wrap chart-table" data-lenis-prevent>{table}</div>}
    </section>
  );
}

function Tip({ x, y, w, children }: { x: number; y: number; w: number; children: ReactNode }) {
  const left = Math.min(Math.max(x, 90), w - 90);
  return <div className="chart-tip" style={{ left, top: y }}>{children}</div>;
}

function Empty({ children }: { children: ReactNode }) {
  return <div className="chart-empty">{children}</div>;
}

// ------------------------------------------------------------------ line over time

export interface TimePoint { t: number; v: number; note: string }

/** Cumulative value over time: a 2px line over a 10% wash, crosshair on hover. */
export function TimeLine({ points, unit, height = 240 }: { points: TimePoint[]; unit: string; height?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  if (points.length < 2) return <div ref={ref}><Empty>Not enough history to draw yet.</Empty></div>;
  const pad = { l: 52, r: 76, t: 16, b: 30 };
  const iw = Math.max(10, w - pad.l - pad.r), ih = height - pad.t - pad.b;
  const t0 = points[0]!.t, t1 = points[points.length - 1]!.t || t0 + 1;
  const max = Math.max(...points.map((p) => p.v));
  const ys = ticks(max);
  const top = ys[ys.length - 1]!;
  const X = (t: number) => pad.l + ((t - t0) / Math.max(1, t1 - t0)) * iw;
  const Y = (v: number) => pad.t + ih - (v / top) * ih;
  // A cumulative total holds its value until the next point: draw it as steps.
  let d = `M${X(points[0]!.t)},${Y(points[0]!.v)}`;
  for (let i = 1; i < points.length; i++) d += ` H${X(points[i]!.t)} V${Y(points[i]!.v)}`;
  const area = `${d} V${Y(0)} H${X(points[0]!.t)} Z`;
  const last = points[points.length - 1]!;
  // Narrow charts get two labels, wide ones three, so dates never collide.
  const xt = w < 420 ? [t0, t1] : [t0, t0 + (t1 - t0) / 2, t1];
  // Narrow charts drop half the label: the time for a short span, the date for a long one.
  const short: Intl.DateTimeFormatOptions = t1 - t0 < 36 * 3600e3 ? { hour: "2-digit", minute: "2-digit" } : { month: "short", day: "numeric" };
  const label = (t: number) => new Date(t).toLocaleString(undefined, w < 420 ? short : { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" });
  const move = (e: React.PointerEvent<SVGRectElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    const t = t0 + ((e.clientX - r.left) / r.width) * (t1 - t0);
    let best = 0;
    for (let i = 0; i < points.length; i++) if (points[i]!.t <= t) best = i;
    setHover(best);
  };
  const h = hover !== null ? points[hover]! : null;
  return (
    <div className="chart" ref={ref}>
      {w > 0 ? (
        <svg width={w} height={height} role="img" aria-label={`Line chart: ${unit} received over time, ${fmt(last.v)} in total`}>
          {ys.map((v) => (
            <g key={v}>
              <line x1={pad.l} x2={pad.l + iw} y1={Y(v)} y2={Y(v)} className="grid" />
              <text x={pad.l - 10} y={Y(v)} className="tick" textAnchor="end" dominantBaseline="middle">{fmt(v)}</text>
            </g>
          ))}
          {xt.map((t, i) => (
            <text key={i} x={X(t)} y={height - 8} className="tick" textAnchor={i === 0 ? "start" : i === xt.length - 1 ? "end" : "middle"}>{label(t)}</text>
          ))}
          <path d={area} fill={SERIES[0]} opacity={0.1} />
          <path d={d} fill="none" stroke={SERIES[0]} strokeWidth={2} strokeLinejoin="round" strokeLinecap="round" />
          <circle cx={X(last.t)} cy={Y(last.v)} r={4.5} fill={SERIES[0]} stroke="#f7f9f6" strokeWidth={2} />
          <text x={X(last.t) + 10} y={Y(last.v)} className="endlabel" dominantBaseline="middle">{fmt(last.v)} {unit}</text>
          {h ? (
            <g pointerEvents="none">
              <line x1={X(h.t)} x2={X(h.t)} y1={pad.t} y2={pad.t + ih} className="crosshair" />
              <circle cx={X(h.t)} cy={Y(h.v)} r={5} fill={SERIES[0]} stroke="#f7f9f6" strokeWidth={2} />
            </g>
          ) : null}
          <rect x={pad.l} y={pad.t} width={iw} height={ih} fill="transparent" onPointerMove={move} onPointerLeave={() => setHover(null)} />
        </svg>
      ) : null}
      {h && w ? (
        <Tip x={X(h.t)} y={Y(h.v) - 12} w={w}>
          <b>{fmt(h.v)} {unit}</b>
          <span>{label(h.t)}</span>
          <span>{h.note}</span>
        </Tip>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ horizontal bars

export interface Bar { label: string; value: number; note?: string }

/** One series of horizontal bars, value at the tip. */
export function Bars({ rows, unit }: { rows: Bar[]; unit: string }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  const labelW = 96, tipW = 56, rowH = 34, bar = 18;
  const max = Math.max(1, ...rows.map((r) => r.value));
  const iw = Math.max(10, w - labelW - tipW);
  const height = rows.length * rowH + 4;
  return (
    <div className="chart" ref={ref}>
      {w > 0 ? (
        <svg width={w} height={height} role="img" aria-label={`Bar chart of ${unit}`}>
          {rows.map((r, i) => {
            const y = i * rowH + (rowH - bar) / 2;
            const bw = r.value > 0 ? Math.max(4, (r.value / max) * iw) : 0;
            const rad = Math.min(4, bw / 2);
            return (
              <g key={r.label} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
                <rect x={0} y={i * rowH} width={w} height={rowH} fill="transparent" />
                <text x={0} y={y + bar / 2} className="rowlabel" dominantBaseline="middle">{r.label}</text>
                <line x1={labelW} x2={labelW} y1={i * rowH + 4} y2={(i + 1) * rowH - 4} className="grid" />
                {bw > 0 ? (
                  <path
                    d={`M${labelW},${y} H${labelW + bw - rad} Q${labelW + bw},${y} ${labelW + bw},${y + rad} V${y + bar - rad} Q${labelW + bw},${y + bar} ${labelW + bw - rad},${y + bar} H${labelW} Z`}
                    fill={SERIES[0]} opacity={hover === null || hover === i ? 1 : 0.45}
                  />
                ) : null}
                <text x={labelW + bw + 8} y={y + bar / 2} className="endlabel" dominantBaseline="middle">{r.value}</text>
              </g>
            );
          })}
        </svg>
      ) : null}
      {hover !== null && rows[hover] && w ? (
        <Tip x={labelW + Math.max(4, (rows[hover]!.value / max) * iw) / 2} y={hover * rowH} w={w}>
          <b>{rows[hover]!.label}: {rows[hover]!.value} {unit}</b>
          {rows[hover]!.note ? <span>{rows[hover]!.note}</span> : null}
        </Tip>
      ) : null}
    </div>
  );
}

// ------------------------------------------------------------------ paired columns

export interface Pair { label: string; a: number; b: number; note: string }

/** Two series side by side per group, with a legend; one shared y axis. */
export function PairColumns({ groups, names, unit, height = 240 }: { groups: Pair[]; names: [string, string]; unit: string; height?: number }) {
  const [ref, w] = useWidth<HTMLDivElement>();
  const [hover, setHover] = useState<number | null>(null);
  if (!groups.length) return <div ref={ref}><Empty>No financings yet.</Empty></div>;
  const pad = { l: 46, r: 8, t: 12, b: 28 };
  const iw = Math.max(10, w - pad.l - pad.r), ih = height - pad.t - pad.b;
  const ys = ticks(Math.max(...groups.flatMap((g) => [g.a, g.b])));
  const top = ys[ys.length - 1]!;
  const band = iw / groups.length;
  const col = Math.min(20, Math.max(4, (band - 10) / 2 - 1));
  const Y = (v: number) => pad.t + ih - (v / top) * ih;
  const colPath = (x: number, v: number) => {
    const y = Y(v), base = Y(0), r = Math.min(4, col / 2, base - y);
    if (base - y <= 0) return "";
    return `M${x},${base} V${y + r} Q${x},${y} ${x + r},${y} H${x + col - r} Q${x + col},${y} ${x + col},${y + r} V${base} Z`;
  };
  const step = Math.max(1, Math.ceil(groups.length / Math.max(1, Math.floor(iw / 34))));
  return (
    <div className="chart" ref={ref}>
      <div className="legend">
        {names.map((n, i) => <span key={n}><i style={{ background: SERIES[i] }} />{n}</span>)}
      </div>
      {w > 0 ? (
        <svg width={w} height={height} role="img" aria-label={`Column chart: ${names[0]} and ${names[1]} per financing, in ${unit}`}>
          {ys.map((v) => (
            <g key={v}>
              <line x1={pad.l} x2={pad.l + iw} y1={Y(v)} y2={Y(v)} className="grid" />
              <text x={pad.l - 10} y={Y(v)} className="tick" textAnchor="end" dominantBaseline="middle">{fmt(v)}</text>
            </g>
          ))}
          {groups.map((g, i) => {
            const cx = pad.l + band * i + band / 2;
            const dim = hover !== null && hover !== i ? 0.45 : 1;
            return (
              <g key={g.label + i} onPointerEnter={() => setHover(i)} onPointerLeave={() => setHover(null)}>
                <rect x={pad.l + band * i} y={pad.t} width={band} height={ih + pad.b} fill="transparent" />
                <path d={colPath(cx - col - 1, g.a)} fill={SERIES[0]} opacity={dim} />
                <path d={colPath(cx + 1, g.b)} fill={SERIES[1]} opacity={dim} />
                {i % step === 0 ? <text x={cx} y={height - 8} className="tick" textAnchor="middle">{g.label}</text> : null}
              </g>
            );
          })}
        </svg>
      ) : null}
      {hover !== null && groups[hover] && w ? (
        <Tip x={pad.l + band * hover + band / 2} y={Y(Math.max(groups[hover]!.a, groups[hover]!.b)) - 10} w={w}>
          <b>{groups[hover]!.label}</b>
          <span><i style={{ background: SERIES[0] }} />{names[0]}: {fmt(groups[hover]!.a)} {unit}</span>
          <span><i style={{ background: SERIES[1] }} />{names[1]}: {fmt(groups[hover]!.b)} {unit}</span>
          <span>{groups[hover]!.note}</span>
        </Tip>
      ) : null}
    </div>
  );
}
