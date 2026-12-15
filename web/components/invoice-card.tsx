"use client";
// The metal invoice card: tilts under the pointer, with a moving glare.
import { useEffect, useRef, type ReactNode } from "react";
import { Mark } from "./logo.tsx";
import { gsap, reducedMotion } from "@/lib/motion.tsx";

export function TiltCard({ children }: { children: ReactNode }) {
  const outer = useRef<HTMLDivElement>(null);
  const inner = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const o = outer.current, el = inner.current;
    if (!o || !el || reducedMotion()) return;
    const rx = gsap.quickTo(el, "rotationX", { duration: 0.9, ease: "power3.out" });
    const ry = gsap.quickTo(el, "rotationY", { duration: 0.9, ease: "power3.out" });
    const move = (e: PointerEvent) => {
      const r = o.getBoundingClientRect();
      const x = (e.clientX - r.left) / r.width, y = (e.clientY - r.top) / r.height;
      ry((x - 0.5) * 12);
      rx(-(y - 0.5) * 10);
      el.style.setProperty("--gx", `${x * 100}%`);
      el.style.setProperty("--gy", `${y * 100}%`);
    };
    const leave = () => { rx(0); ry(0); };
    o.addEventListener("pointermove", move);
    o.addEventListener("pointerleave", leave);
    gsap.from(el, { rotationX: 18, y: 40, autoAlpha: 0, duration: 1.4, ease: "expo.out", delay: 0.1 });
    return () => { o.removeEventListener("pointermove", move); o.removeEventListener("pointerleave", leave); };
  }, []);
  return (
    <div className="invoice-card" ref={outer}>
      <div className="invoice-card-in" ref={inner}>
        <span className="glare" aria-hidden />
        <span className="card-mark" aria-hidden><Mark size={30} /></span>
        {children}
      </div>
    </div>
  );
}
