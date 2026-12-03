import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateBuilderSignal, evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";
import { detectTrendLine, type TrendLineParams } from "../src/lib/rextora/strategy/conditions/trendLine";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";

type TrendlineKind = "ascending_trend_line" | "support_trend_line" | "descending_trend_line" | "resistance_trend_line";

const kinds: TrendlineKind[] = [
  "ascending_trend_line",
  "support_trend_line",
  "descending_trend_line",
  "resistance_trend_line",
];

function directionalCandles(direction: "ascending" | "descending"): OhlcvCandle[] {
  const base = direction === "ascending"
    ? { open: 102, high: 105, low: 100, close: 103 }
    : { open: 97, high: 104, low: 95, close: 98 };
  const candles = Array.from({ length: 24 }, (_, index) => ({
    openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1,
    ...base,
    volume: 1_000,
  }));
  if (direction === "ascending") {
    candles[5] = { ...candles[5]!, low: 90 };
    candles[12] = { ...candles[12]!, low: 95 };
    candles[19] = { ...candles[19]!, low: 100 };
  } else {
    candles[5] = { ...candles[5]!, high: 110 };
    candles[12] = { ...candles[12]!, high: 105 };
    candles[19] = { ...candles[19]!, high: 100 };
  }
  return candles;
}

const params: TrendLineParams = {
  minPivotCount: 2,
  minTouchCount: 3,
  slopeMin: 0.5,
  slopeMax: 1,
  tolerancePct: 0.01,
  breakoutByClose: false,
  breakoutByWick: false,
  confirmationCandles: 0,
  retestRequired: false,
  maxAgeBars: 30,
};

