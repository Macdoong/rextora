import {
  MAX_CONDITION_DEPTH,
  MAX_CONDITIONS_PER_GROUP,
  STRATEGY_SCHEMA_VERSION,
  COMPARISON_CAPABLE_LEAF_TYPES,
  emptyGroup,
  type CanonicalStrategyDefinition,
  type ConditionGroup,
  type ConditionNode,
  type LeafCondition,
  type LeafConditionType
} from "./types";
import { validateEventSequence } from "./eventSequence";
import { conditionTimeframeOverrideErrors } from "../conditions/multiTimeframe";
import { MAX_DRAWN_ZONE_SPAN_BARS } from "../conditions/drawnPriceZone";

const SUPPORTED_LEAF = new Set<LeafConditionType>([
  "higher_high",
  "higher_low",
  "lower_high",
  "lower_low",
  "bullish_structure",
  "bearish_structure",
  "break_of_structure",
  "change_of_character",
  "bullish_order_block",
  "bearish_order_block",
  "bullish_fvg",
  "bearish_fvg",
  "ascending_trend_line",
  "descending_trend_line",
  "support_trend_line",
  "resistance_trend_line",
  "support_zone",
  "resistance_zone",
  "previous_high",
  "previous_low",
  "repeated_touch_zone",
  "sr_flip",
  "demand_zone",
  "supply_zone",
  "drawn_price_zone",
  "drawn_price_level",
  "drawn_price_trendline",
  "sma",
  "ema",
  "rsi",
  "atr",
  "vwap",
  "roc",
  "volume",
  "min_quote_volume",
  "quote_volume_rank",
  "min_volatility",
  "max_volatility",
  "spread_limit",
  "cost_guard",
  "candle_body_ratio",
  "breakout_volume_multiplier"
]);

const SUPPORTED_COMPARISONS = new Set([
  "above",
  "below",
  "cross_above",
  "cross_below",
  "gt",
  "lt",
  "between",
  "increasing",
  "decreasing",
  "equals",
  "true",
]);

const FILTER_VALUE_RULES: Partial<Record<LeafConditionType, {
  label: string;
  parameter: string;
  fallback: number;
  min: number;
  exclusiveMin?: boolean;
  integer?: boolean;
}>> = {
  min_quote_volume: { label: "최소 거래대금", parameter: "min", fallback: 0, min: 0, exclusiveMin: true },
  cost_guard: { label: "비용 대비 기대수익 배수", parameter: "cost_guard_k", fallback: 3, min: 1 },
  breakout_volume_multiplier: { label: "돌파 거래량 배수", parameter: "mult", fallback: 1.5, min: 0, exclusiveMin: true },
  quote_volume_rank: { label: "거래대금 순위", parameter: "max_rank", fallback: 50, min: 1, integer: true },
  min_volatility: { label: "최소 변동성", parameter: "min", fallback: 0, min: 0 },
  max_volatility: { label: "최대 변동성", parameter: "max", fallback: 100, min: 0 },
  spread_limit: { label: "최대 스프레드", parameter: "max", fallback: 1, min: 0 },
};

/** Resolve the effective value using the same precedence as validation/evaluation. */
export function resolveLeafNumericValue(
  leaf: Pick<LeafCondition, "type" | "value" | "parameters">,
): number | null {
  if (typeof leaf.value === "number") return leaf.value;
  const rule = FILTER_VALUE_RULES[leaf.type];
  if (!rule) return null;
  const parameterValue = leaf.parameters?.[rule.parameter];
  return typeof parameterValue === "number" ? parameterValue : rule.fallback;
}

export class StrategyValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "StrategyValidationError";
  }
}

export function assertSafeStrategyId(id: string): void {
  if (!id || id.length > 80 || !/^[a-zA-Z0-9_-]+$/.test(id)) {
    throw new StrategyValidationError("잘못된 전략 고유번호입니다. 영문·숫자·_-만 사용할 수 있습니다.");
  }
  if (id.includes("..") || id.includes("/") || id.includes("\\")) {
    throw new StrategyValidationError("전략 고유번호에 경로 문자를 사용할 수 없습니다.");
  }
}

