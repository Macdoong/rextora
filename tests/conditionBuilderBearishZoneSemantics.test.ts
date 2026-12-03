import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { computeAtrSeries } from "../src/lib/rextora/indicator/indicatorEngine";
import { detectOrderBlocks } from "../src/lib/rextora/strategy/conditions/orderBlock";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

const INTERVAL_MS = 15 * 60_000;

function candlesFrom(rows: Array<[number, number, number, number]>): OhlcvCandle[] {
  return rows.map(([open, high, low, close], index) => ({
    openTime: index * INTERVAL_MS,
    closeTime: (index + 1) * INTERVAL_MS - 1,
    open,
    high,
    low,
    close,
    volume: 1_000,
  }));
}

function zoneCondition(
  type: "bearish_order_block" | "bearish_fvg" | "bullish_order_block" | "bullish_fvg",
  overrides: Record<string, unknown> = {},
): LeafCondition {
  const isOrderBlock = type.endsWith("order_block");
  return {
    id: `condition-${type}`,
    type,
    category: isOrderBlock ? "order_block" : "fvg",
    enabled: true,
    parameters: {
      ...(isOrderBlock
      ? {
          body_only: true,
          atr_period: 1,
          min_impulse_atr_mult: 0,
          min_impulse_pct: 0,
          min_volume_mult: 0,
          max_age_bars: 20,
          mitigation_pct: 50,
          first_touch_only: false,
          retest_allowed: false,
          entry_inside_block: true,
          invalidate_on_close_beyond: true,
        }
        : {
          min_gap_abs: 0,
          min_gap_pct: 0,
          atr_relative_mult: 0,
          partial_fill_pct: 0,
          full_fill_invalidates: false,
          max_age_bars: 20,
          first_touch_only: false,
          entry_inside_gap: true,
          invalidate_on_close_through: false,
        }),
      ...overrides,
    },
    comparison: "true",
    value: true,
    validationStatus: "ok",
  };
}

