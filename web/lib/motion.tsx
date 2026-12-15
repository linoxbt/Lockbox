"use client";
// The motion system, the same on every page: Lenis smooth scrolling driven by
// GSAP's ticker, ScrollTrigger kept in step with it, and line-by-line text
// reveals (each line slides up out of a mask). With reduced motion on, scrolling
// is native and text simply appears.
import { useEffect, useLayoutEffect, type ReactNode, type RefObject } from "react";
import { gsap } from "gsap";
import { ScrollTrigger } from "gsap/ScrollTrigger";
import { SplitText } from "gsap/SplitText";
import Lenis from "lenis";

gsap.registerPlugin(ScrollTrigger, SplitText);

export { gsap, ScrollTrigger, SplitText };

export const EASE = "power3.out";
export const reducedMotion = () => typeof window !== "undefined" && window.matchMedia("(prefers-reduced-motion: reduce)").matches;

let lenis: Lenis | null = null;
export const getLenis = () => lenis;

const useIso = typeof window === "undefined" ? useEffect : useLayoutEffect;

export function SmoothScroll({ children }: { children: ReactNode }) {
  useEffect(() => {
    if (reducedMotion()) return;
    lenis = new Lenis({ duration: 1.6, wheelMultiplier: 1.25, autoRaf: false });
    lenis.on("scroll", ScrollTrigger.update);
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

/**
 * Reveal text inside `scope`. Elements marked `data-lines` are split into
 * masked lines that rise into place when they scroll into view; `data-rise`
 * elements fade up as one block. `delay` holds the first reveal (the hero
 * waits for the intro).
 */
export function useReveal(scope: RefObject<HTMLElement | null>, opts: { delay?: number; deps?: unknown[]; immediate?: boolean } = {}) {
  useIso(() => {
    const root = scope.current;
    if (!root) return;
    if (reducedMotion()) {
      root.querySelectorAll<HTMLElement>("[data-lines],[data-rise]").forEach((el) => (el.style.visibility = "visible"));
      return;
    }
    const ctx = gsap.context(() => {
      root.querySelectorAll<HTMLElement>("[data-lines]").forEach((el) => {
        el.style.visibility = "visible";
        SplitText.create(el, {
          type: "lines",
          mask: "lines",
          autoSplit: true,
          onSplit(self) {
            return gsap.from(self.lines, {
              yPercent: 110,
              duration: 1,
              ease: EASE,
              stagger: 0.09,
              delay: opts.delay ?? 0,
              scrollTrigger: opts.immediate ? undefined : { trigger: el, start: "top 88%", once: true },
            });
          },
        });
      });
      root.querySelectorAll<HTMLElement>("[data-rise]").forEach((el) => {
        el.style.visibility = "visible";
        gsap.from(el, {
          y: 28,
          autoAlpha: 0,
          duration: 1.1,
          ease: EASE,
          delay: (opts.delay ?? 0) + Number(el.dataset.rise || 0),
          scrollTrigger: opts.immediate ? undefined : { trigger: el, start: "top 90%", once: true },
        });
      });
    }, root);
    return () => ctx.revert();
  }, opts.deps ?? []);
}
