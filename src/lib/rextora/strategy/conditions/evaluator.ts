import type { OhlcvCandle } from "../../data/ohlcvTypes";
import { computeAtrSeries } from "../../indicator/indicatorEngine";
import type { ConditionGroup, ConditionNode, LeafCondition, CanonicalStrategyDefinition } from "../definition/types";
import { detectStructureAt, type StructureParams } from "./structure";
import { detectOrderBlocks, type OrderBlockParams } from "./orderBlock";
import { detectFvg, type FvgParams } from "./fvg";
import { detectTrendLine, type TrendLineParams } from "./trendLine";
import { detectSupportResistance, type SrParams } from "./supportResistance";
import {
  detectSupplyDemand,
  type SupplyDemandParams,
} from "./supplyDemand";
import { buildIndicatorSeries, compareValues } from "./indicators";
import { evaluateUnifiedCost } from "../../metrics/unifiedCost";
import type { ConditionTimeframeSeries } from "./multiTimeframe";
import { MAX_DRAWN_ZONE_SPAN_BARS } from "./drawnPriceZone";

export interface EvalContext {
  candles: OhlcvCandle[];
  bar: number;
  quoteVolume?: number;
  quoteVolumeRank?: number;
  spreadPct?: number;
  expectedReward?: number;
  side?: "LONG" | "SHORT";
  /** Strategy's source-candle interval and condition-specific aligned data. */
  baseTimeframe?: string;
  timeframe?: string;
  baseBarIndex?: number;
  conditionTimeframeSeries?: ReadonlyMap<string, ConditionTimeframeSeries>;
}

function contextForNodeTimeframe(
  node: ConditionNode,
  context: EvalContext,
): EvalContext | null {
  const timeframe = node.timeframeOverride;
  const sourceTimeframe = context.timeframe ?? context.baseTimeframe;
  if (!timeframe || timeframe === sourceTimeframe) return context;
  const series = context.conditionTimeframeSeries?.get(timeframe);
  const baseBarIndex = context.baseBarIndex ?? context.bar;
  const index = series?.indexByBaseBar[baseBarIndex];
  if (!series || !Number.isSafeInteger(index) || index == null || index < 0) return null;
  return {
    ...context,
    candles: series.candles.slice(0, index + 1),
    bar: index,
    timeframe,
    // Preserve the source interval when callers omit the optional alias.
    // Scalar spread evidence remains scoped to this original interval.
    baseTimeframe: context.baseTimeframe ?? sourceTimeframe,
    // This scalar belongs to the source candle's timeframe. The target candle
    // carries its own authoritative aggregate quote volume when available.
    quoteVolume: undefined,
    // EvalContext carries only one scalar rank, scoped to its source timeframe.
    // A higher-timeframe OHLCV aggregate cannot align that scalar to another
    // symbol universe/time bucket, so clear it and let the condition fail closed.
    quoteVolumeRank: undefined,
  };
}

function isOutsideBaseTimeframe(context: EvalContext): boolean {
  return Boolean(
    context.timeframe &&
    context.timeframe !== (context.baseTimeframe ?? context.timeframe),
  );
}

