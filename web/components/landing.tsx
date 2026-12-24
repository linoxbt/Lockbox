"use client";
// Pieces of the front page that move: the drifting star field behind the hero, the live dashboard that stands up as
// the page loads and flattens as it scrolls, and the reveal that settles each block in once it is reached. With
// reduced motion on, the stars hold still, the dashboard lies flat and every block is simply there.
import Link from "next/link";
import { useEffect, useRef, type ReactNode } from "react";
import { Icon } from "./icons.tsx";
import { Mark } from "./logo.tsx";
import { gsap, reducedMotion } from "@/lib/motion.tsx";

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

/**
 * The dashboard frame in the hero. On load it rises from steeply tilted to a slight lean; scrolling the first screen
 * takes it the rest of the way to flat.
 */
export function TiltFrame({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (!el || reducedMotion()) { el?.style.setProperty("--tilt", "0deg"); return; }
    const state = { tilt: 26, lift: 60, fade: 0 };
    let scrollTilt = 1;
    const apply = () => {
      el.style.setProperty("--tilt", `${(state.tilt * scrollTilt).toFixed(2)}deg`);
      el.style.setProperty("--lift", `${state.lift.toFixed(1)}px`);
      el.style.opacity = String(state.fade);
    };
    apply();
    const intro = gsap.to(state, { tilt: 9, lift: 0, fade: 1, duration: 1.8, delay: 0.25, ease: "power3.out", onUpdate: apply });
    let raf = 0;
    const onScroll = () => {
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const r = el.getBoundingClientRect();
        // 1 while the frame's top is low in the window, 0 once it reaches the upper fifth.
        const k = (r.top - window.innerHeight * 0.18) / (window.innerHeight * 0.62);
        scrollTilt = Math.max(0, Math.min(1, k));
        apply();
      });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    onScroll();
    return () => { intro.kill(); cancelAnimationFrame(raf); window.removeEventListener("scroll", onScroll); };
  }, []);
  return <div className="tilt" ref={ref}><div className="tilt-in">{children}</div></div>;
}

/** Marks every [data-reveal] inside the page "in" once a fifth of it is on screen; each block settles in only once. */
export function useReveal(dep: unknown) {
  useEffect(() => {
    const els = [...document.querySelectorAll<HTMLElement>("[data-reveal]:not(.in)")];
    if (reducedMotion() || !("IntersectionObserver" in window)) { els.forEach((e) => e.classList.add("in")); return; }
    const io = new IntersectionObserver((list) => {
      for (const e of list) if (e.isIntersecting) { e.target.classList.add("in"); io.unobserve(e.target); }
    }, { threshold: 0.2, rootMargin: "0px 0px -6% 0px" });
    els.forEach((e) => io.observe(e));
    return () => io.disconnect();
  }, [dep]);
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
