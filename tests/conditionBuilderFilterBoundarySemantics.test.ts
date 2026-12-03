import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import {
  evaluateBuilderSignal,
  evaluateConditionNode,
} from "../src/lib/rextora/strategy/conditions/evaluator";
import { evaluateUnifiedCost } from "../src/lib/rextora/metrics/unifiedCost";
import {
  defaultDefinition,
  validateCanonicalDefinition,
} from "../src/lib/rextora/strategy/definition/validator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

const candles: OhlcvCandle[] = [0, 1].map((index) => ({
  openTime: index * 60_000,
  closeTime: (index + 1) * 60_000 - 1,
  open: 100,
  high: 100.5,
  low: 99.5,
  close: 100,
  volume: 10,
}));

function leaf(
  type: LeafCondition["type"],
  value: number,
  parameters: LeafCondition["parameters"] = {},
): LeafCondition {
  return {
    id: `filter-boundary-${type}`,
    type,
    category: "filter",
    enabled: true,
    parameters,
    comparison: "true",
    value,
    validationStatus: "ok",
  };
}

function expectCanonicalSignal(
  condition: LeafCondition,
  context: {
    candles: OhlcvCandle[];
    bar: number;
    quoteVolume?: number;
    quoteVolumeRank?: number;
    spreadPct?: number;
    expectedReward?: number;
  },
  expected: boolean,
) {
  const definition = defaultDefinition({
    strategyId: `filter-boundary-${condition.id}-${expected ? "pass" : "reject"}`,
    strategyName: "Filter boundary",
    timeframe: "1m",
  });
  definition.entryConditions.long.children = [condition];
  expect(validateCanonicalDefinition(definition).ok, condition.id).toBe(true);
  expect(evaluateConditionNode(condition, context), condition.id).toBe(expected);
  expect(evaluateBuilderSignal(definition, context), condition.id).toBe(
    expected ? "LONG" : "FLAT",
  );
}

test.each([
  {
    name: "quote-volume rank includes the maximum allowed rank",
    condition: leaf("quote_volume_rank", 5),
    context: { candles, bar: 1, quoteVolumeRank: 5 },
    expected: true,
  },
  {
    name: "quote-volume rank rejects the first value above the configured maximum",
    condition: leaf("quote_volume_rank", 5),
    context: { candles, bar: 1, quoteVolumeRank: 5 + Number.EPSILON * 8 },
    expected: false,
  },
  {
    name: "minimum volatility includes the exact ATR-percent threshold",
    condition: leaf("min_volatility", 1, { atr_period: 1 }),
    context: { candles, bar: 1 },
    expected: true,
  },
  {
    name: "minimum volatility rejects a threshold just above the measured ATR percent",
    condition: leaf("min_volatility", 1 + 1e-8, { atr_period: 1 }),
    context: { candles, bar: 1 },
    expected: false,
  },
  {
    name: "maximum volatility includes the exact ATR-percent threshold",
    condition: leaf("max_volatility", 1, { atr_period: 1 }),
    context: { candles, bar: 1 },
    expected: true,
  },
  {
    name: "maximum volatility rejects a threshold just below the measured ATR percent",
    condition: leaf("max_volatility", 1 - 1e-8, { atr_period: 1 }),
    context: { candles, bar: 1 },
    expected: false,
  },
  {
    name: "spread limit includes the exact maximum spread",
    condition: leaf("spread_limit", 0.1),
    context: { candles, bar: 1, spreadPct: 0.1 },
    expected: true,
  },
  {
    name: "spread limit rejects the first spread above its configured maximum",
    condition: leaf("spread_limit", 0.1),
    context: { candles, bar: 1, spreadPct: 0.1 + 1e-8 },
    expected: false,
  },
])("filter boundaries: $name", ({ condition, context, expected }) => {
  expectCanonicalSignal(condition, context, expected);
});

test("legacy quote-volume rank uses max_rank when canonical value is null, including after an edit", () => {
  const legacyCondition: LeafCondition = {
    id: "legacy-quote-volume-rank-parameter",
    type: "quote_volume_rank",
    category: "filter",
    enabled: true,
    parameters: { max_rank: 5 },
    comparison: "true",
    value: null,
    validationStatus: "ok",
  };

  expectCanonicalSignal(
    legacyCondition,
    { candles, bar: 1, quoteVolumeRank: 5 },
    true,
  );
  expectCanonicalSignal(
    legacyCondition,
    { candles, bar: 1, quoteVolumeRank: 6 },
    false,
  );

  const editedCondition = structuredClone(legacyCondition);
  editedCondition.parameters.max_rank = 4;
  expectCanonicalSignal(
    editedCondition,
    { candles, bar: 1, quoteVolumeRank: 5 },
    false,
  );
});

