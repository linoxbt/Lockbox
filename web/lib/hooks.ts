"use client";
import { useCallback, useEffect, useRef, useState } from "react";

/** Loads `fn` now and every `everyMs`; `reload()` refreshes on demand. */
export function usePoll<T>(fn: () => Promise<T>, everyMs = 5000, deps: unknown[] = []) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState<string | null>(null);
  const fnRef = useRef(fn);
  fnRef.current = fn;
  const reload = useCallback(async () => {
    try {
      setData(await fnRef.current());
      setError(null);
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);
  useEffect(() => {
    void reload();
    const t = setInterval(() => void reload(), everyMs);
    return () => clearInterval(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [reload, everyMs, ...deps]);
  return { data, error, reload };
}