/** User-facing reason why a configured condition cannot be evaluated from this input set. */
export function getUnavailableBuilderContextReasons(
  def: CanonicalStrategyDefinition,
  ctx: EvalContext,
): string[] {
  const reasons = new Set<string>();
  const quoteVolume = ctx.quoteVolume ?? ctx.candles[ctx.bar]?.quoteVolume;
  const hasQuoteVolume = typeof quoteVolume === "number" && Number.isFinite(quoteVolume);
  const activeGroups = [
    ...(def.longEnabled && def.execution.longEnabled ? [def.entryConditions.long] : []),
    ...(def.shortEnabled && def.execution.shortEnabled ? [def.entryConditions.short] : []),
    def.exitConditions.long,
    def.exitConditions.short,
  ];
  const visit = (node: ConditionNode, inheritedContext: EvalContext): void => {
    if (node.enabled === false) return;
    const nodeContext = contextForNodeTimeframe(node, inheritedContext);
    if (!nodeContext) {
      reasons.add(`조건 ${node.id}의 완료된 ${node.timeframeOverride} 봉을 기본 시간봉 데이터에서 구성할 수 없습니다.`);
      return;
    }
    if (node.type === "group") {
      for (const child of node.children) visit(child, nodeContext);
      return;
    }
    const nodeQuoteVolume = nodeContext.quoteVolume ?? nodeContext.candles[nodeContext.bar]?.quoteVolume;
    const nodeHasQuoteVolume = typeof nodeQuoteVolume === "number" && Number.isFinite(nodeQuoteVolume);
    if (node.type === "min_quote_volume" && !nodeHasQuoteVolume) {
      reasons.add("최소 거래대금 조건에 필요한 캔들 호가 자산 거래량이 없습니다.");
    }
    if (
      node.type === "quote_volume_rank" &&
      (typeof nodeContext.quoteVolumeRank !== "number" || !Number.isFinite(nodeContext.quoteVolumeRank))
    ) {
      reasons.add("거래대금 순위 조건에 필요한 동일 시점의 종목별 거래대금 순위 데이터가 없습니다.");
    }
    if (
      node.type === "spread_limit" &&
      (isOutsideBaseTimeframe(nodeContext) ||
        typeof nodeContext.spreadPct !== "number" || !Number.isFinite(nodeContext.spreadPct))
    ) {
      reasons.add("스프레드 조건에 필요한 해당 시점의 매수·매도 호가 데이터가 없습니다.");
    }
  };
  activeGroups.forEach((group) => visit(group, ctx));

  if (def.filters.minQuoteVolume != null && !hasQuoteVolume) {
    reasons.add("최소 거래대금 필터에 필요한 캔들 호가 자산 거래량이 없습니다.");
  }
  if (
    def.filters.maxSpreadPct != null &&
    (typeof ctx.spreadPct !== "number" || !Number.isFinite(ctx.spreadPct))
  ) {
    reasons.add("최대 스프레드 필터에 필요한 해당 시점의 매수·매도 호가 데이터가 없습니다.");
  }
  return [...reasons];
}

function num(p: Record<string, number | boolean | string>, key: string, fallback: number): number {
  const v = p[key];
  return typeof v === "number" ? v : fallback;
}
function bool(p: Record<string, number | boolean | string>, key: string, fallback: boolean): boolean {
  const v = p[key];
  return typeof v === "boolean" ? v : fallback;
}

