// Spike check 4: read the SAC transfer event of a given transaction from RPC
// getEvents and verify topics [transfer, from, C, asset] and
// data {amount, to_muxed_id: u64}. Also reports the RPC retention window.
//
//   node scripts/spike/events.ts --tx <hash> --sac <C> --from <G> --to <C> --id <n> --amount <stroops>
// Prints one JSON object; exits 1 if any expectation fails.
import { parseArgs } from "node:util";
import { rpc, xdr } from "@stellar/stellar-sdk";
import { decodeSacTransfer, TESTNET } from "@lockbox/core";

const { values: a } = parseArgs({
  options: {
    tx: { type: "string" }, sac: { type: "string" }, from: { type: "string" },
    to: { type: "string" }, id: { type: "string" }, amount: { type: "string" },
  },
});
for (const k of ["tx", "sac", "from", "to", "id", "amount"] as const) {
  if (!a[k]) { console.error(`missing --${k}`); process.exit(2); }
}

const server = new rpc.Server(TESTNET.rpcUrl);
const tx = await server.pollTransaction(a.tx!, { attempts: 20 });
if (tx.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
  console.error(`tx ${a.tx} status ${tx.status}`);
  process.exit(1);
}

const transferTopic = xdr.ScVal.scvSymbol("transfer").toXDR("base64");
const res = await server.getEvents({
  startLedger: tx.ledger,
  endLedger: tx.ledger + 1,
  filters: [{ type: "contract", contractIds: [a.sac!], topics: [[transferTopic, "*", "*", "*"]] }],
  limit: 100,
});
const raw = res.events.find((e) => e.txHash === a.tx);
if (!raw) {
  console.error(`no transfer event from ${a.sac} in ledger ${tx.ledger} for tx ${a.tx}`);
  process.exit(1);
}

const ev = decodeSacTransfer(raw.topic, raw.value);
const health = await server.getHealth();
const checks = {
  topic_from: ev?.from === a.from,
  topic_to_is_base_contract: ev?.to === a.to,
  amount: ev?.amount === BigInt(a.amount!),
  to_muxed_id_u64: ev?.toMuxedId === BigInt(a.id!),
};
const out = {
  ledger: tx.ledger,
  txHash: a.tx,
  eventId: raw.id,
  decoded: ev && { ...ev, amount: ev.amount.toString(), toMuxedId: ev.toMuxedId?.toString() ?? null },
  rawXdr: { topics: raw.topic.map((t) => t.toXDR("base64")), value: raw.value.toXDR("base64") },
  checks,
  rpc: {
    latestLedger: res.latestLedger,
    oldestLedger: res.oldestLedger,
    ledgerRetentionWindow: health.ledgerRetentionWindow,
  },
};
console.log(JSON.stringify(out, null, 2));
process.exit(Object.values(checks).every(Boolean) ? 0 : 1);
