// node scripts/tools/errname.ts 5  ->  FinancingOpen (5)
import { errorName } from "@lockbox/core";
console.log(errorName(Number(process.argv[2])));