function evalLeaf(leaf: LeafCondition, ctx: EvalContext): boolean {
  if (leaf.enabled === false) return false;
  const { candles, bar } = ctx;
  const atrSeries = computeAtrSeries(
    candles.map((c) => c.high),
    candles.map((c) => c.low),
    candles.map((c) => c.close),
    Math.max(1, Math.floor(num(leaf.parameters, "atr_period", 14)))
  );
  const atr = atrSeries[bar] ?? 0;
  const p = leaf.parameters;

  switch (leaf.type) {
    case "higher_high":
    case "higher_low":
    case "lower_high":
    case "lower_low":
    case "bullish_structure":
    case "bearish_structure":
    case "break_of_structure":
    case "change_of_character": {
      const sp: StructureParams = {
        pivotLookback: num(p, "pivot_lookback", 3),
        minSwingDistancePct: num(p, "min_swing_distance_pct", 0.1),
        confirmationCandles: num(p, "confirmation_candles", 0),
        closeConfirmation: bool(p, "close_confirmation", true),
        wickInclusion: bool(p, "wick_inclusion", false),
        atrThresholdMult: num(p, "atr_threshold_mult", 0.5)
      };
      return detectStructureAt(candles, bar, atrSeries, leaf.type, sp);
    }
    case "bullish_order_block":
    case "bearish_order_block": {
      const op: OrderBlockParams = {
        bodyOnly: bool(p, "body_only", false),
        minImpulseAtrMult: num(p, "min_impulse_atr_mult", 1),
        minImpulsePct: num(p, "min_impulse_pct", 0.2),
        minVolumeMult: num(p, "min_volume_mult", 1),
        maxAgeBars: num(p, "max_age_bars", 50),
        mitigationPct: num(p, "mitigation_pct", 50),
        firstTouchOnly: bool(p, "first_touch_only", true),
        retestAllowed: bool(p, "retest_allowed", false),
        entryInsideBlock: bool(p, "entry_inside_block", true),
        invalidateOnCloseBeyond: bool(p, "invalidate_on_close_beyond", true)
      };
      return detectOrderBlocks(
        candles,
        bar,
        atr,
        leaf.type === "bullish_order_block" ? "bullish" : "bearish",
        op,
        atrSeries,
      ).hit;
    }
    case "bullish_fvg":
    case "bearish_fvg": {
      const fp: FvgParams = {
        minGapAbs: num(p, "min_gap_abs", 0),
        minGapPct: num(p, "min_gap_pct", 0.05),
        atrRelativeMult: num(p, "atr_relative_mult", 0.25),
        partialFillPct: num(p, "partial_fill_pct", 1),
        fullFillInvalidates: bool(p, "full_fill_invalidates", true),
        maxAgeBars: num(p, "max_age_bars", 50),
        firstTouchOnly: bool(p, "first_touch_only", false),
        entryInsideGap: bool(p, "entry_inside_gap", true),
        invalidateOnCloseThrough: bool(p, "invalidate_on_close_through", true)
      };
      return detectFvg(
        candles,
        bar,
        atr,
        leaf.type === "bullish_fvg" ? "bullish" : "bearish",
        fp,
        atrSeries,
      ).hit;
    }
    case "ascending_trend_line":
    case "descending_trend_line":
    case "support_trend_line":
    case "resistance_trend_line": {
      const tp: TrendLineParams = {
        minPivotCount: num(p, "min_pivot_count", 2),
        minTouchCount: num(p, "min_touch_count", 2),
        slopeMin: num(p, "slope_min", 0),
        slopeMax: num(p, "slope_max", 1),
        tolerancePct: num(p, "tolerance_pct", 0.3),
        breakoutByClose: bool(p, "breakout_by_close", true),
        breakoutByWick: bool(p, "breakout_by_wick", false),
        confirmationCandles: num(p, "confirmation_candles", 0),
        retestRequired: bool(p, "retest_required", false),
        maxAgeBars: num(p, "max_age_bars", 100)
      };
      return detectTrendLine(candles, bar, leaf.type, tp).hit;
    }
    case "support_zone":
    case "resistance_zone":
    case "previous_high":
    case "previous_low":
    case "repeated_touch_zone":
    case "sr_flip": {
      const sp: SrParams = {
        lookback: num(p, "lookback", 40),
        minTouches: num(p, "min_touches", 2),
        tolerancePct: num(p, "tolerance_pct", 0.25),
        zoneWidthPct: num(p, "zone_width_pct", 0.3),
        volumeConfirmation: bool(p, "volume_confirmation", false),
        breakoutConfirmation: bool(p, "breakout_confirmation", false),
        maxAgeBars: num(p, "max_age_bars", 120)
      };
      return detectSupportResistance(candles, bar, leaf.type, sp).hit;
    }
    case "demand_zone":
    case "supply_zone": {
      const sd: SupplyDemandParams = {
        lookback: Math.trunc(num(p, "lookback", 40)),
        baseCandleCount: Math.trunc(num(p, "base_candle_count", 2)),
        maxBaseRangeAtrMult: num(p, "max_base_range_atr_mult", 1),
        minDepartureAtrMult: num(p, "min_departure_atr_mult", 1),
        minDeparturePct: num(p, "min_departure_pct", 0.3),
        zoneBodyOnly: bool(p, "zone_body_only", false),
        maxAgeBars: Math.trunc(num(p, "max_age_bars", 40)),
        firstTouchOnly: bool(p, "first_touch_only", true),
        requireRejectionClose: bool(p, "require_rejection_close", false),
        invalidateOnCloseBeyond: bool(
          p,
          "invalidate_on_close_beyond",
          true,
        ),
      };
      return detectSupplyDemand(
        candles,
        bar,
        atr,
        leaf.type === "demand_zone" ? "demand" : "supply",
        sd,
        atrSeries,
      ).hit;
    }
    case "drawn_price_zone": {
      const offset = num(p, "anchor_offset_bars", -1);
      const lowRatio = num(p, "low_close_ratio", Number.NaN);
      const highRatio = num(p, "high_close_ratio", Number.NaN);
      const matchTolerancePct = num(p, "match_tolerance_pct", 0);
      const side = p.side;
      const trigger = p.trigger;
      if (
        !Number.isInteger(offset) ||
        offset < 1 ||
        bar < offset ||
        bar >= candles.length ||
        !Number.isFinite(lowRatio) ||
        !Number.isFinite(highRatio) ||
        lowRatio <= 0 ||
        highRatio <= lowRatio ||
        !Number.isFinite(matchTolerancePct) ||
        matchTolerancePct < 0 ||
        matchTolerancePct > 10 ||
        (side !== "long" && side !== "short") ||
        (trigger !== "touch" && trigger !== "close_inside")
      ) {
        return false;
      }
      const anchor = candles[bar - offset];
      const current = candles[bar];
      if (!anchor || !current || !Number.isFinite(anchor.close) || anchor.close <= 0) {
        return false;
      }
      const tolerance = anchor.close * matchTolerancePct / 100;
      const zoneLow = anchor.close * lowRatio - tolerance;
      const zoneHigh = anchor.close * highRatio + tolerance;
      if (!Number.isFinite(zoneLow) || zoneLow <= 0 || !Number.isFinite(zoneHigh) || zoneHigh <= zoneLow) {
        return false;
      }

      for (let index = bar - offset + 1; index <= bar; index += 1) {
        const candle = candles[index];
        if (!candle || !Number.isFinite(candle.close)) return false;
        if (
          bool(p, "invalidate_on_close_beyond", true) &&
          ((side === "long" && candle.close < zoneLow) ||
            (side === "short" && candle.close > zoneHigh))
        ) {
          return false;
        }
        if (bool(p, "first_touch_only", false) && index < bar) {
          if (candle.low <= zoneHigh && candle.high >= zoneLow) return false;
        }
      }

      if (trigger === "close_inside") {
        return current.close >= zoneLow && current.close <= zoneHigh;
      }
      return current.low <= zoneHigh && current.high >= zoneLow;
    }
    case "drawn_price_level": {
      const offset = num(p, "anchor_offset_bars", -1);
      const ratio = num(p, "level_close_ratio", Number.NaN);
      const touchTolerancePct = num(p, "touch_tolerance_pct", 0);
      const trigger = p.trigger;
      if (
        !Number.isInteger(offset) ||
        offset < 1 ||
        offset > MAX_DRAWN_ZONE_SPAN_BARS ||
        bar < offset ||
        bar >= candles.length ||
        !Number.isFinite(ratio) ||
        ratio <= 0 ||
        !Number.isFinite(touchTolerancePct) ||
        touchTolerancePct < 0 ||
        touchTolerancePct > 10 ||
        !["touch", "close_above", "close_below", "cross_above", "cross_below"].includes(String(trigger))
      ) {
        return false;
      }
      const anchor = candles[bar - offset];
      const current = candles[bar];
      if (!anchor || !current || !Number.isFinite(anchor.close) || anchor.close <= 0) {
        return false;
      }
      const level = anchor.close * ratio;
      if (!Number.isFinite(level) || level <= 0) return false;
      if (trigger === "touch") {
        const tolerance = anchor.close * touchTolerancePct / 100;
        const bandLow = level - tolerance;
        if (bandLow <= 0) return false;
        return current.low <= level + tolerance && current.high >= bandLow;
      }
      if (trigger === "close_above") return current.close > level;
      if (trigger === "close_below") return current.close < level;
      const previous = candles[bar - 1];
      if (!previous || !Number.isFinite(previous.close)) return false;
      if (trigger === "cross_above") return previous.close <= level && current.close > level;
      if (trigger === "cross_below") return previous.close >= level && current.close < level;
      return false;
    }
    case "drawn_price_trendline": {
      const startOffset = num(p, "start_offset_bars", -1);
      const endOffset = num(p, "end_offset_bars", -1);
      const startRatio = num(p, "start_close_ratio", Number.NaN);
      const endRatio = num(p, "end_close_ratio", Number.NaN);
      const tolerancePct = num(p, "tolerance_pct", Number.NaN);
      const side = p.side;
      const trigger = p.trigger;
      const validTrigger = ["touch", "close_above", "close_below", "cross_above", "cross_below"].includes(String(trigger));
      if (
        !Number.isInteger(startOffset) ||
        !Number.isInteger(endOffset) ||
        startOffset <= endOffset ||
        endOffset < 1 ||
        startOffset > 180 ||
        bar < startOffset ||
        bar >= candles.length ||
        !Number.isFinite(startRatio) ||
        !Number.isFinite(endRatio) ||
        startRatio <= 0 ||
        endRatio <= 0 ||
        !Number.isFinite(tolerancePct) ||
        tolerancePct < 0 ||
        tolerancePct > 10 ||
        (side !== "support" && side !== "resistance") ||
        !validTrigger
      ) {
        return false;
      }
      const startAnchor = candles[bar - startOffset];
      const endAnchor = candles[bar - endOffset];
      const current = candles[bar];
      if (
        !startAnchor ||
        !endAnchor ||
        !current ||
        !Number.isFinite(startAnchor.close) ||
        startAnchor.close <= 0
      ) {
        return false;
      }
      const startPrice = startAnchor.close * startRatio;
      const endPrice = startAnchor.close * endRatio;
      const anchorSpan = startOffset - endOffset;
      if (
        !Number.isFinite(startPrice) ||
        !Number.isFinite(endPrice) ||
        startPrice <= 0 ||
        endPrice <= 0 ||
        anchorSpan <= 0
      ) {
        return false;
      }
      const linePriceAt = (distanceFromStart: number) =>
        startPrice + (distanceFromStart / anchorSpan) * (endPrice - startPrice);
      const linePrice = linePriceAt(startOffset);
      if (!Number.isFinite(linePrice) || linePrice <= 0) return false;
      if (trigger === "touch") {
        const reference = side === "support" ? current.low : current.high;
        return Number.isFinite(reference) &&
          (Math.abs(reference - linePrice) / linePrice) * 100 <= tolerancePct;
      }
      if (trigger === "close_above") return current.close > linePrice;
      if (trigger === "close_below") return current.close < linePrice;
      const previous = candles[bar - 1];
      if (!previous || !Number.isFinite(previous.close)) return false;
      const previousLinePrice = linePriceAt(startOffset - 1);
      if (!Number.isFinite(previousLinePrice) || previousLinePrice <= 0) return false;
      if (trigger === "cross_above") {
        return previous.close <= previousLinePrice && current.close > linePrice;
      }
      if (trigger === "cross_below") {
        return previous.close >= previousLinePrice && current.close < linePrice;
      }
      return false;
    }
    case "sma":
    case "ema":
    case "rsi":
    case "atr":
    case "vwap":
    case "roc":
    case "volume": {
      const period = num(p, "period", leaf.type === "rsi" || leaf.type === "atr" ? 14 : 20);
      if (leaf.type === "roc") {
        const lookbackBars = Math.max(1, Math.floor(period));
        if (bar < lookbackBars) return false;
        const comparisonNeedsPrevious = [
          "cross_above",
          "cross_below",
          "increasing",
          "decreasing",
        ].includes(leaf.comparison);
        // computeRocSeries emits zero before its first valid lookback sample.
        // That placeholder is not evidence, nor a valid previous ROC sample.
        if (comparisonNeedsPrevious && bar <= lookbackBars) return false;
      }
      if (leaf.type === "sma") {
        const lookbackBars = Math.max(1, Math.floor(period));
        if (bar < lookbackBars - 1) return false;
        const comparisonNeedsPrevious = [
          "cross_above",
          "cross_below",
          "increasing",
          "decreasing",
        ].includes(leaf.comparison);
        // Partial means are useful for chart display, but they are not the
        // configured SMA and cannot serve as the prior sample of a crossing.
        if (comparisonNeedsPrevious && bar < lookbackBars) return false;
      }
      if (leaf.type === "rsi") {
        const warmupBars = Math.max(1, Math.floor(period));
        const comparisonNeedsPrevious = [
          "cross_above",
          "cross_below",
          "increasing",
          "decreasing",
        ].includes(leaf.comparison);
        // computeRsiSeries uses 50 as a legacy display sentinel until its first
        // Wilder value exists. It must not be treated as trading evidence.
        if (bar < warmupBars || (comparisonNeedsPrevious && bar <= warmupBars)) {
          return false;
        }
      }
      if (leaf.type === "atr" && bar < Math.max(1, Math.floor(period))) {
        // The ATR engine exposes partial averages before its configured seed
        // period. Do not treat those interim values as completed condition evidence.
        return false;
      }
      if (
        leaf.type === "atr" &&
        ["cross_above", "cross_below", "increasing", "decreasing"].includes(leaf.comparison) &&
        bar <= Math.max(1, Math.floor(period))
      ) {
        // The prior ATR sample at the first valid bar is still a partial seed.
        return false;
      }
      const series = buildIndicatorSeries(candles, leaf.type, period);
      const supportsPriceComparison = ["sma", "ema", "vwap"].includes(leaf.type);
      const priceCompare = supportsPriceComparison && bool(p, "compare_to_price", true);
      if (priceCompare) {
        const currentPrice = candles[bar]?.close;
        const currentIndicator = series[bar];
        if (
          typeof currentPrice !== "number" ||
          !Number.isFinite(currentPrice) ||
          typeof currentIndicator !== "number" ||
          !Number.isFinite(currentIndicator)
        ) {
          return false;
        }
        switch (leaf.comparison) {
          case "above":
          case "gt":
            return currentPrice > currentIndicator;
          case "below":
          case "lt":
            return currentPrice < currentIndicator;
          case "cross_above": {
            const previousPrice = candles[bar - 1]?.close;
            const previousIndicator = series[bar - 1];
            return typeof previousPrice === "number" && Number.isFinite(previousPrice) &&
              typeof previousIndicator === "number" && Number.isFinite(previousIndicator) &&
              previousPrice <= previousIndicator && currentPrice > currentIndicator;
          }
          case "cross_below": {
            const previousPrice = candles[bar - 1]?.close;
            const previousIndicator = series[bar - 1];
            return typeof previousPrice === "number" && Number.isFinite(previousPrice) &&
              typeof previousIndicator === "number" && Number.isFinite(previousIndicator) &&
              previousPrice >= previousIndicator && currentPrice < currentIndicator;
          }
          case "equals":
            return Math.abs(currentPrice - currentIndicator) < 1e-9;
          default:
            break;
        }
      }
      return compareValues(series, bar, leaf.comparison, leaf.value, priceCompare ? candles[bar].close : undefined);
    }
    case "min_quote_volume": {
      const quoteVolume = ctx.quoteVolume ?? candles[bar]?.quoteVolume;
      const minimum = typeof leaf.value === "number" ? leaf.value : num(p, "min", 0);
      return typeof quoteVolume === "number" && Number.isFinite(quoteVolume) && quoteVolume >= minimum;
    }
    case "quote_volume_rank": {
      const maximumRank = typeof leaf.value === "number" ? leaf.value : num(p, "max_rank", 50);
      return typeof ctx.quoteVolumeRank === "number" && Number.isFinite(ctx.quoteVolumeRank) && ctx.quoteVolumeRank <= maximumRank;
    }
    case "min_volatility": {
      if (bar < Math.max(1, Math.floor(num(p, "atr_period", 14)))) return false;
      const atrPct = atr / Math.max(candles[bar].close, 1e-9) * 100;
      return atrPct >= (typeof leaf.value === "number" ? leaf.value : num(p, "min", 0));
    }
    case "max_volatility": {
      if (bar < Math.max(1, Math.floor(num(p, "atr_period", 14)))) return false;
      const atrPct = atr / Math.max(candles[bar].close, 1e-9) * 100;
      return atrPct <= (typeof leaf.value === "number" ? leaf.value : num(p, "max", 100));
    }
    case "spread_limit": {
      const maximumSpread = typeof leaf.value === "number" ? leaf.value : num(p, "max", 1);
      return typeof ctx.spreadPct === "number" && Number.isFinite(ctx.spreadPct) && ctx.spreadPct <= maximumSpread;
    }
    case "cost_guard": {
      const k = typeof leaf.value === "number" ? leaf.value : num(p, "cost_guard_k", 3);
      const reward = ctx.expectedReward;
      if (typeof reward !== "number" || !Number.isFinite(reward) || reward < 0) return false;
      const price = candles[bar].close;
      return evaluateUnifiedCost({
        entryPrice: price,
        side: ctx.side ?? "LONG",
        expectedProfitFraction: reward,
        costGuardEnabled: true,
        costGuardK: k
      }).passed;
    }
    case "candle_body_ratio": {
      const offset = num(p, "offset_bars", 0);
      if (!Number.isInteger(offset) || offset < 0) return false;
      const candleIndex = bar - offset;
      if (candleIndex < 0 || candleIndex >= candles.length) return false;
      const c = candles[candleIndex];
      if (!c) return false;
      const range = Math.max(c.high - c.low, 1e-9);
      const direction = typeof p.direction === "string" ? p.direction : "any";
      if (
        (direction === "bullish" && c.close <= c.open) ||
        (direction === "bearish" && c.close >= c.open) ||
        !["any", "bullish", "bearish"].includes(direction)
      ) {
        return false;
      }
      const body = Math.abs(c.close - c.open) / range;
      const upperWick = (c.high - Math.max(c.open, c.close)) / range;
      const lowerWick = (Math.min(c.open, c.close) - c.low) / range;
      const maxUpperWick = num(p, "max_upper_wick_ratio", 1);
      const maxLowerWick = num(p, "max_lower_wick_ratio", 1);
      if (
        !Number.isFinite(maxUpperWick) ||
        !Number.isFinite(maxLowerWick) ||
        maxUpperWick < 0 || maxUpperWick > 1 ||
        maxLowerWick < 0 || maxLowerWick > 1 ||
        upperWick > maxUpperWick ||
        lowerWick > maxLowerWick
      ) {
        return false;
      }
      const comparesWithPreviousBody = [
        "cross_above",
        "cross_below",
        "increasing",
        "decreasing",
      ].includes(leaf.comparison);
      let bodyShapeMatches: boolean;
      if (comparesWithPreviousBody) {
        const previousCandle = candles[candleIndex - 1];
        if (!previousCandle) return false;
        const previousRange = Math.max(previousCandle.high - previousCandle.low, 1e-9);
        const previousBody = Math.abs(previousCandle.close - previousCandle.open) / previousRange;
        bodyShapeMatches = compareValues(
          [previousBody, body],
          1,
          leaf.comparison,
          leaf.value,
        );
      } else {
        // Preserve single-candle threshold/range behavior; only operators
        // whose contract depends on a prior sample use the prior body ratio.
        bodyShapeMatches = compareValues(
          [0, body],
          1,
          leaf.comparison,
          leaf.value,
        );
      }
      if (!bodyShapeMatches) return false;

      // Optional chart-drawn relation: compare this candle's absolute body
      // size with an explicitly older candle. Offset 0 preserves all legacy
      // behavior and means the relative-size constraint is disabled.
      const referenceOffset = num(
        p,
        "relative_size_reference_offset_bars",
        0,
      );
      if (referenceOffset === 0) return true;
      const minRelativeSize = num(p, "relative_size_min_ratio", NaN);
      const maxRelativeSize = num(p, "relative_size_max_ratio", NaN);
      if (
        !Number.isInteger(referenceOffset) ||
        referenceOffset <= offset ||
        !Number.isFinite(minRelativeSize) ||
        !Number.isFinite(maxRelativeSize) ||
        minRelativeSize <= 0 ||
        maxRelativeSize < minRelativeSize
      ) {
        return false;
      }
      const reference = candles[bar - referenceOffset];
      if (!reference) return false;
      const referenceBodySize = Math.abs(reference.close - reference.open);
      if (!Number.isFinite(referenceBodySize) || referenceBodySize <= 0) {
        return false;
      }
      const relativeBodySize =
        Math.abs(c.close - c.open) / referenceBodySize;
      return (
        Number.isFinite(relativeBodySize) &&
        relativeBodySize >= minRelativeSize &&
        relativeBodySize <= maxRelativeSize
      );
    }
    case "breakout_volume_multiplier": {
      const lookbackBars = num(p, "lookback_bars", 20);
      if (!Number.isInteger(lookbackBars) || lookbackBars < 1 || bar < lookbackBars) return false;
      const vols = candles.slice(bar - lookbackBars, bar).map((c) => c.volume);
      if (vols.length !== lookbackBars || !vols.every((volume) => Number.isFinite(volume) && volume >= 0)) {
        return false;
      }
      const avg = vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
      const mult = typeof leaf.value === "number" ? leaf.value : num(p, "mult", 1.5);
      return avg > 0 && candles[bar].volume >= avg * mult;
    }
    default: {
      // Keep the canonical schema and executable condition families aligned.
      // Adding a LeafConditionType without an explicit evaluation rule must
      // fail TypeScript instead of silently producing an always-false signal.
      const unhandledType: never = leaf.type;
      return unhandledType;
    }
  }
}

