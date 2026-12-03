import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateBuilderSignal, evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { detectSupplyDemand } from "../src/lib/rextora/strategy/conditions/supplyDemand";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

const INTERVAL_MS = 15 * 60_000;
type ZoneKind = "demand_zone" | "supply_zone";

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

function condition(type: ZoneKind, overrides: Record<string, unknown> = {}): LeafCondition {
  return {
    id: `condition-${type}`,
    type,
    category: "supply_demand",
    enabled: true,
    parameters: {
      lookback: 10,
      base_candle_count: 2,
      max_base_range_atr_mult: 1_000,
      min_departure_atr_mult: 0,
      min_departure_pct: 0,
      zone_body_only: false,
      max_age_bars: 20,
      first_touch_only: false,
      require_rejection_close: false,
      invalidate_on_close_beyond: true,
      ...overrides,
    },
    comparison: "true",
    value: true,
    validationStatus: "ok",
  };
}

const demandRetest = [
  [100, 101, 99, 100],
  [100, 101, 99, 100],
  [100, 103.5, 99.5, 103],
  [100.3, 100.8, 99.8, 100.4],
] as Array<[number, number, number, number]>;

const supplyRetest = [
  [100, 101, 99, 100],
  [100, 101, 99, 100],
  [100, 100.5, 96.5, 97],
  [99.8, 100.2, 99.2, 99.5],
] as Array<[number, number, number, number]>;

