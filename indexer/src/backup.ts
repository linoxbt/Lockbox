// Off-box copies of the indexer's SQLite history.
//
// The history is the durable record (RPC keeps events for about a week), but
// a free host has no disk that survives a restart. With INDEXER_BACKUP_URL
// set, the indexer restores the database from that URL when it starts without
// one, and uploads a consistent snapshot there whenever the history changed
// (at most every `everyMs`, and on shutdown). Any store that takes a PUT of
// the bytes and serves them back on GET works: an S3 or R2 presigned URL, a
// Supabase Storage object (with its key in INDEXER_BACKUP_AUTHORIZATION), a
// WebDAV share.

import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Store } from "./db.ts";

export interface BackupTarget {
  url: string;
  /** Sent as the Authorization header, e.g. "Bearer <key>". */
  authorization?: string;
  fetchImpl?: typeof fetch;
}

const headers = (t: BackupTarget, extra: Record<string, string> = {}) => ({
  ...(t.authorization ? { Authorization: t.authorization } : {}),
  ...extra,
});

/**
 * Restores `dbPath` from the backup if the file doesn't exist yet. Returns
 * true if it wrote one. A missing backup (404) is a first start, not an error.
 */
export async function restore(t: BackupTarget, dbPath: string): Promise<boolean> {
  if (existsSync(dbPath)) return false;
  const res = await (t.fetchImpl ?? fetch)(t.url, { headers: headers(t) });
  if (res.status === 404 || res.status === 400) return false; // Supabase answers 400 for a missing object
  if (!res.ok) throw new Error(`backup restore: HTTP ${res.status}`);
  const bytes = new Uint8Array(await res.arrayBuffer());
  // "SQLite format 3\0": refuse to start from something else.
  if (new TextDecoder().decode(bytes.subarray(0, 15)) !== "SQLite format 3") throw new Error("backup restore: not a SQLite file");
  mkdirSync(dirname(dbPath), { recursive: true });
  writeFileSync(dbPath, bytes);
  return true;
}

/** Uploads a snapshot of `store` (taken via a temporary file beside `dbPath`). */
export async function save(t: BackupTarget, store: Store, dbPath: string): Promise<number> {
  const tmp = `${dbPath}.snapshot`;
  rmSync(tmp, { force: true });
  store.snapshot(tmp);
  try {
    const bytes = readFileSync(tmp);
    const res = await (t.fetchImpl ?? fetch)(t.url, {
      method: "PUT",
      headers: headers(t, { "Content-Type": "application/octet-stream", "x-upsert": "true" }),
      body: bytes,
    });
    if (!res.ok) throw new Error(`backup save: HTTP ${res.status}`);
    return bytes.length;
  } finally {
    rmSync(tmp, { force: true });
  }
}

/** Saves whenever the store changed, at most every `everyMs`. */
export class Backups {
  private savedKey = "";
  private lastSave = 0;
  private readonly t: BackupTarget;
  private readonly store: Store;
  private readonly dbPath: string;
  private readonly everyMs: number;
  private readonly now: () => number;

  constructor(t: BackupTarget, store: Store, dbPath: string, everyMs = 10 * 60_000, now = () => Date.now()) {
    this.t = t;
    this.store = store;
    this.dbPath = dbPath;
    this.everyMs = everyMs;
    this.now = now;
  }

  /** Saves if due. Returns the bytes uploaded, or 0 if nothing was due. */
  async maybeSave(force = false): Promise<number> {
    // Rows written, or the scan moved on: either is worth keeping.
    const key = `${this.store.version}:${this.store.getMeta("cursor") ?? ""}`;
    if (key === this.savedKey) return 0;
    if (!force && this.now() - this.lastSave < this.everyMs) return 0;
    const n = await save(this.t, this.store, this.dbPath);
    this.savedKey = key;
    this.lastSave = this.now();
    return n;
  }
}
