/**
 * Condition-builder Backtest trade settlement.
 *
 * This is the authoritative calculation used by the current condition-builder
 * Backtest engine. Paper must not consume it until it can provide a persisted,
 * verified cost snapshot with matching execution-price semantics.
 */
export interface ConditionBuilderSettlementInput {
  side: "LONG" | "SHORT";
  entryPrice: number;
  exitPrice: number;
  allocatedBalance: number;
  feeRate: number;
  slippageRate: number;
  fundingRate?: number;
  applyFunding?: boolean;
  spreadRate?: number;
  applySpread?: boolean;
}

export interface ConditionBuilderSettlement {
  grossReturnFraction: number;
  netReturnFraction: number;
  feeFraction: number;
  slippageFraction: number;
  fundingFraction: number;
  spreadFraction: number;
  grossPnlUsdt: number;
  netPnlUsdt: number;
  feeCostUsdt: number;
  slippageCostUsdt: number;
  fundingCostUsdt: number;
  spreadCostUsdt: number;
}

/**
 * Rates are per leg for fees/slippage and per trade for funding/spread, matching
 * the existing condition-builder Backtest contract. Results are fractions,
 * not percentage points.
 */
export function settleConditionBuilderTrade(
  input: ConditionBuilderSettlementInput,
): ConditionBuilderSettlement {
  const grossReturnFraction =
    input.side === "LONG"
      ? (input.exitPrice - input.entryPrice) / input.entryPrice
      : (input.entryPrice - input.exitPrice) / input.entryPrice;
  const feeFraction = input.feeRate * 2;
  const slippageFraction = input.slippageRate * 2;
  const fundingFraction = input.applyFunding
    ? input.fundingRate ?? 0.0001
    : 0;
  const spreadFraction = input.applySpread
    ? input.spreadRate ?? 0.0001
    : 0;
  const netReturnFraction =
    grossReturnFraction -
    feeFraction -
    slippageFraction -
    fundingFraction -
    spreadFraction;

  return {
    grossReturnFraction,
    netReturnFraction,
    feeFraction,
    slippageFraction,
    fundingFraction,
    spreadFraction,
    grossPnlUsdt: input.allocatedBalance * grossReturnFraction,
    netPnlUsdt: input.allocatedBalance * netReturnFraction,
    feeCostUsdt: input.allocatedBalance * feeFraction,
    slippageCostUsdt: input.allocatedBalance * slippageFraction,
    fundingCostUsdt: input.allocatedBalance * fundingFraction,
    spreadCostUsdt: input.allocatedBalance * spreadFraction,
  };
}
