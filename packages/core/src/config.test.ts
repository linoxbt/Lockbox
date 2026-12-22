import { test } from "node:test";
import assert from "node:assert/strict";
import { toStroops, fromStroops, resolveNetwork, TESTNET, MAINNET } from "./config.ts";

test("stroop conversion", () => {
  assert.equal(toStroops("10"), 100_000_000n);
  assert.equal(toStroops("0.2"), 2_000_000n);
  assert.equal(toStroops("8.2000001"), 82_000_001n);
  assert.equal(fromStroops(82_000_000n), "8.2");
  assert.equal(fromStroops(100_000_000n), "10");
  assert.throws(() => toStroops("1.12345678"));
  assert.throws(() => toStroops("-1"));
});

test("resolveNetwork: testnet by default, mainnet only with the opt-in", () => {
  assert.equal(resolveNetwork(TESTNET.passphrase, undefined), TESTNET);
  assert.equal(resolveNetwork(TESTNET.passphrase, ""), TESTNET);
  assert.equal(resolveNetwork(TESTNET.passphrase, "testnet"), TESTNET);
  assert.equal(resolveNetwork(MAINNET.passphrase, "mainnet"), MAINNET);
  assert.throws(() => resolveNetwork(MAINNET.passphrase, undefined), /opt in/);
  assert.throws(() => resolveNetwork(MAINNET.passphrase, "testnet"), /opt in/);
  assert.throws(() => resolveNetwork(TESTNET.passphrase, "mainnet"), /testnet's/);
  assert.throws(() => resolveNetwork("Test SDF Future Network ; October 2022", "testnet"), /unknown/);
  assert.throws(() => resolveNetwork(TESTNET.passphrase, "pubnet"), /testnet or mainnet/);
});
