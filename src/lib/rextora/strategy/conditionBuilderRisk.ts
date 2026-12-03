import { computeAtrSeries } from "../indicator/indicatorEngine";
import type { OhlcvCandle } from "../data/ohlcvTypes";
import type { RiskEngineResult } from "../risk/safeV44RiskEngine";
import type { CanonicalStrategyDefinition } from "./definition/types";

/** The canonical risk and unit-size contract shared by condition-builder engines. */
export function calculateConditionBuilderRisk(input: {
  def: CanonicalStrategyDefinition;
  entryPrice: number;
  atr: number;
  side: "LONG" | "SHORT";
  balance: number;
}): RiskEngineResult {
  const { def, entryPrice, side, balance } = input;
  if (
    !Number.isFinite(entryPrice) ||
    entryPrice <= 0 ||
    !Number.isFinite(balance) ||
    balance <= 0 ||
    !Number.isFinite(input.atr) ||
    input.atr < 0
  ) {
    throw new Error("condition-builder risk inputs must be finite and positive");
  }

  // Match the historical Backtest's zero-volatility floor exactly.
  const atr = Math.max(input.atr, entryPrice * 0.001);
  const isLong = side === "LONG";
  const marginAmount = balance * def.positionSizing.baseBalancePct;
  const maxHoldBars = Math.min(
    def.risk.maxHoldBars,
    def.risk.timeExitBars ?? Number.POSITIVE_INFINITY,
  );
  const trailingStopDistance = def.risk.useTrailing
    ? atr * def.risk.trailAtrMult
    : 0;

  return {
    entryPrice,
    stopLossPrice:
      entryPrice + (isLong ? -1 : 1) * atr * def.risk.stopLossAtrMult,
    takeProfitPrice:
      entryPrice + (isLong ? 1 : -1) * atr * def.risk.takeProfitAtrMult,
    trailingStopDistance: Number(trailingStopDistance.toFixed(8)),
    leverage: 1,
    marginAmount: Number(marginAmount.toFixed(4)),
    positionNotional: Number(marginAmount.toFixed(4)),
    sizeMultiplier: 1,
    quantity: Number((marginAmount / entryPrice).toFixed(8)),
    maxHoldBars,
    useTrailing: def.risk.useTrailing,
    riskReason: `canonical SL=${def.risk.stopLossAtrMult}ATR TP=${def.risk.takeProfitAtrMult}ATR size=${def.positionSizing.baseBalancePct}`,
  };
}

/** ATR(14) at the requested bar, matching condition-builder Backtest inputs. */
export function conditionBuilderAtrAt(
  candles: OhlcvCandle[],
  barIndex: number,
): number {
  const atr = computeAtrSeries(
    candles.map((candle) => candle.high),
    candles.map((candle) => candle.low),
    candles.map((candle) => candle.close),
    14,
  )[barIndex];
  return Number.isFinite(atr) && atr != null ? atr : 0;
}