describe("bearish order-block and fair-value-gap semantics", () => {
  it("matches a bearish OB from bullish source candle, bearish displacement, and bearish retest", () => {
    const candles = candlesFrom([
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [100, 101, 99.8, 100.8],
      [100.8, 100.9, 98.8, 99],
      [99.5, 100.2, 99.3, 100.2],
    ]);

    expect(evaluateConditionNode(zoneCondition("bearish_order_block"), { candles, bar: 6 })).toBe(true);
    expect(evaluateConditionNode(zoneCondition("bullish_order_block"), { candles, bar: 6 })).toBe(false);
  });

  it("matches a bearish three-candle imbalance when price retests the gap from below", () => {
    const candles = candlesFrom([
      [101, 102, 100, 101],
      [100.5, 101, 99, 99.5],
      [98.5, 99, 97.5, 98],
      [97.5, 99.2, 97, 99.1],
    ]);

    expect(evaluateConditionNode(zoneCondition("bearish_fvg"), { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(zoneCondition("bullish_fvg"), { candles, bar: 3 })).toBe(false);
  });

  it("applies the bearish OB age boundary inclusively", () => {
    const candles = candlesFrom([
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [100, 101, 99.8, 100.8],
      [100.8, 100.9, 98.8, 99],
      [99.5, 100.2, 99.3, 100.2],
    ]);

    expect(evaluateConditionNode(zoneCondition("bearish_order_block", { max_age_bars: 2 }), { candles, bar: 6 })).toBe(true);
    expect(evaluateConditionNode(zoneCondition("bearish_order_block", { max_age_bars: 1 }), { candles, bar: 6 })).toBe(false);

    const invalidatedThenRetested = candlesFrom([
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [100, 101, 99.8, 100.8],
      [100.8, 100.9, 98.8, 99],
      [101.2, 102, 100.5, 101.5],
      [100, 100.2, 99.9, 100],
    ]);
    expect(evaluateConditionNode(zoneCondition("bearish_order_block", {
      invalidate_on_close_beyond: true,
      entry_inside_block: false,
    }), { candles: invalidatedThenRetested, bar: 6 })).toBe(false);
    expect(evaluateConditionNode(zoneCondition("bearish_order_block", {
      invalidate_on_close_beyond: false,
      entry_inside_block: false,
    }), { candles: invalidatedThenRetested, bar: 6 })).toBe(true);
  });

  it.each([
    {
      side: "bullish" as const,
      condition: "bullish_order_block" as const,
      rows: [
        [101, 101.3, 100.7, 101],
        [101, 101.3, 100.7, 101],
        [101, 101.3, 100.7, 101],
        [101, 101.3, 100.7, 101],
        [100, 100.2, 99.8, 99.5],
        [99.5, 101, 99.4, 100.5],
        [100, 100.05, 99.6, 99.8],
      ] as Array<[number, number, number, number]>,
    },
    {
      side: "bearish" as const,
      condition: "bearish_order_block" as const,
      rows: [
        [101, 101.3, 100.7, 101],
        [101, 101.3, 100.7, 101],
        [101, 101.3, 100.7, 101],
        [101, 101.3, 100.7, 101],
        [99.5, 100.2, 99.8, 100],
        [100, 100.1, 99, 99.5],
        [100, 100.05, 99.6, 99.8],
      ] as Array<[number, number, number, number]>,
    },
  ])("applies the canonical evaluator's inclusive max-age boundary to $side OB", ({ condition, rows }) => {
    const candles = candlesFrom(rows);

    expect(evaluateConditionNode(zoneCondition(condition, { max_age_bars: 2 }), { candles, bar: 6 })).toBe(true);
    expect(evaluateConditionNode(zoneCondition(condition, { max_age_bars: 1 }), { candles, bar: 6 })).toBe(false);
  });

  it("reports bearish OB source identity and mitigation from the authoritative detector", () => {
    const candles = candlesFrom([
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [100, 101, 99.8, 100.8],
      [100.8, 100.9, 98.8, 99],
      [99.5, 100.2, 99.3, 100.2],
    ]);
    const detectorParams = {
      bodyOnly: true,
      minImpulseAtrMult: 0,
      minImpulsePct: 0,
      minVolumeMult: 0,
      maxAgeBars: 20,
      mitigationPct: 25,
      firstTouchOnly: false,
      retestAllowed: false,
      entryInsideBlock: true,
      invalidateOnCloseBeyond: true,
    };
    const detection = detectOrderBlocks(candles, 6, 1, "bearish", detectorParams);

    expect(detection).toMatchObject({
      hit: true,
      sourceBar: 4,
      impulseBar: 5,
      zone: {
        side: "bearish",
        createdAt: 4,
        touched: true,
        mitigated: true,
      },
    });
    expect(detectOrderBlocks(candles, 6, 1, "bearish", {
      ...detectorParams,
      mitigationPct: 26,
    }).zone?.mitigated).toBe(false);
  });

  it("measures an OB impulse against volume available before that impulse, not at its later retest", () => {
    const candles = candlesFrom([
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [101, 101.3, 100.7, 101],
      [100, 101, 99.8, 100.8],
      [100.8, 100.9, 98.8, 99],
      [100.2, 100.5, 99.9, 100.2],
      [100.3, 100.5, 99.9, 100.4],
    ]);
    candles.forEach((candle, index) => {
      candle.volume = index < 5 ? 10 : index === 5 ? 100 : index === 6 ? 1_000 : 10;
    });

    const detection = detectOrderBlocks(candles, 7, 1, "bearish", {
      bodyOnly: true,
      minImpulseAtrMult: 0,
      minImpulsePct: 0,
      minVolumeMult: 2,
      maxAgeBars: 20,
      mitigationPct: 100,
      firstTouchOnly: false,
      retestAllowed: false,
      entryInsideBlock: true,
      invalidateOnCloseBeyond: false,
    });

    expect(detection).toMatchObject({
      hit: true,
      sourceBar: 4,
      impulseBar: 5,
      measuredValues: { volumeMult: 10 },
    });
  });

  it("applies bearish FVG partial-fill thresholds and close-through invalidation", () => {
    const retest = candlesFrom([
      [101, 102, 100, 101],
      [100.5, 101, 99, 99.5],
      [98.5, 99, 97.5, 98],
      [97.5, 99.2, 97, 99.1],
    ]);
    const shallowFill = { entry_inside_gap: false };
    expect(evaluateConditionNode(zoneCondition("bearish_fvg", { ...shallowFill, partial_fill_pct: 20 }), { candles: retest, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(zoneCondition("bearish_fvg", { ...shallowFill, partial_fill_pct: 21 }), { candles: retest, bar: 3 })).toBe(false);

    const throughThenRetest = candlesFrom([
      [101, 102, 100, 101],
      [100.5, 101, 99, 99.5],
      [98.5, 99, 97.5, 98],
      [99.5, 101, 98, 100.5],
      [99.3, 99.8, 99, 99.5],
    ]);
    expect(evaluateConditionNode(zoneCondition("bearish_fvg", { invalidate_on_close_through: true }), { candles: throughThenRetest, bar: 4 })).toBe(false);
    expect(evaluateConditionNode(zoneCondition("bearish_fvg", { invalidate_on_close_through: false }), { candles: throughThenRetest, bar: 4 })).toBe(true);
  });

  it("invalidates FVGs only when a later close moves beyond the far edge", () => {
    const boundaryCloseThenRetest = candlesFrom([
      [99, 100, 98, 99.5],
      [100, 103, 99, 102],
      [103, 105, 102, 104],
      [100.5, 101.5, 100, 100],
      [100.2, 100.8, 100.1, 100.5],
    ]);
    const beyondEdgeThenRetest = boundaryCloseThenRetest.map((candle) => ({ ...candle }));
    beyondEdgeThenRetest[3] = { ...beyondEdgeThenRetest[3], close: 99.9 };

    const params = {
      full_fill_invalidates: false,
      invalidate_on_close_through: true,
      entry_inside_gap: false,
      partial_fill_pct: 20,
    };
    expect(evaluateConditionNode(zoneCondition("bullish_fvg", params), {
      candles: boundaryCloseThenRetest,
      bar: 4,
    })).toBe(true);
    expect(evaluateConditionNode(zoneCondition("bullish_fvg", params), {
      candles: beyondEdgeThenRetest,
      bar: 4,
    })).toBe(false);

    const bearishBoundaryCloseThenRetest = candlesFrom([
      [103, 104, 102, 103],
      [102, 103, 101, 102],
      [101, 101, 99, 100],
      [101.5, 102, 100.8, 102],
      [101.7, 101.9, 101.2, 101.8],
    ]);
    const bearishBeyondEdgeThenRetest = bearishBoundaryCloseThenRetest.map((candle) => ({ ...candle }));
    bearishBeyondEdgeThenRetest[3] = {
      ...bearishBeyondEdgeThenRetest[3],
      high: 102.2,
      close: 102.1,
    };
    expect(evaluateConditionNode(zoneCondition("bearish_fvg", params), {
      candles: bearishBoundaryCloseThenRetest,
      bar: 4,
    })).toBe(true);
    expect(evaluateConditionNode(zoneCondition("bearish_fvg", params), {
      candles: bearishBeyondEdgeThenRetest,
      bar: 4,
    })).toBe(false);
  });

  it.each([
    {
      type: "bullish_fvg" as const,
      rows: [
        [99, 100, 98, 99.5],
        [100, 103, 99, 102],
        [103, 105, 102, 104],
        [101, 102, 99, 101],
      ],
    },
    {
      type: "bearish_fvg" as const,
      rows: [
        [103, 104, 102, 103],
        [103, 104, 101, 102],
        [101, 100, 97, 98],
        [100, 102, 99, 101],
      ],
    },
  ])("keeps full-fill and close-through controls independent for $type", ({ type, rows }) => {
    const candles = candlesFrom(rows as Array<[number, number, number, number]>);
    const base = { full_fill_invalidates: false, invalidate_on_close_through: false };
    expect(evaluateConditionNode(zoneCondition(type, base), { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(zoneCondition(type, {
      ...base,
      full_fill_invalidates: true,
    }), { candles, bar: 3 })).toBe(false);
    expect(evaluateConditionNode(zoneCondition(type, {
      ...base,
      invalidate_on_close_through: true,
    }), { candles, bar: 3 })).toBe(true);
  });

  it("qualifies a historical FVG against volatility when the gap was created", () => {
    const candles = candlesFrom([
      [99.5, 100, 99.4, 99.8],
      [99.9, 100.2, 99.8, 100.1],
      [100.7, 100.9, 100.7, 100.8],
      [100.8, 120, 100.2, 110],
      [101, 101, 100.2, 100.5],
    ]);

    expect(evaluateConditionNode(zoneCondition("bullish_fvg", {
      atr_period: 1,
      min_gap_abs: 10,
      min_gap_pct: 0.8,
      atr_relative_mult: 0.8,
      partial_fill_pct: 50,
      full_fill_invalidates: false,
      entry_inside_gap: true,
      invalidate_on_close_through: false,
    }), { candles, bar: 4 })).toBe(true);
  });

  it("qualifies a historical OB impulse against volatility when the impulse occurred", () => {
    const candles = candlesFrom([
      [100, 100.1, 99.9, 100],
      [100, 100.1, 99.9, 100],
      [100, 100.1, 99.9, 100],
      [100, 100.1, 99.8, 99.9],
      [99.9, 101.2, 99.8, 101],
      [101, 120, 101.1, 110],
      [99.95, 100.2, 99.9, 99.95],
    ]);

    const atrByBar = computeAtrSeries(
      candles.map((candle) => candle.high),
      candles.map((candle) => candle.low),
      candles.map((candle) => candle.close),
      1,
    );
    expect(atrByBar[6]).toBeGreaterThan(atrByBar[4]!);

    expect(evaluateConditionNode(zoneCondition("bullish_order_block", {
      atr_period: 1,
      min_impulse_atr_mult: 0.7,
      min_impulse_pct: 2,
      min_volume_mult: 0,
      entry_inside_block: true,
      invalidate_on_close_beyond: false,
    }), { candles, bar: 6 })).toBe(true);

    const detector = detectOrderBlocks(candles, 6, atrByBar[6]!, "bullish", {
      bodyOnly: true,
      minImpulseAtrMult: 0.7,
      minImpulsePct: 2,
      minVolumeMult: 0,
      maxAgeBars: 20,
      mitigationPct: 50,
      firstTouchOnly: false,
      retestAllowed: false,
      entryInsideBlock: true,
      invalidateOnCloseBeyond: false,
      institutionalQuality: true,
      minSourceBodyAtrMult: 0.3,
      minZoneHeightAtrMult: 0.3,
      maxZoneHeightAtrMult: 0.4,
    }, atrByBar);
    expect(detector).toMatchObject({
      hit: true,
      sourceBar: 3,
      impulseBar: 4,
      measuredValues: {
        sourceBodyAtrMult: expect.closeTo(1 / 3, 2),
        impulseAtrMult: expect.closeTo(1.1 / 1.4, 2),
        zoneHeightAtrMult: expect.closeTo(1 / 3, 2),
      },
    });
  });

  it.each(["bearish_order_block", "bearish_fvg"] as const)(
    "does not use candles after the evaluation bar to create a %s signal",
    (type) => {
      const base = type === "bearish_order_block"
        ? candlesFrom([
            [101, 101.3, 100.7, 101],
            [101, 101.3, 100.7, 101],
            [101, 101.3, 100.7, 101],
            [101, 101.3, 100.7, 101],
            [100, 101, 99.8, 100.8],
            [100.8, 100.9, 98.8, 99],
            [99.5, 100.2, 99.3, 100.2],
          ])
        : candlesFrom([
            [101, 102, 100, 101],
            [100.5, 101, 99, 99.5],
            [98.5, 99, 97.5, 98],
            [97.5, 99.2, 97, 99.1],
          ]);
      const bar = base.length - 1;
      const extended = [...base, ...candlesFrom([[98.8, 200, 1, 150]]).map((candle) => ({
        ...candle,
        openTime: (bar + 1) * INTERVAL_MS,
        closeTime: (bar + 2) * INTERVAL_MS - 1,
      }))];

      const condition = zoneCondition(type);
      const expected = evaluateConditionNode(condition, { candles: base, bar });
      expect(expected).toBe(true);
      expect(evaluateConditionNode(condition, { candles: extended, bar })).toBe(expected);
    },
  );
});
