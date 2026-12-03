import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { detectStructureAt } from "../src/lib/rextora/strategy/conditions/structure";
import type { LeafCondition, LeafConditionType } from "../src/lib/rextora/strategy/definition/types";

function candlesFrom(rows: Array<[number, number, number]>): OhlcvCandle[] {
  return rows.map(([high, low, close], index) => ({
    openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1,
    open: close - 0.1,
    high,
    low,
    close,
    volume: 1_000,
  }));
}

const params = {
  pivotLookback: 1,
  minSwingDistancePct: 0,
  confirmationCandles: 0,
  closeConfirmation: true,
  wickInclusion: false,
  atrThresholdMult: 0,
};

function structureCondition(
  type: LeafConditionType,
  overrides: Partial<typeof params> = {},
): LeafCondition {
  const configured = { ...params, ...overrides };
  return {
    id: `structure-${type}`,
    type,
    category: "structure",
    enabled: true,
    parameters: {
      pivot_lookback: configured.pivotLookback,
      min_swing_distance_pct: configured.minSwingDistancePct,
      confirmation_candles: configured.confirmationCandles,
      close_confirmation: configured.closeConfirmation,
      wick_inclusion: configured.wickInclusion,
      atr_threshold_mult: configured.atrThresholdMult,
    },
    comparison: "true",
    value: true,
    validationStatus: "ok",
  };
}

describe("break-of-structure latest confirmed swing semantics", () => {
  it("uses close confirmation when both close and wick options are stored true", () => {
    const bullishCandles = candlesFrom([
      [96, 92, 94],
      [98, 90, 94],
      [100, 92, 99],
      [97, 95, 96],
      [110, 96, 108],
      [108, 95, 98],
      [105, 97, 104],
      [111, 99, 109],
    ]);
    const bearishCandles = candlesFrom([
      [108, 100, 104],
      [110, 95, 105],
      [107, 100, 103],
      [106, 90, 92],
      [109, 94, 100],
      [104, 85, 89],
      [103, 88, 89],
      [102, 84, 86],
    ]);
    const withCloseAndWick = { ...params, closeConfirmation: true, wickInclusion: true };

    expect(detectStructureAt(bullishCandles, 7, bullishCandles.map(() => 1), "break_of_structure", withCloseAndWick)).toBe(false);
    expect(detectStructureAt(bearishCandles, 7, bearishCandles.map(() => 1), "break_of_structure", withCloseAndWick)).toBe(false);
    expect(detectStructureAt(bullishCandles, 7, bullishCandles.map(() => 1), "break_of_structure", {
      ...withCloseAndWick,
      closeConfirmation: false,
    })).toBe(true);
    expect(detectStructureAt(bearishCandles, 7, bearishCandles.map(() => 1), "break_of_structure", {
      ...withCloseAndWick,
      closeConfirmation: false,
    })).toBe(true);
  });

  it("does not call a bullish BOS while price is below the latest confirmed swing high", () => {
    const candles = candlesFrom([
      [96, 92, 94],
      [98, 90, 94],
      [100, 92, 99],
      [97, 95, 96],
      [110, 96, 108],
      [108, 95, 98],
      [105, 97, 104],
      [111, 99, 109],
    ]);
    const atr = candles.map(() => 1);

    expect(detectStructureAt(candles, 6, atr, "break_of_structure", params)).toBe(false);
    expect(detectStructureAt(candles, 7, atr, "break_of_structure", params)).toBe(false);
    expect(detectStructureAt(candles, 7, atr, "break_of_structure", {
      ...params,
      closeConfirmation: false,
      wickInclusion: true,
    })).toBe(true);
    expect(evaluateConditionNode(structureCondition("break_of_structure"), { candles, bar: 7 })).toBe(false);
    expect(evaluateConditionNode(structureCondition("break_of_structure", {
      closeConfirmation: false,
      wickInclusion: true,
    }), { candles, bar: 7 })).toBe(true);
  });

  it("does not call a bearish BOS while price is above the latest confirmed swing low", () => {
    const candles = candlesFrom([
      [108, 100, 104],
      [110, 95, 105],
      [107, 100, 103],
      [106, 90, 92],
      [109, 94, 100],
      [104, 85, 89],
      [103, 88, 89],
      [102, 84, 86],
    ]);
    const atr = candles.map(() => 1);

    expect(detectStructureAt(candles, 6, atr, "break_of_structure", params)).toBe(false);
    expect(detectStructureAt(candles, 7, atr, "break_of_structure", params)).toBe(false);
    expect(detectStructureAt(candles, 7, atr, "break_of_structure", {
      ...params,
      closeConfirmation: false,
      wickInclusion: true,
    })).toBe(true);
    expect(evaluateConditionNode(structureCondition("break_of_structure"), { candles, bar: 7 })).toBe(false);
    expect(evaluateConditionNode(structureCondition("break_of_structure", {
      closeConfirmation: false,
      wickInclusion: true,
    }), { candles, bar: 7 })).toBe(true);
  });

  it("requires the crossed BOS swing to meet the configured percentage or ATR distance threshold", () => {
    const candles = candlesFrom([
      [96, 92, 94],
      [98, 90, 94],
      [100, 92, 99],
      [97, 95, 96],
      [110, 96, 108],
      [108, 95, 98],
      [105, 97, 104],
      [111, 99, 109],
    ]);
    const atr = candles.map(() => 1);
    const wickBreak = { ...params, closeConfirmation: false, wickInclusion: true };

    expect(detectStructureAt(candles, 7, atr, "break_of_structure", wickBreak)).toBe(true);
    expect(detectStructureAt(candles, 7, atr, "break_of_structure", {
      ...wickBreak,
      minSwingDistancePct: 20,
      atrThresholdMult: 100,
    })).toBe(false);
    expect(detectStructureAt(candles, 7, atr, "break_of_structure", {
      ...wickBreak,
      minSwingDistancePct: 20,
      atrThresholdMult: 0.5,
    })).toBe(true);
    expect(evaluateConditionNode(structureCondition("break_of_structure", {
      closeConfirmation: false,
      wickInclusion: true,
      minSwingDistancePct: 20,
      atrThresholdMult: 100,
    }), { candles, bar: 7 })).toBe(false);
  });
});

