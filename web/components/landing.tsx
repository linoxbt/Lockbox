"use client";
// Pieces of the front page that move, after the Swiper template: the drifting star field behind the hero, the live
// dashboard that springs up on load and flattens as it scrolls, section headers that appear as they are reached, the
// infrastructure ticker and the looping four steps. With reduced motion on, all of it holds still and is simply there.
import Link from "next/link";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { Icon } from "./icons.tsx";
import { Mark } from "./logo.tsx";
import { reducedMotion } from "@/lib/motion.tsx";

/** Faint stars that drift and twinkle, drawn only while the hero is on screen. */
export function Stars() {
  const ref = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const c = ref.current;
    const ctx = c?.getContext("2d");
    if (!c || !ctx) return;
    const still = reducedMotion();
    let w = 0, h = 0, raf = 0, visible = true;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const stars = Array.from({ length: 110 }, () => ({
      x: Math.random(), y: Math.random(), r: Math.random() * 1.1 + 0.25,
      a: Math.random() * 0.5 + 0.15, s: Math.random() * 0.00006 + 0.00002, p: Math.random() * Math.PI * 2,
    }));
    const size = () => {
      w = c.clientWidth; h = c.clientHeight;
      c.width = w * dpr; c.height = h * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    };
    const draw = (t: number) => {
      ctx.clearRect(0, 0, w, h);
      for (const s of stars) {
        if (!still) { s.y -= s.s * 16; if (s.y < -0.02) { s.y = 1.02; s.x = Math.random(); } }
        const tw = still ? 1 : 0.65 + 0.35 * Math.sin(t / 900 + s.p);
        // Fade out toward the bottom, where the dashboard sits.
        const fade = Math.max(0, 1 - s.y * 1.15);
        ctx.globalAlpha = s.a * tw * fade;
        ctx.fillStyle = "#cfd8ff";
        ctx.beginPath();
        ctx.arc(s.x * w, s.y * h, s.r, 0, Math.PI * 2);
        ctx.fill();
      }
      if (!still && visible) raf = requestAnimationFrame(draw);
    };
    size();
    draw(0);
    const ro = new ResizeObserver(() => { size(); if (still) draw(0); });
    ro.observe(c);
    const io = new IntersectionObserver(([e]) => {
      visible = !!e?.isIntersecting;
      cancelAnimationFrame(raf);
      if (visible && !still) raf = requestAnimationFrame(draw);
    });
    io.observe(c);
    return () => { cancelAnimationFrame(raf); ro.disconnect(); io.disconnect(); };
  }, []);
  return <canvas ref={ref} className="stars" aria-hidden />;
}

// Swiper's motion, measured from the template (D-069): a critically damped spring for the dashboard, ease-out tweens of
// 0.5 s for everything that appears, a ticker at 25 px a second, and a stepper that marks one step every 2.4 s.

/**
 * The dashboard frame in the hero, as Swiper's: perspective(500px) rotateX, 16 deg at first, springing to a 4.8 deg
 * lean on load and to flat over the first 300 px of scroll. The spring (angular frequency 16, critically damped)
 * reproduces the template's curve: about 8 deg after 0.17 s, settled by 0.8 s, and the same lag when scrolled.
 */
export function TiltFrame({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    if (reducedMotion()) { el.style.setProperty("--tilt", "0deg"); return; }
    const LEAN = 4.77, W = 16;
    let x = 16, v = 0, raf = 0, last = 0, started = false;
    const target = () => LEAN * (1 - Math.min(1, Math.max(0, window.scrollY / 300)));
    const tick = (t: number) => {
      const dt = Math.min(0.05, last ? (t - last) / 1000 : 0.016);
      last = t;
      const a = -W * W * (x - target()) - 2 * W * v;
      v += a * dt; x += v * dt;
      el.style.setProperty("--tilt", `${x.toFixed(3)}deg`);
      if (Math.abs(x - target()) > 0.001 || Math.abs(v) > 0.001) raf = requestAnimationFrame(tick);
      else { raf = 0; last = 0; }
    };
    const kick = () => { if (started && !raf) raf = requestAnimationFrame(tick); };
    el.style.setProperty("--tilt", "16deg");
    const start = window.setTimeout(() => { started = true; kick(); }, 100);
    window.addEventListener("scroll", kick, { passive: true });
    return () => { window.clearTimeout(start); cancelAnimationFrame(raf); window.removeEventListener("scroll", kick); };
  }, []);
  return <div className="tilt" ref={ref}><div className="tilt-in">{children}</div></div>;
}

/**
 * Swiper's appear-on-scroll: each section header's label pill rises 14 px, its title, subtitle and button 16 px, each
 * on its own as it comes into view, over 0.5 s with an ease-out of (0, 0, 0.2, 1). Card grids stay still, as there.
 */
export function useAppear(dep: unknown) {
  useEffect(() => {
    const heads = [...document.querySelectorAll<HTMLElement>(".sec-h .kicker, .sec-h h2, .sec-h > p, .sec-h > div > p, .sec-h > .btn, .sec-h > a, .ticker-h, .sec-more")];
    for (const e of heads) e.dataset.appear = e.classList.contains("kicker") || e.classList.contains("ticker-h") ? "14" : "16";
    // Cards, photos and tiles rise 28 px, one after another along their row (--i), as each row is reached.
    const els = [...heads, ...document.querySelectorAll<HTMLElement>("[data-rise]")].filter((e) => !e.classList.contains("in"));
    if (reducedMotion() || !("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in")); return; }
    const io = new IntersectionObserver((list) => {
      for (const e of list) if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
    }, { threshold: 0, rootMargin: "0px 0px -40px 0px" });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [dep]);
}