export function evaluateConditionNode(
  node: ConditionNode,
  ctx: EvalContext,
  definition?: CanonicalStrategyDefinition,
): boolean {
  if (node.enabled === false) return false;
  const nodeContext = contextForNodeTimeframe(node, ctx);
  if (!nodeContext) return false;
  const evaluationContext = definition && nodeContext !== ctx
    ? contextForRiskReward(definition, nodeContext, nodeContext.side ?? "LONG")
    : nodeContext;
  if (node.type === "group") {
    const group = node as ConditionGroup;
    // Disabled children are omitted, not treated as a truthy signal. An
    // empty or fully disabled group has no configured condition to fire.
    // Missing `enabled` is treated as enabled for older canonical definitions.
    const activeChildren = group.children.filter((child) => child.enabled !== false);
    if (!activeChildren.length) return false;
    if (group.operator === "AND") return activeChildren.every((child) => evaluateConditionNode(child, evaluationContext, definition));
    return activeChildren.some((child) => evaluateConditionNode(child, evaluationContext, definition));
  }
  if (node.type === "spread_limit" && isOutsideBaseTimeframe(evaluationContext)) return false;
  return evalLeaf(node as LeafCondition, evaluationContext);
}

export type BuilderSignal = "LONG" | "SHORT" | "FLAT";

