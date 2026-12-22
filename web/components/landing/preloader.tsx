"use client";
// The opening screen: the mark assembles itself while the 3D scene loads, a
// progress line runs along the bottom, then the screen lifts away.
import { useEffect, useRef } from "react";
import { Mark } from "../logo.tsx";
import { gsap, reducedMotion } from "@/lib/motion.tsx";
import { CONFIG } from "@/lib/config.ts";

export function Preloader({ ready, onDone, ledger }: { ready: boolean; onDone: () => void; ledger: number | null }) {
  const root = useRef<HTMLDivElement>(null);
  const progress = useRef<gsap.core.Tween | null>(null);
  const done = useRef(false);

  useEffect(() => {
    const el = root.current!;
    if (reducedMotion()) {
      el.style.display = "none";
      done.current = true;
      onDone();
      return;
    }
    const tl = gsap.timeline();
    tl.from(el.querySelector(".mark-a"), { x: -14, y: 14, autoAlpha: 0, duration: 1, ease: "expo.out" }, 0.1)
      .from(el.querySelector(".mark-b"), { x: 14, y: -14, autoAlpha: 0, duration: 1, ease: "expo.out" }, 0.1)
      .from(el.querySelector(".mark-coin"), { scale: 0, transformOrigin: "50% 50%", duration: 0.8, ease: "back.out(2.4)" }, 0.6)
      .from(el.querySelectorAll(".pre-word, .pre-corner"), { autoAlpha: 0, y: 8, duration: 0.8, ease: "power3.out", stagger: 0.06 }, 0.5);
    progress.current = gsap.fromTo(el.querySelector(".pre-bar span"), { scaleX: 0 }, { scaleX: 0.82, duration: 2.2, ease: "power2.out" });
    return () => { tl.kill(); progress.current?.kill(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    if (!ready || done.current) return;
    done.current = true;
    const el = root.current!;
    progress.current?.kill();
    gsap.timeline({ delay: 0.15 })
      .to(el.querySelector(".pre-bar span"), { scaleX: 1, duration: 0.35, ease: "power2.inOut" })
      .to(el.querySelectorAll(".pre-in, .pre-corner, .pre-bar"), { autoAlpha: 0, y: -10, duration: 0.45, ease: "power2.in", stagger: 0.03 })
      .add(() => onDone(), "-=0.1")
      .to(el, { autoAlpha: 0, duration: 0.6, ease: "power2.inOut" }, "-=0.1")
      .set(el, { display: "none" });
  }, [ready, onDone]);

  return (
    <div className="preloader" ref={root} aria-hidden>
      <div className="pre-in">
        <Mark size={44} />
        <span className="pre-word">Lockbox</span>
      </div>
      <span className="pre-corner tl">{CONFIG.networkLabel}</span>
      <span className="pre-corner tr">{ledger ? `Ledger ${ledger.toLocaleString("en-US")}` : "Reading the chain"}</span>
      <span className="pre-corner bl">Invoice finance, repaid first</span>
      <span className="pre-corner br">{CONFIG.mainnet ? "Real USDC, unaudited" : "Testnet only"}</span>
      <div className="pre-bar"><span /></div>
    </div>
  );
}
