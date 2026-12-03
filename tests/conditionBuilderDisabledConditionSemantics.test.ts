import { describe, expect, it } from "vitest";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { emptyGroup, type LeafCondition } from "../src/lib/rextora/strategy/definition/types";

function leaf(
  id: string,
  type: LeafCondition["type"],
  enabled: boolean,
  value: number,
): LeafCondition {
  return {
    id,
    type,
    category: "filter",
    enabled,
    parameters: {},
    comparison: "true",
    value,
    validationStatus: "ok",
  };
}

describe("disabled canonical condition semantics", () => {
  const context = {
    candles: [{ openTime: 1, open: 10, high: 11, low: 9, close: 10, volume: 10, quoteVolume: 1_000 }],
    bar: 0,
  };

  it("does not let a disabled true condition satisfy an OR group", () => {
    const disabledTrue = leaf("disabled-volume", "min_quote_volume", false, 1);
    const enabledFalse = leaf("missing-rank", "quote_volume_rank", true, 10);
    const group = { ...emptyGroup("OR"), children: [disabledTrue, enabledFalse] };

    expect(evaluateConditionNode(group, context)).toBe(false);
  });

  it("does not let a disabled false condition fail an AND group", () => {
    const disabledFalse = leaf("disabled-rank", "quote_volume_rank", false, 10);
    const enabledTrue = leaf("available-volume", "min_quote_volume", true, 1);
    const group = { ...emptyGroup("AND"), children: [disabledFalse, enabledTrue] };

    expect(evaluateConditionNode(group, context)).toBe(true);
  });

  it("does not fire a disabled root condition or an enabled group with no active children", () => {
    const disabledRoot = leaf("disabled-root", "min_quote_volume", false, 1);
    const noActiveChildren = {
      ...emptyGroup("OR"),
      children: [leaf("disabled-child", "min_quote_volume", false, 1)],
    };

    expect(evaluateConditionNode(disabledRoot, context)).toBe(false);
    expect(evaluateConditionNode(noActiveChildren, context)).toBe(false);
  });

  it("does not create Backtest trades from a disabled OR branch", () => {
    const definition = defaultDefinition({
      strategyId: "disabled-condition-backtest",
      strategyName: "Disabled condition Backtest",
      timeframe: "15m",
    });
    definition.entryConditions.long = {
      ...emptyGroup("OR"),
      children: [
        leaf("disabled-volume", "min_quote_volume", false, 1),
        leaf("missing-rank", "quote_volume_rank", true, 10),
      ],
    };
    definition.risk.maxHoldBars = 1;

    const candles = Array.from({ length: 40 }, (_, index) => {
      const open = 100 + index;
      return {
        openTime: index * 15 * 60_000,
        closeTime: (index + 1) * 15 * 60_000 - 1,
        open,
        high: open + 2,
        low: open - 1,
        close: open + 1,
        volume: 1_000,
        quoteVolume: 1_000,
      };
    });
    const result = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0,
      slippageRate: 0,
    });

    expect(result.trades).toHaveLength(0);
    expect(result.executionLimitations).toContain(
      "거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.",
    );
  });
});
