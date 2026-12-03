import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateBuilderSignal, evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { detectSupportResistance, type SrParams } from "../src/lib/rextora/strategy/conditions/supportResistance";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import {
  defaultDefinition,
  validateCanonicalDefinition,
} from "../src/lib/rextora/strategy/definition/validator";

function candlesFrom(rows: Array<[number, number, number, number]>): OhlcvCandle[] {
  return rows.map(([open, high, low, close], index) => ({
    openTime: index * 60_000,
    closeTime: (index + 1) * 60_000 - 1,
    open,
    high,
    low,
    close,
    volume: 1_000,
  }));
}

const params: SrParams = {
  lookback: 4,
  minTouches: 1,
  tolerancePct: 0.5,
  zoneWidthPct: 0.2,
  volumeConfirmation: false,
  breakoutConfirmation: false,
  maxAgeBars: 100,
};

describe("support/resistance flip sequence semantics", () => {
  it("recognizes a resistance break on a prior completed candle followed by a distinct retest", () => {
    const candles = candlesFrom([
      [95, 96, 94, 95],
      [95, 96, 94, 95],
      [95, 100, 90, 95],
      [95, 99, 91, 95],
      [95, 98, 92, 95],
      [101, 103, 100.5, 102],
      [100.4, 101, 100, 100.5],
    ]);

    expect(detectSupportResistance(candles, 6, "sr_flip", params)).toMatchObject({
      hit: true,
      zone: { kind: "support", price: 100, createdAt: 2 },
    });
    expect(detectSupportResistance(candles, 6, "sr_flip", { ...params, maxAgeBars: 3 }).hit).toBe(false);

    expect(evaluateConditionNode({
      id: "sr-flip-owner-contract",
      type: "sr_flip",
      category: "support_resistance",
      enabled: true,
      parameters: {
        lookback: params.lookback,
        min_touches: params.minTouches,
        tolerance_pct: params.tolerancePct,
        zone_width_pct: params.zoneWidthPct,
        volume_confirmation: params.volumeConfirmation,
        breakout_confirmation: params.breakoutConfirmation,
        max_age_bars: params.maxAgeBars,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    }, { candles, bar: 6 })).toBe(true);
  });

  it("recognizes a support break on a prior completed candle followed by a distinct retest", () => {
    const candles = candlesFrom([
      [95, 96, 94, 95],
      [95, 96, 94, 95],
      [95, 100, 90, 95],
      [95, 99, 91, 95],
      [95, 98, 92, 95],
      [89, 90, 87, 88],
      [89.5, 90, 88.8, 89.5],
    ]);

    expect(detectSupportResistance(candles, 6, "sr_flip", params)).toMatchObject({
      hit: true,
      zone: { kind: "resistance", price: 90, createdAt: 2 },
    });
  });

  it("does not infer break-then-retest ordering from one ambiguous candle", () => {
    const candles = candlesFrom([
      [95, 96, 94, 95],
      [95, 96, 94, 95],
      [95, 100, 90, 95],
      [95, 99, 91, 95],
      [95, 98, 92, 95],
      [100.2, 102, 100, 101],
    ]);

    expect(detectSupportResistance(candles, 5, "sr_flip", params)).toMatchObject({ hit: false });
  });

  it("does not infer a support break and retest from one ambiguous candle", () => {
    const candles = candlesFrom([
      [95, 96, 94, 95],
      [95, 96, 94, 95],
      [95, 100, 90, 95],
      [95, 99, 91, 95],
      [95, 98, 92, 95],
      [89.5, 90, 88.8, 89.5],
    ]);

    expect(detectSupportResistance(candles, 5, "sr_flip", params)).toMatchObject({ hit: false });
  });

  it("applies volume confirmation to the distinct retest candle", () => {
    const candles = candlesFrom([
      [95, 96, 94, 95],
      [95, 96, 94, 95],
      [95, 100, 90, 95],
      [95, 99, 91, 95],
      [95, 98, 92, 95],
      [101, 103, 100.5, 102],
      [100.4, 101, 100, 100.5],
    ]);
    candles[6] = { ...candles[6]!, volume: 500 };

    expect(detectSupportResistance(candles, 6, "sr_flip", params).hit).toBe(true);
    expect(detectSupportResistance(candles, 6, "sr_flip", {
      ...params,
      volumeConfirmation: true,
    }).hit).toBe(false);
  });

  it.each([
    ["support_zone", "support"],
    ["resistance_zone", "resistance"],
  ] as const)("counts %s touches by tolerance around the zone midpoint", (kind, side) => {
    const candles = side === "support"
      ? candlesFrom([
          [93, 95, 92, 93],
          [93, 95, 92, 93],
          [92, 95, 91, 93],
          [92, 95, 91.5, 93],
          [92, 95, 91.5, 93],
          [93, 95, 92, 93],
          [91.5, 92, 91, 91.5],
        ])
      : candlesFrom([
          [97, 98, 95, 97],
          [97, 98, 95, 97],
          [97, 100, 95, 98],
          [97, 99.5, 95, 98],
          [97, 99.5, 95, 98],
          [97, 98, 95, 97],
          [99.5, 100, 99, 99.5],
        ]);

    expect(detectSupportResistance(candles, 6, kind, {
      ...params,
      minTouches: 3,
      tolerancePct: 0.1,
      zoneWidthPct: 2,
    }).hit).toBe(false);
  });

  it.each([
    ["support_zone", "support"],
    ["resistance_zone", "resistance"],
  ] as const)("selects the strongest nearby pivot cluster for %s instead of a single outlier", (kind, side) => {
    const candles = Array.from({ length: 28 }, (_, index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: side === "support" ? 107 : 93,
      high: side === "support" ? 110 : 95,
      low: side === "support" ? 105 : 90,
      close: side === "support" ? 107 : 94,
      volume: 1_000,
    }));
    if (side === "support") {
      candles[5] = { ...candles[5]!, low: 100 };
      candles[12] = { ...candles[12]!, low: 100.1 };
      candles[19] = { ...candles[19]!, low: 90 };
      candles[22] = { ...candles[22]!, high: 104, low: 100.05, close: 102 };
    } else {
      candles[5] = { ...candles[5]!, high: 100 };
      candles[12] = { ...candles[12]!, high: 100.1 };
      candles[19] = { ...candles[19]!, high: 110 };
      candles[22] = { ...candles[22]!, high: 100.05, low: 93, close: 99 };
    }

    const clusterParams = {
      ...params,
      lookback: 20,
      minTouches: 3,
      tolerancePct: 0.2,
      zoneWidthPct: 0.2,
    };
    expect(detectSupportResistance(candles, 22, kind, clusterParams)).toMatchObject({
      hit: true,
      zone: {
        kind: side,
        price: 100.05,
        touches: 3,
        createdAt: 5,
      },
    });
    const condition = {
      id: `${kind}-canonical-evaluator`,
      type: kind,
      category: "support_resistance" as const,
      enabled: true,
      parameters: {
        lookback: clusterParams.lookback,
        min_touches: clusterParams.minTouches,
        tolerance_pct: clusterParams.tolerancePct,
        zone_width_pct: clusterParams.zoneWidthPct,
        volume_confirmation: clusterParams.volumeConfirmation,
        breakout_confirmation: clusterParams.breakoutConfirmation,
        max_age_bars: clusterParams.maxAgeBars,
      },
      comparison: "true" as const,
      value: true,
      validationStatus: "ok" as const,
    };
    expect(evaluateConditionNode(condition, { candles, bar: 22 })).toBe(true);
    expect(evaluateConditionNode({
      ...condition,
      parameters: { ...condition.parameters, max_age_bars: 1 },
    }, { candles, bar: 22 })).toBe(false);
  });

  it("checks each historical touch against the volume average available at that touch", () => {
    const candles = Array.from({ length: 28 }, () => ({
      openTime: 0,
      closeTime: 59_999,
      open: 107,
      high: 110,
      low: 105,
      close: 107,
      volume: 1_000,
    }));
    candles.forEach((candle, index) => {
      candle.openTime = index * 60_000;
      candle.closeTime = (index + 1) * 60_000 - 1;
    });
    candles[5] = { ...candles[5]!, low: 100, volume: 1_500 };
    candles[12] = { ...candles[12]!, low: 100.1, volume: 2_000 };
    candles[19] = { ...candles[19]!, low: 90 };
    candles[20] = { ...candles[20]!, volume: 20_000 };
    candles[22] = { ...candles[22]!, high: 104, low: 100.05, close: 102, volume: 3_000 };

    const volumeConfirmedParams = {
      ...params,
      lookback: 20,
      minTouches: 3,
      tolerancePct: 0.2,
      zoneWidthPct: 0.2,
      volumeConfirmation: true,
    };

    expect(detectSupportResistance(candles, 22, "support_zone", volumeConfirmedParams)).toMatchObject({
      hit: true,
      zone: { price: 100.05, touches: 3 },
    });
    expect(evaluateConditionNode({
      id: "support-volume-confirmation-contract",
      type: "support_zone",
      category: "support_resistance",
      enabled: true,
      parameters: {
        lookback: volumeConfirmedParams.lookback,
        min_touches: volumeConfirmedParams.minTouches,
        tolerance_pct: volumeConfirmedParams.tolerancePct,
        zone_width_pct: volumeConfirmedParams.zoneWidthPct,
        volume_confirmation: volumeConfirmedParams.volumeConfirmation,
        breakout_confirmation: volumeConfirmedParams.breakoutConfirmation,
        max_age_bars: volumeConfirmedParams.maxAgeBars,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    }, { candles, bar: 22 })).toBe(true);

    const definition = defaultDefinition({
      strategyId: "support-volume-confirmation-backtest-test",
      strategyName: "S/R per-touch volume confirmation fixture",
    });
    definition.entryConditions.long.children = [{
      id: "support-volume-confirmation-backtest-condition",
      type: "support_zone",
      category: "support_resistance",
      enabled: true,
      parameters: {
        lookback: volumeConfirmedParams.lookback,
        min_touches: volumeConfirmedParams.minTouches,
        tolerance_pct: volumeConfirmedParams.tolerancePct,
        zone_width_pct: volumeConfirmedParams.zoneWidthPct,
        volume_confirmation: volumeConfirmedParams.volumeConfirmation,
        breakout_confirmation: volumeConfirmedParams.breakoutConfirmation,
        max_age_bars: volumeConfirmedParams.maxAgeBars,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    }];
    definition.risk.maxHoldBars = 1;

    const backtestCandles = candlesFrom(
      Array.from({ length: 40 }, () => [107, 110, 105, 107] as [number, number, number, number]),
    );
    backtestCandles[15] = { ...backtestCandles[15]!, low: 100, volume: 1_500 };
    backtestCandles[22] = { ...backtestCandles[22]!, low: 100.1, volume: 2_000 };
    backtestCandles[29] = { ...backtestCandles[29]!, volume: 20_000 };
    backtestCandles[30] = {
      ...backtestCandles[30]!, open: 102, high: 104, low: 100.05, close: 102, volume: 3_000,
    };
    expect(evaluateConditionNode(definition.entryConditions.long.children[0]!, {
      candles: backtestCandles.slice(0, 31),
      bar: 30,
    })).toBe(true);

    const backtest = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles: backtestCandles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applyFunding: false,
      applySpread: false,
    });
    expect(backtest.trades.some((trade) =>
      trade.entryBar === 30 && trade.signalType === "CONDITION_BUILDER",
    )).toBe(true);
  });

  it("requires volume confirmation on the current non-breakout retest", () => {
    const candles = Array.from({ length: 40 }, (_, index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: 107,
      high: 110,
      low: 105,
      close: 107,
      volume: 1_000,
    }));
    candles[15] = { ...candles[15]!, low: 100, volume: 1_500 };
    candles[22] = { ...candles[22]!, low: 100.1, volume: 2_000 };
    candles[29] = { ...candles[29]!, low: 100.2, volume: 1_200 };
    candles[30] = {
      ...candles[30]!, open: 102, high: 104, low: 100.05, close: 102, volume: 1,
    };

    const condition = {
      id: "support-current-volume-confirmation",
      type: "support_zone",
      category: "support_resistance" as const,
      enabled: true,
      parameters: {
        lookback: 20,
        min_touches: 2,
        tolerance_pct: 0.2,
        zone_width_pct: 0.2,
        volume_confirmation: true,
        breakout_confirmation: false,
        max_age_bars: 100,
      },
      comparison: "true" as const,
      value: true,
      validationStatus: "ok" as const,
    };
    const detectorParams: SrParams = {
      lookback: 20,
      minTouches: 2,
      tolerancePct: 0.2,
      zoneWidthPct: 0.2,
      volumeConfirmation: true,
      breakoutConfirmation: false,
      maxAgeBars: 100,
    };

    expect(detectSupportResistance(candles, 30, "support_zone", detectorParams).hit).toBe(false);
    expect(evaluateConditionNode(condition, { candles, bar: 30 })).toBe(false);
    expect(detectSupportResistance(candles, 30, "support_zone", {
      ...detectorParams,
      volumeConfirmation: false,
    }).hit).toBe(true);

    const definition = defaultDefinition({
      strategyId: "support-current-volume-confirmation-backtest",
      strategyName: "S/R current retest volume confirmation",
    });
    definition.entryConditions.long.children = [condition];
    definition.risk.maxHoldBars = 1;
    const backtestInput = {
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applyFunding: false,
      applySpread: false,
    };
    expect(runConditionBuilderBacktest(backtestInput).trades.some((trade) =>
      trade.entryBar === 30,
    )).toBe(false);
    const withoutVolumeGate = {
      ...definition,
      entryConditions: {
        ...definition.entryConditions,
        long: {
          ...definition.entryConditions.long,
          children: [{
            ...condition,
            parameters: { ...condition.parameters, volume_confirmation: false },
          }],
        },
      },
    };
    expect(evaluateBuilderSignal(withoutVolumeGate, { candles, bar: 30 })).toBe("LONG");
    expect(runConditionBuilderBacktest({
      ...backtestInput,
      def: withoutVolumeGate,
    }).trades.some((trade) => trade.entryBar === 30)).toBe(true);
  });

  it("requires volume confirmation on a resistance-zone retest through canonical Backtest", () => {
    const candles = Array.from({ length: 40 }, (_, index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: 103,
      high: 105,
      low: 100,
      close: 103,
      volume: 1_000,
    }));
    candles[15] = { ...candles[15]!, high: 110, volume: 1_500 };
    candles[22] = { ...candles[22]!, high: 109.9, volume: 2_000 };
    candles[29] = { ...candles[29]!, high: 109.8, volume: 1_200 };
    candles[30] = {
      ...candles[30]!, open: 108, high: 109.95, low: 106, close: 108, volume: 1,
    };

    const condition = {
      id: "resistance-current-volume-confirmation",
      type: "resistance_zone" as const,
      category: "support_resistance" as const,
      enabled: true,
      parameters: {
        lookback: 20,
        min_touches: 2,
        tolerance_pct: 0.2,
        zone_width_pct: 0.2,
        volume_confirmation: true,
        breakout_confirmation: false,
        max_age_bars: 100,
      },
      comparison: "true" as const,
      value: true,
      validationStatus: "ok" as const,
    };
    const definition = defaultDefinition({
      strategyId: "resistance-current-volume-confirmation-backtest",
      strategyName: "Resistance retest volume confirmation",
    });
    definition.entryConditions.long.children = [condition];
    definition.risk.maxHoldBars = 1;

    expect(evaluateConditionNode(condition, { candles, bar: 30 })).toBe(false);
    expect(evaluateBuilderSignal(definition, { candles, bar: 30 })).toBe("FLAT");
    const backtestInput = {
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applyFunding: false,
      applySpread: false,
    };
    expect(runConditionBuilderBacktest(backtestInput).trades.some((trade) => trade.entryBar === 30)).toBe(false);

    const withoutVolumeGate = {
      ...definition,
      entryConditions: {
        ...definition.entryConditions,
        long: {
          ...definition.entryConditions.long,
          children: [{
            ...condition,
            parameters: { ...condition.parameters, volume_confirmation: false },
          }],
        },
      },
    };
    expect(evaluateBuilderSignal(withoutVolumeGate, { candles, bar: 30 })).toBe("LONG");
    expect(runConditionBuilderBacktest({
      ...backtestInput,
      def: withoutVolumeGate,
    }).trades.some((trade) => trade.entryBar === 30)).toBe(true);
  });

  it("executes the verified flip through the canonical condition Backtest engine", () => {
    const rows = Array.from({ length: 40 }, () => [95, 100, 90, 95] as [number, number, number, number]);
    rows[25] = [101, 103, 100.5, 102];
    rows[26] = [100.4, 101, 100, 100.5];
    const candles = candlesFrom(rows);
    const definition = defaultDefinition({
      strategyId: "sr-flip-backtest-test",
      strategyName: "S/R flip Backtest fixture",
    });
    definition.entryConditions.long.children = [{
      id: "sr-flip-backtest-condition",
      type: "sr_flip",
      category: "support_resistance",
      enabled: true,
      parameters: {
        lookback: params.lookback,
        min_touches: params.minTouches,
        tolerance_pct: params.tolerancePct,
        zone_width_pct: params.zoneWidthPct,
        volume_confirmation: false,
        breakout_confirmation: false,
        max_age_bars: params.maxAgeBars,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    }];
    definition.risk.maxHoldBars = 1;

    const result = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applyFunding: false,
      applySpread: false,
    });

    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades.every((trade) => trade.signalType === "CONDITION_BUILDER")).toBe(true);
  });
});

