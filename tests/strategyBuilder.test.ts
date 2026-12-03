import { describe, expect, it, beforeEach, afterEach } from "vitest";
import {
  copyStrategy,
  createStrategy,
  deleteStrategy,
  ensureStrategyStore,
  getStrategyById,
  listStrategies,
  restoreCloneFromSource,
  saveStrategy,
  setLiveActiveStrategy,
  setPaperActiveStrategy,
  validateStrategyById
} from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import { isTestStrategyRecord } from "../src/lib/rextora/strategy/strategyTestFilter";

import { emptyGroup, newLeafId, type LeafCondition } from "../src/lib/rextora/strategy/definition/types";
import { defaultDefinition, validateCanonicalDefinition, StrategyValidationError } from "../src/lib/rextora/strategy/definition/validator";
import {
  evaluateConditionNode,
  evaluateBuilderSignal,
  getUnavailableBuilderContextReasons,
} from "../src/lib/rextora/strategy/conditions/evaluator";
import { detectOrderBlocks } from "../src/lib/rextora/strategy/conditions/orderBlock";
import { detectFvg } from "../src/lib/rextora/strategy/conditions/fvg";
import { detectTrendLine } from "../src/lib/rextora/strategy/conditions/trendLine";
import { detectSupportResistance } from "../src/lib/rextora/strategy/conditions/supportResistance";
import { detectStructureAt } from "../src/lib/rextora/strategy/conditions/structure";
import { computeAtrSeries } from "../src/lib/rextora/indicator/indicatorEngine";
import { candlesFromBinanceKlines, generateSyntheticCandles } from "../src/lib/rextora/data/ohlcvTypes";
import { getSafeParamCatalog, SNAPSHOT_CONFIRMED_KEYS } from "../src/lib/rextora/strategy/definition/safeParamCatalog";
import { runConfiguredBacktest } from "../src/lib/rextora/backtest/backtestRunner";
import { buildIndicatorSeries, compareValues } from "../src/lib/rextora/strategy/conditions/indicators";
import { RETIRED_SAFE_STRATEGY_ID } from "../src/lib/rextora/strategy/retiredSafeBaseline";
import { buildCandleSequenceConditions } from "../src/lib/rextora/strategy/conditions/candleSequenceDrawing";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { storedToDefinition } from "../src/lib/rextora/strategy/definition/bridge";
import { computeStrategyHash } from "../src/lib/rextora/strategy/strategyHash";


function leaf(partial: Partial<LeafCondition> & Pick<LeafCondition, "type" | "category">): LeafCondition {
  return {
    id: newLeafId(),
    enabled: true,
    parameters: {},
    comparison: "true",
    value: true,
    validationStatus: "ok",
    ...partial
  };
}

