import { test } from "node:test";
import assert from "node:assert/strict";
import { redactArg, redactUrls } from "./redact.ts";

test("URLs are cut to their origin, so a key in the path, query or user info never reaches a log", () => {
  assert.equal(redactUrls("RPC https://rpc.example.com/v1/SECRETKEY failed"), "RPC https://rpc.example.com/… failed");
  assert.equal(redactUrls("GET https://rpc.example.com?apikey=abc"), "GET https://rpc.example.com/…");
  assert.equal(redactUrls("https://user:pw@backup.example.com/x"), "https://backup.example.com/…");
  assert.equal(redactUrls("API on http://localhost:8787"), "API on http://localhost:8787");
  assert.equal(redactUrls("plain text"), "plain text");
});

test("errors are logged by their stack, with URLs cut", () => {
  const out = redactArg(new Error("fetch https://h.example/path?key=1 failed"));
  assert.equal(typeof out, "string");
  assert.ok(!String(out).includes("key=1"));
  assert.equal(redactArg(42), 42);
});
