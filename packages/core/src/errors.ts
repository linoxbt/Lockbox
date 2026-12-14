// Contract error codes (spec v2 section 3; 13 from D-013, factory 2 from D-017).

export const LOCKBOX_ERRORS: Record<number, string> = {
  1: "NotFound",
  2: "NotOpen",
  3: "NotAcknowledged",
  4: "AlreadyFinanced",
  5: "FinancingOpen",
  6: "AdvanceTooLarge",
  7: "InvalidAmount",
  8: "NoActiveFinancing",
  9: "NoRequest",
  10: "RequestMismatch",
  11: "PastDue",
  12: "RequestPending",
  13: "InvalidFinancier",
};

export const FACTORY_ERRORS: Record<number, string> = {
  1: "AlreadyDeployed",
  2: "InvalidMaxAdvance",
};

/** 5 -> "FinancingOpen (5)"; unknown codes -> "error 99". */
export function errorName(code: number | null, table: Record<number, string> = LOCKBOX_ERRORS): string {
  if (code === null) return "unknown error";
  const name = table[code];
  return name ? `${name} (${code})` : `error ${code}`;
}