describe("Priority #3 strategy builder", () => {
  let cleanupIsolated: (() => void) | undefined;

  beforeEach(() => {
    cleanupIsolated?.();
    cleanupIsolated = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
  });

  afterEach(() => {
    for (const s of listStrategies()) {
      if (s.id === RETIRED_SAFE_STRATEGY_ID) continue;
      try {
        deleteStrategy(s.id);
      } catch {
        /* ignore */
      }
    }
    cleanupIsolated?.();
    cleanupIsolated = undefined;
  });

  it("1. retired SAFE is not a loaded strategy", () => {
    expect(getStrategyById(RETIRED_SAFE_STRATEGY_ID)).toBeUndefined();
    expect(() => saveStrategy(RETIRED_SAFE_STRATEGY_ID, { name: "hacked" })).toThrow();
    deleteStrategy(RETIRED_SAFE_STRATEGY_ID);
    expect(getStrategyById(RETIRED_SAFE_STRATEGY_ID)).toBeUndefined();
  });

  it("2-4. clone gets new id, new hash, preserves sourceStrategyId", () => {
    const source = createStrategy({ name: "편집원본", timeframe: "15m", strategyType: "safe_params" });
    const copy = copyStrategy(source.id, "편집용복사");
    expect(copy.id).not.toBe(RETIRED_SAFE_STRATEGY_ID);
    expect(copy.id).not.toBe(source.id);
    expect(copy.sourceStrategyId).toBe(source.id);
    expect(copy.locked).toBe(false);
    expect(isTestStrategyRecord(copy as never)).toBe(false);
  });

  it("5-6. invalid / unsupported conditions rejected", () => {
    const def = defaultDefinition({ strategyId: "custom_testx", strategyName: "t", timeframe: "15m" });
    const bad = leaf({ type: "ema", category: "indicator" });
    (bad as { type: string }).type = "not_a_real_condition";
    def.entryConditions.long.children.push(bad);
    const v = validateCanonicalDefinition(def);
    expect(v.ok).toBe(false);
    if (!v.ok) expect(v.errors.some((e) => e.includes("지원하지 않는"))).toBe(true);
  });

  it("validates OB/FVG detector parameters while preserving legacy omitted defaults", () => {
    const def = defaultDefinition({ strategyId: "ob_fvg_parameter_validation", strategyName: "OB FVG validation" });
    const orderBlock = leaf({
      type: "bullish_order_block",
      category: "order_block",
      parameters: { min_volume_mult: -0.1, max_age_bars: 10.5 },
    });
    const fvg = leaf({
      type: "bullish_fvg",
      category: "fvg",
      parameters: { min_gap_pct: Number.NaN, partial_fill_pct: 101 },
    });
    def.entryConditions.long.children = [orderBlock, fvg];
    const invalid = validateCanonicalDefinition(def);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.some((error) => error.includes("최소 거래량 배수"))).toBe(true);
      expect(invalid.errors.some((error) => error.includes("최대 유효 봉"))).toBe(true);
      expect(invalid.errors.some((error) => error.includes("최소 갭"))).toBe(true);
      expect(invalid.errors.some((error) => error.includes("갭 채움 비율"))).toBe(true);
    }

    orderBlock.parameters = {};
    fvg.parameters = {};
    expect(validateCanonicalDefinition(def).ok).toBe(true);
  });

  it("validates structure/trendline/zone parameters without rejecting legacy omissions", () => {
    const def = defaultDefinition({ strategyId: "structure_zone_parameter_validation", strategyName: "Structure zone validation" });
    const structure = leaf({
      type: "break_of_structure",
      category: "structure",
      parameters: { atr_period: 0, confirmation_candles: -1, wick_inclusion: "yes" as never },
    });
    const trendline = leaf({
      type: "support_trend_line",
      category: "trend_line",
      parameters: { min_pivot_count: 1.5, slope_min: 2, slope_max: 1 },
    });
    const zone = leaf({
      type: "demand_zone",
      category: "supply_demand",
      parameters: { lookback: 2.5, first_touch_only: 1 as never },
    });
    def.entryConditions.long.children = [structure, trendline, zone];
    const invalid = validateCanonicalDefinition(def);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) {
      expect(invalid.errors.some((error) => error.includes("ATR 계산 기간"))).toBe(true);
      expect(invalid.errors.some((error) => error.includes("확인 봉 수"))).toBe(true);
      expect(invalid.errors.some((error) => error.includes("윅 포함"))).toBe(true);
      expect(invalid.errors.some((error) => error.includes("최소 피벗 수"))).toBe(true);
      expect(invalid.errors.some((error) => error.includes("기울기"))).toBe(true);
      expect(invalid.errors.some((error) => error.includes("조회 구간"))).toBe(true);
      expect(invalid.errors.some((error) => error.includes("첫 접촉만"))).toBe(true);
    }

    structure.parameters = {};
    trendline.parameters = {};
    zone.parameters = {};
    expect(validateCanonicalDefinition(def).ok).toBe(true);
  });

  it("preserves the legacy one-pivot setting that the detector safely treats as two", () => {
    const def = defaultDefinition({ strategyId: "trendline_minimum_pivot_validation", strategyName: "Trendline pivot validation" });
    def.entryConditions.long.children = [leaf({
      type: "support_trend_line",
      category: "trend_line",
      parameters: { min_pivot_count: 1 },
    })];

    const result = validateCanonicalDefinition(def);
    expect(result.ok).toBe(true);
  });

  it.each([
    ["reversed", [80, 20]],
    ["non-finite", [Number.NaN, 80]],
    ["wrong-length", [20]],
  ] as const)("rejects a %s range for ordinary indicator comparisons", (_label, value) => {
    const def = defaultDefinition({
      strategyId: "indicator_range_validation",
      strategyName: "Indicator range validation",
    });
    def.entryConditions.long.children = [leaf({
      type: "rsi",
      category: "indicator",
      parameters: { period: 14 },
      comparison: "between",
      value: value as never,
    })];

    const result = validateCanonicalDefinition(def);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((error) => error.includes("비교 범위"))).toBe(true);
  });

  it("accepts ordered finite ranges including an exact-value interval", () => {
    const def = defaultDefinition({
      strategyId: "indicator_range_valid",
      strategyName: "Indicator range valid",
    });
    const rsi = leaf({
      type: "rsi",
      category: "indicator",
      parameters: { period: 14 },
      comparison: "between",
      value: [20, 80],
    });
    const sma = leaf({
      type: "sma",
      category: "indicator",
      parameters: { period: 14 },
      comparison: "between",
      value: [50, 50],
    });
    def.entryConditions.long.children = [rsi, sma];
    expect(validateCanonicalDefinition(def).ok).toBe(true);
  });

  it.each([
    ["null", null],
    ["range", [20, 80]],
    ["non-finite", Number.POSITIVE_INFINITY],
  ] as const)("rejects a %s scalar threshold for an RSI comparator", (_label, value) => {
    const def = defaultDefinition({
      strategyId: "indicator_scalar_validation",
      strategyName: "Indicator scalar validation",
    });
    def.entryConditions.long.children = [leaf({
      type: "rsi",
      category: "indicator",
      parameters: { period: 14 },
      comparison: "cross_above",
      value: value as never,
    })];

    const result = validateCanonicalDefinition(def);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((error) => error.includes("비교 기준값"))).toBe(true);
  });

  it("does not require hidden thresholds for price-vs-indicator comparison or direction-only operators", () => {
    const def = defaultDefinition({
      strategyId: "indicator_threshold_not_used",
      strategyName: "Indicator threshold not used",
    });
    def.entryConditions.long.children = [
      leaf({
        type: "sma",
        category: "indicator",
        parameters: { period: 14, compare_to_price: true },
        comparison: "above",
        value: null,
      }),
      leaf({
        type: "rsi",
        category: "indicator",
        parameters: { period: 14 },
        comparison: "increasing",
        value: null,
      }),
    ];
    expect(validateCanonicalDefinition(def).ok).toBe(true);
  });

  it.each(["min_volatility", "max_volatility"] as const)(
    "validates %s ATR periods and preserves legacy omitted defaults",
    (type) => {
      const def = defaultDefinition({ strategyId: `${type}_atr_period_validation`, strategyName: `${type} ATR period` });
      const condition = leaf({ type, category: "filter", parameters: { atr_period: 1.5 } });
      def.entryConditions.long.children = [condition];
      const invalid = validateCanonicalDefinition(def);
      expect(invalid.ok).toBe(false);
      if (!invalid.ok) expect(invalid.errors.some((error) => error.includes("ATR 계산 기간"))).toBe(true);

      condition.parameters.atr_period = 501;
      expect(validateCanonicalDefinition(def).ok).toBe(false);
      condition.parameters = {};
      expect(validateCanonicalDefinition(def).ok).toBe(true);
    },
  );

  it("validates ROC lookback periods while preserving omitted legacy defaults", () => {
    const def = defaultDefinition({ strategyId: "roc_period_validation", strategyName: "ROC period validation" });
    const roc = leaf({ type: "roc", category: "indicator", parameters: { period: 2.5 } });
    def.entryConditions.long.children = [roc];
    const invalid = validateCanonicalDefinition(def);
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.errors.some((error) => error.includes("ROC 계산 기간"))).toBe(true);

    roc.parameters = {};
    expect(validateCanonicalDefinition(def).ok).toBe(true);
  });

  it.each(["sma", "ema", "rsi", "atr"] as const)(
    "requires an explicit %s period to be a positive whole number while preserving legacy omissions",
    (type) => {
      const def = defaultDefinition({
        strategyId: `${type}_period_validation`,
        strategyName: `${type} period validation`,
      });
      const condition = leaf({ type, category: "indicator", parameters: { period: 0 } });
      def.entryConditions.long.children = [condition];
      expect(validateCanonicalDefinition(def).ok).toBe(false);

      condition.parameters.period = 1.5;
      expect(validateCanonicalDefinition(def).ok).toBe(false);

      condition.parameters = {};
      expect(validateCanonicalDefinition(def).ok).toBe(true);
    },
  );

  it.each(["sma", "ema", "vwap"] as const)(
    "rejects malformed %s price-comparison flags while preserving omitted legacy defaults",
    (type) => {
      const def = defaultDefinition({
        strategyId: `${type}_price_comparison_validation`,
        strategyName: `${type} price comparison validation`,
      });
      const condition = leaf({
        type,
        category: "indicator",
        parameters: { compare_to_price: "yes" as never },
        comparison: "above",
        value: 0,
      });
      def.entryConditions.long.children = [condition];
      expect(validateCanonicalDefinition(def).ok).toBe(false);

      condition.parameters.compare_to_price = false;
      expect(validateCanonicalDefinition(def).ok).toBe(true);
      condition.parameters.compare_to_price = true;
      expect(validateCanonicalDefinition(def).ok).toBe(true);
      condition.parameters = {};
      expect(validateCanonicalDefinition(def).ok).toBe(true);
    },
  );

  it("rejects unknown comparison operators in runtime canonical definitions", () => {
    const def = defaultDefinition({
      strategyId: "unknown_comparison_validation",
      strategyName: "Unknown comparison validation",
    });
    const condition = leaf({
      type: "ema",
      category: "indicator",
      parameters: { period: 5 },
      comparison: "not_a_comparison" as never,
    });
    def.entryConditions.long.children = [condition];

    const result = validateCanonicalDefinition(def);
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.errors.some((error) => error.includes("비교 연산자"))).toBe(true);
  });

  it("requires an explicit positive threshold for minimum quote volume", () => {
    const def = defaultDefinition({ strategyId: "quote_volume_threshold", strategyName: "quote volume threshold" });
    const condition = leaf({ type: "min_quote_volume", category: "filter", value: 0 });
    def.entryConditions.long.children.push(condition);
    expect(validateCanonicalDefinition(def).ok).toBe(false);
    condition.value = 1_000_000;
    expect(validateCanonicalDefinition(def).ok).toBe(true);
    condition.value = null;
    condition.parameters.min = 2_000_000;
    expect(validateCanonicalDefinition(def).ok).toBe(true);
  });

  it("rejects filter thresholds that disable or make the gate nonsensical", () => {
    const invalidCases: Array<{ type: LeafCondition["type"]; value: number }> = [
      { type: "cost_guard", value: 0.5 },
      { type: "breakout_volume_multiplier", value: 0 },
      { type: "quote_volume_rank", value: 1.5 },
      { type: "min_volatility", value: -0.1 },
      { type: "max_volatility", value: -1 },
      { type: "spread_limit", value: -0.01 },
    ];

    for (const invalidCase of invalidCases) {
      const def = defaultDefinition({ strategyId: `filter_${invalidCase.type}`, strategyName: invalidCase.type });
      def.entryConditions.long.children = [leaf({
        type: invalidCase.type,
        category: "filter",
        value: invalidCase.value,
      })];
      expect(validateCanonicalDefinition(def).ok, `${invalidCase.type}=${invalidCase.value}`).toBe(false);
    }

    for (const lookbackBars of [0, 1.5, 501]) {
      const def = defaultDefinition({ strategyId: `invalid-volume-lookback-${lookbackBars}`, strategyName: "Invalid volume lookback" });
      def.entryConditions.long.children = [leaf({
        type: "breakout_volume_multiplier",
        category: "filter",
        parameters: { lookback_bars: lookbackBars },
        comparison: "true",
        value: 1.5,
      })];
      expect(validateCanonicalDefinition(def).ok, `lookback_bars=${lookbackBars}`).toBe(false);
    }
  });

  it("7-8. AND / OR condition tree", () => {
    const candles = generateSyntheticCandles(80, 100, 0.001);
    const trueLeaf = leaf({ type: "breakout_volume_multiplier", category: "filter", value: 0, parameters: { mult: 0 } });
    // force true via volume mult 0
    trueLeaf.comparison = "true";
    const falseLeaf = leaf({
      type: "min_quote_volume",
      category: "filter",
      value: 1e18,
      comparison: "gt"
    });
    const andGroup = { ...emptyGroup("AND"), children: [trueLeaf, falseLeaf] };
    const orGroup = { ...emptyGroup("OR"), children: [trueLeaf, falseLeaf] };
    const ctx = { candles, bar: 50, quoteVolume: 0 };
    expect(evaluateConditionNode(andGroup, ctx)).toBe(false);
    expect(evaluateConditionNode(orGroup, ctx)).toBe(true);
  });

  it("fails closed when required market context is unavailable", () => {
    const candles = generateSyntheticCandles(80, 100, 0.001);
    candles[50] = { ...candles[50]!, quoteVolume: 2_000_000 };
    const quoteVolume = leaf({ type: "min_quote_volume", category: "filter", value: 1_000_000 });
    const rank = leaf({ type: "quote_volume_rank", category: "filter", value: 10 });
    const spread = leaf({ type: "spread_limit", category: "filter", value: 0.005 });
    const cost = leaf({ type: "cost_guard", category: "filter", value: 3 });

    expect(evaluateConditionNode(quoteVolume, { candles, bar: 50 })).toBe(true);
    expect(evaluateConditionNode(quoteVolume, { candles, bar: 51 })).toBe(false);
    expect(evaluateConditionNode(rank, { candles, bar: 50 })).toBe(false);
    expect(evaluateConditionNode(rank, { candles, bar: 50, quoteVolumeRank: 5 })).toBe(true);
    expect(evaluateConditionNode(spread, { candles, bar: 50 })).toBe(false);
    expect(evaluateConditionNode(spread, { candles, bar: 50, spreadPct: 0.001 })).toBe(true);
    expect(evaluateConditionNode(cost, { candles, bar: 50 })).toBe(false);
    expect(evaluateConditionNode(cost, { candles, bar: 50, expectedReward: 0.1 })).toBe(true);

    const definition = defaultDefinition({ strategyId: "context_cost_guard", strategyName: "context cost guard" });
    definition.entryConditions.long = { ...emptyGroup("AND"), children: [cost] };
    expect(evaluateBuilderSignal(definition, { candles, bar: 50 })).toBe("LONG");
    definition.risk.takeProfitAtrMult = 0;
    expect(evaluateBuilderSignal(definition, { candles, bar: 50 })).toBe("FLAT");
  });

  it("preserves authoritative quote-asset volume from Binance klines", () => {
    const [candle] = candlesFromBinanceKlines([
      [1, 10, 12, 9, 11, 25, 2, 275, 3, 0, 0, 0],
    ]);
    expect(candle?.quoteVolume).toBe(275);
    const [withoutQuoteVolume] = candlesFromBinanceKlines([[1, 10, 12, 9, 11, 25, 2]]);
    expect(withoutQuoteVolume?.quoteVolume).toBeUndefined();
  });

  it("reports missing quote-rank and historical-spread context in customer terms", () => {
    const def = defaultDefinition({ strategyId: "missing_context", strategyName: "Missing context" });
    def.entryConditions.long.children = [
      leaf({ type: "quote_volume_rank", category: "filter", value: 10 }),
      leaf({ type: "spread_limit", category: "filter", value: 0.2 }),
    ];
    const reasons = getUnavailableBuilderContextReasons(def, {
      candles: generateSyntheticCandles(80),
      bar: 50,
    });
    expect(reasons).toContain("거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.");
    expect(reasons).toContain("스프레드 조건에 필요한 해당 시점의 매수·매도 호가 데이터가 없습니다.");
  });

  it("evaluates an explicit multi-candle shape using current/past bars only", () => {
    const candles = generateSyntheticCandles(4, 100, 0);
    candles[1] = { ...candles[1]!, open: 10, high: 20, low: 8, close: 18 };
    candles[2] = { ...candles[2]!, open: 18, high: 20, low: 10, close: 12 };
    const priorBullish = leaf({
      type: "candle_body_ratio",
      category: "indicator",
      comparison: "above",
      value: 0.5,
      parameters: {
        offset_bars: 1,
        direction: "bullish",
        max_upper_wick_ratio: 0.2,
        max_lower_wick_ratio: 0.2,
      },
    });
    const currentBearish = leaf({
      type: "candle_body_ratio",
      category: "indicator",
      comparison: "above",
      value: 0.5,
      parameters: { offset_bars: 0, direction: "bearish" },
    });
    const sequence = { ...emptyGroup("AND"), children: [priorBullish, currentBearish] };

    expect(evaluateConditionNode(sequence, { candles, bar: 2 })).toBe(true);
    expect(evaluateConditionNode(sequence, { candles, bar: 1 })).toBe(false);
    expect(evaluateConditionNode({
      ...sequence,
      children: [{ ...priorBullish, parameters: { ...priorBullish.parameters, max_upper_wick_ratio: 0.1 } }],
    }, { candles, bar: 2 })).toBe(false);
  });

  it("9. order-block detection", () => {
    const candles = generateSyntheticCandles(60, 50, 0.002);
    // craft impulse
    const i = 40;
    candles[i - 1] = { ...candles[i - 1], open: 110, close: 100, high: 111, low: 99, volume: 5000 };
    candles[i] = { ...candles[i], open: 100, close: 120, high: 121, low: 99, volume: 8000 };
    const atr = computeAtrSeries(
      candles.map((c) => c.high),
      candles.map((c) => c.low),
      candles.map((c) => c.close),
      14
    );
    const hit = detectOrderBlocks(candles, i + 1, atr[i + 1], "bullish", {
      bodyOnly: false,
      minImpulseAtrMult: 0.1,
      minImpulsePct: 0.01,
      minVolumeMult: 0.5,
      maxAgeBars: 20,
      mitigationPct: 10,
      firstTouchOnly: false,
      retestAllowed: true,
      entryInsideBlock: false,
      invalidateOnCloseBeyond: false
    });
    expect(hit.zone).not.toBeNull();
  });

  it("10. FVG detection", () => {
    const candles = generateSyntheticCandles(40, 10, 0.001);
    candles[10] = { ...candles[10], high: 100, low: 99, open: 99.5, close: 99.8 };
    candles[11] = { ...candles[11], high: 101, low: 100, open: 100, close: 100.5 };
    candles[12] = { ...candles[12], high: 105, low: 103, open: 103, close: 104 };
    const r = detectFvg(candles, 12, 1, "bullish", {
      minGapAbs: 0,
      minGapPct: 0.01,
      atrRelativeMult: 0,
      partialFillPct: 1,
      fullFillInvalidates: false,
      maxAgeBars: 20,
      firstTouchOnly: false,
      entryInsideGap: false,
      invalidateOnCloseThrough: false
    });
    expect(r.zone).not.toBeNull();
  });

  it("11-13. trend-line, S/R, structure", () => {
    const candles = generateSyntheticCandles(100, 7, 0.0015);
    const atr = computeAtrSeries(
      candles.map((c) => c.high),
      candles.map((c) => c.low),
      candles.map((c) => c.close),
      14
    );
    const bar = 80;
    const tl = detectTrendLine(candles, bar, "ascending_trend_line", {
      minPivotCount: 2,
      minTouchCount: 1,
      slopeMin: -1,
      slopeMax: 10,
      tolerancePct: 5,
      breakoutByClose: true,
      breakoutByWick: false,
      confirmationCandles: 0,
      retestRequired: false,
      maxAgeBars: 100
    });
    expect(tl.line === null || typeof tl.hit === "boolean").toBe(true);
    const sr = detectSupportResistance(candles, bar, "previous_high", {
      lookback: 30,
      minTouches: 1,
      tolerancePct: 5,
      zoneWidthPct: 1,
      volumeConfirmation: false,
      breakoutConfirmation: false,
      maxAgeBars: 100
    });
    expect(typeof sr.hit).toBe("boolean");
    const st = detectStructureAt(candles, bar, atr, "bullish_structure", {
      pivotLookback: 3,
      minSwingDistancePct: 0.01,
      confirmationCandles: 0,
      closeConfirmation: true,
      wickInclusion: false,
      atrThresholdMult: 0.1
    });
    expect(typeof st).toBe("boolean");
  });

  it("applies maxAgeBars to the actual previous-high/low source candle", () => {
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
    candles[3] = { ...candles[3]!, open: 104, high: 105, low: 103, close: 104 };
    candles[9] = { ...candles[9]!, open: 104.8, high: 105, low: 104.7, close: 104.9 };
    const params = {
      lookback: 6,
      minTouches: 1,
      tolerancePct: 0.2,
      zoneWidthPct: 0.3,
      volumeConfirmation: false,
      breakoutConfirmation: false,
      maxAgeBars: 2,
    };

    expect(detectSupportResistance(candles, 9, "previous_high", params)).toMatchObject({
      hit: false,
      zone: null,
    });
    expect(detectSupportResistance(candles, 9, "previous_high", {
      ...params,
      maxAgeBars: 6,
    })).toMatchObject({
      hit: true,
      zone: { createdAt: 3, price: 105 },
    });

    const lowCandles = closes.map((close, index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: close,
      high: close + 0.1,
      low: close - 0.1,
      close,
      volume: 100,
    }));
    lowCandles[3] = { ...lowCandles[3]!, open: 96, high: 97, low: 95, close: 96 };
    lowCandles[9] = { ...lowCandles[9]!, open: 95.2, high: 95.3, low: 95.1, close: 95.2 };
    expect(detectSupportResistance(lowCandles, 9, "previous_low", params)).toMatchObject({
      hit: false,
      zone: null,
    });
    expect(detectSupportResistance(lowCandles, 9, "previous_low", {
      ...params,
      maxAgeBars: 6,
    })).toMatchObject({
      hit: true,
      zone: { createdAt: 3, price: 95 },
    });
  });

  it("waits for the configured number of persistent structure-confirmation candles", () => {
    const values = [100, 105, 95, 104, 96, 100, 101, 107, 107.5];
    const candles = values.map((close, index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: close - 0.1,
      high: close + 0.2,
      low: close - 0.2,
      close,
      volume: 100,
    }));
    candles[1] = { ...candles[1]!, high: 106, low: 104 };
    candles[2] = { ...candles[2]!, high: 96, low: 94 };
    candles[3] = { ...candles[3]!, high: 105, low: 103 };
    candles[4] = { ...candles[4]!, high: 97, low: 95 };
    candles[5] = { ...candles[5]!, high: 100.2, low: 99.8 };
    candles[6] = { ...candles[6]!, high: 101.2, low: 100.8 };
    candles[7] = { ...candles[7]!, high: 107.2, low: 106.8 };
    candles[8] = { ...candles[8]!, high: 107.7, low: 107.3 };
    const atr = computeAtrSeries(
      candles.map((c) => c.high),
      candles.map((c) => c.low),
      candles.map((c) => c.close),
      2,
    );
    const params = {
      pivotLookback: 1,
      minSwingDistancePct: 0,
      confirmationCandles: 0,
      closeConfirmation: true,
      wickInclusion: false,
      atrThresholdMult: 0,
    };
    expect(detectStructureAt(candles, 7, atr, "break_of_structure", params)).toBe(true);
    expect(detectStructureAt(candles, 7, atr, "break_of_structure", {
      ...params,
      confirmationCandles: 1,
    })).toBe(false);
    expect(detectStructureAt(candles, 8, atr, "break_of_structure", {
      ...params,
      confirmationCandles: 1,
    })).toBe(true);
  });

  it("detects ChoCH when a confirmed lower low breaks a prior higher-high/higher-low structure", () => {
    const values: Array<[number, number, number]> = [
      [103, 98, 100],
      [101, 95, 97],
      [102, 98, 100],
      [108, 99, 105],
      [104, 101, 102],
      [103, 100, 101],
      [106, 102, 104],
      [110, 103, 108],
      [107, 97, 100],
      [102, 90, 93],
      [100, 92, 95],
    ];
    const candles = values.map(([high, low, close], index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: close - 0.1,
      high,
      low,
      close,
      volume: 100,
    }));
    const atr = computeAtrSeries(
      candles.map((candle) => candle.high),
      candles.map((candle) => candle.low),
      candles.map((candle) => candle.close),
      2,
    );
    const params = {
      pivotLookback: 1,
      minSwingDistancePct: 0,
      confirmationCandles: 0,
      closeConfirmation: true,
      wickInclusion: false,
      atrThresholdMult: 0,
    };

    expect(detectStructureAt(candles.slice(0, 9), 8, atr, "bullish_structure", params)).toBe(true);
    expect(detectStructureAt(candles.slice(0, 9), 8, atr, "change_of_character", params)).toBe(false);
    expect(detectStructureAt(candles, 10, atr, "change_of_character", params)).toBe(true);
    expect(detectStructureAt(candles, 10, atr, "change_of_character", {
      ...params,
      confirmationCandles: 1,
    })).toBe(false);

    const bearishToBullishValues: Array<[number, number, number]> = [
      [107, 103, 105],
      [110, 100, 108],
      [105, 100, 103],
      [101, 95, 100],
      [103, 97, 99],
      [105, 97, 102],
      [100, 95, 97],
      [97, 90, 93],
      [98, 93, 95],
      [115, 94, 112],
      [110, 100, 105],
    ];
    const bearishToBullishCandles = bearishToBullishValues.map(([high, low, close], index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: close - 0.1,
      high,
      low,
      close,
      volume: 100,
    }));
    const bearishToBullishAtr = computeAtrSeries(
      bearishToBullishCandles.map((candle) => candle.high),
      bearishToBullishCandles.map((candle) => candle.low),
      bearishToBullishCandles.map((candle) => candle.close),
      2,
    );
    expect(detectStructureAt(bearishToBullishCandles.slice(0, 9), 8, bearishToBullishAtr, "bearish_structure", params)).toBe(true);
    expect(detectStructureAt(bearishToBullishCandles, 10, bearishToBullishAtr, "change_of_character", params)).toBe(true);
    expect(detectStructureAt(bearishToBullishCandles, 10, bearishToBullishAtr, "change_of_character", {
      ...params,
      confirmationCandles: 1,
    })).toBe(false);
  });

  it("14. indicator conditions", () => {
    const candles = generateSyntheticCandles(50, 3, 0.001);
    const rsi = buildIndicatorSeries(candles, "rsi", 14);
    expect(rsi.length).toBe(candles.length);
    expect(compareValues(rsi, 40, "between", [0, 100])).toBe(true);
    const ema = buildIndicatorSeries(candles, "ema", 10);
    expect(compareValues(ema, 40, "increasing", null)).toBeTypeOf("boolean");
  });

  it("evaluates remaining indicator and market-filter contracts with threshold flips", () => {
    const candles = (closes: number[], options?: { volumes?: number[]; quoteVolumes?: number[] }) =>
      closes.map((close, index) => ({
        openTime: index * 60_000,
        closeTime: (index + 1) * 60_000 - 1,
        open: close,
        high: close + (index > 0 ? 2 : 1),
        low: close - (index > 0 ? 2 : 1),
        close,
        volume: options?.volumes?.[index] ?? 10,
        ...(options?.quoteVolumes ? { quoteVolume: options.quoteVolumes[index] } : {}),
      }));
    const rising = candles(Array.from({ length: 15 }, (_, index) => 100 + index));
    // ATR-period conditions are only authoritative after the configured
    // warm-up boundary (the default 14-period ATR is valid at index 14).
    const volatilityCandles = candles(Array.from({ length: 15 }, () => 100));
    const volatilityPeriodCandles = candles([100, 100, 100, 100]).map((candle, index) => ({
      ...candle,
      high: 100 + (index === 1 ? 10 : 0.5),
      low: 100 - (index === 1 ? 0 : 0.5),
    }));
    const volumeCandles = candles(
      Array.from({ length: 22 }, () => 100),
      { volumes: [...Array.from({ length: 21 }, () => 10), 25] },
    );
    const marketContext = { candles: volatilityCandles, bar: 14 };

    const cases: Array<{
      name: string;
      condition: LeafCondition;
      context: Parameters<typeof evaluateConditionNode>[1];
      flipped: LeafCondition;
      expectedTrue: true;
      expectedAfterFlip: false;
    }> = [
      {
        name: "EMA price comparison reacts to period",
        condition: leaf({ type: "ema", category: "indicator", parameters: { period: 2, compare_to_price: true }, comparison: "above", value: 0 }),
        context: { candles: candles([100, 90, 120]), bar: 2 },
        flipped: leaf({ type: "ema", category: "indicator", parameters: { period: 1, compare_to_price: true }, comparison: "above", value: 0 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "RSI threshold uses the computed oscillator",
        condition: leaf({ type: "rsi", category: "indicator", parameters: { period: 14 }, comparison: "above", value: 99 }),
        context: { candles: rising, bar: 14 },
        flipped: leaf({ type: "rsi", category: "indicator", parameters: { period: 14 }, comparison: "above", value: 100.1 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "ATR threshold uses the computed range",
        condition: leaf({ type: "atr", category: "indicator", parameters: { period: 2 }, comparison: "above", value: 3 }),
        context: marketContext,
        flipped: leaf({ type: "atr", category: "indicator", parameters: { period: 2 }, comparison: "above", value: 5 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "volume threshold uses current candle volume",
        condition: leaf({ type: "volume", category: "indicator", parameters: { period: 20 }, comparison: "above", value: 20 }),
        context: { candles: volumeCandles, bar: 21 },
        flipped: leaf({ type: "volume", category: "indicator", parameters: { period: 20 }, comparison: "above", value: 30 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "minimum quote volume is inclusive at the boundary",
        condition: leaf({ type: "min_quote_volume", category: "filter", value: 200 }),
        context: { ...marketContext, quoteVolume: 200 },
        flipped: leaf({ type: "min_quote_volume", category: "filter", value: 200.01 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "quote-volume rank honors the maximum rank",
        condition: leaf({ type: "quote_volume_rank", category: "filter", value: 10 }),
        context: { ...marketContext, quoteVolumeRank: 5 },
        flipped: leaf({ type: "quote_volume_rank", category: "filter", value: 4 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "minimum volatility honors the ATR percentage threshold",
        condition: leaf({ type: "min_volatility", category: "filter", value: 3.9 }),
        context: marketContext,
        flipped: leaf({ type: "min_volatility", category: "filter", value: 4.1 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "maximum volatility honors the ATR percentage threshold",
        condition: leaf({ type: "max_volatility", category: "filter", value: 4.1 }),
        context: marketContext,
        flipped: leaf({ type: "max_volatility", category: "filter", value: 3.9 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "minimum volatility uses its configured ATR calculation period",
        condition: leaf({ type: "min_volatility", category: "filter", parameters: { atr_period: 3 }, value: 2 }),
        context: { candles: volatilityPeriodCandles, bar: 3 },
        flipped: leaf({ type: "min_volatility", category: "filter", parameters: { atr_period: 1 }, value: 2 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "maximum volatility uses its configured ATR calculation period",
        condition: leaf({ type: "max_volatility", category: "filter", parameters: { atr_period: 1 }, value: 2 }),
        context: { candles: volatilityPeriodCandles, bar: 3 },
        flipped: leaf({ type: "max_volatility", category: "filter", parameters: { atr_period: 3 }, value: 2 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "spread limit honors the maximum spread threshold",
        condition: leaf({ type: "spread_limit", category: "filter", value: 0.2 }),
        context: { ...marketContext, spreadPct: 0.1 },
        flipped: leaf({ type: "spread_limit", category: "filter", value: 0.05 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "cost guard rejects reward below required modeled cost multiple",
        condition: leaf({ type: "cost_guard", category: "filter", value: 3 }),
        context: { ...marketContext, expectedReward: 0.1, side: "LONG" as const },
        flipped: leaf({ type: "cost_guard", category: "filter", value: 1000 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
      {
        name: "breakout-volume multiplier compares against prior-volume average",
        condition: leaf({ type: "breakout_volume_multiplier", category: "filter", value: 2 }),
        context: { candles: volumeCandles, bar: 21 },
        flipped: leaf({ type: "breakout_volume_multiplier", category: "filter", value: 3 }),
        expectedTrue: true,
        expectedAfterFlip: false,
      },
    ];

    for (const scenario of cases) {
      expect(evaluateConditionNode(scenario.condition, scenario.context), scenario.name).toBe(scenario.expectedTrue);
      expect(evaluateConditionNode(scenario.flipped, scenario.context), `${scenario.name} threshold/parameter flip`).toBe(scenario.expectedAfterFlip);
    }
  });

  it("compares the close to the computed indicator when compare_to_price is enabled", () => {
    const candles = [100, 90, 120].map((close, index) => ({
      openTime: index * 60_000,
      closeTime: (index + 1) * 60_000 - 1,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
      volume: 10,
    }));
    const closeAboveSma = leaf({
      type: "sma",
      category: "indicator",
      parameters: { period: 2, compare_to_price: true },
      comparison: "above",
      value: 1_000,
    });
    const closeCrossesAboveSma = leaf({
      type: "sma",
      category: "indicator",
      parameters: { period: 2, compare_to_price: true },
      comparison: "cross_above",
      value: 1_000,
    });
    const closeAboveVwap = leaf({
      type: "vwap",
      category: "indicator",
      parameters: { compare_to_price: true },
      comparison: "above",
      value: 1_000,
    });
    const closeBelowSma = leaf({
      type: "sma",
      category: "indicator",
      parameters: { period: 2, compare_to_price: true },
      comparison: "below",
      value: -1_000,
    });
    const closeCrossesBelowSma = leaf({
      type: "sma",
      category: "indicator",
      parameters: { period: 2, compare_to_price: true },
      comparison: "cross_below",
      value: -1_000,
    });
    const thresholdSma = leaf({
      type: "sma",
      category: "indicator",
      parameters: { period: 2, compare_to_price: false },
      comparison: "above",
      value: 100,
    });
    const belowThresholdSma = { ...thresholdSma, value: 106 };

    // At bar 2, SMA(2) is 105 and close is 120. The configured scalar
    // threshold must not replace the indicator line in price-comparison mode.
    expect(evaluateConditionNode(closeAboveSma, { candles, bar: 2 })).toBe(true);
    expect(evaluateConditionNode(closeCrossesAboveSma, { candles, bar: 2 })).toBe(true);
    expect(evaluateConditionNode(closeAboveVwap, { candles, bar: 2 })).toBe(true);
    expect(evaluateConditionNode(thresholdSma, { candles, bar: 2 })).toBe(true);
    expect(evaluateConditionNode(belowThresholdSma, { candles, bar: 2 })).toBe(false);

    const fallingCandles = [120, 130, 90].map((close, index) => ({
      ...candles[index]!,
      open: close,
      high: close + 1,
      low: close - 1,
      close,
    }));
    expect(evaluateConditionNode(closeBelowSma, { candles: fallingCandles, bar: 2 })).toBe(true);
    expect(evaluateConditionNode(closeCrossesBelowSma, { candles: fallingCandles, bar: 2 })).toBe(true);
  });

  it("evaluates authored ROC thresholds causally through the canonical condition path", () => {
    const def = defaultDefinition({ strategyId: "roc-backtest-contract", strategyName: "ROC Backtest contract" });
    def.entryConditions.long.children = [leaf({
      type: "roc",
      category: "indicator",
      parameters: { period: 14 },
      comparison: "above",
      value: 1.5,
    })];
    const candles = generateSyntheticCandles(31, 100, 0).map((candle) => ({
      ...candle,
      open: 100,
      high: 101,
      low: 99,
      close: 100,
    }));
    candles[30] = { ...candles[30]!, open: 100, high: 102.1, low: 99.9, close: 102 };
    const appended = [...candles, {
      openTime: candles[30]!.openTime + 900_000,
      open: 1,
      high: 10_000,
      low: 0.1,
      close: 9_000,
      volume: 1,
    }];

    expect(buildIndicatorSeries(candles, "roc", 14)[30]).toBeCloseTo(2);
    expect(evaluateConditionNode(def.entryConditions.long, { candles, bar: 30 })).toBe(true);
    expect(evaluateBuilderSignal(def, { candles, bar: 30 })).toBe("LONG");
    expect(evaluateBuilderSignal(def, { candles: appended, bar: 30 })).toBe("LONG");
    const backtest = runConditionBuilderBacktest({
      def,
      symbol: "TESTUSDT",
      candles,
      balance: 10_000,
      feeRate: 0,
      slippageRate: 0,
    });
    expect(backtest.trades[0]).toMatchObject({
      symbol: "TESTUSDT",
      side: "LONG",
      signalType: "CONDITION_BUILDER",
      entryBar: 30,
    });
    expect(backtest.endingBalance).toBeTypeOf("number");
    const aboveObservedThreshold = {
      ...def,
      entryConditions: {
        ...def.entryConditions,
        long: {
          ...def.entryConditions.long,
          children: [{ ...def.entryConditions.long.children[0]!, value: 2.1 }],
        },
      },
    };
    expect(evaluateBuilderSignal(aboveObservedThreshold, { candles, bar: 30 })).toBe("FLAT");
  });

  it("15. stop-loss and take-profit mapping via definition save", () => {
    const source = createStrategy({ name: "정의원본", timeframe: "15m", strategyType: "safe_params" });
    const copy = copyStrategy(source.id);
    const def = defaultDefinition({
      strategyId: copy.id,
      strategyName: copy.name,
      strategyType: "safe_params",
      timeframe: "15m",
      sourceStrategyId: source.id,
      safeParams: copy.params as unknown as Record<string, number | boolean>,
      risk: {
        stopLossAtrMult: 2.5,
        takeProfitAtrMult: 5,
        useTrailing: true,
        trailAtrMult: 3,
        maxHoldBars: 10,
        oppositeSignalExit: true,
        structureInvalidationExit: false,
        partialExitEnabled: false
      }
    });
    const saved = saveStrategy(copy.id, { definition: def });
    expect(saved.params.sl_atr_mult).toBe(2.5);
    expect(saved.params.tp_atr_mult).toBe(5);
  });

  it("16-18. save/reload, delete editable, retired SAFE stays absent", () => {
    const created = createStrategy({ name: "임시전략", timeframe: "15m", strategyType: "safe_params" });
    const reloaded = getStrategyById(created.id);
    expect(reloaded?.name).toBe("임시전략");
    deleteStrategy(created.id);
    expect(getStrategyById(created.id)).toBeUndefined();
    deleteStrategy(RETIRED_SAFE_STRATEGY_ID);
    expect(getStrategyById(RETIRED_SAFE_STRATEGY_ID)).toBeUndefined();
  });

  it("19. backtest integration for user strategy and clone", async () => {
    const source = createStrategy({ name: "백테스트원본", timeframe: "15m", strategyType: "safe_params" });
    const copy = copyStrategy(source.id);
    const result = await runConfiguredBacktest({
      strategyId: copy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      balance: 10000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: "synthetic-test",
    });
    expect(result.report.validation.noRealOrders).toBe(true);
    expect(result.trades.length).toBeGreaterThanOrEqual(0);
    expect(result.report.dataSource).toBe("synthetic-test");
  });

  it("hands a saved ROC condition-builder strategy to the existing synthetic Backtest runner", async () => {
    const strategy = createStrategy({
      name: "ROC condition-builder handoff",
      timeframe: "15m",
      strategyType: "condition_builder",
    });
    const definition = defaultDefinition({
      strategyId: strategy.id,
      strategyName: strategy.name,
      strategyType: "condition_builder",
      timeframe: "15m",
    });
    definition.entryConditions.long = {
      ...emptyGroup("AND"),
      children: [leaf({
        type: "roc",
        category: "indicator",
        parameters: { period: 14 },
        comparison: "above",
        value: -100,
      })],
    };
    const savedStrategy = saveStrategy(strategy.id, { definition });

    const now = Date.now();
    const result = await runConfiguredBacktest({
      strategyId: strategy.id,
      symbols: ["TESTUSDT"],
      timeframe: "15m",
      fromOpenTime: now - 3 * 24 * 60 * 60 * 1000,
      toOpenTime: now,
      balance: 10_000,
      feeRate: 0,
      slippageRate: 0,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: "synthetic-test",
    });

    expect(result.report.dataSource).toBe("synthetic-test");
    expect(result.report.strategyId).toBe(strategy.id);
    expect(result.report.strategyHash).toBe(savedStrategy.strategyHash);
    expect(result.report.validation.noRealOrders).toBe(true);
    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades[0]?.signalType).toBe("CONDITION_BUILDER");
  });

  it("20-21. paper apply and live candidate mark", () => {
    const source = createStrategy({ name: "적용원본", timeframe: "15m", strategyType: "safe_params" });
    const copy = copyStrategy(source.id);
    const paper = setPaperActiveStrategy(copy.id);
    expect(paper.paperActive).toBe(true);
    const live = setLiveActiveStrategy(copy.id);
    expect(live.liveActive).toBe(true);
    expect(live.liveEligible).toBe(true);
    expect(() => setPaperActiveStrategy(RETIRED_SAFE_STRATEGY_ID)).toThrow();
  });

  it("22-23. catalog + empty preview contract helpers", () => {
    const catalog = getSafeParamCatalog();
    expect(catalog.length).toBeGreaterThanOrEqual(47);
    expect(SNAPSHOT_CONFIRMED_KEYS.length).toBe(13);
    const confirmed = catalog.filter((c) => c.confirmedInDataFile);
    expect(confirmed.length).toBeGreaterThanOrEqual(13);
    const unconfirmed = catalog.filter((c) => !c.confirmedInDataFile);
    expect(unconfirmed.every((c) => c.sourceLabel === "unconfirmed")).toBe(true);
  });

  it("24. validateStrategyById fails closed for retired SAFE", () => {
    const v = validateStrategyById(RETIRED_SAFE_STRATEGY_ID);
    expect(v.ok).toBe(false);
  });

  it("25. restore clone from source", () => {
    const source = createStrategy({ name: "복원원본", timeframe: "15m", strategyType: "safe_params" });
    const copy = copyStrategy(source.id);
    const edited = saveStrategy(copy.id, { params: { ...copy.params, ema_fast: 99 } });
    expect(edited.params.ema_fast).toBe(99);
    const restored = restoreCloneFromSource(copy.id);
    expect(restored.params.ema_fast).toBe(getStrategyById(source.id)!.params.ema_fast);
  });

  it("builder signal FLAT when empty groups", () => {
    const def = defaultDefinition({ strategyId: "x", strategyName: "x", timeframe: "15m" });
    const candles = generateSyntheticCandles(50, 1, 0.001);
    expect(evaluateBuilderSignal(def, { candles, bar: 40 })).toBe("FLAT");
  });

  it("persists drawn sequence identity and executes it in the existing condition-builder Backtest engine", () => {
    const strategy = createStrategy({ name: "차트 시퀀스 통합", timeframe: "15m", strategyType: "condition_builder" });
    const historical = Array.from({ length: 80 }, (_, index) => {
      const open = 100 + index * 0.01 + 0.01;
      return {
        openTime: index * 900_000,
        open,
        high: open + 0.015,
        low: open - 0.005,
        close: open - 0.01,
        volume: 10,
      };
    });
    historical[32] = { ...historical[32]!, openTime: 32 * 900_000, open: 100.33, high: 100.35, low: 100.31, close: 100.35, volume: 10 };
    historical[33] = { ...historical[33]!, openTime: 33 * 900_000, open: 100.35, high: 100.37, low: 100.33, close: 100.33, volume: 10 };
    historical[34] = { ...historical[34]!, openTime: 34 * 900_000, open: 100.33, high: 100.35, low: 100.31, close: 100.35, volume: 10 };
    const drawn = buildCandleSequenceConditions(
      historical.map((candle) => ({ time: candle.openTime, ...candle })),
      [32, 33, 34],
      0,
    );
    expect(drawn.ok).toBe(true);
    if (!drawn.ok) return;
    const definition = storedToDefinition(strategy);
    definition.entryConditions.long = drawn.group;
    definition.risk.maxHoldBars = 2;
    const saved = saveStrategy(strategy.id, { definition });
    const reloaded = getStrategyById(strategy.id);
    expect(reloaded?.strategyHash).toBe(saved.strategyHash);
    const reloadedDefinition = storedToDefinition(reloaded!);
    expect(reloadedDefinition.entryConditions.long).toEqual(drawn.group);
    expect(reloaded?.strategyHash).toBe(computeStrategyHash(reloadedDefinition));

    const simulation = runConditionBuilderBacktest({
      def: reloadedDefinition,
      symbol: "BTCUSDT",
      candles: historical,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
    });
    expect(simulation.trades.length).toBeGreaterThan(0);
    expect(simulation.trades.every((trade) => trade.signalType === "CONDITION_BUILDER")).toBe(true);
  });

  it("evaluates chart-authored zone, level, and trendline rules from explicit past anchors", () => {
    const candles = [
      { openTime: 0, open: 100, high: 102, low: 98, close: 100, volume: 10 },
      { openTime: 900_000, open: 100, high: 102, low: 98, close: 100, volume: 10 },
      { openTime: 1_800_000, open: 100, high: 111, low: 109.9, close: 110.5, volume: 10 },
    ];
    const authoredZone = leaf({
      type: "drawn_price_zone",
      category: "visual_pattern",
      parameters: {
        anchor_offset_bars: 1,
        low_close_ratio: 1.09,
        high_close_ratio: 1.12,
        side: "long",
        trigger: "close_inside",
        invalidate_on_close_beyond: true,
        first_touch_only: false,
      },
    });
    expect(evaluateConditionNode(authoredZone, { candles, bar: 2 })).toBe(true);

    const authoredLevel = leaf({
      type: "drawn_price_level",
      category: "visual_pattern",
      parameters: {
        anchor_offset_bars: 1,
        level_close_ratio: 1.05,
        trigger: "cross_above",
      },
    });
    expect(evaluateConditionNode(authoredLevel, { candles, bar: 2 })).toBe(true);
    expect(
      evaluateConditionNode(authoredLevel, {
        candles: [...candles, { ...candles[2]!, openTime: 2_700_000, high: 1_000_000 }],
        bar: 2,
      }),
    ).toBe(true);

    const authoredTrendline = leaf({
      type: "drawn_price_trendline",
      category: "visual_pattern",
      parameters: {
        start_offset_bars: 2,
        end_offset_bars: 1,
        start_close_ratio: 1,
        end_close_ratio: 1.05,
        tolerance_pct: 1,
        side: "support",
        trigger: "touch",
      },
    });
    expect(evaluateConditionNode(authoredTrendline, { candles, bar: 2 })).toBe(true);
  });

  it("hands an authored horizontal price-level rule to the existing Backtest engine", () => {
    const strategy = createStrategy({
      name: "차트 지정 수평선 백테스트",
      timeframe: "15m",
      strategyType: "condition_builder",
    });
    const definition = storedToDefinition(strategy);
    definition.entryConditions.long = {
      ...emptyGroup("AND"),
      children: [leaf({
        type: "drawn_price_level",
        category: "visual_pattern",
        parameters: {
          anchor_offset_bars: 1,
          level_close_ratio: 1,
          trigger: "touch",
        },
      })],
    };
    definition.risk.stopLossAtrMult = 0.2;
    definition.risk.takeProfitAtrMult = 0.25;
    definition.risk.maxHoldBars = 3;
    definition.risk.useTrailing = false;
    definition.positionSizing.baseBalancePct = 0.25;
    const candles = Array.from({ length: 40 }, (_, index) => ({
      openTime: index * 900_000,
      closeTime: (index + 1) * 900_000 - 1,
      open: 100,
      high: 102,
      low: 98,
      close: 100.5,
      volume: 100,
    }));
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
