"use client";
// React wrappers for the front page's WebGL scenes. Each loads three.js on
// demand, ties its scene to the scroll position of its section, and cleans up.
import { useEffect, useRef, type ReactNode, type RefObject } from "react";
import { toW } from "@lockbox/core";
import { usdc } from "@/lib/chain.ts";
import { CONFIG } from "@/lib/config.ts";
import type { IndexedEvent, IndexedInvoice } from "@/lib/indexer.ts";
import { ScrollTrigger, reducedMotion } from "@/lib/motion.tsx";
import type { Hero } from "../three/hero.ts";
import type { Globe } from "../three/globe.ts";
import type { Field } from "../three/field.ts";
import type { Vault } from "../three/vault.ts";

const short = (a: string) => `${a.slice(0, 6)}…${a.slice(-6)}`;

/**
 * Starts a scene and contains its failure. A device without WebGL (hardware
 * acceleration off, some in-app browsers, too many contexts) makes three.js
 * throw; the page then shows its plain backdrop instead of the canvas (D-044).
 */
let software: boolean | null = null;
/**
 * True when WebGL would be drawn by the CPU (SwiftShader, llvmpipe, Microsoft
 * Basic Render): the scenes then stall the page for a second or more each, so
 * the page shows its still backdrop instead (second audit). `?3d=1` forces
 * the scenes on.
 */
function softwareRenderer(): boolean {
  if (software !== null) return software;
  software = false;
  try {
    if (new URLSearchParams(location.search).get("3d") === "1") return software;
    const gl = document.createElement("canvas").getContext("webgl");
    if (!gl) return software;
    const info = gl.getExtension("WEBGL_debug_renderer_info");
    const name = String(gl.getParameter(info ? info.UNMASKED_RENDERER_WEBGL : gl.RENDERER));
    software = /swiftshader|llvmpipe|softpipe|software|basic render/i.test(name);
    gl.getExtension("WEBGL_lose_context")?.loseContext();
  } catch { /* no WebGL: the scene's own start fails and is handled */ }
  return software;
}

function boot(canvas: HTMLCanvasElement | null, run: () => Promise<unknown>, onFail?: () => void) {
  const go = softwareRenderer() ? Promise.reject(new Error("software rendering only")) : run();
  go.catch((e: unknown) => {
    canvas?.classList.add("scene-off");
    console.warn("Lockbox: 3D scene unavailable, showing the plain page.", e instanceof Error ? e.message : e);
    onFail?.();
  });
}

/**
 * Like boot, but waits until the canvas is within about a screen of view.
 * Building a scene compiles its shaders on the main thread; starting every
 * scene at load froze slower devices for seconds (D-044).
 */
function bootNear(canvas: HTMLCanvasElement | null, run: () => Promise<unknown>): () => void {
  if (!canvas) return () => {};
  const io = new IntersectionObserver((entries) => {
    if (!entries.some((e) => e.isIntersecting)) return;
    io.disconnect();
    boot(canvas, run);
  }, { rootMargin: "100% 0px" });
  io.observe(canvas);
  return () => io.disconnect();
}

