"use client";
import { useCallback, useEffect, useRef, useState } from "react";
import { CONFIG } from "./config.ts";

/**
 * Loads `fn` now and every `everyMs`; `reload()` refreshes on demand.
 *
 * - One load at a time: a tick that comes while a load is running is skipped.
 * - A result that arrives after `deps` changed (or after a newer load) is dropped,
 *   so a slow answer for the previous page never overwrites the current one.
 * - Data resets when `deps` change, so the previous subject is never shown as this one.
 * - Polling pauses while the tab is hidden and resumes with a load when it is shown.
 * - After an error the interval doubles, up to a minute, until a load succeeds.
 * - A component rendered for one network that mounts after the switch to the other doesn't load at all: the
 *   network gate is about to mount it again for the new network, and its reads would only be thrown away (audit P4).
 * - A load that takes longer than `POLL_TIMEOUT_MS` counts as failed, so a hung request can't leave the page
 *   loading forever or block the next poll (audit B6).
 */
export const POLL_TIMEOUT_MS = 20_000;

/** `p`, or a rejection after `ms` (the request itself may still finish; its answer is then ignored). */
export function withTimeout<T>(p: Promise<T>, ms = POLL_TIMEOUT_MS, what = "the network"): Promise<T> {
  let t: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    p,
    new Promise<never>((_, reject) => { t = setTimeout(() => reject(new Error(`${what} didn't answer within ${Math.round(ms / 1000)} s; retrying`)), ms); }),
  ]).finally(() => clearTimeout(t));
}

export function usePoll<T>(fn: () => Promise<T>, everyMs = 5000, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const gen = useRef(0); // bumps when deps change
  const seq = useRef(0); // bumps per load
  const inFlight = useRef(false);
  const failures = useRef(0);
  const renderedFor = CONFIG.network;

  const load = useCallback(async (force: boolean) => {
    if (inFlight.current && !force) return;
    inFlight.current = true;
    const g = gen.current;
    const n = ++seq.current;
    try {
      const v = await withTimeout(fnRef.current());
      if (g !== gen.current || n !== seq.current) return;
      setData(v);
      setError(null);
      failures.current = 0;
    } catch (e) {
      if (g !== gen.current || n !== seq.current) return;
      setError(e instanceof Error ? e.message : String(e));
      failures.current++;
    } finally {
      if (n === seq.current) {
        inFlight.current = false;
        setLoading(false);
      }
    }
  }, []);
  const reload = useCallback(() => load(true), [load]);

  const depKey = JSON.stringify(deps, (_k, v: unknown) => (typeof v === "bigint" ? v.toString() : v));
  useEffect(() => {
    if (renderedFor !== CONFIG.network) return;
    gen.current++;
    inFlight.current = false;
    failures.current = 0;
    setData(null);
    setError(null);
    setLoading(true);
    let timer: ReturnType<typeof setTimeout> | undefined;
    let stopped = false;
    const schedule = () => {
      if (stopped) return;
      const wait = Math.min(60_000, everyMs * 2 ** Math.min(failures.current, 4));
      timer = setTimeout(async () => {
        if (document.visibilityState === "visible") await load(false);
        schedule();
      }, wait);
    };
    const onVisible = () => { if (document.visibilityState === "visible") void load(false); };
    void load(true).then(schedule);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      stopped = true;
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [load, everyMs, depKey, renderedFor]);

  return { data, error, loading, reload };
}

/**
 * A value computed only in the browser, after hydration (null until then).
 * For anything that depends on the clock, locale or time zone: computing it
 * during server rendering gives different text than the browser and React
 * throws a hydration error (#418).
 */
export function useClientValue<T>(fn: () => T): T | null {
  const [v, setV] = useState<T | null>(null);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useEffect(() => setV(fn()), []);
  return v;
}
