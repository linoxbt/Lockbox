import { test } from "node:test";
import assert from "node:assert/strict";
import { toStroops, fromStroops } from "./config.ts";

test("stroop conversion", () => {
  assert.equal(toStroops("10"), 100_000_000n);
  assert.equal(toStroops("0.2"), 2_000_000n);
  assert.equal(toStroops("8.2000001"), 82_000_001n);
  assert.equal(fromStroops(82_000_000n), "8.2");
  assert.equal(fromStroops(100_000_000n), "10");
  assert.throws(() => toStroops("1.12345678"));
  assert.throws(() => toStroops("-1"));
});
