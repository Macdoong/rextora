import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { detectSupplyDemand, type SupplyDemandParams } from "../src/lib/rextora/strategy/conditions/supplyDemand";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";
import type { LeafCondition } from "../src/lib/rextora/strategy/definition/types";

type ZoneCase = {
  kind: "demand_zone" | "supply_zone";
  detectorKind: "demand" | "supply";
  side: "long" | "short";
  expectedSignal: "LONG" | "SHORT";
  rows: Array<[number, number, number, number]>;
};

function candlesFrom(rows: ZoneCase["rows"]): OhlcvCandle[] {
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

const params: SupplyDemandParams = {
  lookback: 10,
  baseCandleCount: 2,
  maxBaseRangeAtrMult: 1_000,
  minDepartureAtrMult: 0,
  minDeparturePct: 0,
  zoneBodyOnly: false,
  maxAgeBars: 20,
  firstTouchOnly: false,
  requireRejectionClose: false,
  invalidateOnCloseBeyond: true,
};

const boundaryCases: ZoneCase[] = [
  {
    kind: "demand_zone",
    detectorKind: "demand",
    side: "long",
    expectedSignal: "LONG",
    rows: [
      [100, 101, 99, 100],
      [100, 101, 99, 100],
      [100, 103.5, 99.5, 103],
      [99.5, 100, 98.5, 99],
    ],
  },
  {
    kind: "supply_zone",
    detectorKind: "supply",
    side: "short",
    expectedSignal: "SHORT",
    rows: [
      [100, 101, 99, 100],
      [100, 101, 99, 100],
      [100, 100.5, 96.5, 97],
      [100.5, 101.5, 100, 101],
    ],
  },
];

function condition(type: ZoneCase["kind"]): LeafCondition {
  return {
    id: `exact-close-edge-${type}`,
    type,
    category: "supply_demand",
    enabled: true,
    parameters: {
      lookback: params.lookback,
      base_candle_count: params.baseCandleCount,
      max_base_range_atr_mult: params.maxBaseRangeAtrMult,
      min_departure_atr_mult: params.minDepartureAtrMult,
      min_departure_pct: params.minDeparturePct,
      zone_body_only: params.zoneBodyOnly,
      max_age_bars: params.maxAgeBars,
      first_touch_only: params.firstTouchOnly,
      require_rejection_close: params.requireRejectionClose,
      invalidate_on_close_beyond: params.invalidateOnCloseBeyond,
    },
    comparison: "true",
    value: true,
    validationStatus: "ok",
  };
}

describe("R16 supply/demand close-beyond edge semantics", () => {
  it.each(boundaryCases)("keeps $kind valid when the retest closes exactly at the zone boundary", (zoneCase) => {
    const candles = candlesFrom([
      ...Array.from({ length: 30 }, () => [100, 101, 99, 100] as [number, number, number, number]),
      ...zoneCase.rows,
    ]);
    const bar = candles.length - 1;
    const detectorResult = detectSupplyDemand(candles, bar, 1, zoneCase.detectorKind, params);

    expect(detectorResult).toMatchObject({ hit: true, zone: { kind: zoneCase.detectorKind, touched: true } });
    expect(evaluateConditionNode(condition(zoneCase.kind), { candles, bar })).toBe(true);

    const definition = defaultDefinition({
      strategyId: `supply-demand-edge-${zoneCase.kind}`,
      strategyName: `Supply/demand exact edge ${zoneCase.kind}`,
      timeframe: "1m",
    });
    const leaf = condition(zoneCase.kind);
    if (zoneCase.side === "long") definition.entryConditions.long.children = [leaf];
    else definition.entryConditions.short.children = [leaf];
    definition.risk.maxHoldBars = 1;

    expect(validateCanonicalDefinition(definition).ok).toBe(true);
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
    expect(result.trades.some((trade) => trade.entryBar === bar && trade.signalType === "CONDITION_BUILDER")).toBe(true);
  });
});