describe("repeated-touch zone semantics", () => {
  it("detects a clustered support retest through the canonical evaluator without reading future bars", () => {
    const rows = Array.from({ length: 28 }, () => [105, 110, 100, 105] as [number, number, number, number]);
    for (const index of [7, 14, 21]) rows[index] = [100, 105, 95, 96];
    rows[25] = [96, 100, 95.05, 96];
    const candles = candlesFrom(rows);
    const condition = {
      id: "repeated-touch-support",
      type: "repeated_touch_zone" as const,
      category: "support_resistance" as const,
      enabled: true,
      parameters: {
        lookback: 22,
        min_touches: 3,
        tolerance_pct: 0.2,
        zone_width_pct: 0.2,
        volume_confirmation: false,
        breakout_confirmation: false,
        max_age_bars: 100,
      },
      comparison: "true" as const,
      value: true,
      validationStatus: "ok" as const,
    };

    expect(detectSupportResistance(candles, 25, "repeated_touch_zone", {
      lookback: 22,
      minTouches: 3,
      tolerancePct: 0.2,
      zoneWidthPct: 0.2,
      volumeConfirmation: false,
      breakoutConfirmation: false,
      maxAgeBars: 100,
    })).toMatchObject({
      hit: true,
      zone: { kind: "support", price: 95, touches: 4, createdAt: 7 },
    });
    expect(evaluateConditionNode(condition, { candles, bar: 25 })).toBe(true);
    expect(evaluateConditionNode(condition, {
      candles: [
        ...candles,
        { ...candles[26]!, high: 1_000, low: 1, close: 500 },
        { ...candles[27]!, high: 900, low: 2, close: 450 },
      ],
      bar: 25,
    })).toBe(true);
    const detectorParams: SrParams = {
      lookback: 22,
      minTouches: 3,
      tolerancePct: 0.2,
      zoneWidthPct: 0.2,
      volumeConfirmation: false,
      breakoutConfirmation: false,
      maxAgeBars: 18,
    };
    expect(detectSupportResistance(candles, 25, "repeated_touch_zone", detectorParams)).toMatchObject({
      hit: true,
      zone: { createdAt: 7, touches: 4 },
    });
    expect(detectSupportResistance(candles, 25, "repeated_touch_zone", {
      ...detectorParams,
      maxAgeBars: 17,
    })).toMatchObject({ hit: false, zone: null });
    expect(evaluateConditionNode(condition, { candles, bar: 25 })).toBe(true);
    expect(evaluateConditionNode({
      ...condition,
      parameters: { ...condition.parameters, max_age_bars: 18 },
    }, { candles, bar: 25 })).toBe(true);
    expect(evaluateConditionNode({
      ...condition,
      parameters: { ...condition.parameters, max_age_bars: 17 },
    }, { candles, bar: 25 })).toBe(false);
    expect(evaluateConditionNode({
      ...condition,
      parameters: { ...condition.parameters, min_touches: 5 },
    }, { candles, bar: 25 })).toBe(false);
  });
});