function contextForRiskReward(
  def: CanonicalStrategyDefinition,
  ctx: EvalContext,
  side: "LONG" | "SHORT",
): EvalContext {
  if (typeof ctx.expectedReward === "number" && Number.isFinite(ctx.expectedReward)) {
    return { ...ctx, side };
  }
  const candle = ctx.candles[ctx.bar];
  if (!candle || !Number.isFinite(candle.close) || candle.close <= 0) {
    return { ...ctx, side };
  }
  const atrSeries = computeAtrSeries(
    ctx.candles.map((item) => item.high),
    ctx.candles.map((item) => item.low),
    ctx.candles.map((item) => item.close),
    14,
  );
  const atr = Math.max(atrSeries[ctx.bar] ?? 0, candle.close * 0.001);
  const reward = (atr * def.risk.takeProfitAtrMult) / candle.close;
  return Number.isFinite(reward) && reward >= 0
    ? { ...ctx, side, expectedReward: reward }
    : { ...ctx, side };
}

function definitionFiltersPass(
  def: CanonicalStrategyDefinition,
  ctx: EvalContext,
): boolean {
  const candle = ctx.candles[ctx.bar];
  if (!candle) return false;
  const quoteVolume = ctx.quoteVolume ?? candle.quoteVolume;
  if (def.filters.minQuoteVolume != null) {
    if (
      typeof quoteVolume !== "number" ||
      !Number.isFinite(quoteVolume) ||
      quoteVolume < def.filters.minQuoteVolume
    ) return false;
  }
  if (def.filters.maxSpreadPct != null) {
    if (
      typeof ctx.spreadPct !== "number" ||
      !Number.isFinite(ctx.spreadPct) ||
      ctx.spreadPct > def.filters.maxSpreadPct
    ) return false;
  }
  if (def.filters.minVolatilityPct != null || def.filters.maxVolatilityPct != null) {
    // The filter uses the engine's canonical 14-period ATR. Its partial
    // averages before index 14 are not a completed volatility measurement.
    if (ctx.bar < 14) return false;
    const atr = computeAtrSeries(
      ctx.candles.map((item) => item.high),
      ctx.candles.map((item) => item.low),
      ctx.candles.map((item) => item.close),
      14,
    )[ctx.bar];
    if (atr == null || !Number.isFinite(atr) || candle.close <= 0) return false;
    const volatilityPct = (atr / candle.close) * 100;
    if (def.filters.minVolatilityPct != null && volatilityPct < def.filters.minVolatilityPct) return false;
    if (def.filters.maxVolatilityPct != null && volatilityPct > def.filters.maxVolatilityPct) return false;
  }
  return true;
}