function validateOptionalNumberParameter(
  parameters: LeafCondition["parameters"],
  key: string,
  label: string,
  options: { min?: number; max?: number; integer?: boolean } = {},
): string[] {
  if (!Object.prototype.hasOwnProperty.call(parameters, key)) return [];
  const value = parameters[key];
  if (
    typeof value !== "number" ||
    !Number.isFinite(value) ||
    (options.min != null && value < options.min) ||
    (options.max != null && value > options.max) ||
    (options.integer && !Number.isInteger(value))
  ) {
    return [`${label} 값이 올바르지 않습니다.`];
  }
  return [];
}

function validateOptionalBooleanParameter(
  parameters: LeafCondition["parameters"],
  key: string,
  label: string,
): string[] {
  if (!Object.prototype.hasOwnProperty.call(parameters, key)) return [];
  return typeof parameters[key] === "boolean"
    ? []
    : [`${label} 설정이 올바르지 않습니다.`];
}

function validateNode(node: ConditionNode, depth: number): string[] {
  const errors: string[] = [];
  if (depth > MAX_CONDITION_DEPTH) {
    errors.push(`조건 그룹 깊이가 ${MAX_CONDITION_DEPTH}를 초과합니다.`);
    return errors;
  }
  if (node.type === "group") {
    const group = node as ConditionGroup;
    if (depth > 0 && group.children.length === 0) {
      errors.push("중첩 조건 그룹에는 하나 이상의 조건이 필요합니다.");
    }
    if (group.operator !== "AND" && group.operator !== "OR") {
      errors.push("조건 그룹 연산자는 AND 또는 OR만 지원합니다.");
    }
    if (group.children.length > MAX_CONDITIONS_PER_GROUP) {
      errors.push(`한 그룹의 조건 수는 최대 ${MAX_CONDITIONS_PER_GROUP}개입니다.`);
    }
    for (const child of group.children) {
      errors.push(...validateNode(child, depth + 1));
    }
    return errors;
  }

  const leaf = node as LeafCondition;
  if (!SUPPORTED_LEAF.has(leaf.type)) {
    errors.push(`지원하지 않는 조건입니다: ${leaf.type}`);
    leaf.validationStatus = "error";
    leaf.validationMessage = `지원하지 않는 조건: ${leaf.type}`;
  } else {
    leaf.validationStatus = "ok";
    leaf.validationMessage = undefined;
  }
  if (leaf.type === "bullish_order_block" || leaf.type === "bearish_order_block") {
    const p = leaf.parameters;
    errors.push(
      ...validateOptionalNumberParameter(p, "atr_period", "ATR 계산 기간", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "min_impulse_atr_mult", "최소 충격 ATR 배수", { min: 0 }),
      ...validateOptionalNumberParameter(p, "min_impulse_pct", "최소 충격 비율", { min: 0 }),
      ...validateOptionalNumberParameter(p, "min_volume_mult", "최소 거래량 배수", { min: 0 }),
      ...validateOptionalNumberParameter(p, "max_age_bars", "최대 유효 봉", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "mitigation_pct", "구간 채움 비율", { min: 0, max: 100 }),
      ...validateOptionalBooleanParameter(p, "body_only", "몸통 기준 구간"),
      ...validateOptionalBooleanParameter(p, "invalidate_on_close_beyond", "구간 종가 이탈 무효화"),
      ...validateOptionalBooleanParameter(p, "first_touch_only", "첫 접촉만 허용"),
      ...validateOptionalBooleanParameter(p, "retest_allowed", "재접촉 허용"),
      ...validateOptionalBooleanParameter(p, "entry_inside_block", "블록 내부 진입"),
    );
  }
  if (leaf.type === "bullish_fvg" || leaf.type === "bearish_fvg") {
    const p = leaf.parameters;
    errors.push(
      ...validateOptionalNumberParameter(p, "atr_period", "ATR 계산 기간", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "min_gap_abs", "최소 갭 절대값", { min: 0 }),
      ...validateOptionalNumberParameter(p, "min_gap_pct", "최소 갭 비율", { min: 0 }),
      ...validateOptionalNumberParameter(p, "atr_relative_mult", "최소 ATR 배수", { min: 0 }),
      ...validateOptionalNumberParameter(p, "partial_fill_pct", "갭 채움 비율", { min: 0, max: 100 }),
      ...validateOptionalNumberParameter(p, "max_age_bars", "최대 유효 봉", { min: 1, integer: true }),
      ...validateOptionalBooleanParameter(p, "first_touch_only", "첫 접촉만 허용"),
      ...validateOptionalBooleanParameter(p, "entry_inside_gap", "갭 내부 진입"),
      ...validateOptionalBooleanParameter(p, "full_fill_invalidates", "갭 완전 채움 무효화"),
      ...validateOptionalBooleanParameter(p, "invalidate_on_close_through", "갭 종가 관통 무효화"),
    );
  }
  if (leaf.type === "min_volatility" || leaf.type === "max_volatility") {
    errors.push(
      ...validateOptionalNumberParameter(leaf.parameters, "atr_period", "ATR 계산 기간", { min: 1, max: 500, integer: true }),
    );
  }
  if (
    leaf.type === "higher_high" ||
    leaf.type === "higher_low" ||
    leaf.type === "lower_high" ||
    leaf.type === "lower_low" ||
    leaf.type === "bullish_structure" ||
    leaf.type === "bearish_structure" ||
    leaf.type === "break_of_structure" ||
    leaf.type === "change_of_character"
  ) {
    const p = leaf.parameters;
    errors.push(
      ...validateOptionalNumberParameter(p, "pivot_lookback", "피벗 조회 봉", { min: 1, max: 500, integer: true }),
      ...validateOptionalNumberParameter(p, "atr_period", "ATR 계산 기간", { min: 1, max: 500, integer: true }),
      ...validateOptionalNumberParameter(p, "atr_threshold_mult", "ATR 임계 배수", { min: 0 }),
      ...validateOptionalNumberParameter(p, "confirmation_candles", "확인 봉 수", { min: 0, max: 500, integer: true }),
      ...validateOptionalNumberParameter(p, "min_swing_distance_pct", "최소 스윙 거리", { min: 0 }),
      ...validateOptionalBooleanParameter(p, "close_confirmation", "종가 확인"),
      ...validateOptionalBooleanParameter(p, "wick_inclusion", "윅 포함"),
    );
  }
  if (
    leaf.type === "ascending_trend_line" ||
    leaf.type === "descending_trend_line" ||
    leaf.type === "support_trend_line" ||
    leaf.type === "resistance_trend_line"
  ) {
    const p = leaf.parameters;
    errors.push(
      ...validateOptionalNumberParameter(p, "min_pivot_count", "최소 피벗 수", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "min_touch_count", "최소 접촉 수", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "slope_min", "최소 기울기", { min: 0 }),
      ...validateOptionalNumberParameter(p, "slope_max", "최대 기울기", { min: 0 }),
      ...validateOptionalNumberParameter(p, "tolerance_pct", "추세선 허용 오차", { min: 0 }),
      ...validateOptionalNumberParameter(p, "confirmation_candles", "확인 봉 수", { min: 0, integer: true }),
      ...validateOptionalNumberParameter(p, "max_age_bars", "최대 유효 봉", { min: 1, integer: true }),
      ...validateOptionalBooleanParameter(p, "breakout_by_close", "종가 돌파 확인"),
      ...validateOptionalBooleanParameter(p, "breakout_by_wick", "꼬리 돌파 확인"),
      ...validateOptionalBooleanParameter(p, "retest_required", "재시험 필요"),
    );
    const minSlope = p.slope_min ?? 0;
    const maxSlope = p.slope_max ?? 1;
    if (
      typeof minSlope === "number" &&
      Number.isFinite(minSlope) &&
      typeof maxSlope === "number" &&
      Number.isFinite(maxSlope) &&
      maxSlope < minSlope
    ) {
      errors.push("최대 기울기는 최소 기울기보다 작을 수 없습니다.");
    }
  }
  if (
    leaf.type === "support_zone" ||
    leaf.type === "resistance_zone" ||
    leaf.type === "previous_high" ||
    leaf.type === "previous_low" ||
    leaf.type === "repeated_touch_zone" ||
    leaf.type === "sr_flip"
  ) {
    const p = leaf.parameters;
    errors.push(
      ...validateOptionalNumberParameter(p, "lookback", "조회 구간", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "min_touches", "최소 접촉 수", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "tolerance_pct", "구간 허용 오차", { min: 0 }),
      ...validateOptionalNumberParameter(p, "zone_width_pct", "구간 폭", { min: 0 }),
      ...validateOptionalNumberParameter(p, "max_age_bars", "최대 유효 봉", { min: 1, integer: true }),
      ...validateOptionalBooleanParameter(p, "volume_confirmation", "거래량 확인"),
      ...validateOptionalBooleanParameter(p, "breakout_confirmation", "돌파 확인"),
    );
  }
  if (leaf.type === "demand_zone" || leaf.type === "supply_zone") {
    const p = leaf.parameters;
    errors.push(
      ...validateOptionalNumberParameter(p, "atr_period", "ATR 계산 기간", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "lookback", "조회 구간", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "base_candle_count", "기준 캔들 수", { min: 1, integer: true }),
      ...validateOptionalNumberParameter(p, "max_base_range_atr_mult", "기준 구간 최대 ATR 배수", { min: 0 }),
      ...validateOptionalNumberParameter(p, "min_departure_atr_mult", "이탈 최소 ATR 배수", { min: 0 }),
      ...validateOptionalNumberParameter(p, "min_departure_pct", "최소 이탈률", { min: 0 }),
      ...validateOptionalNumberParameter(p, "max_age_bars", "최대 유효 봉", { min: 1, integer: true }),
      ...validateOptionalBooleanParameter(p, "zone_body_only", "몸통 기준 구간"),
      ...validateOptionalBooleanParameter(p, "first_touch_only", "첫 접촉만"),
      ...validateOptionalBooleanParameter(p, "require_rejection_close", "반전 종가 확인"),
      ...validateOptionalBooleanParameter(p, "invalidate_on_close_beyond", "구간 이탈 무효화"),
    );
  }
  if (leaf.type === "roc") {
    errors.push(
      ...validateOptionalNumberParameter(leaf.parameters, "period", "ROC 계산 기간", { min: 1, integer: true }),
    );
  }
  if (leaf.type === "breakout_volume_multiplier") {
    errors.push(
      ...validateOptionalNumberParameter(leaf.parameters, "lookback_bars", "평균 계산 봉 수", { min: 1, max: 500, integer: true }),
    );
  }
  if (leaf.type === "sma" || leaf.type === "ema" || leaf.type === "rsi" || leaf.type === "atr") {
    errors.push(
      ...validateOptionalNumberParameter(leaf.parameters, "period", "지표 계산 기간", { min: 1, integer: true }),
    );
  }
  if (leaf.type === "sma" || leaf.type === "ema" || leaf.type === "vwap") {
    errors.push(
      ...validateOptionalBooleanParameter(leaf.parameters, "compare_to_price", "종가를 지표선과 비교"),
    );
  }
  if (typeof leaf.comparison !== "string" || !SUPPORTED_COMPARISONS.has(leaf.comparison)) {
    errors.push(`조건 ${leaf.id}의 비교 연산자가 올바르지 않습니다.`);
  } else if (!COMPARISON_CAPABLE_LEAF_TYPES.has(leaf.type) && leaf.comparison !== "true") {
    errors.push(`조건 ${leaf.id}은 참/거짓 조건이며 수치 비교 연산자를 사용할 수 없습니다.`);
  }
  if (
    COMPARISON_CAPABLE_LEAF_TYPES.has(leaf.type) &&
    leaf.type !== "candle_body_ratio" &&
    leaf.comparison === "between"
  ) {
    const range = leaf.value;
    if (
      !Array.isArray(range) ||
      range.length !== 2 ||
      !range.every((value) => typeof value === "number" && Number.isFinite(value)) ||
      range[0] > range[1]
    ) {
      errors.push(`조건 ${leaf.id}의 비교 범위는 오름차순의 유한한 숫자 두 개여야 합니다.`);
    }
  }
  const usesNumericThreshold = ["above", "below", "cross_above", "cross_below", "gt", "lt", "equals"]
    .includes(leaf.comparison);
  const comparesPriceToIndicator =
    ["sma", "ema", "vwap"].includes(leaf.type) && leaf.parameters?.compare_to_price !== false;
  if (
    COMPARISON_CAPABLE_LEAF_TYPES.has(leaf.type) &&
    leaf.type !== "candle_body_ratio" &&
    usesNumericThreshold &&
    !comparesPriceToIndicator &&
    (typeof leaf.value !== "number" || !Number.isFinite(leaf.value))
  ) {
    errors.push(`조건 ${leaf.id}의 비교 기준값은 유한한 숫자여야 합니다.`);
  }
  const filterValueRule = FILTER_VALUE_RULES[leaf.type];
  if (filterValueRule) {
    const { label, parameter, fallback, min, exclusiveMin, integer } = filterValueRule;
    const value = resolveLeafNumericValue(leaf);
    const valid = value !== null && Number.isFinite(value) &&
      (exclusiveMin ? value > min : value >= min) &&
      (!integer || Number.isInteger(value));
    if (!valid) {
      errors.push(`조건 ${leaf.id}의 ${label} 값이 올바르지 않습니다.`);
    }
    if (Object.prototype.hasOwnProperty.call(leaf.parameters ?? {}, parameter)) {
      errors.push(...validateOptionalNumberParameter(leaf.parameters, parameter, label, {
        min: exclusiveMin ? Number.EPSILON : min,
        integer,
      }));
    }
  }
  if (leaf.type === "drawn_price_zone") {
    const p = leaf.parameters;
    const offset = p?.anchor_offset_bars;
    const low = p?.low_close_ratio;
    const high = p?.high_close_ratio;
    if (
      typeof offset !== "number" ||
      !Number.isInteger(offset) ||
      offset < 1 ||
      offset > MAX_DRAWN_ZONE_SPAN_BARS
    ) {
      errors.push(`조건 ${leaf.id}의 과거 기준 봉 오프셋이 올바르지 않습니다.`);
    }
    if (
      typeof low !== "number" ||
      typeof high !== "number" ||
      !Number.isFinite(low) ||
      !Number.isFinite(high) ||
      low <= 0 ||
      high <= low
    ) {
      errors.push(`조건 ${leaf.id}의 정규화된 가격 구간이 올바르지 않습니다.`);
    }
    if (p?.side !== "long" && p?.side !== "short") {
      errors.push(`조건 ${leaf.id}의 방향이 올바르지 않습니다.`);
    }
    if (
      p?.authored_zone_kind !== undefined &&
      p.authored_zone_kind !== "custom_zone" &&
      p.authored_zone_kind !== "authored_order_block" &&
      p.authored_zone_kind !== "authored_fair_value_gap"
    ) {
      errors.push(`조건 ${leaf.id}의 사용자 지정 구간 분류가 올바르지 않습니다.`);
    }
    if (p?.trigger !== "touch" && p?.trigger !== "close_inside") {
      errors.push(`조건 ${leaf.id}의 구간 진입 방식이 올바르지 않습니다.`);
    }
    if (
      typeof p?.invalidate_on_close_beyond !== "boolean" ||
      typeof p?.first_touch_only !== "boolean"
    ) {
      errors.push(`조건 ${leaf.id}의 무효화·첫 접촉 설정이 올바르지 않습니다.`);
    }
    errors.push(...validateOptionalNumberParameter(p, "match_tolerance_pct", "가격 구간 매칭 허용 오차", { min: 0, max: 10 }));
    const zoneTolerance = p?.match_tolerance_pct ?? 0;
    if (typeof low === "number" && typeof zoneTolerance === "number" && low <= zoneTolerance / 100) {
      errors.push(`조건 ${leaf.id}의 가격 구간 허용 오차가 하단 경계를 0 이하로 확장합니다.`);
    }
  }
  if (leaf.type === "drawn_price_level") {
    const p = leaf.parameters;
    const offset = p?.anchor_offset_bars;
    const ratio = p?.level_close_ratio;
    if (
      typeof offset !== "number" ||
      !Number.isInteger(offset) ||
      offset < 1 ||
      offset > 180
    ) {
      errors.push(`조건 ${leaf.id}의 과거 기준 봉 오프셋이 올바르지 않습니다.`);
    }
    if (typeof ratio !== "number" || !Number.isFinite(ratio) || ratio <= 0) {
      errors.push(`조건 ${leaf.id}의 정규화된 수평 가격이 올바르지 않습니다.`);
    }
    if (
      !["touch", "close_above", "close_below", "cross_above", "cross_below"].includes(
        String(p?.trigger),
      )
    ) {
      errors.push(`조건 ${leaf.id}의 수평 가격 신호 방식이 올바르지 않습니다.`);
    }
    errors.push(...validateOptionalNumberParameter(p, "touch_tolerance_pct", "수평선 접촉 허용 오차", { min: 0, max: 10 }));
    const touchTolerance = p?.touch_tolerance_pct ?? 0;
    if (p?.trigger === "touch" && typeof ratio === "number" && typeof touchTolerance === "number" && ratio <= touchTolerance / 100) {
      errors.push(`조건 ${leaf.id}의 수평선 접촉 허용 오차가 하단 경계를 0 이하로 확장합니다.`);
    }
  }
  if (leaf.type === "drawn_price_trendline") {
    const p = leaf.parameters;
    const startOffset = p?.start_offset_bars;
    const endOffset = p?.end_offset_bars;
    if (
      typeof startOffset !== "number" ||
      typeof endOffset !== "number" ||
      !Number.isInteger(startOffset) ||
      !Number.isInteger(endOffset) ||
      startOffset <= endOffset ||
      endOffset < 1 ||
      startOffset > 180
    ) {
      errors.push(`조건 ${leaf.id}의 추세선 기준 봉 오프셋이 올바르지 않습니다.`);
    }
    const startRatio = p?.start_close_ratio;
    const endRatio = p?.end_close_ratio;
    if (
      typeof startRatio !== "number" ||
      typeof endRatio !== "number" ||
      !Number.isFinite(startRatio) ||
      !Number.isFinite(endRatio) ||
      startRatio <= 0 ||
      endRatio <= 0
    ) {
      errors.push(`조건 ${leaf.id}의 정규화된 추세선 가격이 올바르지 않습니다.`);
    }
    const tolerancePct = p?.tolerance_pct;
    if (
      typeof tolerancePct !== "number" ||
      !Number.isFinite(tolerancePct) ||
      tolerancePct < 0 ||
      tolerancePct > 10
    ) {
      errors.push(`조건 ${leaf.id}의 추세선 허용 오차가 올바르지 않습니다.`);
    }
    if (p?.side !== "support" && p?.side !== "resistance") {
      errors.push(`조건 ${leaf.id}의 추세선 방향이 올바르지 않습니다.`);
    }
    if (
      !["touch", "close_above", "close_below", "cross_above", "cross_below"].includes(
        String(p?.trigger),
      )
    ) {
      errors.push(`조건 ${leaf.id}의 추세선 신호 방식이 올바르지 않습니다.`);
    }
  }
  if (leaf.type === "candle_body_ratio") {
    const parameters = leaf.parameters;
    errors.push(
      ...validateOptionalNumberParameter(parameters, "offset_bars", "캔들 기준 봉 오프셋", { min: 0, max: 500, integer: true }),
      ...validateOptionalNumberParameter(parameters, "max_upper_wick_ratio", "위꼬리 허용 비율", { min: 0, max: 1 }),
      ...validateOptionalNumberParameter(parameters, "max_lower_wick_ratio", "아래꼬리 허용 비율", { min: 0, max: 1 }),
    );
    const direction = parameters.direction;
    if (direction !== undefined && !["any", "bullish", "bearish"].includes(String(direction))) {
      errors.push(`조건 ${leaf.id}의 캔들 방향이 올바르지 않습니다.`);
    }
    const validComparisons = [
      "above", "below", "cross_above", "cross_below", "gt", "lt", "between",
      "increasing", "decreasing", "equals", "true",
    ];
    if (!validComparisons.includes(leaf.comparison)) {
      errors.push(`조건 ${leaf.id}의 캔들 모양 비교 연산자가 올바르지 않습니다.`);
    } else if (leaf.comparison === "between") {
      const range = leaf.value;
      if (
        !Array.isArray(range) ||
        range.length !== 2 ||
        !range.every((value) => typeof value === "number" && Number.isFinite(value) && value >= 0 && value <= 1) ||
        range[0] > range[1]
      ) {
        errors.push(`조건 ${leaf.id}의 몸통 비율 범위는 0과 1 사이의 오름차순 값이어야 합니다.`);
      }
    } else if (["above", "below", "cross_above", "cross_below", "gt", "lt", "equals"].includes(leaf.comparison)) {
      if (typeof leaf.value !== "number" || !Number.isFinite(leaf.value) || leaf.value < 0 || leaf.value > 1) {
        errors.push(`조건 ${leaf.id}의 몸통 비율 기준은 0과 1 사이의 유한한 숫자여야 합니다.`);
      }
    } else if (leaf.comparison === "true" && typeof leaf.value !== "boolean" && leaf.value !== null) {
      errors.push(`조건 ${leaf.id}의 캔들 모양 참/거짓 값이 올바르지 않습니다.`);
    }

    const referenceOffset = leaf.parameters?.relative_size_reference_offset_bars;
    errors.push(
      ...validateOptionalNumberParameter(parameters, "relative_size_reference_offset_bars", "상대 몸통 크기 기준 봉 오프셋", { min: 0, max: 500, integer: true }),
      ...validateOptionalNumberParameter(parameters, "relative_size_min_ratio", "최소 상대 몸통 크기", { min: 0 }),
      ...validateOptionalNumberParameter(parameters, "relative_size_max_ratio", "최대 상대 몸통 크기", { min: 0 }),
    );
    if (referenceOffset !== undefined) {
      const bodyOffset = leaf.parameters?.offset_bars ?? 0;
      if (
        typeof referenceOffset !== "number" ||
        !Number.isInteger(referenceOffset) ||
        referenceOffset < 0 ||
        referenceOffset > 500 ||
        (referenceOffset > 0 && referenceOffset <= Number(bodyOffset))
      ) {
        errors.push(`조건 ${leaf.id}의 상대 몸통 크기 기준 봉 오프셋이 올바르지 않습니다.`);
      } else if (referenceOffset > 0) {
        const minRatio = leaf.parameters?.relative_size_min_ratio;
        const maxRatio = leaf.parameters?.relative_size_max_ratio;
        if (
          typeof minRatio !== "number" ||
          typeof maxRatio !== "number" ||
          !Number.isFinite(minRatio) ||
          !Number.isFinite(maxRatio) ||
          minRatio <= 0 ||
          maxRatio < minRatio
        ) {
          errors.push(`조건 ${leaf.id}의 상대 몸통 크기 범위가 올바르지 않습니다.`);
        }
      }
    }
  }
  return errors;
}

