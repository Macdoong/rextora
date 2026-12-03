import { expect, test } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import {
  evaluateBuilderSignal,
  evaluateConditionNode,
} from "../src/lib/rextora/strategy/conditions/evaluator";
import {
  defaultDefinition,
  validateCanonicalDefinition,
} from "../src/lib/rextora/strategy/definition/validator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

const INTERVAL_MS = 60_000;

function candlesWithVolumes(volumes: number[]): OhlcvCandle[] {
  return volumes.map((volume, index) => ({
    openTime: index * INTERVAL_MS,
    closeTime: (index + 1) * INTERVAL_MS - 1,
    open: 100,
    high: 101,
    low: 99,
    close: 100,
    volume,
  }));
}

function breakoutVolumeCondition(lookbackBars: number): LeafCondition {
  return {
    id: `breakout-volume-${lookbackBars}`,
    type: "breakout_volume_multiplier",
    category: "filter",
    enabled: true,
    parameters: { lookback_bars: lookbackBars },
    comparison: "true",
    value: 2,
    validationStatus: "ok",
  };
}

test.each([
  {
    name: "fails closed before the configured prior-volume window is complete",
    volumes: [10, 10, 10, 20],
    bar: 3,
    lookbackBars: 4,
    expected: false,
  },
  {
    name: "uses exactly the configured prior bars and accepts the inclusive multiplier boundary",
    volumes: [30, 10, 10, 10, 20],
    bar: 4,
    lookbackBars: 3,
    expected: true,
  },
  {
    name: "does not include older high-volume bars outside the configured window",
    volumes: [30, 10, 10, 10, 20],
    bar: 4,
    lookbackBars: 4,
    expected: false,
  },
])("breakout volume window: $name", ({ volumes, bar, lookbackBars, expected }) => {
  const condition = breakoutVolumeCondition(lookbackBars);
  const sourceCandles = candlesWithVolumes(volumes);
  const definition = defaultDefinition({
    strategyId: `breakout-volume-window-${lookbackBars}-${bar}`,
    strategyName: "Breakout volume window",
    timeframe: "1m",
  });
  definition.entryConditions.long.children = [condition];

  expect(validateCanonicalDefinition(definition).ok).toBe(true);
  expect(evaluateConditionNode(condition, { candles: sourceCandles, bar })).toBe(expected);
  expect(evaluateBuilderSignal(definition, { candles: sourceCandles, bar })).toBe(
    expected ? "LONG" : "FLAT",
  );
});