describe("canonical trendline direction semantics", () => {
  it.each(kinds)("enforces the authored minimum pivot count through detection and canonical evaluation for %s", (conditionType) => {
    const direction = conditionType === "ascending_trend_line" || conditionType === "support_trend_line"
      ? "ascending"
      : "descending";
    const candles = directionalCandles(direction);
    const bar = 20;
    const linePriceAt = 90 + ((bar - 5) / (12 - 5)) * (95 - 90);
    const signalPrice = direction === "ascending" ? linePriceAt : 110 - ((bar - 5) / (12 - 5)) * 5;
    candles[bar] = direction === "ascending"
      ? { ...candles[bar]!, low: signalPrice, open: signalPrice + 1, close: signalPrice + 2, high: signalPrice + 3 }
      : { ...candles[bar]!, high: signalPrice, open: signalPrice - 1, close: signalPrice - 2, low: signalPrice - 3 };

    const condition: LeafCondition = {
      id: `trendline-min-pivot-${conditionType}`,
      type: conditionType,
      category: "trend_line",
      enabled: true,
      parameters: {
        min_pivot_count: 2,
        min_touch_count: 3,
        slope_min: params.slopeMin,
        slope_max: params.slopeMax,
        tolerance_pct: params.tolerancePct,
        breakout_by_close: false,
        breakout_by_wick: false,
        confirmation_candles: 0,
        retest_required: false,
        max_age_bars: params.maxAgeBars,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const definition = defaultDefinition({
      strategyId: `trendline-min-pivot-${conditionType}`,
      strategyName: "Trendline minimum pivot count",
    });
    definition.entryConditions.long.children = [condition];

    expect(detectTrendLine(candles, bar, conditionType, {
      ...params,
      minPivotCount: 2,
    }).hit).toBe(true);
    expect(evaluateConditionNode(condition, { candles, bar })).toBe(true);
    expect(evaluateBuilderSignal(definition, { candles, bar })).toBe("LONG");

    condition.parameters.min_pivot_count = 3;
    expect(validateCanonicalDefinition(definition).ok).toBe(true);
    expect(detectTrendLine(candles, bar, conditionType, {
      ...params,
      minPivotCount: 3,
    }).hit).toBe(false);
    expect(evaluateConditionNode(condition, { candles, bar })).toBe(false);
    expect(evaluateBuilderSignal(definition, { candles, bar })).toBe("FLAT");

    condition.parameters.min_pivot_count = 2;
    condition.parameters.min_touch_count = 4;
    expect(detectTrendLine(candles, bar, conditionType, {
      ...params,
      minTouchCount: 4,
    }).hit).toBe(true);
    expect(evaluateConditionNode(condition, { candles, bar })).toBe(true);
    condition.parameters.min_touch_count = 5;
    expect(detectTrendLine(candles, bar, conditionType, {
      ...params,
      minTouchCount: 5,
    }).hit).toBe(false);
    expect(evaluateConditionNode(condition, { candles, bar })).toBe(false);

    condition.parameters.min_touch_count = 3;
    condition.parameters.slope_min = 0.70;
    condition.parameters.slope_max = 0.8;
    expect(detectTrendLine(candles, bar, conditionType, {
      ...params,
      slopeMin: 0.70,
      slopeMax: 0.8,
    }).hit).toBe(true);
    expect(evaluateConditionNode(condition, { candles, bar })).toBe(true);
    condition.parameters.slope_min = 0.72;
    expect(detectTrendLine(candles, bar, conditionType, {
      ...params,
      slopeMin: 0.72,
      slopeMax: 0.8,
    }).hit).toBe(false);
    expect(evaluateConditionNode(condition, { candles, bar })).toBe(false);
    condition.parameters.slope_min = 0.70;
    condition.parameters.slope_max = 0.71;
    expect(detectTrendLine(candles, bar, conditionType, {
      ...params,
      slopeMin: 0.70,
      slopeMax: 0.71,
    }).hit).toBe(false);
    expect(evaluateConditionNode(condition, { candles, bar })).toBe(false);
  });

  it.each([
    ["ascending_trend_line", "ascending", "ascending"] as const,
    ["support_trend_line", "ascending", "support"] as const,
    ["descending_trend_line", "descending", "descending"] as const,
    ["resistance_trend_line", "descending", "resistance"] as const,
  ])("detects %s only from its documented pivot direction", (conditionType, direction, lineKind) => {
    const candles = directionalCandles(direction);
    const bar = 19;
    const detected = detectTrendLine(candles, bar, conditionType, params);
    expect(detected).toMatchObject({ hit: true, broken: false, line: { kind: lineKind } });

    const opposite = conditionType.includes("ascending") || conditionType === "support_trend_line"
      ? (conditionType === "ascending_trend_line" ? "descending_trend_line" : "resistance_trend_line")
      : (conditionType === "descending_trend_line" ? "ascending_trend_line" : "support_trend_line");
    expect(detectTrendLine(candles, bar, opposite, params)).toMatchObject({ hit: false, line: null });
  });

  it("maps the configured confirmation-candle boundary through validation and Builder evaluation", () => {
    const candles = directionalCandles("ascending");
    const bar = 20;
    const projectedLinePrice = 90 + ((bar - 5) / (12 - 5)) * (95 - 90);
    candles[bar] = {
      ...candles[bar]!,
      open: projectedLinePrice + 1,
      high: projectedLinePrice + 4,
      low: projectedLinePrice,
      close: projectedLinePrice + 2,
    };
    const condition: LeafCondition = {
      id: "trendline-confirmation-boundary",
      type: "support_trend_line",
      category: "trend_line",
      enabled: true,
      parameters: {
        min_pivot_count: params.minPivotCount,
        min_touch_count: params.minTouchCount,
        slope_min: params.slopeMin,
        slope_max: params.slopeMax,
        tolerance_pct: params.tolerancePct,
        breakout_by_close: false,
        breakout_by_wick: false,
        confirmation_candles: 8,
        retest_required: false,
        max_age_bars: params.maxAgeBars,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const definition = defaultDefinition({
      strategyId: "trendline-confirmation-boundary",
      strategyName: "Trendline confirmation boundary",
    });
    definition.entryConditions.long.children = [condition];

    expect(validateCanonicalDefinition(definition).ok).toBe(true);
    expect(detectTrendLine(candles, bar, "support_trend_line", {
      ...params,
      breakoutByClose: false,
      breakoutByWick: false,
      confirmationCandles: 8,
    }).hit).toBe(true);
    expect(evaluateConditionNode(condition, { candles, bar })).toBe(true);
    expect(evaluateBuilderSignal(definition, { candles, bar })).toBe("LONG");

    condition.parameters.confirmation_candles = 9;
    expect(validateCanonicalDefinition(definition).ok).toBe(true);
    expect(detectTrendLine(candles, bar, "support_trend_line", {
      ...params,
      breakoutByClose: false,
      breakoutByWick: false,
      confirmationCandles: 9,
    }).hit).toBe(false);
    expect(evaluateConditionNode(condition, { candles, bar })).toBe(false);
    expect(evaluateBuilderSignal(definition, { candles, bar })).toBe("FLAT");
  });

  it.each([
    ["ascending_trend_line", "ascending"] as const,
    ["support_trend_line", "ascending"] as const,
    ["descending_trend_line", "descending"] as const,
    ["resistance_trend_line", "descending"] as const,
  ])("keeps %s unchanged when candles after the positive signal bar change", (kind, direction) => {
    const candles = directionalCandles(direction);
    const bar = 19;
    const baseline = detectTrendLine(candles, bar, kind, params);
    expect(baseline.hit).toBe(true);
    const futureChanged = candles.map((candle, index) => index <= bar
      ? candle
      : { ...candle, high: candle.high * 3, low: candle.low / 3, close: candle.close * 2 });
    expect(detectTrendLine(futureChanged, bar, kind, params)).toEqual(baseline);
  });

  it.each([
    ["ascending", "support_trend_line", true] as const,
    ["descending", "resistance_trend_line", false] as const,
  ])("recognizes a wick-only prior breakout for %s %s when a retest is required", (direction, kind, isSupport) => {
    const candles = directionalCandles(direction);
    const bar = 19;
    const baseline = detectTrendLine(candles, bar, kind, params);
    expect(baseline.line).not.toBeNull();
    if (!baseline.line) return;

    const linePriceAt = (index: number) => {
      const line = baseline.line!;
      return line.startPrice + ((index - line.startIndex) / (line.endIndex - line.startIndex)) *
        (line.endPrice - line.startPrice);
    };
    const priorLinePrice = linePriceAt(bar - 1);
    const currentLinePrice = linePriceAt(bar);
    const retestCandle = isSupport
      ? {
          ...candles[bar]!,
          open: currentLinePrice - 0.1,
          high: currentLinePrice + 0.1,
          low: currentLinePrice - 0.05,
          close: currentLinePrice - 0.02,
        }
      : {
          ...candles[bar]!,
          open: currentLinePrice - 0.1,
          high: currentLinePrice + 0.05,
          low: currentLinePrice - 0.2,
          close: currentLinePrice + 0.02,
        };
    const retestParams = {
      ...params,
      tolerancePct: 0.1,
      breakoutByClose: false,
      breakoutByWick: true,
      retestRequired: true,
    };
    const canonicalLeaf: LeafCondition = {
      id: `canonical-${kind}`,
      type: kind,
      category: "trend_line",
      enabled: true,
      parameters: {
        min_pivot_count: retestParams.minPivotCount,
        min_touch_count: retestParams.minTouchCount,
        slope_min: retestParams.slopeMin,
        slope_max: retestParams.slopeMax,
        tolerance_pct: retestParams.tolerancePct,
        breakout_by_close: retestParams.breakoutByClose,
        breakout_by_wick: retestParams.breakoutByWick,
        confirmation_candles: retestParams.confirmationCandles,
        retest_required: retestParams.retestRequired,
        max_age_bars: retestParams.maxAgeBars,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const withoutPriorBreak = candles.map((candle, index) => {
      if (index === bar) return retestCandle;
      if (index !== bar - 1) return candle;
      return isSupport
        ? candle
        : {
            ...candle,
            open: priorLinePrice - 0.5,
            high: priorLinePrice - 0.2,
            low: priorLinePrice - 0.8,
            close: priorLinePrice - 0.3,
          };
    });
    expect(detectTrendLine(withoutPriorBreak, bar, kind, retestParams))
      .toMatchObject({ hit: false, broken: true });
    expect(evaluateConditionNode(canonicalLeaf, { candles: withoutPriorBreak, bar })).toBe(false);

    candles[bar - 1] = isSupport
      ? {
          ...candles[bar - 1]!,
          open: priorLinePrice + 0.4,
          high: priorLinePrice + 0.8,
          low: priorLinePrice - 0.05,
          close: priorLinePrice + 0.2,
        }
      : {
          ...candles[bar - 1]!,
          open: priorLinePrice - 0.4,
          high: priorLinePrice + 0.05,
          low: priorLinePrice - 0.8,
          close: priorLinePrice - 0.2,
        };
    candles[bar] = retestCandle;

    expect(detectTrendLine(candles, bar, kind, retestParams))
      .toMatchObject({ hit: true, broken: true });
    expect(evaluateConditionNode(canonicalLeaf, { candles, bar })).toBe(true);
  });

  it.each([
    ["ascending", "support_trend_line", true] as const,
    ["descending", "resistance_trend_line", false] as const,
  ])("requires a previous %s line breakout before an unbroken %s retest", (direction, kind, isSupport) => {
    const candles = directionalCandles(direction);
    const bar = 19;
    const baseline = detectTrendLine(candles, bar, kind, params);
    expect(baseline.line).not.toBeNull();
    if (!baseline.line) return;

    const linePriceAt = (index: number) => {
      const line = baseline.line!;
      return line.startPrice + ((index - line.startIndex) / (line.endIndex - line.startIndex)) *
        (line.endPrice - line.startPrice);
    };
    const priorLinePrice = linePriceAt(bar - 1);
    const retestParams = {
      ...params,
      tolerancePct: 0.1,
      breakoutByClose: false,
      breakoutByWick: true,
      retestRequired: true,
    };
    const canonicalLeaf: LeafCondition = {
      id: `canonical-unbroken-retest-${kind}`,
      type: kind,
      category: "trend_line",
      enabled: true,
      parameters: {
        min_pivot_count: retestParams.minPivotCount,
        min_touch_count: retestParams.minTouchCount,
        slope_min: retestParams.slopeMin,
        slope_max: retestParams.slopeMax,
        tolerance_pct: retestParams.tolerancePct,
        breakout_by_close: retestParams.breakoutByClose,
        breakout_by_wick: retestParams.breakoutByWick,
        confirmation_candles: retestParams.confirmationCandles,
        retest_required: retestParams.retestRequired,
        max_age_bars: retestParams.maxAgeBars,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    const withoutPriorBreak = candles.map((candle, index) => {
      if (index !== bar - 1) return candle;
      return isSupport
        ? candle
        : { ...candle, high: priorLinePrice - 0.1 };
    });

    expect(detectTrendLine(withoutPriorBreak, bar, kind, retestParams))
      .toMatchObject({ hit: false, broken: false });
    expect(evaluateConditionNode(canonicalLeaf, { candles: withoutPriorBreak, bar })).toBe(false);
    const optionalRetestLeaf: LeafCondition = {
      ...canonicalLeaf,
      parameters: { ...canonicalLeaf.parameters, retest_required: false },
    };
    expect(detectTrendLine(withoutPriorBreak, bar, kind, { ...retestParams, retestRequired: false }))
      .toMatchObject({ hit: true, broken: false });
    expect(evaluateConditionNode(optionalRetestLeaf, { candles: withoutPriorBreak, bar })).toBe(true);

    const withPriorBreak = withoutPriorBreak.map((candle, index) => {
      if (index !== bar - 1) return candle;
      return isSupport
        ? { ...candle, low: priorLinePrice - 0.1 }
        : { ...candle, high: priorLinePrice + 0.1 };
    });
    expect(detectTrendLine(withPriorBreak, bar, kind, retestParams))
      .toMatchObject({ hit: true, broken: false });
    expect(evaluateConditionNode(canonicalLeaf, { candles: withPriorBreak, bar })).toBe(true);
  });
});
