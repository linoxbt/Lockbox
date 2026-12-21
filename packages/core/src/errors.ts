// Contract error codes (spec v2 section 3; 13 from D-013, 14-15 from D-033, 16 from D-039,
// 17-18 from D-045,
// factory 2 from D-017) and the USDC token's own codes.
//
// The same number means different things in different contracts, so a code
// is only meaningful with the contract that raised it (D-033).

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
  14: "InvalidDebtor",
  15: "TransferFailed",
  16: "NothingHeld",
  17: "DuplicateReference",
  18: "ReferenceMismatch",
  19: "InvalidRecipient",
};

export const FACTORY_ERRORS: Record<number, string> = {
  1: "AlreadyDeployed",
  2: "InvalidMaxAdvance",
};

/** Stellar Asset Contract errors (soroban-env-host 30 `ContractError`), for direct USDC transfers. */
export const SAC_ERRORS: Record<number, string> = {
  2: "OperationNotSupported",
  3: "AlreadyInitialized",
  4: "Unauthorized",
  5: "Authentication",
  6: "AccountMissing",
  7: "AccountIsNotClassic",
  8: "NegativeAmount",
  9: "Allowance",
  10: "Balance",
  11: "BalanceDeauthorized",
  12: "Overflow",
  13: "TrustlineMissing",
  14: "InsufficientAccountReserve",
  15: "TooManyAccountSubentries",
};

/**
 * The spec's display form: 5 -> "Error(Contract, #5) FinancingOpen";
 * unknown codes -> "Error(Contract, #99)".
 */
export function errorName(code: number | null, table: Record<number, string> = LOCKBOX_ERRORS): string {
  if (code === null) return "unknown error";
  const name = table[code];
  return name ? `Error(Contract, #${code}) ${name}` : `Error(Contract, #${code})`;
}
