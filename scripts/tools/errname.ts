// node scripts/tools/errname.ts 5  ->  FinancingOpen   (the lockbox's own codes)
// node scripts/tools/errname.ts 2 factory  ->  InvalidMaxAdvance
import { FACTORY_ERRORS, LOCKBOX_ERRORS } from "@lockbox/core";
const code = process.argv[2] ?? "";
if (!/^\d+$/.test(code)) {
  console.error("usage: errname.ts <code> [factory]");
  process.exit(2);
}
const table = process.argv[3] === "factory" ? FACTORY_ERRORS : LOCKBOX_ERRORS;
console.log(table[Number(code)] ?? `unknown error ${code}`);