export function evaluateBuilderSignal(def: CanonicalStrategyDefinition, ctx: EvalContext): BuilderSignal {
  if (!definitionFiltersPass(def, ctx)) return "FLAT";
  if (def.longEnabled && def.execution.longEnabled) {
    const longOk = evaluateConditionNode(def.entryConditions.long, contextForRiskReward(def, ctx, "LONG"), def);
    if (longOk) return "LONG";
  }
  if (def.shortEnabled && def.execution.shortEnabled) {
    const shortOk = evaluateConditionNode(def.entryConditions.short, contextForRiskReward(def, ctx, "SHORT"), def);
    if (shortOk) return "SHORT";
  }
  return "FLAT";
}

export function shouldExitBuilder(
  def: CanonicalStrategyDefinition,
  side: "LONG" | "SHORT",
  ctx: EvalContext,
  holdBars: number
): boolean {
  if (holdBars >= def.risk.maxHoldBars) return true;
  if (def.risk.timeExitBars != null && holdBars >= def.risk.timeExitBars) return true;
  const tree = side === "LONG" ? def.exitConditions.long : def.exitConditions.short;
  if (evaluateConditionNode(tree, contextForRiskReward(def, ctx, side), def)) return true;
  if (def.risk.oppositeSignalExit) {
    const sig = evaluateBuilderSignal(def, ctx);
    if (side === "LONG" && sig === "SHORT") return true;
    if (side === "SHORT" && sig === "LONG") return true;
  }
  return false;
}
