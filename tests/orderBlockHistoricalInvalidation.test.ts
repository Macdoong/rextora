import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { detectOrderBlocks } from "../src/lib/rextora/strategy/conditions/orderBlock";

function candle(index: number, open: number, high: number, low: number, close: number): OhlcvCandle {
  const openTime = Date.UTC(2024, 0, 1) + index * 900_000;
  return { openTime, closeTime: openTime + 899_999, open, high, low, close, volume: 1_000 };
}

const base = {
  bodyOnly: true,
  zoneBasis: "BODY" as const,
  minImpulseAtrMult: 0.1,
  minImpulsePct: 0.01,
  minVolumeMult: 0,
  maxAgeBars: 40,
  mitigationPct: 50,
  firstTouchOnly: false,
  retestAllowed: true,
  entryInsideBlock: false,
  invalidateOnCloseBeyond: true,
};

function warmup(): OhlcvCandle[] {
  return Array.from({ length: 30 }, (_, index) => {
    const price = 100 + (index % 3) * 0.05;
    return candle(index, price, price + 0.2, price - 0.2, price + 0.05);
  });
}

describe("historical order-block close-through invalidation", () => {
  it.each([
    {
      side: "bullish" as const,
      source: candle(30, 100, 100.2, 99.8, 99.5),
      impulse: candle(31, 99.5, 101, 99.4, 100.5),
      historicalSwing: candle(20, 100, 102, 99, 100.1),
    },
    {
      side: "bearish" as const,
      source: candle(30, 99.5, 100.2, 99.8, 100),
      impulse: candle(31, 100, 100.1, 99, 99.5),
      historicalSwing: candle(20, 100, 101, 98, 99.9),
    },
  ])("uses the configured structure-break window for $side zones", ({ side, source, impulse, historicalSwing }) => {
    const candles = [...warmup()];
    candles[20] = historicalSwing;
    candles.push(source, impulse, candle(32, 100, 100.05, 99.6, 100));

    const common = {
      ...base,
      // The explicit structure-break setting remains meaningful even when
      // the broader institutional-quality gate is disabled.
      institutionalQuality: false,
      requireBodyEngulf: false,
      minSourceBodyPct: 0,
      minSourceBodyAtrMult: 0,
      minSourceBodyRangeRatio: 0,
      maxSourceUpperWickPct: 100,
      maxSourceLowerWickPct: 100,
      minDisplacementBodyMult: 0,
      minImpulseBodyRangeRatio: 0,
      minZoneHeightPct: 0,
      minZoneHeightAtrMult: 0,
      requireStructureBreak: true,
    };
    const recentWindow = detectOrderBlocks(candles, 32, 1, side, {
      ...common,
      structureBreakLookback: 5,
    });
    const wideWindow = detectOrderBlocks(candles, 32, 1, side, {
      ...common,
      structureBreakLookback: 15,
    });

    expect(recentWindow.hit).toBe(true);
    expect(wideWindow.hit).toBe(false);
    expect(wideWindow.rejectReason).toBe("structure_break_failed");
    expect(wideWindow.thresholds.structureBreakLookback).toBe(15);
  });

  it.each([
    {
      side: "bullish" as const,
      source: candle(30, 100, 100.2, 99.8, 99.5),
      impulse: candle(31, 99.5, 101, 99.4, 100.5),
      retest: candle(32, 100, 100.05, 99.6, 99.8),
    },
    {
      side: "bearish" as const,
      source: candle(30, 99.5, 100.2, 99.8, 100),
      impulse: candle(31, 100, 100.1, 99, 99.5),
      retest: candle(32, 100, 100.05, 99.6, 99.8),
    },
  ])("applies the inclusive max-age boundary to $side zones", ({ side, source, impulse, retest }) => {
    const candles = [...warmup(), source, impulse, retest];

    expect(detectOrderBlocks(candles, 32, 1, side, { ...base, maxAgeBars: 2 })).toMatchObject({
      hit: true,
      zone: { createdAt: 30, side },
    });
    expect(detectOrderBlocks(candles, 32, 1, side, { ...base, maxAgeBars: 1 }).hit).toBe(false);
  });

  it.each([
    {
      side: "bullish" as const,
      source: candle(30, 100, 100.2, 99.8, 99.5),
      impulse: candle(31, 99.5, 101, 99.4, 100.5),
      invalidation: candle(32, 100, 100.1, 99.3, 99.4),
      laterRetest: candle(33, 99.9, 100.1, 99.96, 100),
    },
    {
      side: "bearish" as const,
      source: candle(30, 99.5, 100.2, 99.8, 100),
      impulse: candle(31, 100, 100.1, 99, 99.5),
      invalidation: candle(32, 99.8, 100.2, 99.7, 100.1),
      laterRetest: candle(33, 100, 100.04, 99.9, 100),
    },
  ])("does not reactivate a $side zone after a prior close-through", ({ side, source, impulse, invalidation, laterRetest }) => {
    const candles = [...warmup(), source, impulse, invalidation, laterRetest];
    const result = detectOrderBlocks(candles, 33, 1, side, base);
    expect(result.hit).toBe(false);
    expect(result.zone?.mitigated).toBe(true);
  });

  it.each([
    {
      side: "bullish" as const,
      source: candle(30, 100, 100.2, 99.8, 99.5),
      impulse: candle(31, 99.5, 101, 99.4, 100.5),
      boundaryRetest: candle(32, 100, 100, 99.5, 99.5),
    },
    {
      side: "bearish" as const,
      source: candle(30, 99.5, 100.2, 99.8, 100),
      impulse: candle(31, 100, 100.1, 99, 99.5),
      boundaryRetest: candle(32, 99.5, 100, 99.5, 100),
    },
  ])("does not treat a $side close exactly at the zone edge as beyond it", ({ side, source, impulse, boundaryRetest }) => {
    const candles = [...warmup(), source, impulse, boundaryRetest];
    const result = detectOrderBlocks(candles, 32, 1, side, { ...base, mitigationPct: 100 });

    expect(result.hit).toBe(true);
    expect(result.zone).toMatchObject({ side, touched: true, mitigated: true });
  });

  it("preserves the explicit opt-out when the current first touch consumes the zone", () => {
    const candles = [
      ...warmup(),
      candle(30, 100, 100.2, 99.8, 99.5),
      candle(31, 99.5, 101, 99.4, 100.5),
      candle(32, 100, 100.1, 99.3, 99.4),
    ];
    expect(detectOrderBlocks(candles, 32, 1, "bullish", {
      ...base,
      invalidateOnCloseBeyond: false,
    }).hit).toBe(true);
  });

  it("rejects a later retest only after a previous candle crossed the configured mitigation threshold", () => {
    const candles = [
      ...warmup(),
      candle(30, 100, 100.2, 99.4, 99.5),
      candle(31, 99.5, 101, 99.4, 100.5),
      candle(32, 100, 100.1, 99.7, 99.85),
      candle(33, 99.95, 100.05, 99.95, 100),
    ];

    const thresholdReached = detectOrderBlocks(candles, 33, 1, "bullish", {
      ...base,
      mitigationPct: 50,
    });
    expect(thresholdReached.hit).toBe(false);
    expect(thresholdReached.zone?.mitigated).toBe(true);
    expect(detectOrderBlocks([
      ...candles,
      candle(34, 100, 100.1, 98, 98.5),
    ], 33, 1, "bullish", { ...base, mitigationPct: 50 })).toEqual(thresholdReached);

    const thresholdNotReached = detectOrderBlocks(candles, 33, 1, "bullish", {
      ...base,
      mitigationPct: 70,
    });
    expect(thresholdNotReached.hit).toBe(true);
    expect(thresholdNotReached.zone?.mitigated).toBe(false);

    const exactThreshold = detectOrderBlocks(candles, 33, 1, "bullish", {
      ...base,
      mitigationPct: 60,
    });
    expect(exactThreshold.hit).toBe(false);
    expect(exactThreshold.zone?.mitigated).toBe(true);

    const justAboveThreshold = detectOrderBlocks(candles, 33, 1, "bullish", {
      ...base,
      mitigationPct: 60.01,
    });
    expect(justAboveThreshold.hit).toBe(true);
    expect(justAboveThreshold.zone?.mitigated).toBe(false);
  });

  it("marks the current retest mitigated at the exact configured fill percentage", () => {
    const candles = [
      ...warmup(),
      candle(30, 100, 100.2, 99.8, 99.5),
      candle(31, 99.5, 101, 99.4, 100.5),
      candle(32, 100.3, 100.5, 100.1, 100.2),
      candle(33, 99.8, 100.05, 99.7, 99.9),
    ];

    const exact = detectOrderBlocks(candles, 33, 1, "bullish", {
      ...base,
      mitigationPct: 60,
    });
    expect(exact.hit).toBe(true);
    expect(exact.zone?.mitigated).toBe(true);

    const justAbove = detectOrderBlocks(candles, 33, 1, "bullish", {
      ...base,
      mitigationPct: 60.01,
    });
    expect(justAbove.hit).toBe(true);
    expect(justAbove.zone?.mitigated).toBe(false);
  });

  it.each([
    { firstTouchOnly: false, retestAllowed: false, expected: true },
    { firstTouchOnly: false, retestAllowed: true, expected: true },
    { firstTouchOnly: true, retestAllowed: false, expected: false },
    { firstTouchOnly: true, retestAllowed: true, expected: true },
  ])(
    "applies first-touch restriction only when enabled and not overridden (firstTouchOnly=$firstTouchOnly, retestAllowed=$retestAllowed)",
    ({ firstTouchOnly, retestAllowed, expected }) => {
      const candles = [
        ...warmup(),
        candle(30, 100, 100.2, 99.8, 99.5),
        candle(31, 99.5, 101, 99.4, 100.5),
        candle(32, 99.95, 100.1, 99.8, 100.02),
        candle(33, 99.96, 100.1, 99.8, 100.01),
      ];

      expect(detectOrderBlocks(candles, 33, 1, "bullish", {
        ...base,
        firstTouchOnly,
        retestAllowed,
      }).hit).toBe(expected);
    },
  );
});
