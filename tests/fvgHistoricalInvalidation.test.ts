import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { detectFvg } from "../src/lib/rextora/strategy/conditions/fvg";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

const intervalMs = 15 * 60_000;

function candle(
  index: number,
  values: Pick<OhlcvCandle, "open" | "high" | "low" | "close">,
): OhlcvCandle {
  return {
    openTime: index * intervalMs,
    closeTime: (index + 1) * intervalMs - 1,
    ...values,
    volume: 1_000,
  };
}

const invalidatingParams = {
  minGapAbs: 0,
  minGapPct: 0,
  atrRelativeMult: 0,
  partialFillPct: 0,
  fullFillInvalidates: true,
  maxAgeBars: 20,
  firstTouchOnly: false,
  entryInsideGap: true,
  invalidateOnCloseThrough: true,
};

describe("FVG historical close-through invalidation", () => {
  it.each([
    {
      side: "bullish" as const,
      values: [
        { open: 99, high: 100, low: 98, close: 99 },
        { open: 100, high: 103, low: 99, close: 102 },
        { open: 103, high: 105, low: 102, close: 104 },
      ],
    },
    {
      side: "bearish" as const,
      values: [
        { open: 103, high: 104, low: 102, close: 103 },
        { open: 103, high: 104, low: 100, close: 102 },
        { open: 101, high: 100, low: 97, close: 98 },
      ],
    },
  ])("does not treat the $side gap-creation candle as a retest", ({ side, values }) => {
    const candles = values.map((value, index) => candle(index, value));
    const params = {
      ...invalidatingParams,
      partialFillPct: 0,
      fullFillInvalidates: false,
      entryInsideGap: false,
      invalidateOnCloseThrough: false,
    };

    expect(detectFvg(candles, 2, 1, side, params)).toMatchObject({
      hit: false,
      zone: { createdAt: 2, side },
    });
    const condition: LeafCondition = {
      id: `creation-bar-${side}-fvg`,
      type: side === "bullish" ? "bullish_fvg" : "bearish_fvg",
      category: "fvg",
      enabled: true,
      parameters: {
        min_gap_abs: 0,
        min_gap_pct: 0,
        atr_relative_mult: 0,
        partial_fill_pct: 0,
        full_fill_invalidates: false,
        max_age_bars: 20,
        first_touch_only: false,
        entry_inside_gap: false,
        invalidate_on_close_through: false,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    expect(evaluateConditionNode(condition, { candles, bar: 2 })).toBe(false);
  });

  it.each([
    {
      side: "bullish" as const,
      type: "bullish_fvg" as const,
      values: [
        { open: 99.5, high: 100, low: 99, close: 99.5 },
        { open: 100, high: 100.3, low: 99.9, close: 100.1 },
        { open: 100.2, high: 100.5, low: 100.05, close: 100.3 },
      ],
    },
    {
      side: "bearish" as const,
      type: "bearish_fvg" as const,
      values: [
        { open: 100.5, high: 101, low: 100.1, close: 100.5 },
        { open: 100.5, high: 100.8, low: 100.2, close: 100.4 },
        { open: 100.2, high: 100.05, low: 99.8, close: 100 },
      ],
    },
  ])("treats zero absolute threshold as disabled for $side size filters", ({ side, type, values }) => {
    const candles = values.map((value, index) => candle(index, value));
    const params = {
      ...invalidatingParams,
      minGapAbs: 0,
      minGapPct: 1,
      atrRelativeMult: 1,
      partialFillPct: 0,
      fullFillInvalidates: false,
      maxAgeBars: 20,
      firstTouchOnly: false,
      entryInsideGap: false,
      invalidateOnCloseThrough: false,
    };

    expect(detectFvg(candles, 2, 1, side, params)).toEqual({ hit: false, zone: null });

    const canonicalLeaf: LeafCondition = {
      id: `fvg-size-disabled-absolute-${side}`,
      type,
      category: "fvg",
      enabled: true,
      parameters: {
        min_gap_abs: 0,
        min_gap_pct: 1,
        atr_relative_mult: 1,
        partial_fill_pct: 0,
        full_fill_invalidates: false,
        max_age_bars: 20,
        first_touch_only: false,
        entry_inside_gap: false,
        invalidate_on_close_through: false,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    expect(evaluateConditionNode(canonicalLeaf, { candles, bar: 2 })).toBe(false);
  });

  it.each([
    {
      name: "bullish",
      side: "bullish" as const,
      values: [
        { open: 99, high: 100, low: 98, close: 99.5 },
        { open: 100, high: 103, low: 99, close: 102 },
        { open: 103, high: 105, low: 102, close: 104 },
        // The wick fully fills the bullish gap, but the close remains inside it.
        { open: 101, high: 102, low: 99, close: 101 },
      ],
    },
    {
      name: "bearish",
      side: "bearish" as const,
      values: [
        { open: 103, high: 104, low: 102, close: 103 },
        { open: 103, high: 104, low: 101, close: 102 },
        { open: 101, high: 100, low: 97, close: 98 },
        // The wick fully fills the bearish gap, but the close remains inside it.
        { open: 100, high: 102, low: 99, close: 101 },
      ],
    },
  ])("treats full wick fill separately from close-through for $name gaps", ({ side, values }) => {
    const candles = values.map((value, index) => candle(index, value));
    const base = {
      ...invalidatingParams,
      partialFillPct: 0,
      fullFillInvalidates: false,
      invalidateOnCloseThrough: false,
    };

    expect(detectFvg(candles, 3, 1, side, base).hit).toBe(true);
    expect(detectFvg(candles, 3, 1, side, {
      ...base,
      fullFillInvalidates: true,
    }).hit).toBe(false);
    expect(detectFvg(candles, 3, 1, side, {
      ...base,
      invalidateOnCloseThrough: true,
    }).hit).toBe(true);
  });

  it("keeps a bullish FVG invalid after a prior completed candle closes through it", () => {
    const candles = [
      candle(0, { open: 99, high: 100, low: 98, close: 99.5 }),
      candle(1, { open: 100, high: 103, low: 99, close: 102 }),
      candle(2, { open: 103, high: 105, low: 102, close: 104 }),
      candle(3, { open: 101, high: 102, low: 98, close: 99 }),
      candle(4, { open: 99.5, high: 103, low: 99, close: 101 }),
    ];

    expect(detectFvg(candles, 3, 1, "bullish", invalidatingParams)).toMatchObject({ hit: false });
    expect(detectFvg(candles, 4, 1, "bullish", invalidatingParams)).toMatchObject({
      hit: false,
      zone: null,
    });
    expect(detectFvg(candles, 4, 1, "bullish", {
      ...invalidatingParams,
      fullFillInvalidates: false,
      invalidateOnCloseThrough: false,
    }).hit).toBe(true);
  });

  it("keeps a bearish FVG invalid after a prior completed candle closes through it", () => {
    const candles = [
      candle(0, { open: 103, high: 104, low: 102, close: 103 }),
      candle(1, { open: 103, high: 104, low: 101, close: 102 }),
      candle(2, { open: 101, high: 100, low: 97, close: 98 }),
      candle(3, { open: 101, high: 104, low: 99, close: 103 }),
      candle(4, { open: 102, high: 103, low: 99, close: 101 }),
    ];

    expect(detectFvg(candles, 3, 1, "bearish", invalidatingParams)).toMatchObject({ hit: false });
    expect(detectFvg(candles, 4, 1, "bearish", invalidatingParams)).toMatchObject({
      hit: false,
      zone: null,
    });
  });

  it("applies partial-fill depth and first-touch rules to the current gap", () => {
    const candles = [
      candle(0, { open: 99, high: 100, low: 98, close: 99 }),
      candle(1, { open: 100, high: 102, low: 99, close: 100.5 }),
      candle(2, { open: 102, high: 104, low: 102, close: 103 }),
      candle(3, { open: 101, high: 103, low: 101.5, close: 102 }),
      candle(4, { open: 101, high: 103, low: 101.5, close: 102 }),
    ];
    const base = {
      ...invalidatingParams,
      partialFillPct: 50,
      fullFillInvalidates: false,
      maxAgeBars: 20,
      firstTouchOnly: false,
      entryInsideGap: false,
      invalidateOnCloseThrough: false,
    };

    expect(detectFvg(candles, 3, 1, "bullish", base).hit).toBe(false);
    expect(detectFvg([
      ...candles.slice(0, 3),
      candle(3, { open: 101, high: 103, low: 100.8, close: 101.2 }),
    ], 3, 1, "bullish", base).hit).toBe(true);
    expect(detectFvg(candles, 3, 1, "bullish", {
      ...base,
      partialFillPct: 0,
      firstTouchOnly: true,
    }).hit).toBe(true);
    expect(detectFvg(candles, 4, 1, "bullish", {
      ...base,
      partialFillPct: 0,
      firstTouchOnly: true,
    }).hit).toBe(false);
    expect(detectFvg(candles, 4, 1, "bullish", {
      ...base,
      maxAgeBars: 2,
    }).zone?.createdAt).toBe(2);
    expect(detectFvg(candles, 4, 1, "bullish", {
      ...base,
      maxAgeBars: 1,
    })).toEqual({ hit: false, zone: null });
  });

  it.each([
    {
      name: "bullish",
      side: "bullish" as const,
      values: [
        { open: 99, high: 100, low: 98, close: 99.5 },
        { open: 100, high: 103, low: 99, close: 102 },
        { open: 103, high: 105, low: 102, close: 104 },
        { open: 101.8, high: 102.2, low: 101.2, close: 101.5 },
      ],
    },
    {
      name: "bearish",
      side: "bearish" as const,
      values: [
        { open: 103, high: 104, low: 102, close: 103 },
        { open: 103, high: 104, low: 100, close: 102 },
        { open: 101, high: 100, low: 97, close: 98 },
        { open: 100.2, high: 100.8, low: 99.8, close: 100.5 },
      ],
    },
  ])("requires both configured fill depth and inside close for $name FVGs", ({ name, side, values }) => {
    const candles = values.map((value, index) => candle(index, value));
    const params = {
      ...invalidatingParams,
      partialFillPct: 50,
      firstTouchOnly: false,
      entryInsideGap: true,
      fullFillInvalidates: false,
      invalidateOnCloseThrough: false,
    };

    // The candle closes inside the gap but fills only 40% by wick. The visible
    // "required gap fill" threshold must still reject the signal.
    expect(detectFvg(candles, 3, 1, side, params).hit).toBe(false);
    expect(detectFvg(candles, 3, 1, side, {
      ...params,
      partialFillPct: 39,
    }).hit).toBe(true);

    const canonicalLeaf: LeafCondition = {
      id: `fvg-fill-and-close-${name}`,
      type: side === "bullish" ? "bullish_fvg" : "bearish_fvg",
      category: "fvg",
      enabled: true,
      parameters: {
        min_gap_abs: 0,
        min_gap_pct: 0,
        atr_relative_mult: 0,
        partial_fill_pct: 50,
        first_touch_only: false,
        entry_inside_gap: true,
        full_fill_invalidates: false,
        invalidate_on_close_through: false,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    };
    expect(evaluateConditionNode(canonicalLeaf, { candles, bar: 3 })).toBe(false);
    canonicalLeaf.parameters.partial_fill_pct = 39;
    expect(evaluateConditionNode(canonicalLeaf, { candles, bar: 3 })).toBe(true);
  });

  it("measures ATR-relative FVG size at the candidate creation bar when aligned ATR is provided", () => {
    const candles = [
      candle(0, { open: 99, high: 100, low: 98, close: 99 }),
      candle(1, { open: 100, high: 102, low: 99, close: 100.5 }),
      candle(2, { open: 102, high: 104, low: 102, close: 103 }),
      candle(3, { open: 101, high: 103, low: 101.5, close: 102 }),
    ];
    const params = {
      ...invalidatingParams,
      minGapAbs: 1000,
      minGapPct: 100,
      atrRelativeMult: 0.25,
      fullFillInvalidates: false,
      invalidateOnCloseThrough: false,
    };

    expect(detectFvg(candles, 3, 1, "bullish", params, [1, 1, 10, 1])).toEqual({
      hit: false,
      zone: null,
    });
    expect(detectFvg(candles, 3, 1, "bullish", params, [1, 1, 1, 10]).hit).toBe(true);
  });

  it("applies creation-bar ATR sizing to bearish gaps as well", () => {
    const candles = [
      candle(0, { open: 103, high: 105, low: 102, close: 103 }),
      candle(1, { open: 103, high: 104, low: 101, close: 102 }),
      candle(2, { open: 99, high: 100, low: 97, close: 98 }),
      candle(3, { open: 101, high: 101.5, low: 100.5, close: 101 }),
    ];
    const params = {
      ...invalidatingParams,
      minGapAbs: 1_000,
      minGapPct: 100,
      atrRelativeMult: 0.25,
      fullFillInvalidates: false,
      invalidateOnCloseThrough: false,
    };

    expect(detectFvg(candles, 3, 1, "bearish", params, [1, 1, 10, 1])).toEqual({
      hit: false,
      zone: null,
    });
    expect(detectFvg(candles, 3, 1, "bearish", params, [1, 1, 1, 10])).toMatchObject({
      hit: true,
      zone: { createdAt: 2, high: 102, low: 100, side: "bearish" },
    });
  });

  it("does not let future candles alter the detector result at an earlier bar", () => {
    const candles = [
      candle(0, { open: 99, high: 100, low: 98, close: 99.5 }),
      candle(1, { open: 100, high: 103, low: 99, close: 102 }),
      candle(2, { open: 103, high: 105, low: 102, close: 104 }),
      candle(3, { open: 101, high: 102, low: 98, close: 99 }),
      candle(4, { open: 99.5, high: 103, low: 99, close: 101 }),
    ];
    const historical = detectFvg(candles.slice(0, 4), 3, 1, "bullish", invalidatingParams);

    expect(detectFvg(candles, 3, 1, "bullish", invalidatingParams)).toEqual(historical);
  });
});