/** Ties a 0..1 progress value to a section scrolling past (top hits top → bottom hits bottom). */
function useProgress(section: RefObject<HTMLElement | null>, set: (p: number) => void, deps: unknown[] = []) {
  useEffect(() => {
    if (!section.current) return;
    const tr = ScrollTrigger.create({ trigger: section.current, start: "top top", end: "bottom bottom", onUpdate: (s) => set(s.progress) });
    return () => tr.kill();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, deps);
}

export function HeroScene({ section, onReady, onFail }: { section: RefObject<HTMLElement | null>; onReady: (h: Hero) => void; onFail: () => void }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const hero = useRef<Hero | null>(null);
  useEffect(() => {
    let dead = false;
    boot(canvas.current, async () => {
      const { createHero } = await import("../three/hero.ts");
      if (dead || !canvas.current) return;
      const h = await createHero(canvas.current);
      if (dead) return h.dispose();
      hero.current = h;
      onReady(h);
    }, () => { if (!dead) onFail(); });
    return () => { dead = true; hero.current?.dispose(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  useProgress(section, (p) => hero.current?.setScroll(p));
  return <canvas ref={canvas} className="scene" aria-hidden />;
}

const EVENT_CHIP: Record<string, (e: IndexedEvent) => string> = {
  swept: (e) => `Swept to the financier: ${usdc(BigInt(e.data.paid ?? "0"))} USDC`,
  advanced: (e) => `Advance paid: ${usdc(BigInt(e.data.principal ?? "0"))} USDC`,
  acknowledged: (e) => `Invoice ${e.invoiceId} acknowledged`,
  invoice_created: (e) => `Invoice ${e.invoiceId} issued`,
  settled: (e) => `Invoice ${e.invoiceId} settled`,
  withdrawn: (e) => `Business withdrew ${usdc(BigInt(e.data.amount ?? "0"))} USDC`,
  held: (e) => `Held ${usdc(BigInt(e.data.amount ?? "0"))} USDC for the financier`,
  claimed: (e) => `Financier claimed ${usdc(BigInt(e.data.amount ?? "0"))} USDC`,
  repaid: (e) => `Repaid by the business: ${usdc(BigInt(e.data.amount ?? "0"))} USDC`,
};
// Where the chips sit: Lagos, London, New York, Singapore, Sao Paulo, Nairobi.
const SPOTS: [number, number][] = [[6.5, 3.4], [51.5, -0.1], [40.7, -74], [1.35, 103.8], [-23.5, -46.6], [-1.3, 36.8]];

export function GlobeScene({ section, events }: { section: RefObject<HTMLElement | null>; events: IndexedEvent[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const chipsRef = useRef<HTMLDivElement>(null);
  const globe = useRef<Globe | null>(null);
  const chips = events.filter((e) => EVENT_CHIP[e.name]).slice(-SPOTS.length).reverse();

  useEffect(() => {
    let dead = false;
    const stop = bootNear(canvas.current, async () => {
      const { createGlobe } = await import("../three/globe.ts");
      if (dead || !canvas.current) return;
      globe.current = createGlobe(canvas.current);
    });
    return () => { dead = true; stop(); globe.current?.dispose(); };
  }, []);
  useEffect(() => {
    const els = [...(chipsRef.current?.querySelectorAll<HTMLElement>(".chip") ?? [])];
    globe.current?.setChips(els.map((el, i) => ({ el, lat: SPOTS[i]![0], lon: SPOTS[i]![1] })));
  });
  useProgress(section, (p) => globe.current?.setScroll(p));
  return (
    <>
      <canvas ref={canvas} className="scene" aria-hidden />
      <div className="chips" ref={chipsRef} aria-hidden>
        {chips.map((e) => (
          <div className="chip" key={e.eventId}><span className="tick" />{EVENT_CHIP[e.name]!(e)}</div>
        ))}
      </div>
    </>
  );
}

export function FieldScene({ section, invoices, children }: { section: RefObject<HTMLElement | null>; invoices: IndexedInvoice[]; children?: ReactNode }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const field = useRef<Field | null>(null);
  const latest = invoices.length ? invoices.reduce((a, b) => (BigInt(a.id) > BigInt(b.id) ? a : b)) : null;
  const key = invoices.map((i) => `${i.id}:${i.status}:${i.paymentStatus}`).join(",");

  // The scene loads asynchronously and the invoices arrive on their own
  // schedule: whichever lands second applies the data, read through a ref so
  // it is never a stale render's.
  const apply = useRef(() => {});
  apply.current = () => {
    const f = field.current;
    if (!f || !latest) return;
    f.setCard({ id: latest.id, amount: usdc(BigInt(latest.amount)), addr: toW(CONFIG.lockbox, BigInt(latest.id)) });
    f.setTiles(invoices.map((i) => ({
      id: i.id, amount: usdc(BigInt(i.amount)),
      status: i.status === "Open" ? i.paymentStatus : i.status,
      addr: short(toW(CONFIG.lockbox, BigInt(i.id))),
    })));
  };
  useEffect(() => {
    let dead = false;
    const stop = bootNear(canvas.current, async () => {
      const { createField } = await import("../three/field.ts");
      if (dead || !canvas.current) return;
      await document.fonts.ready;
      const f = await createField(canvas.current);
      if (dead) return f.dispose();
      field.current = f;
      apply.current();
    });
    return () => { dead = true; stop(); field.current?.dispose(); field.current = null; };
  }, []);
  useEffect(() => apply.current(), [key]);
  useProgress(section, (p) => field.current?.setScroll(p));
  return (
    <>
      <canvas ref={canvas} className="scene" aria-hidden />
      {children}
    </>
  );
}

export function VaultScene({ section, locked }: { section: RefObject<HTMLElement | null>; locked: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const vault = useRef<Vault | null>(null);
  const lockedNow = useRef(locked);
  lockedNow.current = locked;
  useEffect(() => {
    let dead = false;
    const stop = bootNear(canvas.current, async () => {
      const { createVault } = await import("../three/vault.ts");
      if (dead || !canvas.current) return;
      const v = await createVault(canvas.current);
      if (dead) return v.dispose();
      vault.current = v;
      v.setLocked(lockedNow.current);
    });
    return () => { dead = true; stop(); vault.current?.dispose(); vault.current = null; };
  }, []);
  useEffect(() => vault.current?.setLocked(locked), [locked]);
  useProgress(section, (p) => vault.current?.setScroll(p));
  return <canvas ref={canvas} className="scene" aria-hidden />;
}

/** Columns of real amounts drifting past at different speeds, as the section scrolls. */
export function NumbersScene({ section, amounts }: { section: RefObject<HTMLElement | null>; amounts: string[] }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const prog = useRef(0);
  const list = amounts.length ? amounts : ["6.00", "4.80", "1.00", "0.55", "6.60", "2.00"];
  const key = list.join(",");
  useEffect(() => {
    const c = canvas.current;
    if (!c) return;
    let raf = 0, smooth = prog.current;
    const still = reducedMotion();
    const draw = () => {
      const dpr = Math.min(2, window.devicePixelRatio || 1);
      const w = c.clientWidth, h = c.clientHeight;
      if (c.width !== w * dpr) { c.width = w * dpr; c.height = h * dpr; }
      const g = c.getContext("2d")!;
      g.setTransform(dpr, 0, 0, dpr, 0, 0);
      g.clearRect(0, 0, w, h);
      smooth += (prog.current - smooth) * (still ? 1 : 0.08);
      const cols = Math.max(3, Math.floor(w / 190));
      const size = w < 700 ? 18 : 24, lh = size * 2.1;
      g.font = `500 ${size}px "Geist Variable", system-ui, sans-serif`;
      g.textAlign = "center";
      for (let ci = 0; ci < cols; ci++) {
        const x = ((ci + 0.5) / cols) * w;
        const speed = (ci % 3) + 1;
        const off = (smooth * h * 0.9 * speed * (ci % 2 ? 1 : -1)) % lh;
        for (let ri = -2; ri < h / lh + 2; ri++) {
          const y = ri * lh + off;
          const v = list[(ri + 1000 + ci * 3) % list.length]!;
          const centre = Math.abs(x - w / 2) / (w / 2) * 0.7 + Math.abs(y - h * 0.42) / h;
          const a = Math.min(0.55, Math.max(0.04, centre * 0.7)) * ((ri + ci) % 4 === 0 ? 1 : 0.55);
          g.fillStyle = `rgba(8, 8, 8, ${a})`;
          g.fillText(`${v} USDC`, x, y);
        }
      }
      raf = visible ? requestAnimationFrame(draw) : 0;
    };
    // Draw only while the canvas is on screen.
    let visible = false;
    const io = new IntersectionObserver(([e]) => {
      const was = visible;
      visible = !!e?.isIntersecting;
      if (visible && !was && !raf) raf = requestAnimationFrame(draw);
    });
    io.observe(c);
    return () => { io.disconnect(); cancelAnimationFrame(raf); };
  }, [key]);
  useProgress(section, (p) => (prog.current = p));
  return <canvas ref={canvas} className="scene numbers-canvas" aria-hidden />;
}
