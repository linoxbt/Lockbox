// Spike check 2 helper.
//   node scripts/spike/w.ts encode <C...> <id>   -> prints W...
//   node scripts/spike/w.ts decode <W...>        -> prints "<C...> <id>"
import { toW, fromW } from "@lockbox/core";

const [cmd, a, b] = process.argv.slice(2);
if (cmd === "encode" && a && b) {
  console.log(toW(a, BigInt(b)));
} else if (cmd === "decode" && a) {
  const { contractId, id } = fromW(a);
  console.log(`${contractId} ${id}`);
} else {
  console.error("usage: w.ts encode <C...> <id> | decode <W...>");
  process.exit(2);
}
