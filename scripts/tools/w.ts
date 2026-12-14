// node scripts/tools/w.ts <C...> <id>   ->  W(C, id)
import { toW } from "@lockbox/core";
const [c, id] = process.argv.slice(2);
if (!c || !id) {
  console.error("usage: w.ts <contract C address> <u64 id>");
  process.exit(2);
}
console.log(toW(c, BigInt(id)));
