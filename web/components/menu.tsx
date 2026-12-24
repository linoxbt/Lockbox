"use client";
// The site menu behind the hamburger button. It lists every page in two
// groups: the desks where work happens, and the pages that let anyone check
// the system. On wide screens it opens as a panel under the button; on phones
// it fills the screen. Esc, a click outside, or following a link closes it.
import Link from "next/link";
import { usePathname } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { getLenis, gsap, reducedMotion } from "@/lib/motion.tsx";
import { CONFIG } from "@/lib/config.ts";
import { NetworkSwitch } from "./network.tsx";

interface Item { href: string; label: string; note: string; also?: string[] }

const MENU: { title: string; items: Item[] }[] = [
  {
    title: "Work",
    items: [
      { href: "/overview", label: "Overview", note: "Totals, charts and the financing history" },
      { href: "/business", label: "Business desk", note: "Issue invoices, request advances, withdraw", also: ["/invoices"] },
      { href: "/financier", label: "Financier desk", note: "Run the checklist and advance" },
      { href: "/activity", label: "Activity", note: "Every event and payment on-chain" },
    ],
  },
  {
    title: "Check",
    items: [
      { href: "/verify", label: "Verify a link", note: "Is this lockbox genuine?" },
      { href: "/protocol", label: "Protocol", note: "The rules the contracts enforce" },
      { href: "/proof", label: "Proof", note: "Every claim, its record, live mainnet runs" },
      { href: "/status", label: "Status", note: "Live health of every service" },
    ],
  },
];

export function SiteMenu() {
  const [open, setOpen] = useState(false);
  const path = usePathname() ?? "/";
  const id = useId();
  const root = useRef<HTMLDivElement>(null);
  const panel = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  // Following a link closes the menu.
  useEffect(() => { setOpen(false); }, [path]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") { setOpen(false); button.current?.focus(); return; }
      // Keep Tab inside the menu and its button while it is open.
      if (e.key !== "Tab" || !panel.current) return;
      const stops = [button.current, ...panel.current.querySelectorAll<HTMLElement>("a[href], button")].filter(Boolean) as HTMLElement[];
      const first = stops[0]!, last = stops[stops.length - 1]!;
      if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus(); }
      else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus(); }
    };
    const onDown = (e: PointerEvent) => {
      if (root.current && !root.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener("keydown", onKey);
    document.addEventListener("pointerdown", onDown);
    // The phone layout covers the page, so the page must not scroll under it.
    const cover = window.matchMedia("(max-width: 860px)").matches;
    if (cover) { getLenis()?.stop(); document.documentElement.classList.add("menu-lock"); }
    panel.current?.querySelector<HTMLAnchorElement>("a")?.focus({ preventScroll: true });
    return () => {
      document.removeEventListener("keydown", onKey);
      document.removeEventListener("pointerdown", onDown);
      if (cover) { getLenis()?.start(); document.documentElement.classList.remove("menu-lock"); }
    };
  }, [open]);

  // Opening is the one moment worth animating: the links settle in, in order.
  useEffect(() => {
    const el = panel.current;
    if (!open || !el || reducedMotion()) return;
    const t = gsap.timeline();
    t.fromTo(el, { autoAlpha: 0, y: -8 }, { autoAlpha: 1, y: 0, duration: 0.45, ease: "power3.out" });
    t.fromTo(el.querySelectorAll(".menu-item, .menu-group h3"), { autoAlpha: 0, y: 10 }, { autoAlpha: 1, y: 0, duration: 0.5, ease: "power3.out", stagger: 0.035 }, 0.05);
    return () => { t.kill(); };
  }, [open]);

  const active = (i: Item) => [i.href, ...(i.also ?? [])].some((p) => path.startsWith(p));

  return (
    <div className={`menu${open ? " open" : ""}`} ref={root}>
      <button
        ref={button}
        type="button"
        className="burger"
        aria-expanded={open}
        aria-controls={id}
        aria-label={open ? "Close menu" : "Open menu"}
        onClick={() => setOpen((o) => !o)}
      >
        <span /><span />
      </button>
      <div className="menu-panel" id={id} ref={panel} hidden={!open}>
        {MENU.map((g) => (
          <div className="menu-group" key={g.title}>
            <h3>{g.title}</h3>
            {g.items.map((i) => (
              <Link key={i.href} href={i.href} className={`menu-item${active(i) ? " active" : ""}`} aria-current={active(i) ? "page" : undefined} onClick={() => setOpen(false)}>
                <b>{i.label}</b>
                <span>{i.note}</span>
              </Link>
            ))}
          </div>
        ))}
        <div className="menu-foot">
          <Link href="/" onClick={() => setOpen(false)}>Home</Link>
          <NetworkSwitch compact />
        </div>
      </div>
    </div>
  );
}
