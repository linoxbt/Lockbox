"use client";
// Motion, kept to what helps: Lenis smooth scrolling on the front page (the one long page that is read top to
// bottom; the app's pages scroll natively, audit), and GSAP for the few moments that answer a person's action (the
// menu opening). Both load only when used. The front page's payment flow runs on its own clock (components/flow.tsx).
// With reduced motion on, scrolling is native and nothing animates.
import { useEffect, type ReactNode } from "react";
import type Lenis from "lenis";

export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let lenis: Lenis | null = null;
export const getLenis = () => lenis;

/** GSAP, loaded on first use. */
export const loadGsap = () => import("gsap").then((m) => m.gsap);

/** Smooth scrolling for the page it wraps, while that page is mounted. Lenis runs its own frame loop. */
export function SmoothScroll({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (reducedMotion()) return;
    let live = true;
    let mine: Lenis | null = null;
    void import("lenis").then(({ default: L }) => {
      if (!live) return;
      mine = new L({ duration: 1.15, autoRaf: true });
      lenis = mine;
    });
    return () => {
      live = false;
      mine?.destroy();
      if (lenis === mine) lenis = null;
    };
  }, []);
  return <>{children}</>;
}
