"use client";
// Motion, kept to what helps: Lenis smooth scrolling on every page, and GSAP for the few moments that answer a
// person's action (the menu opening). The front page's payment flow runs on its own clock (components/flow.tsx).
// With reduced motion on, scrolling is native and nothing animates.
import { useEffect, type ReactNode } from "react";
import { gsap } from "gsap";
import Lenis from "lenis";

export { gsap };

export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let lenis: Lenis | null = null;
export const getLenis = () => lenis;

export function SmoothScroll({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (reducedMotion()) return;
    lenis = new Lenis({ duration: 1.15, autoRaf: false });
    const tick = (t: number) => lenis?.raf(t * 1000);
    gsap.ticker.add(tick);
    gsap.ticker.lagSmoothing(0);
    return () => {
      gsap.ticker.remove(tick);
      lenis?.destroy();
      lenis = null;
    };
  }, []);
  return <>{children}</>;
}
