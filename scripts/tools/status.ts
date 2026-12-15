// Prints invoice financing + payment status from the indexer API.
//   node scripts/tools/status.ts [http://localhost:8787]
import { fromStroops } from "@lockbox/core";
const base = process.argv[2] ?? process.env.INDEXER_URL ?? "http://localhost:8787";
const get = async (p: string) => (await fetch(base + p)).json() as Promise<any>;
const [invoices, flags, keeper] = await Promise.all([get("/invoices"), get("/flags"), get("/keeper")]);
for (const i of invoices) {
  console.log(
    `#${i.id}  ${fromStroops(BigInt(i.amount)).padStart(6)} USDC  financing ${i.status.padEnd(9)} payment ${i.paymentStatus.padEnd(8)} paid ${fromStroops(BigInt(i.paid))}`,
  );
}
if (flags.unknownId.length) console.log(`unknown id: ${flags.unknownId.map((p: any) => `#${p.muxedId} ${fromStroops(BigInt(p.amount))}`).join(", ")}`);
if (flags.unattributed.length) console.log(`unattributed: ${flags.unattributed.map((p: any) => fromStroops(BigInt(p.amount))).join(", ")} USDC`);
console.log(`keeper sweeps so far: ${keeper.length}${keeper.some((k: any) => k.status === "pending") ? " (some pending)" : ""}`);
