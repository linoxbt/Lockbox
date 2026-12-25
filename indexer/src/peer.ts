// A standby indexer watches its peer (D-080). Both follow the same network and serve the same read-only API; the web
// app reads from the standby while the primary doesn't answer. Only one keeper should pay fees, so the standby's keeper
// stays idle while the primary is healthy and takes over once the primary has been unhealthy for `takeoverMs`.
// Two keepers at once are safe, only wasteful: a sweep pays only what the contract owes, and a second one simulates
// to nothing and is skipped (keeper.ts).

export interface PeerStatus {
  url: string;
  healthy: boolean | null;
  /** When the peer was last seen healthy (ISO), or null if never. */
  lastHealthyAt: string | null;
  /** Since when it has been unhealthy (ISO), or null while healthy. */
  unhealthySince: string | null;
  lastError: string | null;
  /** True while this standby's keeper is doing the peer's work. */
  keeperActive: boolean;
}

type Fetch = (url: string, init?: { signal?: AbortSignal }) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export class PeerWatch {
  readonly #url: string;
  readonly #fetch: Fetch;
  readonly #now: () => number;
  readonly #takeoverMs: number;
  readonly #expect: { network: string; lockbox: string } | null;
  #healthy: boolean | null = null;
  #lastHealthy: number | null = null;
  #unhealthySince: number | null = null;
  /** When the last check ran: takeover is judged on what a check saw, never on time passing alone. */
  #lastCheck: number | null = null;
  #lastError: string | null = null;

  constructor(url: string, opts: { fetch?: Fetch; now?: () => number; takeoverMs?: number; expect?: { network: string; lockbox: string } } = {}) {
    this.#expect = opts.expect ?? null;
    this.#url = url.replace(/\/+$/, "");
    this.#fetch = opts.fetch ?? ((u, i) => fetch(u, i));
    this.#now = opts.now ?? Date.now;
    this.#takeoverMs = opts.takeoverMs ?? 180_000;
  }

  /**
   * Reads the peer's /health. Healthy means it answers, is caught up (`ready`), runs its keeper and that keeper is not
   * failing: a primary whose keeper is failing (a stuck RPC, a bad deploy) needs the standby just the same. Both use the same
   * keeper key (D-080), so a key out of XLM stops both: that is for the low-balance warning, not failover.
   */
  async check(): Promise<boolean> {
    let ok = false;
    try {
      const res = await this.#fetch(`${this.#url}/health`, { signal: AbortSignal.timeout(10_000) });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const h = (await res.json()) as { ready?: unknown; keeper?: unknown; keeperFailingSince?: unknown; network?: unknown; lockbox?: unknown; role?: unknown };
      // The peer must be this network's primary for this lockbox: a URL pointing at this standby itself, another
      // standby or the other network would otherwise look healthy forever (review, Dec 25). A wrong peer counts as
      // down, so the keeper still works, and lastError says why.
      if (this.#expect && (h.network !== this.#expect.network || h.lockbox !== this.#expect.lockbox)) {
        throw new Error(`the peer serves ${String(h.network)} lockbox ${String(h.lockbox)}, not ${this.#expect.network} ${this.#expect.lockbox}`);
      }
      if (h.role === "standby") throw new Error("the peer is a standby, not the primary");
      if (h.ready !== true) throw new Error("not ready");
      if (h.keeper !== "on") throw new Error("its keeper is off");
      if (h.keeperFailingSince) throw new Error(`its keeper is failing since ${String(h.keeperFailingSince)}`);
      ok = true;
      this.#lastError = null;
    } catch (e) {
      this.#lastError = e instanceof Error ? e.message : String(e);
    }
    const now = this.#now();
    this.#lastCheck = now;
    this.#healthy = ok;
    if (ok) { this.#lastHealthy = now; this.#unhealthySince = null; }
    else this.#unhealthySince ??= now;
    return ok;
  }

  /**
   * Whether this standby's keeper should work now: the last check still found the peer unhealthy, and it had been
   * unhealthy since at least the takeover window before that check. Measured to the last check rather than to now, so
   * time passing between checks never turns the keeper on without a check that saw the peer still down.
   */
  keeperActive(): boolean {
    return this.#unhealthySince !== null && this.#lastCheck !== null && this.#lastCheck - this.#unhealthySince >= this.#takeoverMs;
  }

  status(): PeerStatus {
    const iso = (t: number | null) => (t === null ? null : new Date(t).toISOString());
    return {
      url: this.#url, healthy: this.#healthy, lastHealthyAt: iso(this.#lastHealthy), unhealthySince: iso(this.#unhealthySince),
      lastError: this.#lastError, keeperActive: this.keeperActive(),
    };
  }
}