describe("change-of-character confirmed reversal semantics", () => {
  it("confirms bullish-to-bearish change only after the lower-low pivot is confirmed", () => {
    const candles = candlesFrom([
      [8, 6, 7],
      [9, 4, 5],
      [10, 7, 9],
      [8, 5, 6],
      [12, 7, 11],
      [9, 3, 4],
      [8, 4, 6],
    ]);
    const atr = candles.map(() => 1);

    expect(detectStructureAt(candles.slice(0, 6), 5, atr.slice(0, 6), "change_of_character", params)).toBe(false);
    expect(detectStructureAt(candles, 6, atr, "change_of_character", params)).toBe(true);
  });

  it("confirms bearish-to-bullish change only after the higher-high pivot is confirmed", () => {
    const candles = candlesFrom([
      [10, 6, 8],
      [12, 5, 7],
      [9, 4, 8],
      [10, 6, 7],
      [8, 3, 5],
      [14, 4, 12],
      [11, 5, 9],
    ]);
    const atr = candles.map(() => 1);

    expect(detectStructureAt(candles.slice(0, 6), 5, atr.slice(0, 6), "change_of_character", params)).toBe(false);
    expect(detectStructureAt(candles, 6, atr, "change_of_character", params)).toBe(true);
  });

  it("does not label a lower low as bearish change without a prior bullish swing sequence", () => {
    const candles = candlesFrom([
      [8, 6, 7],
      [9, 4, 5],
      [10, 7, 9],
      [8, 5, 6],
      [9, 7, 8],
      [8, 3, 4],
      [7, 4, 6],
    ]);
    const atr = candles.map(() => 1);

    expect(detectStructureAt(candles, 6, atr, "change_of_character", params)).toBe(false);
  });
});

describe("canonical swing-condition semantics", () => {
  it.each([
    {
      type: "higher_high",
      expected: true,
      contrast: "lower_high",
      rows: [
        [10, 8, 9], [12, 6, 10], [11, 9, 10], [13, 7, 11],
        [12, 10, 11], [14, 8, 12], [13, 11, 12], [12, 9, 11],
      ] as Array<[number, number, number]>,
    },
    {
      type: "lower_high",
      expected: true,
      contrast: "higher_high",
      rows: [
        [16, 8, 12], [14, 6, 10], [15, 9, 12], [13, 7, 10],
        [14, 10, 12], [12, 8, 10], [13, 11, 12], [14, 9, 12],
      ] as Array<[number, number, number]>,
    },
    {
      type: "higher_low",
      expected: true,
      contrast: "lower_low",
      rows: [
        [10, 8, 9], [12, 6, 10], [11, 9, 10], [13, 7, 11],
        [12, 10, 11], [14, 8, 12], [13, 11, 12], [12, 9, 11],
      ] as Array<[number, number, number]>,
    },
    {
      type: "lower_low",
      expected: true,
      contrast: "higher_low",
      rows: [
        [10, 8, 9], [12, 10, 11], [11, 7, 9], [13, 11, 12],
        [12, 6, 8], [14, 12, 13], [13, 5, 7], [12, 9, 11],
      ] as Array<[number, number, number]>,
    },
  ] as const)("evaluates $type from confirmed pivots and ignores future candles", ({ type, expected, contrast, rows }) => {
    const candles = candlesFrom([...rows]);
    const futureExtended = candlesFrom([
      ...rows,
      [1_000, 1, 500],
      [900, 2, 450],
    ]);
    const bar = rows.length - 1;

    expect(evaluateConditionNode(structureCondition(type), { candles, bar })).toBe(expected);
    expect(evaluateConditionNode(structureCondition(contrast), { candles, bar })).toBe(false);
    expect(evaluateConditionNode(structureCondition(type), { candles: futureExtended, bar })).toBe(expected);
  });
});
