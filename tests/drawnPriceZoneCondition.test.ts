import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { buildDrawnPriceZoneCondition } from "../src/lib/rextora/strategy/conditions/drawnPriceZone";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { computeStrategyHash } from "../src/lib/rextora/strategy/strategyHash";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";

function candle(openTime: number, open: number, high: number, low: number, close: number): OhlcvCandle {
  return { openTime, closeTime: openTime + 59_999, open, high, low, close, volume: 1 };
}

describe("chart-drawn relative price-zone condition", () => {
  it("compiles drawn bounds relative to the earlier anchor candle", () => {
    const candles = [
      candle(0, 100, 110, 90, 100),
      candle(60_000, 100, 105, 94, 98),
    ];
    const result = buildDrawnPriceZoneCondition({
      candles,
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
      zoneKind: "authored_order_block",
      createId: () => "drawn-zone-test",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.condition).toMatchObject({
      id: "drawn-zone-test",
      type: "drawn_price_zone",
      parameters: {
        anchor_offset_bars: 1,
        low_close_ratio: 0.9,
        high_close_ratio: 0.95,
        authored_zone_kind: "authored_order_block",
        side: "long",
        trigger: "touch",
        invalidate_on_close_beyond: true,
      },
    });
  });

  it("matches the same anchored shape at a translated price scale", () => {
    const first = buildDrawnPriceZoneCondition({
      candles: [candle(0, 100, 110, 90, 100), candle(60_000, 100, 96, 94, 95)],
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
    });
    const scaled = [
      candle(0, 200, 220, 180, 200),
      candle(60_000, 200, 192, 188, 190),
    ];

    expect(first.ok).toBe(true);
    if (!first.ok) return;
    expect(evaluateConditionNode(first.condition, { candles: scaled, bar: 1 })).toBe(true);
    expect(evaluateConditionNode(first.condition, {
      candles: [...scaled, candle(120_000, 1_000, 10_000, 100, 9_000)],
      bar: 1,
    })).toBe(true);
  });

  it("uses an optional symmetric match tolerance without changing zero-tolerance legacy behavior", () => {
    const candles = [
      candle(0, 100, 110, 90, 100),
      candle(60_000, 90, 92, 88, 89.5),
    ];
    const exact = buildDrawnPriceZoneCondition({
      candles,
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
      trigger: "close_inside",
    });
    expect(exact.ok).toBe(true);
    if (!exact.ok) return;
    expect(evaluateConditionNode(exact.condition, { candles, bar: 1 })).toBe(false);

    const tolerant = buildDrawnPriceZoneCondition({
      candles,
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
      trigger: "close_inside",
      matchTolerancePct: 1,
    });
    expect(tolerant.ok).toBe(true);
    if (!tolerant.ok) return;
    expect(tolerant.condition.parameters.match_tolerance_pct).toBe(1);
    expect(evaluateConditionNode(tolerant.condition, { candles, bar: 1 })).toBe(true);
  });

  it("rejects a drawn-zone match tolerance outside the documented range", () => {
    const result = buildDrawnPriceZoneCondition({
      candles: [candle(0, 100, 110, 90, 100), candle(60_000, 100, 105, 94, 98)],
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    result.condition.parameters.match_tolerance_pct = 10.1;
    const definition = defaultDefinition({ strategyId: "drawn_zone_bad_tolerance", strategyName: "Drawn zone" });
    definition.entryConditions.long.children = [result.condition];
    expect(validateCanonicalDefinition(definition).ok).toBe(false);
    expect(buildDrawnPriceZoneCondition({
      candles: [candle(0, 100, 110, 90, 100), candle(60_000, 100, 105, 94, 98)],
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
      matchTolerancePct: 10.1,
    }).ok).toBe(false);
    expect(buildDrawnPriceZoneCondition({
      candles: [candle(0, 100, 110, 90, 100), candle(60_000, 100, 105, 94, 98)],
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 5,
      secondPrice: 6,
      side: "long",
      matchTolerancePct: 10,
    }).ok).toBe(false);

    const nonPositiveZone = structuredClone(result.condition);
    nonPositiveZone.parameters.low_close_ratio = 0.05;
    nonPositiveZone.parameters.high_close_ratio = 0.06;
    nonPositiveZone.parameters.match_tolerance_pct = 10;
    const unsafeDefinition = defaultDefinition({ strategyId: "drawn_zone_nonpositive_tolerance", strategyName: "Drawn zone" });
    unsafeDefinition.entryConditions.long.children = [nonPositiveZone];
    expect(validateCanonicalDefinition(unsafeDefinition).ok).toBe(false);
  });

  it("executes through the existing condition-builder Backtest engine", () => {
    const candles = Array.from({ length: 40 }, (_, index) =>
      candle(index * 60_000, 100, 100.2, 99.8, 100),
    );
    const condition = buildDrawnPriceZoneCondition({
      candles,
      fromIndex: 29,
      toIndex: 30,
      firstPrice: 99.9,
      secondPrice: 100.1,
      side: "long",
    });
    expect(condition.ok).toBe(true);
    if (!condition.ok) return;

    const definition = defaultDefinition({ strategyId: "drawn_zone_backtest", strategyName: "Drawn zone" });
    definition.entryConditions.long.children = [condition.condition];
    definition.risk.maxHoldBars = 1;
    const result = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });

    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades.every((trade) => trade.signalType === "CONDITION_BUILDER")).toBe(true);
  });

  it("fails closed after the configured directional close-through invalidation", () => {
    const result = buildDrawnPriceZoneCondition({
      candles: [
        candle(0, 100, 110, 90, 100),
        candle(60_000, 100, 101, 88, 89),
        candle(120_000, 94, 96, 92, 94),
      ],
      fromIndex: 0,
      toIndex: 2,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateConditionNode(result.condition, { candles: [
      candle(0, 100, 110, 90, 100),
      candle(60_000, 100, 101, 88, 89),
      candle(120_000, 94, 96, 92, 94),
    ], bar: 2 })).toBe(false);
  });

  it("honors an explicit choice to keep a zone valid after a close beyond it", () => {
    const candles = [
      candle(0, 100, 110, 90, 100),
      candle(60_000, 100, 101, 88, 89),
      candle(120_000, 94, 96, 92, 94),
    ];
    const result = buildDrawnPriceZoneCondition({
      candles,
      fromIndex: 0,
      toIndex: 2,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
      invalidateOnCloseBeyond: false,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.condition.parameters.invalidate_on_close_beyond).toBe(false);
    expect(evaluateConditionNode(result.condition, { candles, bar: 2 })).toBe(true);
  });

  it.each([
    { side: "long" as const, expected: true },
    { side: "short" as const, expected: false },
  ])("applies close-beyond invalidation on the correct side for a $side authored zone", ({ side, expected }) => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      // A close above the zone invalidates only the short-authored rule.
      candle(60_000, 96, 97, 95.5, 96),
      // Later candle retests the 90–95 zone.
      candle(120_000, 94, 94.5, 93, 94),
    ];
    const result = buildDrawnPriceZoneCondition({
      candles,
      fromIndex: 0,
      toIndex: 2,
      firstPrice: 95,
      secondPrice: 90,
      side,
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateConditionNode(result.condition, { candles, bar: 2 })).toBe(expected);
    expect(evaluateConditionNode(result.condition, {
      candles: [...candles, candle(180_000, 100, 110, 90, 105)],
      bar: 2,
    })).toBe(expected);
  });

  it("accepts a short-authored zone retest when no prior close invalidated it", () => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 94.5, 95, 93.5, 94.5),
      candle(120_000, 94, 94.5, 93, 94),
    ];
    const result = buildDrawnPriceZoneCondition({
      candles,
      fromIndex: 0,
      toIndex: 2,
      firstPrice: 95,
      secondPrice: 90,
      side: "short",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateConditionNode(result.condition, { candles, bar: 2 })).toBe(true);
    expect(evaluateConditionNode(result.condition, {
      candles: [...candles, candle(180_000, 100, 110, 90, 105)],
      bar: 2,
    })).toBe(true);
  });

  it.each(["long", "short"] as const)("rejects a later $side touch when first-touch-only is enabled", (side) => {
    const candles = [
      candle(0, 100, 110, 90, 100),
      candle(60_000, 95, 96, 92, 94),
      candle(120_000, 94, 96, 92, 94),
    ];
    const reusable = buildDrawnPriceZoneCondition({
      candles,
      fromIndex: 0,
      toIndex: 2,
      firstPrice: 95,
      secondPrice: 90,
      side,
    });
    const firstTouchOnly = buildDrawnPriceZoneCondition({
      candles,
      fromIndex: 0,
      toIndex: 2,
      firstPrice: 95,
      secondPrice: 90,
      side,
      firstTouchOnly: true,
    });

    expect(reusable.ok).toBe(true);
    expect(firstTouchOnly.ok).toBe(true);
    if (!reusable.ok || !firstTouchOnly.ok) return;
    expect(reusable.condition.parameters.first_touch_only).toBe(false);
    expect(firstTouchOnly.condition.parameters.first_touch_only).toBe(true);
    expect(evaluateConditionNode(reusable.condition, { candles, bar: 2 })).toBe(true);
    expect(evaluateConditionNode(firstTouchOnly.condition, { candles, bar: 2 })).toBe(false);

    const firstBarSignal = buildDrawnPriceZoneCondition({
      candles: candles.slice(0, 2),
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side,
      firstTouchOnly: true,
    });
    expect(firstBarSignal.ok).toBe(true);
    if (!firstBarSignal.ok) return;
    expect(evaluateConditionNode(firstBarSignal.condition, { candles, bar: 1 })).toBe(true);
  });

  it("rejects reversed, same-bar, non-finite and out-of-range geometry", () => {
    const candles = [candle(0, 100, 110, 90, 100), candle(60_000, 100, 105, 94, 98)];
    for (const input of [
      { fromIndex: 1, toIndex: 0, firstPrice: 95, secondPrice: 90 },
      { fromIndex: 0, toIndex: 0, firstPrice: 95, secondPrice: 90 },
      { fromIndex: 0, toIndex: 1, firstPrice: Number.NaN, secondPrice: 90 },
      { fromIndex: -1, toIndex: 1, firstPrice: 95, secondPrice: 90 },
      { fromIndex: 0, toIndex: 2, firstPrice: 95, secondPrice: 90 },
    ]) {
      expect(buildDrawnPriceZoneCondition({ candles, ...input, side: "long" }).ok).toBe(false);
    }
  });

  it("is accepted by the canonical validator and preserves the explicit rule", () => {
    const result = buildDrawnPriceZoneCondition({
      candles: [candle(0, 100, 110, 90, 100), candle(60_000, 100, 105, 94, 98)],
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
      createId: () => "canonical-drawn-zone",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const definition = defaultDefinition({ strategyId: "drawn_zone_strategy", strategyName: "Drawn zone" });
    definition.entryConditions.long.children = [result.condition];
    expect(validateCanonicalDefinition(definition)).toEqual({ ok: true });
    expect(definition.entryConditions.long.children[0]).toEqual(result.condition);
  });

  it("keeps legacy drawn zones valid when the additive authored label is absent", () => {
    const result = buildDrawnPriceZoneCondition({
      candles: [candle(0, 100, 110, 90, 100), candle(60_000, 100, 105, 94, 98)],
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    delete result.condition.parameters.authored_zone_kind;
    const definition = defaultDefinition({ strategyId: "legacy-drawn-zone", strategyName: "Legacy zone" });
    definition.entryConditions.long.children = [result.condition];
    expect(validateCanonicalDefinition(definition)).toEqual({ ok: true });
  });

  it("includes authored geometry in canonical strategy identity while remaining stable", () => {
    const definition = defaultDefinition({ strategyId: "drawn_zone_hash", strategyName: "Drawn zone" });
    const base = buildDrawnPriceZoneCondition({
      candles: [candle(0, 100, 110, 90, 100), candle(60_000, 100, 105, 94, 98)],
      fromIndex: 0,
      toIndex: 1,
      firstPrice: 95,
      secondPrice: 90,
      side: "long",
      createId: () => "stable-rule-id",
    });
    expect(base.ok).toBe(true);
    if (!base.ok) return;
    definition.entryConditions.long.children = [base.condition];
    const firstHash = computeStrategyHash(definition);
    const clone = JSON.parse(JSON.stringify(definition)) as typeof definition;
    expect(computeStrategyHash(clone)).toBe(firstHash);

    const changed = JSON.parse(JSON.stringify(definition)) as typeof definition;
    const changedRule = changed.entryConditions.long.children[0];
    if (changedRule?.type === "drawn_price_zone") {
      changedRule.parameters.high_close_ratio = 0.96;
    }
    expect(computeStrategyHash(changed)).not.toBe(firstHash);
    const reclassified = JSON.parse(JSON.stringify(definition)) as typeof definition;
    const reclassifiedRule = reclassified.entryConditions.long.children[0];
    if (reclassifiedRule?.type === "drawn_price_zone") {
      reclassifiedRule.parameters.authored_zone_kind = "authored_fair_value_gap";
    }
    expect(computeStrategyHash(reclassified)).not.toBe(firstHash);
  });
});