export function validateConditionTree(root: ConditionGroup, label: string): string[] {
  if (root.type !== "group") return [`${label}: 루트는 그룹이어야 합니다.`];
  return validateNode(root, 0).map((e) => `${label}: ${e}`);
}

export function validateCanonicalDefinition(def: CanonicalStrategyDefinition): { ok: true } | { ok: false; errors: string[] } {
  const errors: string[] = [];
  try {
    assertSafeStrategyId(def.strategyId);
  } catch (e) {
    errors.push(e instanceof Error ? e.message : "고유번호 오류");
  }
  if (def.schemaVersion !== STRATEGY_SCHEMA_VERSION) {
    errors.push(`스키마 버전이 지원되지 않습니다 (현재 ${STRATEGY_SCHEMA_VERSION}).`);
  }
  if (!def.strategyName?.trim()) errors.push("전략 이름이 필요합니다.");
  if (def.timeframe === "unknown" && def.strategyType === "condition_builder") {
    errors.push("적용 시간봉이 확인되지 않았습니다. 시간봉을 선택하세요.");
  }
  if (def.strategyType !== "safe_params" && def.strategyType !== "condition_builder") {
    errors.push("전략 유형이 올바르지 않습니다.");
  }
  if (def.locked) {
    errors.push("잠금 전략은 허용되지 않습니다.");
  }
  errors.push(...validateConditionTree(def.entryConditions.long, "매수 진입"));
  errors.push(...validateConditionTree(def.entryConditions.short, "매도 진입"));
  errors.push(...validateConditionTree(def.exitConditions.long, "매수 청산"));
  errors.push(...validateConditionTree(def.exitConditions.short, "매도 청산"));
  errors.push(...conditionTimeframeOverrideErrors(def));

  if (def.risk.stopLossAtrMult <= 0) errors.push("손절 기준(ATR 배수)은 0보다 커야 합니다.");
  if (def.risk.takeProfitAtrMult <= 0) errors.push("익절 기준(ATR 배수)은 0보다 커야 합니다.");
  if (def.positionSizing.baseBalancePct <= 0 || def.positionSizing.baseBalancePct > 1) {
    errors.push("진입 금액 비율은 0과 1 사이여야 합니다.");
  }
  if (def.execution.costGuardEnabled && def.execution.costGuardK < 1) {
    errors.push("거래 비용 제한 배수는 1 이상이어야 합니다.");
  }

  if (def.strategyType === "safe_params" && !def.safeParams) {
    errors.push("SAFE 파라미터 전략에는 파라미터 세트가 필요합니다.");
  }
  if (def.eventSequence) {
    const eventValidation = validateEventSequence(def.eventSequence);
    errors.push(...eventValidation.errors.map((error) => `eventSequence: ${error}`));
  }

  return errors.length ? { ok: false, errors } : { ok: true };
}

