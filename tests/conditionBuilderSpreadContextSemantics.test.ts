import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { buildConditionTimeframeSeries } from "../src/lib/rextora/strategy/conditions/multiTimeframe";
import {
  evaluateConditionNode,
  getUnavailableBuilderContextReasons,
} from "../src/lib/rextora/strategy/conditions/evaluator";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";

const spreadCondition = {
  id: "source-timeframe-spread",
  type: "spread_limit" as const,
  category: "filter" as const,
  enabled: true,
  parameters: {},
  comparison: "true" as const,
  value: 0.01,
  validationStatus: "ok" as const,
};

test("spread evidence is accepted when timeframe identifies the source and baseTimeframe is omitted", () => {
  const candles: OhlcvCandle[] = [{
    openTime: 0,
    closeTime: 899_999,
    open: 100,
    high: 102,
    low: 98,
    close: 101,
    volume: 10,
  }];
  const context = {
    candles,
    bar: 0,
    timeframe: "15m",
    spreadPct: 0.005,
  };
  const definition = defaultDefinition({
    strategyId: "spread-source-timeframe-context",
    strategyName: "Spread source timeframe context",
    timeframe: "15m",
  });
  definition.entryConditions.long.children = [spreadCondition];

  expect(evaluateConditionNode(spreadCondition, context)).toBe(true);
  expect(getUnavailableBuilderContextReasons(definition, context)).toEqual([]);
});

test("source-timeframe spread evidence remains unavailable to an overridden timeframe", () => {
  const candles: OhlcvCandle[] = Array.from({ length: 4 }, (_, index) => ({
    openTime: index * 900_000,
    closeTime: (index + 1) * 900_000 - 1,
    open: 100 + index,
    high: 102 + index,
    low: 98 + index,
    close: 101 + index,
    volume: 10,
  }));
  const condition = { ...spreadCondition, timeframeOverride: "1h" };
  const context = {
    candles,
    bar: 3,
    timeframe: "15m",
    spreadPct: 0.005,
    baseBarIndex: 3,
    conditionTimeframeSeries: buildConditionTimeframeSeries(candles, "15m"),
  };
  const definition = defaultDefinition({
    strategyId: "spread-overridden-timeframe-context",
    strategyName: "Spread overridden timeframe context",
    timeframe: "15m",
  });
  definition.entryConditions.long.children = [condition];

  expect(evaluateConditionNode(condition, context)).toBe(false);
  expect(getUnavailableBuilderContextReasons(definition, context)).toContain(
    "스프레드 조건에 필요한 해당 시점의 매수·매도 호가 데이터가 없습니다.",
  );
});
