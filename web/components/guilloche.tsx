"use client";
// Guilloche: the engraved line-work printed on banknotes and cheques to make
// them hard to forge. Lockbox uses it as its seal. Everything is generated
// from a few sine terms, so it is deterministic and costs no image downloads.
import { useEffect, useRef } from "react";

type Pt = [number, number];

/** One rosette ring: r(θ) = base + a·sin(k·θ + φ) + b·sin(m·θ − φ/2). */
function ring(cx: number, cy: number, base: number, a: number, k: number, b: number, m: number, phase: number, steps: number): Pt[] {
  const pts: Pt[] = [];
  for (let s = 0; s <= steps; s++) {
    const t = (s / steps) * Math.PI * 2;
    const r = base + a * Math.sin(k * t + phase) + b * Math.sin(m * t - phase / 2);
    pts.push([cx + r * Math.cos(t), cy + r * Math.sin(t)]);
  }
  return pts;
}

/** The full rosette: an outer woven band, an inner band and a fine core. */
export function rosette(size: number, detail = 1): Pt[][] {
  const c = size / 2, R = size / 2;
  const lines: Pt[][] = [];
  const outer = Math.round(26 * detail), inner = Math.round(18 * detail), core = Math.round(10 * detail);
  const steps = Math.round(420 * detail);
  for (let i = 0; i < outer; i++) lines.push(ring(c, c, R * 0.78, R * 0.13, 18, R * 0.035, 6, (i / outer) * Math.PI * 2, steps));
  for (let i = 0; i < inner; i++) lines.push(ring(c, c, R * 0.47, R * 0.1, 12, R * 0.03, 4, (i / inner) * Math.PI * 2, steps));
  for (let i = 0; i < core; i++) lines.push(ring(c, c, R * 0.22, R * 0.07, 8, 0, 1, (i / core) * Math.PI * 2, Math.round(steps / 2)));
  return lines;
}

const toPath = (pts: Pt[]) => "M" + pts.map(([x, y]) => `${x.toFixed(1)} ${y.toFixed(1)}`).join("L") + "Z";

/** Large canvas rosette. Draws itself once on mount unless reduced motion is on. */
export function Rosette({ size, color, className, children }: { size: number; color: string; className?: string; children?: React.ReactNode }) {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const canvas = ref.current;
    if (!canvas) return;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = size * dpr;
    canvas.height = size * dpr;
    const ctx = canvas.getContext("2d")!;
    ctx.scale(dpr, dpr);
    ctx.strokeStyle = color;
    ctx.lineWidth = 0.55;
    const lines = rosette(size);
    const still = window.matchMedia("(prefers-reduced-motion: reduce)").matches;
    const draw = (f: number) => {
      ctx.clearRect(0, 0, size, size);
      for (const pts of lines) {
        const n = Math.max(2, Math.floor(pts.length * f));
        ctx.beginPath();
        ctx.moveTo(pts[0]![0], pts[0]![1]);
        for (let i = 1; i < n; i++) ctx.lineTo(pts[i]![0], pts[i]![1]);
        ctx.stroke();
      }
    };
    if (still) { draw(1); return; }
    let raf = 0;
    const start = performance.now();
    const tick = (now: number) => {
      const t = Math.min(1, (now - start) / 1800);
      draw(1 - Math.pow(1 - t, 3));
      if (t < 1) raf = requestAnimationFrame(tick);
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [size, color]);
  return (
    <div className={className} style={{ position: "relative", width: size, maxWidth: "100%", aspectRatio: "1" }}>
      <canvas ref={ref} style={{ width: "100%", height: "100%", display: "block" }} aria-hidden />
      {children}
    </div>
  );
}

/** Small SVG seal for the brand mark. */
export function Seal({ size = 28, color = "currentColor" }: { size?: number; color?: string }) {
  const lines = rosette(100, 0.28);
  return (
    <svg width={size} height={size} viewBox="0 0 100 100" aria-hidden className="seal">
      <g fill="none" stroke={color} strokeWidth={1.1}>
        {lines.map((l, i) => <path key={i} d={toPath(l)} />)}
      </g>
    </svg>
  );
}

/** A horizontal guilloche border, as printed along the edge of a cheque. */
export function GuillocheBand({ height = 34, color = "currentColor", className }: { height?: number; color?: string; className?: string }) {
  const W = 1200, lines: string[] = [];
  for (let i = 0; i < 9; i++) {
    const pts: Pt[] = [];
    for (let x = 0; x <= W; x += 4) {
      const t = (x / W) * Math.PI * 2;
      const y = height / 2 + (height * 0.34) * Math.sin(t * 36 + (i * Math.PI) / 9) + (height * 0.1) * Math.sin(t * 7 - i * 0.4);
      pts.push([x, y]);
    }
    lines.push("M" + pts.map(([x, y]) => `${x} ${y.toFixed(1)}`).join("L"));
  }
  return (
    <svg className={className} viewBox={`0 0 ${W} ${height}`} preserveAspectRatio="none" height={height} width="100%" aria-hidden>
      <g fill="none" stroke={color} strokeWidth={0.8} vectorEffect="non-scaling-stroke">
        {lines.map((d, i) => <path key={i} d={d} vectorEffect="non-scaling-stroke" />)}
      </g>
    </svg>
  );
}

/** Microprint: text set on a circle around the seal, like the fine print on a note. */
export function Microprint({ size, text, color }: { size: number; text: string; color: string }) {
  const r = size / 2 - 6;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ position: "absolute", inset: 0, width: "100%", height: "100%" }} aria-hidden>
      <defs><path id="mp" d={`M ${size / 2 - r} ${size / 2} a ${r} ${r} 0 1 1 ${2 * r} 0 a ${r} ${r} 0 1 1 ${-2 * r} 0`} /></defs>
      <text fill={color} fontSize={9.5} letterSpacing={2.2} style={{ fontFamily: "var(--mono)" }}>
        <textPath href="#mp">{text}</textPath>
      </text>
    </svg>
  );
}