test("legacy filter parameter fallbacks control canonical and Builder outcomes", () => {
  const scenarios: Array<{
    type: LeafCondition["type"];
    parameter: string;
    conditionValue: number | null;
    parameters: LeafCondition["parameters"];
    passContext: Parameters<typeof evaluateConditionNode>[1];
    rejectContext: Parameters<typeof evaluateConditionNode>[1];
    editedValue: number;
  }> = [
    {
      type: "min_quote_volume",
      parameter: "min",
      conditionValue: null,
      parameters: { min: 100 },
      passContext: { candles, bar: 1, quoteVolume: 100 },
      rejectContext: { candles, bar: 1, quoteVolume: 99 },
      editedValue: 101,
    },
    {
      type: "min_volatility",
      parameter: "min",
      conditionValue: null,
      parameters: { min: 1, atr_period: 1 },
      passContext: { candles, bar: 1 },
      rejectContext: {
        candles: candles.map((candle) => ({ ...candle, high: 100.25, low: 99.75 })),
        bar: 1,
      },
      editedValue: 1.01,
    },
    {
      type: "max_volatility",
      parameter: "max",
      conditionValue: null,
      parameters: { max: 1, atr_period: 1 },
      passContext: { candles, bar: 1 },
      rejectContext: {
        candles: candles.map((candle) => ({ ...candle, high: 101, low: 99 })),
        bar: 1,
      },
      editedValue: 0.99,
    },
    {
      type: "spread_limit",
      parameter: "max",
      conditionValue: null,
      parameters: { max: 0.1 },
      passContext: { candles, bar: 1, spreadPct: 0.1 },
      rejectContext: { candles, bar: 1, spreadPct: 0.10000001 },
      editedValue: 0.09,
    },
    {
      type: "cost_guard",
      parameter: "cost_guard_k",
      conditionValue: null,
      parameters: { cost_guard_k: 3 },
      passContext: {
        candles,
        bar: 1,
        expectedReward: evaluateUnifiedCost({
          entryPrice: 100,
          side: "LONG",
          expectedProfitFraction: 0,
          costGuardK: 3,
        }).requiredReward,
      },
      rejectContext: {
        candles,
        bar: 1,
        expectedReward: evaluateUnifiedCost({
          entryPrice: 100,
          side: "LONG",
          expectedProfitFraction: 0,
          costGuardK: 3,
        }).requiredReward - 1e-9,
      },
      editedValue: 4,
    },
    {
      type: "breakout_volume_multiplier",
      parameter: "mult",
      conditionValue: null,
      parameters: { mult: 2, lookback_bars: 2 },
      passContext: {
        candles: [
          { ...candles[0]!, volume: 10 },
          { ...candles[1]!, volume: 10 },
          { ...candles[1]!, openTime: 120_000, closeTime: 179_999, volume: 20 },
        ],
        bar: 2,
      },
      rejectContext: {
        candles: [
          { ...candles[0]!, volume: 10 },
          { ...candles[1]!, volume: 10 },
          { ...candles[1]!, openTime: 120_000, closeTime: 179_999, volume: 19.99 },
        ],
        bar: 2,
      },
      editedValue: 2.1,
    },
  ];

  for (const scenario of scenarios) {
    const condition: LeafCondition = {
      id: `legacy-filter-fallback-${scenario.type}`,
      type: scenario.type,
      category: "filter",
      enabled: true,
      parameters: scenario.parameters,
      comparison: "true",
      value: scenario.conditionValue,
      validationStatus: "ok",
    } as LeafCondition;
    expectCanonicalSignal(condition, scenario.passContext, true);
    expectCanonicalSignal(condition, scenario.rejectContext, false);

    const edited = structuredClone(condition);
    edited.parameters[scenario.parameter] = scenario.editedValue;
    expectCanonicalSignal(edited, scenario.passContext, false);
  }
});

test("cost guard passes at the authoritative required-reward boundary and rejects below it", () => {
  const baseline = evaluateUnifiedCost({
    entryPrice: 100,
    side: "LONG",
    expectedProfitFraction: 0,
    costGuardK: 3,
  });
  const condition = leaf("cost_guard", 3);

  expectCanonicalSignal(
    condition,
    { candles, bar: 1, expectedReward: baseline.requiredReward },
    true,
  );
  expectCanonicalSignal(
    condition,
    { candles, bar: 1, expectedReward: baseline.requiredReward - 1e-9 },
    false,
  );
});
