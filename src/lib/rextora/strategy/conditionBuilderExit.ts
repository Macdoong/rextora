import type { OhlcvCandle } from "../data/ohlcvTypes";
import type { BacktestTrade } from "../backtest/backtestEngine";
import { shouldExitBuilder, type EvalContext } from "./conditions/evaluator";
import type { CanonicalStrategyDefinition } from "./definition/types";

export interface ConditionBuilderPositionState {
  side: "LONG" | "SHORT";
  initialStopLoss: number;
  stopLoss: number;
  takeProfit: number;
  trailingDistance: number;
  bestFavorablePrice: number;
}

export interface ConditionBuilderExitDecision {
  stopLoss: number;
  bestFavorablePrice: number;
  exitPrice: number | null;
  exitReason: BacktestTrade["exitReason"] | null;
}

/**
 * Resolve one completed candle identically for Backtest and Paper.
 * Existing stop is checked before target when both intrabar levels are touched.
 * A trailing stop advances from prior completed-bar extremes only, so the current
 * bar's high/low cannot retroactively move its own stop.
 */
export function resolveConditionBuilderCandleExit(input: {
  def: CanonicalStrategyDefinition;
  position: ConditionBuilderPositionState;
  candlesThroughBar: OhlcvCandle[];
  barIndex: number;
  holdBars: number;
  conditionContext?: EvalContext;
}): ConditionBuilderExitDecision {
  const { def, position, candlesThroughBar, barIndex, holdBars, conditionContext } = input;
  const candle = candlesThroughBar[barIndex];
  if (!candle || barIndex !== candlesThroughBar.length - 1) {
    throw new Error("condition-builder exit requires the latest completed candle");
  }

  let stopLoss = position.stopLoss;
  const trailingEnabled =
    def.risk.useTrailing && position.trailingDistance > 0;
  if (trailingEnabled) {
    const trailingStop =
      position.side === "LONG"
        ? position.bestFavorablePrice - position.trailingDistance
        : position.bestFavorablePrice + position.trailingDistance;
    stopLoss =
      position.side === "LONG"
        ? Math.max(stopLoss, trailingStop)
        : Math.min(stopLoss, trailingStop);
  }

  const hitStop =
    position.side === "LONG"
      ? candle.low <= stopLoss
      : candle.high >= stopLoss;
  const hitTarget =
    position.side === "LONG"
      ? candle.high >= position.takeProfit
      : candle.low <= position.takeProfit;

  if (hitStop) {
    const trailingWasAdvanced =
      position.side === "LONG"
        ? stopLoss > position.initialStopLoss
        : stopLoss < position.initialStopLoss;
    return {
      stopLoss,
      bestFavorablePrice: position.bestFavorablePrice,
      exitPrice: stopLoss,
      exitReason: trailingWasAdvanced ? "trailing_stop" : "stop_loss",
    };
  }
  if (hitTarget) {
    return {
      stopLoss,
      bestFavorablePrice: position.bestFavorablePrice,
      exitPrice: position.takeProfit,
      exitReason: "take_profit",
    };
  }

  if (
    shouldExitBuilder(
      def,
      position.side,
      conditionContext ?? { candles: candlesThroughBar, bar: barIndex },
      holdBars,
    )
  ) {
    return {
      stopLoss,
      bestFavorablePrice: position.bestFavorablePrice,
      exitPrice: candle.close,
      exitReason:
        holdBars >= def.risk.maxHoldBars ||
        (def.risk.timeExitBars != null && holdBars >= def.risk.timeExitBars)
          ? "max_hold"
          : "end",
    };
  }

  return {
    stopLoss,
    bestFavorablePrice:
      position.side === "LONG"
        ? Math.max(position.bestFavorablePrice, candle.high)
        : Math.min(position.bestFavorablePrice, candle.low),
    exitPrice: null,
    exitReason: null,
  };
}