export function defaultDefinition(partial: Partial<CanonicalStrategyDefinition> & Pick<CanonicalStrategyDefinition, "strategyId" | "strategyName">): CanonicalStrategyDefinition {
  const now = new Date().toISOString();
  return {
    schemaVersion: STRATEGY_SCHEMA_VERSION,
    strategyId: partial.strategyId,
    strategyName: partial.strategyName,
    description: partial.description ?? "",
    version: partial.version ?? "1.0.0",
    strategyType: partial.strategyType ?? "condition_builder",
    sourceStrategyId: partial.sourceStrategyId ?? null,
    locked: partial.locked ?? false,
    createdAt: partial.createdAt ?? now,
    updatedAt: partial.updatedAt ?? now,
    timeframe: partial.timeframe ?? "15m",
    symbols: partial.symbols ?? ["BTCUSDT"],
    longEnabled: partial.longEnabled ?? true,
    shortEnabled: partial.shortEnabled ?? true,
    entryConditions: partial.entryConditions ?? { long: emptyGroup("AND"), short: emptyGroup("AND") },
    exitConditions: partial.exitConditions ?? { long: emptyGroup("OR"), short: emptyGroup("OR") },
    filters: partial.filters ?? {},
    risk: partial.risk ?? {
      stopLossAtrMult: 1.5,
      takeProfitAtrMult: 3,
      useTrailing: false,
      trailAtrMult: 2,
      maxHoldBars: 48,
      oppositeSignalExit: true,
      structureInvalidationExit: false,
      partialExitEnabled: false
    },
    positionSizing: partial.positionSizing ?? {
      baseBalancePct: 0.02,
      sizeMin: 0.5,
      sizeMax: 1.5,
      useVolTarget: false,
      targetAtrPct: 0.02
    },
    execution: partial.execution ?? {
      costGuardEnabled: true,
      costGuardK: 3,
      cooldownBars: 2,
      longEnabled: true,
      shortEnabled: true
    },
    metadata: partial.metadata ?? {},
    paramsHash: partial.paramsHash ?? "",
    safeParams: partial.safeParams,
    eventSequence: partial.eventSequence
  };
}