describe("support-zone breakout confirmation semantics", () => {
  it("requires a close beyond the confirmed support zone and ignores future candles", () => {
    const rows = Array.from({ length: 28 }, () => [107, 110, 105, 107] as [number, number, number, number]);
    rows[5] = [101, 102, 100, 101];
    rows[12] = [101, 102, 100.1, 101];
    rows[19] = [90, 93, 89, 90];
    rows[22] = [100.2, 101, 99.9, 100.2];
    const candles = candlesFrom(rows);
    const detectorParams: SrParams = {
      lookback: 20,
      minTouches: 2,
      tolerancePct: 0.2,
      zoneWidthPct: 0.2,
      volumeConfirmation: false,
      breakoutConfirmation: true,
      maxAgeBars: 100,
    };
    const condition = {
      id: "support-zone-breakout-confirmation",
      type: "support_zone" as const,
      category: "support_resistance" as const,
      enabled: true,
      parameters: {
        lookback: detectorParams.lookback,
        min_touches: detectorParams.minTouches,
        tolerance_pct: detectorParams.tolerancePct,
        zone_width_pct: detectorParams.zoneWidthPct,
        volume_confirmation: detectorParams.volumeConfirmation,
        breakout_confirmation: detectorParams.breakoutConfirmation,
        max_age_bars: detectorParams.maxAgeBars,
      },
      comparison: "true" as const,
      value: true,
      validationStatus: "ok" as const,
    };
    const definition = defaultDefinition({
      strategyId: "support-zone-breakout-confirmation-test",
      strategyName: "Support zone breakout confirmation",
    });
    definition.entryConditions.long.children = [condition];

    const ordinaryRetest = detectSupportResistance(candles, 22, "support_zone", {
      ...detectorParams,
      breakoutConfirmation: false,
    });
    expect(ordinaryRetest).toMatchObject({
      hit: true,
      zone: { kind: "support", price: 100.05, touches: 3 },
    });
    expect(detectSupportResistance(candles, 22, "support_zone", detectorParams)).toMatchObject({
      hit: false,
      zone: ordinaryRetest.zone,
    });
    expect(evaluateConditionNode(condition, { candles, bar: 22 })).toBe(false);
    expect(evaluateBuilderSignal(definition, { candles, bar: 22 })).toBe("FLAT");
    expect(validateCanonicalDefinition(definition).ok).toBe(true);

    const breakoutCandles = [...candles];
    breakoutCandles[22] = {
      ...breakoutCandles[22]!,
      open: ordinaryRetest.zone!.low + 0.2,
      high: ordinaryRetest.zone!.low + 0.4,
      low: ordinaryRetest.zone!.low - 0.5,
      close: ordinaryRetest.zone!.low - 0.001,
    };
    expect(breakoutCandles[22]!.close).toBeLessThan(ordinaryRetest.zone!.low);
    expect(detectSupportResistance(breakoutCandles, 22, "support_zone", detectorParams).hit).toBe(true);
    expect(evaluateConditionNode(condition, { candles: breakoutCandles, bar: 22 })).toBe(true);
    expect(evaluateBuilderSignal(definition, { candles: breakoutCandles, bar: 22 })).toBe("LONG");

    definition.risk.maxHoldBars = 1;
    const prefix = candlesFrom(Array.from(
      { length: 8 },
      () => [107, 110, 105, 107] as [number, number, number, number],
    ));
    const backtestCandles = [
      ...prefix,
      ...candles.map((row) => ({
        ...row,
        openTime: row.openTime + 8 * 60_000,
        closeTime: row.closeTime + 8 * 60_000,
      })),
    ];
    expect(evaluateBuilderSignal(definition, { candles: backtestCandles, bar: 30 })).toBe("FLAT");
    const backtestInput = {
      def: definition,
      symbol: "BTCUSDT",
      candles: backtestCandles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applyFunding: false,
      applySpread: false,
    };
    const ordinaryBacktest = runConditionBuilderBacktest(backtestInput);
    expect(ordinaryBacktest.trades.some((trade) => trade.entryBar === 30)).toBe(false);

    const confirmedBacktestCandles = [...backtestCandles];
    confirmedBacktestCandles[30] = {
      ...confirmedBacktestCandles[30]!,
      open: breakoutCandles[22]!.open,
      high: breakoutCandles[22]!.high,
      low: breakoutCandles[22]!.low,
      close: breakoutCandles[22]!.close,
    };
    expect(evaluateBuilderSignal(definition, {
      candles: confirmedBacktestCandles,
      bar: 30,
    })).toBe("LONG");
    const confirmedBacktest = runConditionBuilderBacktest({
      ...backtestInput,
      candles: confirmedBacktestCandles,
    });
    expect(confirmedBacktest.trades.some((trade) =>
      trade.entryBar === 30 && trade.signalType === "CONDITION_BUILDER",
    )).toBe(true);

    const futureExtended = [
      ...breakoutCandles,
      { ...breakoutCandles[26]!, high: 1_000, low: 1, close: 500 },
      { ...breakoutCandles[27]!, high: 900, low: 2, close: 450 },
    ];
    expect(evaluateConditionNode(condition, { candles: futureExtended, bar: 22 })).toBe(true);
    expect(evaluateBuilderSignal(definition, { candles: futureExtended, bar: 22 })).toBe("LONG");
  });

  it("requires a close above the confirmed resistance zone before canonical Backtest entry", () => {
    const rows = Array.from({ length: 28 }, () => [95, 96, 94, 95] as [number, number, number, number]);
    rows[5] = [99, 100, 98, 99];
    rows[12] = [99, 100, 98.1, 99];
    rows[19] = [95, 97, 94, 95];
    rows[22] = [100, 100.1, 99, 99.9];
    const candles = candlesFrom(rows);
    const condition = {
      id: "resistance-zone-breakout-confirmation",
      type: "resistance_zone" as const,
      category: "support_resistance" as const,
      enabled: true,
      parameters: {
        lookback: 20,
        min_touches: 2,
        tolerance_pct: 0.2,
        zone_width_pct: 0.2,
        volume_confirmation: false,
        breakout_confirmation: true,
        max_age_bars: 100,
      },
      comparison: "true" as const,
      value: true,
      validationStatus: "ok" as const,
    };
    const definition = defaultDefinition({
      strategyId: "resistance-zone-breakout-backtest",
      strategyName: "Resistance zone breakout Backtest",
    });
    definition.entryConditions.long.children = [condition];
    definition.risk.maxHoldBars = 1;

    const ordinarySignal = detectSupportResistance(candles, 22, "resistance_zone", {
      lookback: 20,
      minTouches: 2,
      tolerancePct: 0.2,
      zoneWidthPct: 0.2,
      volumeConfirmation: false,
      breakoutConfirmation: true,
      maxAgeBars: 100,
    });
    expect(ordinarySignal.hit).toBe(false);
    expect(evaluateBuilderSignal(definition, { candles, bar: 22 })).toBe("FLAT");

    const confirmedCandles = [...candles];
    confirmedCandles[22] = {
      ...confirmedCandles[22]!,
      open: ordinarySignal.zone!.high + 0.1,
      high: ordinarySignal.zone!.high + 0.4,
      low: ordinarySignal.zone!.high - 0.1,
      close: ordinarySignal.zone!.high + 0.2,
    };
    expect(evaluateBuilderSignal(definition, { candles: confirmedCandles, bar: 22 })).toBe("LONG");

    const prefix = candlesFrom(Array.from(
      { length: 8 },
      () => [95, 96, 94, 95] as [number, number, number, number],
    ));
    const backtestCandles = [
      ...prefix,
      ...candles.map((row) => ({
        ...row,
        openTime: row.openTime + 8 * 60_000,
        closeTime: row.closeTime + 8 * 60_000,
      })),
    ];
    const input = {
      def: definition,
      symbol: "BTCUSDT",
      candles: backtestCandles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applyFunding: false,
      applySpread: false,
    };
    expect(runConditionBuilderBacktest(input).trades.some((trade) => trade.entryBar === 30)).toBe(false);

    const breakoutBacktestCandles = [...backtestCandles];
    breakoutBacktestCandles[30] = {
      ...breakoutBacktestCandles[30]!,
      open: confirmedCandles[22]!.open,
      high: confirmedCandles[22]!.high,
      low: confirmedCandles[22]!.low,
      close: confirmedCandles[22]!.close,
    };
    const breakoutBacktest = runConditionBuilderBacktest({
      ...input,
      candles: breakoutBacktestCandles,
    });
    expect(breakoutBacktest.trades.some((trade) =>
      trade.entryBar === 30 && trade.signalType === "CONDITION_BUILDER",
    )).toBe(true);
  });
});