/** A number that counts up from zero, with an ease-out, the first time it is on screen. */
export function CountUp({ value, decimals = 0, ms = 1400 }: { value: number; decimals?: number; ms?: number }) {
  const ref = useRef<HTMLSpanElement>(null);
  const fmt = (v: number) => v.toLocaleString("en-US", { minimumFractionDigits: decimals, maximumFractionDigits: decimals });
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion() || !("IntersectionObserver" in window)) { if (el) el.textContent = fmt(value); return; }
    let raf = 0;
    el.textContent = fmt(0);
    const io = new IntersectionObserver(([e]) => {
      if (!e?.isIntersecting) return;
      io.disconnect();
      const t0 = performance.now();
      const tick = (t: number) => {
        const k = Math.min(1, (t - t0) / ms);
        el.textContent = fmt(value * (1 - Math.pow(1 - k, 3)));
        if (k < 1) raf = requestAnimationFrame(tick);
      };
      raf = requestAnimationFrame(tick);
    }, { threshold: 0.4 });
    io.observe(el);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, decimals, ms]);
  return <span ref={ref} className="tnum">{fmt(value)}</span>;
}

/** Swiper's logo ticker: the row runs left at 25 px a second without end, faded at both edges, once it is in view. */
export function Ticker({ items }: { items: string[] }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    const track = el.querySelector<HTMLElement>(".ticker-track");
    const set = () => { if (track) track.style.setProperty("--ticker-dur", `${(track.scrollWidth / 2 / 25).toFixed(2)}s`); };
    set();
    const io = new IntersectionObserver(([e]) => { if (e?.isIntersecting) { el.classList.add("in"); } el.classList.toggle("paused", !e?.isIntersecting); });
    io.observe(el);
    const ro = new ResizeObserver(set);
    if (track) ro.observe(track);
    return () => { io.disconnect(); ro.disconnect(); };
  }, []);
  const row = items.map((t, i) => <li key={i}>{t}</li>);
  return (
    <div className="ticker" ref={ref}>
      <ul className="ticker-track" aria-label={items.join(", ")}>{row}{items.map((t, i) => <li key={`b${i}`} aria-hidden>{t}</li>)}</ul>
    </div>
  );
}

export type StepState = "todo" | "run" | "done";

/**
 * Swiper's four-step loop: while the steps are on screen, step n starts at 2.42 s x n, shows a running timer for
 * 1.21 s and then its check; after the last step the row holds for 4 s and starts again. Reduced motion: all done.
 */
export function useStepper(count: number) {
  const ref = useRef<HTMLOListElement>(null);
  const [states, setStates] = useState<StepState[]>(() => Array(count).fill("done"));
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion()) return;
    const STEP = 2420, RUN = 1210, HOLD = 4000;
    const CYCLE = STEP * (count - 1) + RUN + HOLD;
    let raf = 0, t0 = 0, on = false;
    const frame = (t: number) => {
      if (!t0) t0 = t;
      const k = (t - t0) % CYCLE;
      const next = Array.from({ length: count }, (_, i): StepState => (k < i * STEP ? "todo" : k < i * STEP + RUN ? "run" : "done"));
      setStates((prev) => (prev.join() === next.join() ? prev : next));
      if (on) raf = requestAnimationFrame(frame);
    };
    setStates(Array(count).fill("todo"));
    const io = new IntersectionObserver(([e]) => {
      const vis = !!e?.isIntersecting;
      if (vis && !on) { on = true; t0 = 0; raf = requestAnimationFrame(frame); }
      if (!vis && on) { on = false; cancelAnimationFrame(raf); }
    }, { threshold: 0.3 });
    io.observe(el);
    return () => { on = false; cancelAnimationFrame(raf); io.disconnect(); };
  }, [count]);
  return { ref, states };
}

/** A step's status circle: its number, a running timer, or a check. */
export function StepStatus({ n, state }: { n: number; state: StepState }) {
  return (
    <span className={`step-status ${state}`} aria-hidden>
      {state === "todo" ? <b>{n}</b> : state === "run" ? (
        <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinecap="round">
          <path d="M6.5 1.5h3" /><path d="M8 1.5v1.6" />
          <g className="step-spin"><path d="M3.2 6.2a5.2 5.2 0 1 0 1.6-2" /><path d="M3 2.9v2.4h2.4" /></g>
          <path d="M8 6.4v2.4l1.5 1" />
        </svg>
      ) : (
        <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round"><circle cx="8" cy="8" r="5.6" /><path d="m5.6 8.2 1.6 1.6 3.2-3.4" /></svg>
      )}
    </span>
  );
}

/** The miniature app the hero shows: the real sidebar's pages, with the live numbers drawn into it. */
export function DashChrome({ net, children }: { net: string; children: ReactNode }) {
  const items: [string, (p: { size?: number }) => ReactNode, string][] = [
    ["Overview", Icon.Overview, "/overview"], ["Business desk", Icon.Invoice, "/business"], ["Lender desk", Icon.Bank, "/financier"],
    ["Activity", Icon.Clock, "/activity"], ["Proof", Icon.Check, "/proof"],
  ];
  return (
    <div className="dash">
      <aside className="dash-side">
        <span className="dash-brand"><Mark size={20} /> Lockbox</span>
        {items.map(([label, I, href], i) => (
          <Link key={label} href={href} className={i === 0 ? "on" : ""} tabIndex={-1}><I size={15} />{label}</Link>
        ))}
      </aside>
      <div className="dash-main">
        <div className="dash-top">
          <b>Overview</b>
          <span className="dash-chip"><i />Live on {net}</span>
          <span className="avatar dash-av">BU</span>
        </div>
        {children}
      </div>
    </div>
  );
}
