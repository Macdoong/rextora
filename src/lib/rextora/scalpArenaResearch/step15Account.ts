import { roundMoney } from "../scalpArena/money";

/**
 * Closed-trade net already subtracts entry fee, exit fee, and known funding.
 * Open unrealized is gross minus the estimated exit fee and known funding.
 * The entry fee of an open position has already left cash, so it is not inside unrealized.
 * Ending equity is the account. Closed-trade net is not the account.
 */
export function endingEquity(input: {
  starting: number;
  closedAccountNet: number;
  openUnrealized: number;
  openEntryFees: number;
}): number {
  return roundMoney(input.starting + input.closedAccountNet + input.openUnrealized - input.openEntryFees);
}

export const STEP14_ACCOUNT_EXAMPLE = {
  starting: 10_000,
  closedAccountNet: 0.06654274,
  openUnrealized: -0.28939184,
  openEntryFees: 0.08,
  endingEquity: 9999.6971509,
};