describe("canonical supply/demand condition semantics", () => {
  it("detects demand only after bullish departure and later retest", () => {
    const candles = candlesFrom(demandRetest);
    expect(evaluateConditionNode(condition("demand_zone"), { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(condition("supply_zone"), { candles, bar: 3 })).toBe(false);
  });

  it("detects supply only after bearish departure and later retest", () => {
    const candles = candlesFrom(supplyRetest);
    expect(evaluateConditionNode(condition("supply_zone"), { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(condition("demand_zone"), { candles, bar: 3 })).toBe(false);
  });

  it.each([
    ["demand_zone", demandRetest],
    ["supply_zone", supplyRetest],
  ] as const)("does not use future candles for %s", (kind, rows) => {
    const candles = candlesFrom(rows);
    const expected = evaluateConditionNode(condition(kind), { candles, bar: 3 });
    expect(expected).toBe(true);
    const future = candlesFrom([[101, 1_000, 1, 900]])[0]!;
    expect(evaluateConditionNode(condition(kind), { candles: [...candles, { ...future, openTime: 4 * INTERVAL_MS, closeTime: 5 * INTERVAL_MS - 1 }], bar: 3 })).toBe(expected);
  });

  it("enforces the inclusive departure-age boundary", () => {
    const candles = candlesFrom(demandRetest);
    expect(evaluateConditionNode(condition("demand_zone", { max_age_bars: 1 }), { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(condition("demand_zone", { max_age_bars: 0 }), { candles, bar: 3 })).toBe(false);
  });

  it("honors a one-bar lookback instead of silently expanding it to two bars", () => {
    const candles = candlesFrom([
      [100, 101, 99, 100],
      [100, 101, 99, 100],
      [100, 103.5, 99.5, 103],
      [100, 101, 99, 100],
      [100.3, 100.8, 99.8, 100.4],
    ]);
    const oneBar = condition("demand_zone", { lookback: 1 });
    const twoBars = condition("demand_zone", { lookback: 2 });
    const oneBarDefinition = defaultDefinition({
      strategyId: "demand-lookback-one-bar",
      strategyName: "Demand lookback boundary",
      timeframe: "15m",
    });
    oneBarDefinition.entryConditions.long.children = [oneBar];
    const twoBarDefinition = defaultDefinition({
      strategyId: "demand-lookback-two-bars",
      strategyName: "Demand lookback boundary",
      timeframe: "15m",
    });
    twoBarDefinition.entryConditions.long.children = [twoBars];
    expect(validateCanonicalDefinition(oneBarDefinition).ok).toBe(true);
    expect(validateCanonicalDefinition(twoBarDefinition).ok).toBe(true);

    expect(detectSupplyDemand(candles, 4, 1, "demand", {
      lookback: 1,
      baseCandleCount: 2,
      maxBaseRangeAtrMult: 1_000,
      minDepartureAtrMult: 0,
      minDeparturePct: 0,
      zoneBodyOnly: false,
      maxAgeBars: 20,
      firstTouchOnly: false,
      requireRejectionClose: false,
      invalidateOnCloseBeyond: true,
    }).hit).toBe(false);
    expect(evaluateConditionNode(oneBar, { candles, bar: 4 })).toBe(false);
    expect(evaluateConditionNode(twoBars, { candles, bar: 4 })).toBe(true);
    expect(evaluateBuilderSignal(oneBarDefinition, { candles, bar: 4 })).toBe("FLAT");
    expect(evaluateBuilderSignal(twoBarDefinition, { candles, bar: 4 })).toBe("LONG");
  });

  it("uses the authored body-only bounds through canonical supply/demand evaluation", () => {
    const candles = candlesFrom([
      [100, 110, 90, 101],
      [101, 109, 91, 100],
      [100, 112, 99, 111],
      [95.2, 96, 95, 95.5],
    ]);
    const wickZone = condition("demand_zone", {
      lookback: 1,
      zone_body_only: false,
      invalidate_on_close_beyond: false,
    });
    const bodyZone = condition("demand_zone", {
      lookback: 1,
      zone_body_only: true,
      invalidate_on_close_beyond: false,
    });
    const definition = defaultDefinition({
      strategyId: "demand-body-only-zone",
      strategyName: "Demand body-only zone",
      timeframe: "15m",
    });
    definition.entryConditions.long.children = [bodyZone];

    expect(validateCanonicalDefinition(definition).ok).toBe(true);
    expect(detectSupplyDemand(candles, 3, 1, "demand", {
      lookback: 1,
      baseCandleCount: 2,
      maxBaseRangeAtrMult: 1_000,
      minDepartureAtrMult: 0,
      minDeparturePct: 0,
      zoneBodyOnly: false,
      maxAgeBars: 20,
      firstTouchOnly: false,
      requireRejectionClose: false,
      invalidateOnCloseBeyond: false,
    })).toMatchObject({
      hit: true,
      zone: { low: 90, high: 110 },
    });
    expect(detectSupplyDemand(candles, 3, 1, "demand", {
      lookback: 1,
      baseCandleCount: 2,
      maxBaseRangeAtrMult: 1_000,
      minDepartureAtrMult: 0,
      minDeparturePct: 0,
      zoneBodyOnly: true,
      maxAgeBars: 20,
      firstTouchOnly: false,
      requireRejectionClose: false,
      invalidateOnCloseBeyond: false,
    })).toMatchObject({
      hit: false,
      zone: { low: 100, high: 101 },
    });
    expect(evaluateConditionNode(wickZone, { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(bodyZone, { candles, bar: 3 })).toBe(false);
  });

  it("uses authored body-only bounds for supply zones as well", () => {
    const candles = candlesFrom([
      [100, 110, 90, 99],
      [99, 109, 91, 100],
      [100, 101, 88, 89],
      [104.8, 105, 104, 104.5],
    ]);
    const wickZone = condition("supply_zone", {
      lookback: 1,
      zone_body_only: false,
      invalidate_on_close_beyond: false,
    });
    const bodyZone = condition("supply_zone", {
      lookback: 1,
      zone_body_only: true,
      invalidate_on_close_beyond: false,
    });
    const definition = defaultDefinition({
      strategyId: "supply-body-only-zone",
      strategyName: "Supply body-only zone",
      timeframe: "15m",
    });
    definition.entryConditions.short.children = [bodyZone];

    expect(validateCanonicalDefinition(definition).ok).toBe(true);
    expect(evaluateConditionNode(wickZone, { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(bodyZone, { candles, bar: 3 })).toBe(false);
    expect(evaluateBuilderSignal(definition, { candles, bar: 3 })).toBe("FLAT");
  });

  it("qualifies a historical demand departure against volatility when it occurred", () => {
    const candles = candlesFrom([
      [100, 100.1, 99.9, 100],
      [100, 100.2, 99.8, 100.1],
      [100, 101.2, 100, 101.1],
      [101, 105, 99.9, 100.1],
    ]);

    expect(evaluateConditionNode(condition("demand_zone", {
      atr_period: 1,
      max_base_range_atr_mult: 1_000,
      min_departure_atr_mult: 0.5,
      min_departure_pct: 2,
    }), { candles, bar: 3 })).toBe(true);
  });

  it("enforces compact-base and departure impulse thresholds at their exact boundaries", () => {
    const candles = candlesFrom(demandRetest);
    const detectorParams = {
      lookback: 10,
      baseCandleCount: 2,
      maxBaseRangeAtrMult: 2,
      minDepartureAtrMult: 3,
      minDeparturePct: 100,
      zoneBodyOnly: false,
      maxAgeBars: 20,
      firstTouchOnly: false,
      requireRejectionClose: false,
      invalidateOnCloseBeyond: true,
    };
    expect(detectSupplyDemand(candles, 3, 1, "demand", detectorParams)).toMatchObject({
      hit: true,
      zone: { kind: "demand", createdAt: 0, departureBar: 2 },
    });
    expect(detectSupplyDemand(candles, 3, 1, "demand", {
      ...detectorParams,
      maxBaseRangeAtrMult: 1.99,
    }).zone).toBeNull();
    expect(detectSupplyDemand(candles, 3, 1, "demand", {
      ...detectorParams,
      minDepartureAtrMult: 3.01,
    }).zone).toBeNull();
  });

  it("accepts the minimum departure percentage when the ATR impulse threshold is not met", () => {
    const candles = candlesFrom(demandRetest);
    const atBoundary = condition("demand_zone", {
      lookback: 10,
      max_base_range_atr_mult: 1_000,
      min_departure_atr_mult: 3.01,
      min_departure_pct: 3,
      invalidate_on_close_beyond: false,
    });
    const aboveBoundary = condition("demand_zone", {
      lookback: 10,
      max_base_range_atr_mult: 1_000,
      min_departure_atr_mult: 3.01,
      min_departure_pct: 3.01,
      invalidate_on_close_beyond: false,
    });
    const definition = defaultDefinition({
      strategyId: "demand-min-departure-percent",
      strategyName: "Demand minimum departure percent",
      timeframe: "15m",
    });
    definition.entryConditions.long.children = [atBoundary];

    expect(validateCanonicalDefinition(definition).ok).toBe(true);
    expect(evaluateConditionNode(atBoundary, { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(aboveBoundary, { candles, bar: 3 })).toBe(false);
    expect(evaluateBuilderSignal(definition, { candles, bar: 3 })).toBe("LONG");
  });

  it("uses the authored number of base candles when constructing the zone", () => {
    const candles = candlesFrom([
      [100, 105, 80, 101],
      [101, 110, 90, 102],
      [102, 115, 101, 111],
      [85, 86, 84, 85.5],
    ]);
    const oneBaseCandle = condition("demand_zone", {
      lookback: 1,
      base_candle_count: 1,
      max_base_range_atr_mult: 1_000,
      min_departure_atr_mult: 0,
      min_departure_pct: 0,
      invalidate_on_close_beyond: false,
    });
    const twoBaseCandles = condition("demand_zone", {
      lookback: 1,
      base_candle_count: 2,
      max_base_range_atr_mult: 1_000,
      min_departure_atr_mult: 0,
      min_departure_pct: 0,
      invalidate_on_close_beyond: false,
    });
    const definition = defaultDefinition({
      strategyId: "demand-base-candle-count",
      strategyName: "Demand base candle count",
      timeframe: "15m",
    });
    definition.entryConditions.long.children = [twoBaseCandles];

    expect(validateCanonicalDefinition(definition).ok).toBe(true);
    expect(detectSupplyDemand(candles, 3, 1, "demand", {
      lookback: 1,
      baseCandleCount: 1,
      maxBaseRangeAtrMult: 1_000,
      minDepartureAtrMult: 0,
      minDeparturePct: 0,
      zoneBodyOnly: false,
      maxAgeBars: 20,
      firstTouchOnly: false,
      requireRejectionClose: false,
      invalidateOnCloseBeyond: false,
    })).toMatchObject({ hit: false, zone: { low: 90, high: 110 } });
    expect(evaluateConditionNode(oneBaseCandle, { candles, bar: 3 })).toBe(false);
    expect(evaluateConditionNode(twoBaseCandles, { candles, bar: 3 })).toBe(true);
    expect(evaluateBuilderSignal(definition, { candles, bar: 3 })).toBe("LONG");
  });

  it("applies first-touch and rejection-close rules to demand retests", () => {
    const repeated = candlesFrom([
      ...demandRetest.slice(0, 3),
      [100.3, 100.8, 99.8, 100.4],
      [100.3, 100.8, 99.8, 100.4],
    ]);
    expect(evaluateConditionNode(condition("demand_zone", { first_touch_only: false }), { candles: repeated, bar: 4 })).toBe(true);
    expect(evaluateConditionNode(condition("demand_zone", { first_touch_only: true }), { candles: repeated, bar: 4 })).toBe(false);

    const rejection = candlesFrom([...demandRetest.slice(0, 3), [100.8, 101.5, 100.2, 101.2]]);
    expect(evaluateConditionNode(condition("demand_zone", { require_rejection_close: true }), { candles: rejection, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(condition("demand_zone", { require_rejection_close: false }), { candles: rejection, bar: 3 })).toBe(true);

    const noRejectionClose = candlesFrom([...demandRetest.slice(0, 3), [100.3, 100.8, 99.8, 100.4]]);
    expect(evaluateConditionNode(condition("demand_zone", { require_rejection_close: true }), { candles: noRejectionClose, bar: 3 })).toBe(false);
    expect(evaluateConditionNode(condition("demand_zone", { require_rejection_close: false }), { candles: noRejectionClose, bar: 3 })).toBe(true);
  });

  it("applies first-touch and rejection-close rules to supply retests", () => {
    const repeated = candlesFrom([
      ...supplyRetest.slice(0, 3),
      [99.8, 100.2, 99.2, 99.5],
      [99.8, 100.2, 99.2, 99.5],
    ]);
    expect(evaluateConditionNode(condition("supply_zone", { first_touch_only: false }), { candles: repeated, bar: 4 })).toBe(true);
    expect(evaluateConditionNode(condition("supply_zone", { first_touch_only: true }), { candles: repeated, bar: 4 })).toBe(false);

    const rejectionClose = candlesFrom([...supplyRetest.slice(0, 3), [98.5, 99.5, 98, 98.8]]);
    expect(evaluateConditionNode(condition("supply_zone", { require_rejection_close: true }), { candles: rejectionClose, bar: 3 })).toBe(true);
    const noRejectionClose = candlesFrom([...supplyRetest.slice(0, 3), [99.8, 100.2, 99.2, 99.5]]);
    expect(evaluateConditionNode(condition("supply_zone", { require_rejection_close: true }), { candles: noRejectionClose, bar: 3 })).toBe(false);
    expect(evaluateConditionNode(condition("supply_zone", { require_rejection_close: false }), { candles: noRejectionClose, bar: 3 })).toBe(true);
  });

  it("blocks a close beyond the demand zone only when invalidation is enabled", () => {
    const candles = candlesFrom([...demandRetest.slice(0, 3), [99, 100, 98.5, 98.8]]);
    expect(evaluateConditionNode(condition("demand_zone", { invalidate_on_close_beyond: true }), { candles, bar: 3 })).toBe(false);
    expect(evaluateConditionNode(condition("demand_zone", { invalidate_on_close_beyond: false }), { candles, bar: 3 })).toBe(true);
  });

  it("blocks a close beyond the supply zone only when invalidation is enabled", () => {
    const candles = candlesFrom([...supplyRetest.slice(0, 3), [100.8, 102, 100, 101.2]]);
    expect(evaluateConditionNode(condition("supply_zone", { invalidate_on_close_beyond: true }), { candles, bar: 3 })).toBe(false);
    expect(evaluateConditionNode(condition("supply_zone", { invalidate_on_close_beyond: false }), { candles, bar: 3 })).toBe(true);
  });

  it.each([
    {
      kind: "demand_zone" as const,
      rows: [
        [100, 101, 99, 100],
        [100, 101, 99, 100],
        [100, 103.5, 99.5, 103],
        [100, 101, 98, 98.5],
        [99, 101, 98.8, 100],
      ] as Array<[number, number, number, number]>,
    },
    {
      kind: "supply_zone" as const,
      rows: [
        [100, 101, 99, 100],
        [100, 101, 99, 100],
        [100, 100.5, 96.5, 97],
        [100, 102, 100, 101.5],
        [100, 101.2, 98.8, 100],
      ] as Array<[number, number, number, number]>,
    },
  ])("keeps $kind invalid after an earlier completed close beyond the zone", ({ kind, rows }) => {
    const candles = candlesFrom(rows);
    expect(evaluateConditionNode(condition(kind, { invalidate_on_close_beyond: true }), {
      candles,
      bar: 4,
    })).toBe(false);
    expect(evaluateConditionNode(condition(kind, { invalidate_on_close_beyond: false }), {
      candles,
      bar: 4,
    })).toBe(true);
  });
});