describe("previous-high/low canonical evaluator semantics", () => {
  it.each([
    ["previous_high", "high"],
    ["previous_low", "low"],
  ] as const)("evaluates %s at the actual source level and respects source age", (type, side) => {
    const closes = [100, 101, 102, 103, 104, 103, 102, 103, 104, 104.8];
    const candles = closes.map((close, index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: close,
      high: close + 0.1,
      low: close - 0.1,
      close,
      volume: 100,
    }));
    candles[3] = { ...candles[3]!, open: 104, high: 105, low: 95, close: 104 };
    candles[9] = side === "high"
      ? { ...candles[9]!, open: 104.8, high: 105, low: 104.7, close: 104.9 }
      : { ...candles[9]!, open: 95.2, high: 95.3, low: 95, close: 95.2 };
    const makeCondition = (maxAgeBars: number) => ({
      id: `${type}-${maxAgeBars}`,
      type,
      category: "support_resistance" as const,
      enabled: true,
      parameters: {
        lookback: 6,
        min_touches: 1,
        tolerance_pct: 0.2,
        zone_width_pct: 0.3,
        volume_confirmation: false,
        breakout_confirmation: false,
        max_age_bars: maxAgeBars,
      },
      comparison: "true" as const,
      value: true,
      validationStatus: "ok" as const,
    });

    expect(evaluateConditionNode(makeCondition(6), { candles, bar: 9 })).toBe(true);
    expect(evaluateConditionNode(makeCondition(2), { candles, bar: 9 })).toBe(false);
  });
});
