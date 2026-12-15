import { test } from "node:test";
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Backups, restore } from "./backup.ts";
import { Store } from "./db.ts";

const L = "CA3ZVPR2BN2Y3GIJDJ4F5NDLYSUE266YZH23ZWJ7FZE56WHFEXMR3ORT";

/** An in-memory object store behind a fetch-shaped function. */
function bucket() {
  const objects = new Map<string, Uint8Array>();
  const calls: Array<{ method: string; auth: string | null }> = [];
  const fetchImpl = (async (url: string, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const h = new Headers(init?.headers);
    calls.push({ method, auth: h.get("authorization") });
    if (method === "PUT") {
      objects.set(url, new Uint8Array(init!.body as Uint8Array));
      return new Response(null, { status: 200 });
    }
    const o = objects.get(url);
    return o ? new Response(new Blob([o as Uint8Array<ArrayBuffer>]), { status: 200 }) : new Response("missing", { status: 404 });
  }) as typeof fetch;
  return { objects, calls, fetchImpl };
}

test("a saved history restores into a fresh disk, and only when the file is missing", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lockbox-backup-"));
  try {
    const b = bucket();
    const t = { url: "https://backup.example/indexer.sqlite", authorization: "Bearer k", fetchImpl: b.fetchImpl };
    const first = join(dir, "a", "db.sqlite");
    assert.equal(await restore(t, first), false, "first start: nothing to restore");

    const s = new Store(first, L);
    s.setMeta("lockbox", L);
    s.setMeta("cursor", "0026812613541560320-0000000001");
    const backups = new Backups(t, s, first, 60_000);
    assert.ok((await backups.maybeSave()) > 0, "first save uploads");
    assert.equal(await backups.maybeSave(), 0, "unchanged store: nothing to upload");
    s.close();
    assert.equal(b.calls.filter((c) => c.method === "PUT").length, 1);
    assert.ok(b.calls.every((c) => c.auth === "Bearer k"));

    // A restart on a new, empty disk.
    const second = join(dir, "b", "db.sqlite");
    assert.equal(await restore(t, second), true);
    const r = new Store(second, L);
    assert.equal(r.getMeta("cursor"), "0026812613541560320-0000000001");
    r.close();
    // A disk that already has a database is never overwritten.
    assert.equal(await restore(t, second), false);
    assert.ok(!existsSync(`${first}.snapshot`), "the temporary snapshot is removed");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("saves wait for the interval unless forced, and refuse a non-SQLite backup", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lockbox-backup-"));
  try {
    const b = bucket();
    const t = { url: "https://backup.example/x", fetchImpl: b.fetchImpl };
    let now = 1_000_000;
    const path = join(dir, "db.sqlite");
    const s = new Store(path, L);
    const backups = new Backups(t, s, path, 60_000, () => now);
    assert.ok(await backups.maybeSave());
    s.setMeta("cursor", "1");
    now += 30_000;
    assert.equal(await backups.maybeSave(), 0, "changed, but not due yet");
    assert.ok((await backups.maybeSave(true)) > 0, "forced on shutdown");
    s.close();

    b.objects.set("https://backup.example/bad", new TextEncoder().encode("<html>login</html>"));
    await assert.rejects(restore({ url: "https://backup.example/bad", fetchImpl: b.fetchImpl }, join(dir, "c.sqlite")), /not a SQLite file/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a 400 that isn't 'not found' is an error, not a first start; a corrupt file is refused and removed", async () => {
  const dir = mkdtempSync(join(tmpdir(), "lockbox-backup-"));
  try {
    const db = join(dir, "i.sqlite");
    const answer = (status: number, body: BodyInit) => ({ url: "https://x/b", fetchImpl: (async () => new Response(body, { status })) as typeof fetch });
    assert.equal(await restore(answer(400, '{"statusCode":"404","error":"not_found","message":"Object not found"}'), db), false);
    await assert.rejects(restore(answer(400, '{"error":"InvalidJWT"}'), db), /HTTP 400/);
    // A SQLite header followed by garbage.
    const junk = new Uint8Array(8192);
    junk.set(new TextEncoder().encode("SQLite format 3\0"));
    await assert.rejects(restore(answer(200, new Blob([junk])), db), /corrupt/);
    assert.equal(existsSync(db), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
