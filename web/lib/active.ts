// The lockbox the app is showing: the connected business's own (factory.lockbox_of), set by lib/workspace.tsx.
// Empty until a wallet with a lockbox is connected. The demo lockbox (CONFIG.lockbox) is only shown where a page
// asks for it by name: the proof and verify pages, and invoice links that carry ?lockbox= (D-074).
import { onNetworkChange } from "./config.ts";

// `let`: importers see the new value (ES modules export live bindings).
export let L = "";
const listeners = new Set<() => void>();

export function setActiveLockbox(id: string): void {
  if (id === L) return;
  L = id;
  for (const fn of listeners) fn();
}

/** Runs `fn` whenever the active lockbox changes. Returns an unsubscribe function. */
export function onLockboxChange(fn: () => void): () => void {
  listeners.add(fn);
  return () => listeners.delete(fn);
}

onNetworkChange(() => setActiveLockbox(""));
