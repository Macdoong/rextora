"use client";

import { memo, useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Badge, Button, Card, Metric } from "@/components/ui/primitives";
import {
  resolveStoredStrategyKind,
  type SafeV44Params,
  type StoredStrategy,
} from "@/src/lib/rextora/strategy/strategyTypes";
import { COMPARISON_CAPABLE_LEAF_TYPES } from "@/src/lib/rextora/strategy/definition/types";
import type { SafeParamCatalogEntry } from "@/src/lib/rextora/strategy/definition/safeParamCatalog";
import type {
  CanonicalStrategyDefinition,
  ConditionGroup,
  ConditionNode,
  LeafCondition,
  LeafConditionType,
} from "@/src/lib/rextora/strategy/definition/types";
import { STRATEGY_SCHEMA_VERSION } from "@/src/lib/rextora/strategy/definition/types";
import {
  MAX_CONDITION_DEPTH,
  MAX_CONDITIONS_PER_GROUP,
} from "@/src/lib/rextora/strategy/definition/types";
import {
  defaultDefinition,
  resolveLeafNumericValue,
  validateCanonicalDefinition,
} from "@/src/lib/rextora/strategy/definition/validator";
import {
  emptyGroup,
  newLeafId,
} from "@/src/lib/rextora/strategy/definition/types";
import {
  CandlestickChart,
  ScatterChart,
} from "@/components/rextora/charts";
import type {
  CandlePoint,
  LevelLine,
  TradeMarker,
  ScatterPoint,
  TimeBoundLineSegment,
  ZoneRect,
} from "@/src/lib/rextora/charts/types";
import { displayParamSourceLabel } from "@/src/lib/rextora/displayLabels";
import { clearPaperPrepareIdempotencyKey, paperPrepareIdempotencyKey } from "@/src/lib/rextora/paper/paperActionIdempotency";
import { buildCandleSequenceConditions } from "@/src/lib/rextora/strategy/conditions/candleSequenceDrawing";
import { buildDrawnPriceZoneCondition } from "@/src/lib/rextora/strategy/conditions/drawnPriceZone";
import { buildDrawnPriceLevelCondition, type DrawnPriceLevelTrigger } from "@/src/lib/rextora/strategy/conditions/drawnPriceLevel";
import { buildDrawnPriceTrendlineCondition, type DrawnPriceTrendlineSide, type DrawnPriceTrendlineTrigger } from "@/src/lib/rextora/strategy/conditions/drawnPriceTrendline";
import { compatibleConditionTimeframes } from "@/src/lib/rextora/strategy/conditions/multiTimeframe";
import { validateEventSequence } from "@/src/lib/rextora/strategy/definition/eventSequence";
import { EventSequenceRiskEditor } from "@/components/rextora/strategy/builder/EventSequenceRiskEditor";
import { EventSequenceConditionEditor } from "@/components/rextora/strategy/builder/EventSequenceConditionEditor";
import { CHART_THEME } from "@/src/lib/rextora/charts/theme";
import {
  runSaveAndNext,
  shouldConfirmUnsavedNext,
  canShowSaveActions,
  getNavButtonMode,
  getStepChipState,
  SKIP_SAVE_CONFIRM_MESSAGE,
} from "@/components/rextora/strategy/builder/saveAndNext";
import {
  evaluateStrategyIntegrity,
  formatStrategyDistinctIdentity,
} from "@/components/rextora/strategy/builder/strategyIntegrity";
import styles from "@/components/rextora/strategy/builder/StrategyBuilderPanel.module.css";
import { useAuth } from "@/components/rextora/auth/AuthSessionProvider";

const STEPS = [
  "전략 선택",
  "진입 조건",
  "숏 진입 조건",
  "손절·익절",
  "자금 관리",
  "설정 확인",
  "백테스트",
  "모의 매매 적용",
  "실전 후보 등록",
] as const;

const DIRECT_DRAWING_EXECUTION_NOTICE =
  "Paper 준비는 동일 전략의 완료 Backtest·비용 근거 확인 후 Backtest 결과에서 가능합니다. Live 실행은 지원되지 않습니다.";

const CONDITION_OPTIONS: Array<{
  type: LeafConditionType;
  label: string;
  category: LeafCondition["category"];
}> = [
  { type: "bullish_structure", label: "상승 구조", category: "structure" },
  { type: "bearish_structure", label: "하락 구조", category: "structure" },
  { type: "break_of_structure", label: "구조 돌파", category: "structure" },
  {
    type: "change_of_character",
    label: "성격 전환(ChoCH)",
    category: "structure",
  },
  { type: "higher_high", label: "고점 갱신", category: "structure" },
  { type: "higher_low", label: "저점 상승", category: "structure" },
  { type: "lower_high", label: "고점 하락", category: "structure" },
  { type: "lower_low", label: "저점 갱신 하락", category: "structure" },
  {
    type: "bullish_order_block",
    label: "상승 오더블럭",
    category: "order_block",
  },
  {
    type: "bearish_order_block",
    label: "하락 오더블럭",
    category: "order_block",
  },
  { type: "bullish_fvg", label: "상승 FVG", category: "fvg" },
  { type: "bearish_fvg", label: "하락 FVG", category: "fvg" },
  { type: "support_trend_line", label: "지지 추세선", category: "trend_line" },
  {
    type: "resistance_trend_line",
    label: "저항 추세선",
    category: "trend_line",
  },
  { type: "ascending_trend_line", label: "상승 추세선", category: "trend_line" },
  { type: "descending_trend_line", label: "하락 추세선", category: "trend_line" },
  { type: "support_zone", label: "지지 구간", category: "support_resistance" },
  {
    type: "resistance_zone",
    label: "저항 구간",
    category: "support_resistance",
  },
  { type: "previous_high", label: "직전 고점", category: "support_resistance" },
  { type: "previous_low", label: "직전 저점", category: "support_resistance" },
  { type: "repeated_touch_zone", label: "반복 접촉 구간", category: "support_resistance" },
  { type: "sr_flip", label: "지지·저항 전환", category: "support_resistance" },
  { type: "demand_zone", label: "수요 구간", category: "supply_demand" },
  { type: "supply_zone", label: "공급 구간", category: "supply_demand" },
  { type: "ema", label: "EMA", category: "indicator" },
  { type: "sma", label: "SMA", category: "indicator" },
  { type: "vwap", label: "VWAP", category: "indicator" },
  { type: "rsi", label: "RSI", category: "indicator" },
  { type: "atr", label: "ATR", category: "indicator" },
  { type: "volume", label: "거래량", category: "indicator" },
  { type: "roc", label: "ROC(변화율)", category: "indicator" },
  { type: "min_quote_volume", label: "최소 거래대금", category: "filter" },
  { type: "min_volatility", label: "최소 변동성", category: "filter" },
  { type: "max_volatility", label: "최대 변동성", category: "filter" },
  { type: "cost_guard", label: "거래 비용 제한", category: "filter" },
  {
    type: "breakout_volume_multiplier",
    label: "돌파 거래량 배수",
    category: "filter",
  },
  { type: "candle_body_ratio", label: "캔들 몸통·꼬리 형태", category: "indicator" },
];

const CONDITION_OPTION_ELEMENTS = CONDITION_OPTIONS.map((option) => (
  <option key={option.type} value={option.type}>
    {option.label}
  </option>
));

// These chart-authored conditions are not offered as generic menu additions,
// but their complete canonical parameter sets have explicit editor controls.
const EDITABLE_CONDITION_TYPES = new Set<LeafConditionType>([
  ...CONDITION_OPTIONS.map((option) => option.type),
  "quote_volume_rank",
  "spread_limit",
  "drawn_price_zone",
  "drawn_price_level",
  "drawn_price_trendline",
]);

type ConditionParameterField = {
  key: string;
  keys?: string[];
  label: string;
  kind: "number" | "boolean" | "select";
  defaultValue: number | boolean | string;
  min?: number;
  max?: number;
  step?: number;
  options?: Array<{ value: string; label: string }>;
  disabledWhen?: { parameter: string; equals: number | boolean | string };
  disabledHint?: string;
};

function matchesParameterDependency(
  actual: unknown,
  expected: number | boolean | string,
  fallback: number | boolean | string | undefined,
): boolean {
  const resolvedActual = actual ?? fallback;
  return typeof expected === "number"
    ? Number(resolvedActual ?? 0) === expected
    : resolvedActual === expected;
}

function getParameterDependencyDefault(
  fields: ConditionParameterField[],
  dependencyParameter: string,
): number | boolean | string | undefined {
  return fields.find((field) => (field.keys ?? [field.key]).includes(dependencyParameter))?.defaultValue;
}

const STRUCTURE_PARAMETER_FIELDS: ConditionParameterField[] = [
  { key: "pivot_lookback", label: "피벗 조회 봉", kind: "number", defaultValue: 3, min: 1, max: 500, step: 1 },
  { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, max: 500, step: 1 },
  { key: "atr_threshold_mult", label: "ATR 임계 배수", kind: "number", defaultValue: 0.5, min: 0 },
  { key: "confirmation_candles", label: "추가 확인 봉 수", kind: "number", defaultValue: 0, min: 0, max: 500, step: 1 },
  { key: "min_swing_distance_pct", label: "최소 스윙 거리(%)", kind: "number", defaultValue: 0.1, min: 0 },
  { key: "close_confirmation", label: "종가 돌파 확인", kind: "boolean", defaultValue: true },
  {
    key: "wick_inclusion",
    label: "꼬리 돌파 포함",
    kind: "boolean",
    defaultValue: false,
    disabledWhen: { parameter: "close_confirmation", equals: true },
    disabledHint: "종가 확인이 켜져 있어 종가 기준으로 판정합니다. 꼬리 돌파를 쓰려면 종가 돌파 확인을 끄세요.",
  },
];
const BREAK_OF_STRUCTURE_PARAMETER_FIELDS: ConditionParameterField[] = [
  { key: "pivot_lookback", label: "피벗 조회 봉", kind: "number", defaultValue: 3, min: 1, max: 500, step: 1 },
  { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, max: 500, step: 1 },
  { key: "atr_threshold_mult", label: "ATR 임계 배수", kind: "number", defaultValue: 0.5, min: 0 },
  { key: "min_swing_distance_pct", label: "최소 스윙 거리(%)", kind: "number", defaultValue: 0.1, min: 0 },
  { key: "confirmation_candles", label: "추가 확인 봉 수", kind: "number", defaultValue: 0, min: 0, max: 500, step: 1 },
  { key: "close_confirmation", label: "종가 돌파 확인", kind: "boolean", defaultValue: true },
  {
    key: "wick_inclusion",
    label: "꼬리 돌파 포함",
    kind: "boolean",
    defaultValue: false,
    disabledWhen: { parameter: "close_confirmation", equals: true },
    disabledHint: "종가 확인이 켜져 있어 종가 기준으로 판정합니다. 꼬리 돌파를 쓰려면 종가 돌파 확인을 끄세요.",
  },
];

const CONDITION_PARAMETER_FIELDS: Partial<
  Record<LeafConditionType, ConditionParameterField[]>
> = {
  higher_high: STRUCTURE_PARAMETER_FIELDS,
  higher_low: STRUCTURE_PARAMETER_FIELDS,
  lower_high: STRUCTURE_PARAMETER_FIELDS,
  lower_low: STRUCTURE_PARAMETER_FIELDS,
  bullish_structure: STRUCTURE_PARAMETER_FIELDS,
  bearish_structure: STRUCTURE_PARAMETER_FIELDS,
  break_of_structure: BREAK_OF_STRUCTURE_PARAMETER_FIELDS,
  change_of_character: STRUCTURE_PARAMETER_FIELDS,
  bullish_order_block: [
    { key: "body_only", label: "몸통 기준 구간", kind: "boolean", defaultValue: false },
    { key: "mitigation_pct", label: "구간 채움 비율(%)", kind: "number", defaultValue: 50, min: 0, max: 100, step: 1 },
    { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, step: 1 },
    { key: "min_impulse_atr_mult", label: "최소 충격 ATR 배수", kind: "number", defaultValue: 1, min: 0 },
    { key: "min_impulse_pct", label: "최소 충격(%)", kind: "number", defaultValue: 0.2, min: 0 },
    { key: "min_volume_mult", label: "최소 거래량 배수", kind: "number", defaultValue: 1, min: 0, step: 0.1 },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 50, min: 1, step: 1 },
    { key: "invalidate_on_close_beyond", label: "구간 종가 이탈 시 무효화", kind: "boolean", defaultValue: true },
    { key: "first_touch_only", label: "첫 접촉만", kind: "boolean", defaultValue: true },
    { key: "retest_allowed", label: "첫 접촉 제한 예외", kind: "boolean", defaultValue: false },
    { key: "entry_inside_block", label: "블록 내부 진입", kind: "boolean", defaultValue: true },
  ],
  bearish_order_block: [
    { key: "body_only", label: "몸통 기준 구간", kind: "boolean", defaultValue: false },
    { key: "mitigation_pct", label: "구간 채움 비율(%)", kind: "number", defaultValue: 50, min: 0, max: 100, step: 1 },
    { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, step: 1 },
    { key: "min_impulse_atr_mult", label: "최소 충격 ATR 배수", kind: "number", defaultValue: 1, min: 0 },
    { key: "min_impulse_pct", label: "최소 충격(%)", kind: "number", defaultValue: 0.2, min: 0 },
    { key: "min_volume_mult", label: "최소 거래량 배수", kind: "number", defaultValue: 1, min: 0, step: 0.1 },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 50, min: 1, step: 1 },
    { key: "invalidate_on_close_beyond", label: "구간 종가 이탈 시 무효화", kind: "boolean", defaultValue: true },
    { key: "first_touch_only", label: "첫 접촉만", kind: "boolean", defaultValue: true },
    { key: "retest_allowed", label: "첫 접촉 제한 예외", kind: "boolean", defaultValue: false },
    { key: "entry_inside_block", label: "블록 내부 진입", kind: "boolean", defaultValue: true },
  ],
  bullish_fvg: [
    { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, step: 1 },
    { key: "min_gap_abs", label: "최소 갭 절대값 (가격 단위)", kind: "number", defaultValue: 0, min: 0 },
    { key: "min_gap_pct", label: "최소 갭(%)", kind: "number", defaultValue: 0.05, min: 0 },
    { key: "atr_relative_mult", label: "최소 ATR 배수", kind: "number", defaultValue: 0.25, min: 0 },
    { key: "partial_fill_pct", label: "필요한 갭 채움 비율(%)", kind: "number", defaultValue: 1, min: 0, max: 100, step: 1 },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 50, min: 1, step: 1 },
    { key: "first_touch_only", label: "첫 접촉만", kind: "boolean", defaultValue: false },
    { key: "entry_inside_gap", label: "갭 내부 진입", kind: "boolean", defaultValue: true },
    { key: "full_fill_invalidates", label: "갭이 완전히 채워지면 무효화", kind: "boolean", defaultValue: true },
    { key: "invalidate_on_close_through", label: "갭 반대편 종가 관통 시 무효화", kind: "boolean", defaultValue: true },
  ],
  bearish_fvg: [
    { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, step: 1 },
    { key: "min_gap_abs", label: "최소 갭 절대값 (가격 단위)", kind: "number", defaultValue: 0, min: 0 },
    { key: "min_gap_pct", label: "최소 갭(%)", kind: "number", defaultValue: 0.05, min: 0 },
    { key: "atr_relative_mult", label: "최소 ATR 배수", kind: "number", defaultValue: 0.25, min: 0 },
    { key: "partial_fill_pct", label: "필요한 갭 채움 비율(%)", kind: "number", defaultValue: 1, min: 0, max: 100, step: 1 },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 50, min: 1, step: 1 },
    { key: "first_touch_only", label: "첫 접촉만", kind: "boolean", defaultValue: false },
    { key: "entry_inside_gap", label: "갭 내부 진입", kind: "boolean", defaultValue: true },
    { key: "full_fill_invalidates", label: "갭이 완전히 채워지면 무효화", kind: "boolean", defaultValue: true },
    { key: "invalidate_on_close_through", label: "갭 반대편 종가 관통 시 무효화", kind: "boolean", defaultValue: true },
  ],
  support_trend_line: [
    { key: "min_pivot_count", label: "최소 피벗 수", kind: "number", defaultValue: 2, min: 2, step: 1 },
    { key: "min_touch_count", label: "최소 접촉 수", kind: "number", defaultValue: 2, min: 1, step: 1 },
    { key: "slope_min", label: "최소 기울기", kind: "number", defaultValue: 0, min: 0 },
    { key: "slope_max", label: "최대 기울기", kind: "number", defaultValue: 1, min: 0 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "breakout_by_close", label: "종가 돌파 확인", kind: "boolean", defaultValue: true },
    { key: "breakout_by_wick", label: "꼬리 돌파 포함", kind: "boolean", defaultValue: false },
    { key: "confirmation_candles", label: "확인 봉 수", kind: "number", defaultValue: 0, min: 0, step: 1 },
    { key: "retest_required", label: "재시험 필요", kind: "boolean", defaultValue: false },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 100, min: 1, step: 1 },
  ],
  resistance_trend_line: [
    { key: "min_pivot_count", label: "최소 피벗 수", kind: "number", defaultValue: 2, min: 2, step: 1 },
    { key: "min_touch_count", label: "최소 접촉 수", kind: "number", defaultValue: 2, min: 1, step: 1 },
    { key: "slope_min", label: "최소 기울기", kind: "number", defaultValue: 0, min: 0 },
    { key: "slope_max", label: "최대 기울기", kind: "number", defaultValue: 1, min: 0 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "breakout_by_close", label: "종가 돌파 확인", kind: "boolean", defaultValue: true },
    { key: "breakout_by_wick", label: "꼬리 돌파 포함", kind: "boolean", defaultValue: false },
    { key: "confirmation_candles", label: "확인 봉 수", kind: "number", defaultValue: 0, min: 0, step: 1 },
    { key: "retest_required", label: "재시험 필요", kind: "boolean", defaultValue: false },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 100, min: 1, step: 1 },
  ],
  ascending_trend_line: [
    { key: "min_pivot_count", label: "최소 피벗 수", kind: "number", defaultValue: 2, min: 2, step: 1 },
    { key: "min_touch_count", label: "최소 접촉 수", kind: "number", defaultValue: 2, min: 1, step: 1 },
    { key: "slope_min", label: "최소 기울기", kind: "number", defaultValue: 0, min: 0 },
    { key: "slope_max", label: "최대 기울기", kind: "number", defaultValue: 1, min: 0 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "breakout_by_close", label: "종가 돌파 확인", kind: "boolean", defaultValue: true },
    { key: "breakout_by_wick", label: "꼬리 돌파 포함", kind: "boolean", defaultValue: false },
    { key: "confirmation_candles", label: "확인 봉 수", kind: "number", defaultValue: 0, min: 0, step: 1 },
    { key: "retest_required", label: "재시험 필요", kind: "boolean", defaultValue: false },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 100, min: 1, step: 1 },
  ],
  descending_trend_line: [
    { key: "min_pivot_count", label: "최소 피벗 수", kind: "number", defaultValue: 2, min: 2, step: 1 },
    { key: "min_touch_count", label: "최소 접촉 수", kind: "number", defaultValue: 2, min: 1, step: 1 },
    { key: "slope_min", label: "최소 기울기", kind: "number", defaultValue: 0, min: 0 },
    { key: "slope_max", label: "최대 기울기", kind: "number", defaultValue: 1, min: 0 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "breakout_by_close", label: "종가 돌파 확인", kind: "boolean", defaultValue: true },
    { key: "breakout_by_wick", label: "꼬리 돌파 포함", kind: "boolean", defaultValue: false },
    { key: "confirmation_candles", label: "확인 봉 수", kind: "number", defaultValue: 0, min: 0, step: 1 },
    { key: "retest_required", label: "재시험 필요", kind: "boolean", defaultValue: false },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 100, min: 1, step: 1 },
  ],
  support_zone: [
    { key: "lookback", label: "조회 구간(봉)", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "min_touches", label: "최소 접촉 수", kind: "number", defaultValue: 2, min: 1, step: 1 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.25, min: 0 },
    { key: "zone_width_pct", label: "구간 폭(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "volume_confirmation", label: "거래량 확인", kind: "boolean", defaultValue: false },
    { key: "breakout_confirmation", label: "돌파 확인", kind: "boolean", defaultValue: false },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 120, min: 1, step: 1 },
  ],
  resistance_zone: [
    { key: "lookback", label: "조회 구간(봉)", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "min_touches", label: "최소 접촉 수", kind: "number", defaultValue: 2, min: 1, step: 1 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.25, min: 0 },
    { key: "zone_width_pct", label: "구간 폭(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "volume_confirmation", label: "거래량 확인", kind: "boolean", defaultValue: false },
    { key: "breakout_confirmation", label: "돌파 확인", kind: "boolean", defaultValue: false },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 120, min: 1, step: 1 },
  ],
  previous_high: [
    { key: "lookback", label: "조회 구간(봉)", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.25, min: 0 },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 120, min: 1, step: 1 },
  ],
  previous_low: [
    { key: "lookback", label: "조회 구간(봉)", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.25, min: 0 },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 120, min: 1, step: 1 },
  ],
  repeated_touch_zone: [
    { key: "lookback", label: "조회 구간(봉)", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "min_touches", label: "최소 접촉 수", kind: "number", defaultValue: 2, min: 1, step: 1 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.25, min: 0 },
    { key: "zone_width_pct", label: "구간 폭(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 120, min: 1, step: 1 },
    { key: "volume_confirmation", label: "거래량 확인", kind: "boolean", defaultValue: false },
    { key: "breakout_confirmation", label: "돌파 확인", kind: "boolean", defaultValue: false },
  ],
  sr_flip: [
    { key: "lookback", label: "조회 구간(봉)", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "tolerance_pct", label: "허용 오차(%)", kind: "number", defaultValue: 0.25, min: 0 },
    { key: "zone_width_pct", label: "구간 폭(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 120, min: 1, step: 1 },
    { key: "volume_confirmation", label: "거래량 확인", kind: "boolean", defaultValue: false },
  ],
  demand_zone: [
    { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, step: 1 },
    { key: "lookback", label: "조회 구간(봉)", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "base_candle_count", label: "기준 캔들 수", kind: "number", defaultValue: 2, min: 1, step: 1 },
    { key: "max_base_range_atr_mult", label: "기준 구간 최대 ATR 배수", kind: "number", defaultValue: 1, min: 0 },
    { key: "min_departure_atr_mult", label: "이탈 최소 ATR 배수", kind: "number", defaultValue: 1, min: 0 },
    { key: "min_departure_pct", label: "최소 이탈률(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "zone_body_only", label: "몸통 기준 구간", kind: "boolean", defaultValue: false },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "first_touch_only", label: "첫 접촉만", kind: "boolean", defaultValue: true },
    { key: "require_rejection_close", label: "반전 종가 확인", kind: "boolean", defaultValue: false },
    { key: "invalidate_on_close_beyond", label: "구간 이탈 시 무효", kind: "boolean", defaultValue: true },
  ],
  supply_zone: [
    { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, step: 1 },
    { key: "lookback", label: "조회 구간(봉)", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "base_candle_count", label: "기준 캔들 수", kind: "number", defaultValue: 2, min: 1, step: 1 },
    { key: "max_base_range_atr_mult", label: "기준 구간 최대 ATR 배수", kind: "number", defaultValue: 1, min: 0 },
    { key: "min_departure_atr_mult", label: "이탈 최소 ATR 배수", kind: "number", defaultValue: 1, min: 0 },
    { key: "min_departure_pct", label: "최소 이탈률(%)", kind: "number", defaultValue: 0.3, min: 0 },
    { key: "zone_body_only", label: "몸통 기준 구간", kind: "boolean", defaultValue: false },
    { key: "max_age_bars", label: "최대 유효 봉", kind: "number", defaultValue: 40, min: 1, step: 1 },
    { key: "first_touch_only", label: "첫 접촉만", kind: "boolean", defaultValue: true },
    { key: "require_rejection_close", label: "반전 종가 확인", kind: "boolean", defaultValue: false },
    { key: "invalidate_on_close_beyond", label: "구간 이탈 시 무효", kind: "boolean", defaultValue: true },
  ],
  ema: [
    { key: "period", label: "기간", kind: "number", defaultValue: 14, min: 1, step: 1 },
    { key: "compare_to_price", label: "종가를 지표선과 비교", kind: "boolean", defaultValue: true },
  ],
  sma: [
    { key: "period", label: "기간", kind: "number", defaultValue: 14, min: 1, step: 1 },
    { key: "compare_to_price", label: "종가를 지표선과 비교", kind: "boolean", defaultValue: true },
  ],
  vwap: [
    { key: "compare_to_price", label: "종가를 지표선과 비교", kind: "boolean", defaultValue: true },
  ],
  rsi: [{ key: "period", label: "기간", kind: "number", defaultValue: 14, min: 1, step: 1 }],
  atr: [{ key: "period", label: "기간", kind: "number", defaultValue: 14, min: 1, step: 1 }],
  // The canonical evaluator compares the current candle's raw volume; it does
  // not calculate a rolling volume average, so a period control would be inert.
  volume: [],
  roc: [{ key: "period", label: "ROC 계산 기간", kind: "number", defaultValue: 14, min: 1, step: 1 }],
  cost_guard: [],
  breakout_volume_multiplier: [
    { key: "lookback_bars", label: "평균 계산 봉 수", kind: "number", defaultValue: 20, min: 1, max: 500, step: 1 },
  ],
  candle_body_ratio: [
    { key: "offset_bars", label: "현재 봉 기준 과거 오프셋", kind: "number", defaultValue: 0, min: 0, max: 500, step: 1 },
    { key: "relative_size_reference_offset_bars", label: "몸통 크기 비교 기준 봉 오프셋 (0=사용 안 함)", kind: "number", defaultValue: 0, min: 0, max: 500, step: 1 },
    { key: "relative_size_min_ratio", label: "기준 봉 대비 최소 몸통 크기 비율", kind: "number", defaultValue: 0.8, min: Number.MIN_VALUE, step: 0.01, disabledWhen: { parameter: "relative_size_reference_offset_bars", equals: 0 }, disabledHint: "기준 봉 오프셋을 1 이상으로 설정하면 상대 크기 비율이 적용됩니다." },
    { key: "relative_size_max_ratio", label: "기준 봉 대비 최대 몸통 크기 비율", kind: "number", defaultValue: 1.25, min: Number.MIN_VALUE, step: 0.01, disabledWhen: { parameter: "relative_size_reference_offset_bars", equals: 0 }, disabledHint: "기준 봉 오프셋을 1 이상으로 설정하면 상대 크기 비율이 적용됩니다." },
    {
      key: "direction",
      label: "봉 방향",
      kind: "select",
      defaultValue: "any",
      options: [
        { value: "any", label: "상관없음" },
        { value: "bullish", label: "양봉" },
        { value: "bearish", label: "음봉" },
      ],
    },
    { key: "max_upper_wick_ratio", label: "최대 윗꼬리 비율", kind: "number", defaultValue: 1, min: 0, max: 1, step: 0.01 },
    { key: "max_lower_wick_ratio", label: "최대 아랫꼬리 비율", kind: "number", defaultValue: 1, min: 0, max: 1, step: 0.01 },
  ],
  drawn_price_zone: [
    { key: "anchor_offset_bars", label: "과거 기준 봉 오프셋", kind: "number", defaultValue: 1, min: 1, max: 180, step: 1 },
    { key: "low_close_ratio", label: "기준 종가 대비 하단 비율", kind: "number", defaultValue: 0.99, min: 0.000001, step: 0.000001 },
    { key: "high_close_ratio", label: "기준 종가 대비 상단 비율", kind: "number", defaultValue: 1.01, min: 0.000001, step: 0.000001 },
    { key: "match_tolerance_pct", label: "구간 매칭 허용 오차(기준 종가 대비 %) — 0이면 정확히 일치", kind: "number", defaultValue: 0, min: 0, max: 10, step: 0.01 },
    {
      key: "authored_zone_kind",
      label: "직접 지정 구간 분류 (자동 감지 아님)",
      kind: "select",
      defaultValue: "custom_zone",
      options: [
        { value: "custom_zone", label: "가격 구간" },
        { value: "authored_order_block", label: "사용자 지정 오더블럭" },
        { value: "authored_fair_value_gap", label: "사용자 지정 FVG" },
      ],
    },
    {
      key: "side",
      label: "적용 방향",
      kind: "select",
      defaultValue: "long",
      options: [
        { value: "long", label: "매수" },
        { value: "short", label: "매도" },
      ],
    },
    {
      key: "trigger",
      label: "구간 신호 기준",
      kind: "select",
      defaultValue: "touch",
      options: [
        { value: "touch", label: "봉이 구간에 닿음" },
        { value: "close_inside", label: "종가가 구간 안에서 마감" },
      ],
    },
    { key: "invalidate_on_close_beyond", label: "반대쪽 종가 이탈 시 무효화", kind: "boolean", defaultValue: true },
    { key: "first_touch_only", label: "첫 접촉만 허용", kind: "boolean", defaultValue: false },
  ],
  drawn_price_level: [
    { key: "anchor_offset_bars", label: "수평선 신호 시점까지 봉 수", kind: "number", defaultValue: 1, min: 1, max: 180, step: 1 },
    { key: "level_close_ratio", label: "기준 종가 대비 가격 비율", kind: "number", defaultValue: 1, min: 0.000001, step: 0.000001 },
    { key: "touch_tolerance_pct", label: "선 접촉 허용 오차(기준 종가 대비 %) — ‘닿음’ 신호에만 적용", kind: "number", defaultValue: 0, min: 0, max: 10, step: 0.01 },
    {
      key: "trigger",
      label: "수평선 신호 방식",
      kind: "select",
      defaultValue: "touch",
      options: [
        { value: "touch", label: "봉이 수평선에 닿음" },
        { value: "close_above", label: "종가가 선 위에서 마감" },
        { value: "close_below", label: "종가가 선 아래에서 마감" },
        { value: "cross_above", label: "종가가 선을 상향 돌파" },
        { value: "cross_below", label: "종가가 선을 하향 돌파" },
      ],
    },
  ],
  drawn_price_trendline: [
    { key: "start_offset_bars", label: "첫 기준 봉 오프셋", kind: "number", defaultValue: 3, min: 2, max: 180, step: 1 },
    { key: "end_offset_bars", label: "둘째 기준 봉 오프셋", kind: "number", defaultValue: 1, min: 1, max: 179, step: 1 },
    { key: "start_close_ratio", label: "첫 점 종가 대비 비율", kind: "number", defaultValue: 1, min: 0.000001, step: 0.000001 },
    { key: "end_close_ratio", label: "첫 점 종가 대비 끝점 비율", kind: "number", defaultValue: 1, min: 0.000001, step: 0.000001 },
    { key: "tolerance_pct", label: "선 접촉 허용 오차(%)", kind: "number", defaultValue: 0.3, min: 0, max: 10, step: 0.01 },
    {
      key: "side",
      label: "선 유형",
      kind: "select",
      defaultValue: "support",
      options: [
        { value: "support", label: "지지선" },
        { value: "resistance", label: "저항선" },
      ],
    },
    {
      key: "trigger",
      label: "추세선 신호 방식",
      kind: "select",
      defaultValue: "touch",
      options: [
        { value: "touch", label: "선 접촉" },
        { value: "close_above", label: "종가가 선 위에서 마감" },
        { value: "close_below", label: "종가가 선 아래에서 마감" },
        { value: "cross_above", label: "종가가 선을 상향 돌파" },
        { value: "cross_below", label: "종가가 선을 하향 돌파" },
      ],
    },
  ],
  min_quote_volume: [],
  quote_volume_rank: [],
  min_volatility: [
    { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, max: 500, step: 1 },
  ],
  max_volatility: [
    { key: "atr_period", label: "ATR 계산 기간", kind: "number", defaultValue: 14, min: 1, max: 500, step: 1 },
  ],
  spread_limit: [],
};

const COMPARISON_OPTIONS: Array<{
  value: LeafCondition["comparison"];
  label: string;
}> = [
  { value: "above", label: "초과" },
  { value: "below", label: "미만" },
  { value: "cross_above", label: "상향 돌파" },
  { value: "cross_below", label: "하향 돌파" },
  { value: "gt", label: "초과 (같음 제외)" },
  { value: "lt", label: "미만 (같음 제외)" },
  { value: "between", label: "범위 내" },
  { value: "increasing", label: "상승 중" },
  { value: "decreasing", label: "하락 중" },
  { value: "equals", label: "같음" },
  { value: "true", label: "참/거짓" },
];

const COMPARISON_OPTION_ELEMENTS = COMPARISON_OPTIONS.map((option) => (
  <option key={option.value} value={option.value}>
    {option.label}
  </option>
));

function candleBodyRatioThresholdLabel(
  comparison: LeafCondition["comparison"],
): string {
  switch (comparison) {
    case "above":
    case "gt":
      return "최소 몸통 비율";
    case "below":
    case "lt":
      return "최대 몸통 비율";
    case "cross_above":
      return "상향 교차 기준 몸통 비율";
    case "cross_below":
      return "하향 교차 기준 몸통 비율";
    case "equals":
      return "일치 몸통 비율";
    default:
      return "몸통 비율 기준";
  }
}

type OverlayToggles = {
  entries: boolean;
  orderBlocks: boolean;
  fvg: boolean;
  trendLines: boolean;
  sr: boolean;
  volume: boolean;
  indicators: boolean;
};

function makeLeaf(
  type: LeafConditionType,
  category: LeafCondition["category"],
): LeafCondition {
  const fields = CONDITION_PARAMETER_FIELDS[type] ?? [];
  const parameters = Object.fromEntries(
    fields.flatMap((field) =>
      (field.keys ?? [field.key]).map((key) => [key, field.defaultValue]),
    ),
  );
  return {
    id: newLeafId(),
    type,
    category,
    enabled: true,
    parameters,
    comparison:
      type === "rsi" || type === "ema" || type === "sma" || type === "vwap"
        ? "below"
        : type === "roc" || type === "atr" || type === "volume"
          ? "above"
        : type === "candle_body_ratio"
          ? "above"
          : "true",
    value:
      type === "rsi"
        ? 70
        : type === "cost_guard"
          ? 3
          : type === "candle_body_ratio"
            ? 0.5
            : type === "roc"
              ? 0
            : type === "quote_volume_rank"
              ? 50
              : type === "max_volatility"
                ? 100
                : type === "spread_limit"
                  ? 1
                  : type === "breakout_volume_multiplier"
                    ? 1.5
          : ["ema", "sma", "vwap", "atr", "volume"].includes(type)
            ? 0
            : ["min_quote_volume", "min_volatility"].includes(type)
              ? 0
              : true,
    validationStatus: "ok",
    description: CONDITION_OPTIONS.find((o) => o.type === type)?.label,
  };
}

function canonicalDefinitionFor(
  strategy: StoredStrategy | null,
): CanonicalStrategyDefinition | null {
  if (!strategy) return null;
  const definition = (
    strategy as StoredStrategy & { definition?: CanonicalStrategyDefinition }
  ).definition;
  return definition?.schemaVersion === 1 ? definition : null;
}

function hasUnsupportedDefinitionSchema(strategy: StoredStrategy | null): boolean {
  const definition = (
    strategy as (StoredStrategy & { definition?: unknown }) | null
  )?.definition;
  if (definition == null) return false;
  return (
    typeof definition !== "object" ||
    Array.isArray(definition) ||
    (definition as { schemaVersion?: unknown }).schemaVersion !== STRATEGY_SCHEMA_VERSION
  );
}

function conditionContainsUneditableLeaf(node: ConditionNode): boolean {
  if (node.type === "group") {
    return (node.operator !== "AND" && node.operator !== "OR") ||
      node.children.some(conditionContainsUneditableLeaf);
  }
  if (!EDITABLE_CONDITION_TYPES.has(node.type)) return true;
  if (COMPARISON_CAPABLE_LEAF_TYPES.has(node.type)) {
    if (!COMPARISON_OPTIONS.some((option) => option.value === node.comparison)) return true;
  } else if (node.comparison !== "true") {
    return true;
  }
  return (CONDITION_PARAMETER_FIELDS[node.type] ?? []).some((field) => {
    if (field.kind !== "select" || !Object.prototype.hasOwnProperty.call(node.parameters ?? {}, field.key)) {
      return false;
    }
    const value = node.parameters[field.key];
    return !field.options?.some((option) => option.value === value);
  });
}

function definitionContainsUneditableCondition(
  definition: CanonicalStrategyDefinition | null,
): boolean {
  if (!definition) return false;
  return [
    definition.entryConditions.long,
    definition.entryConditions.short,
    definition.exitConditions.long,
    definition.exitConditions.short,
  ].some(conditionContainsUneditableLeaf);
}

export function StrategyBuilderPanel() {
  const {user} = useAuth();
  const searchParams = useSearchParams();
  const urlStrategyId = searchParams?.get("strategyId")?.trim() || null;
  const [staleUrlStrategyId, setStaleUrlStrategyId] = useState<string | null>(null);
  const urlSelectionAppliedRef = useRef<string | null>(null);
  const [strategies, setStrategies] = useState<StoredStrategy[]>([]);
  const [selectedId, setSelectedId] = useState("");
  const [step, setStep] = useState(0);
  const [strategyQuery, setStrategyQuery] = useState("");
  const [listLoadState, setListLoadState] = useState<"loading" | "ready" | "error">("loading");
  const [strategyPage, setStrategyPage] = useState(0);
  const stepRail = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const rail = stepRail.current;
    const active = rail?.children[step];
    if (!rail || !active || rail.scrollWidth <= rail.clientWidth) return;
    const cell = active.getBoundingClientRect();
    const bounds = rail.getBoundingClientRect();
    if (cell.left < bounds.left || cell.right > bounds.right) {
      rail.scrollLeft += cell.left - bounds.left - (bounds.width - cell.width) / 2;
    }
  }, [step]);
  const visibleStrategies = useMemo(() => {
    const query = strategyQuery.trim().toLowerCase();
    return strategies.filter((item) =>
      [item.name, item.id, item.timeframe].join(" ").toLowerCase().includes(query),
    );
  }, [strategies, strategyQuery]);
  const strategyPageCount = Math.max(1, Math.ceil(visibleStrategies.length / 30));
  const currentStrategyPage = Math.min(strategyPage, strategyPageCount - 1);
  const [message, setMessage] = useState("");
  const [dirty, setDirty] = useState(false);
  const selectedIdRef = useRef(selectedId);
  const dirtyRef = useRef(dirty);
  const loadRequestIdRef = useRef(0);
  const previewRequestIdRef = useRef(0);

  function selectStrategy(id: string) {
    if (id === selectedId) return;
    loadRequestIdRef.current += 1;
    resetChartAuthoringState();
    selectedIdRef.current = id;
    setSelectedId(id);
    setEditBaseStrategyRevision(strategies.find((strategy) => strategy.id === id)?.strategyRevision);
  }

  function setDraftDirty(value: boolean) {
    dirtyRef.current = value;
    setDirty(value);
  }
  const [catalog, setCatalog] = useState<SafeParamCatalogEntry[]>([]);
  const [editParams, setEditParams] = useState<SafeV44Params | null>(null);
  const [editName, setEditName] = useState("");
  const [editBaseStrategyRevision, setEditBaseStrategyRevision] = useState<string | undefined>();
  const [timeframe, setTimeframe] = useState("15m");
  const [longGroup, setLongGroup] = useState<ConditionGroup>(emptyGroup("AND"));
  const [shortGroup, setShortGroup] = useState<ConditionGroup>(
    emptyGroup("AND"),
  );
  const handleLongGroupChange = useCallback((next: ConditionGroupUpdater) => {
    setLongGroup(next);
    dirtyRef.current = true;
    setDirty(true);
  }, [setLongGroup, setDirty]);
  const handleShortGroupChange = useCallback((next: ConditionGroupUpdater) => {
    setShortGroup(next);
    dirtyRef.current = true;
    setDirty(true);
  }, [setShortGroup, setDirty]);
  const [sl, setSl] = useState(1.5);
  const [tp, setTp] = useState(3);
  const [maxHold, setMaxHold] = useState(48);
  const [basePct, setBasePct] = useState(0.02);
  const [costK, setCostK] = useState(3);
  const [candleDrawingEnabled, setCandleDrawingEnabled] = useState(false);
  const [drawnCandleIndices, setDrawnCandleIndices] = useState<number[]>([]);
  const [priceZoneDrawingEnabled, setPriceZoneDrawingEnabled] = useState(false);
  const [drawnPriceZonePoints, setDrawnPriceZonePoints] = useState<Array<{
    index: number;
    candle: CandlePoint;
    price: number;
  }>>([]);
  const [drawnPriceZoneTrigger, setDrawnPriceZoneTrigger] = useState<"touch" | "close_inside">("touch");
  const [drawnPriceZoneKind, setDrawnPriceZoneKind] = useState<"custom_zone" | "authored_order_block" | "authored_fair_value_gap">("custom_zone");
  const [drawnPriceZoneInvalidation, setDrawnPriceZoneInvalidation] = useState(true);
  const [drawnPriceZoneFirstTouchOnly, setDrawnPriceZoneFirstTouchOnly] = useState(false);
  const [priceLevelDrawingEnabled, setPriceLevelDrawingEnabled] = useState(false);
  const [drawnPriceLevelPoints, setDrawnPriceLevelPoints] = useState<Array<{
    index: number;
    candle: CandlePoint;
    price: number;
  }>>([]);
  const [drawnPriceLevelTrigger, setDrawnPriceLevelTrigger] = useState<DrawnPriceLevelTrigger>("touch");
  const [trendlineDrawingEnabled, setTrendlineDrawingEnabled] = useState(false);
  const [drawnTrendlinePoints, setDrawnTrendlinePoints] = useState<Array<{
    index: number;
    candle: CandlePoint;
    price: number;
  }>>([]);
  const [drawnTrendlineSide, setDrawnTrendlineSide] = useState<DrawnPriceTrendlineSide>("support");
  const [drawnTrendlineTolerance, setDrawnTrendlineTolerance] = useState(0.3);
  const [drawnTrendlineTrigger, setDrawnTrendlineTrigger] = useState<DrawnPriceTrendlineTrigger>("touch");
  const [drawingSide, setDrawTargetSide] = useState<"long" | "short">("long");
  const drawTargetSide = step === 1 ? "long" : step === 2 ? "short" : drawingSide;
  const [drawTolerancePercent, setDrawTolerancePercent] = useState(5);
  const [preview, setPreview] = useState<{
    candles: CandlePoint[];
    markers: TradeMarker[];
    levels: LevelLine[];
    zones?: ZoneRect[];
    source?: "binance" | "synthetic";
    empty?: boolean;
    emptyLabel?: string;
  } | null>(null);
  const [overlays, setOverlays] = useState<OverlayToggles>({
    entries: true,
    orderBlocks: true,
    fvg: true,
    trendLines: true,
    sr: true,
    volume: true,
    indicators: false,
  });
  const [compare, setCompare] = useState<{
    rows: Array<Record<string, unknown>>;
    scatter: ScatterPoint[];
    comparisonStatus?: "compatible" | "incompatible" | "unknown";
  } | null>(null);
  const [compareIds, setCompareIds] = useState<string[]>([]);
  const [compareBusy, setCompareBusy] = useState(false);
  const compareRequest = useRef(0);
  const compareStorageKey = user?.userId ? `rextora.strategy-comparison:${user.userId}` : null;
  useEffect(() => {
    compareRequest.current += 1;
    const timer = setTimeout(() => {
      setCompare(null);
      setCompareIds([]);
      setCompareBusy(false);
      if (!compareStorageKey) return;
      try {
        const raw = sessionStorage.getItem(compareStorageKey);
        if (!raw) return;
        const snapshot = JSON.parse(raw) as { ids?: unknown; result?: typeof compare };
        if (Array.isArray(snapshot.ids) && snapshot.ids.length <= 5 && snapshot.ids.every((id) => typeof id === "string")) {
          setCompareIds(snapshot.ids);
          if (snapshot.result && Array.isArray(snapshot.result.rows) && Array.isArray(snapshot.result.scatter)) setCompare(snapshot.result);
        }
      } catch { /* Storage may be unavailable or contain an obsolete snapshot. */ }
    }, 0);
    return () => clearTimeout(timer);
  }, [compareStorageKey]);
  const [advanced, setAdvanced] = useState(false);
  const [saving, setSaving] = useState(false);
  const [creatingStrategy, setCreatingStrategy] = useState(false);
  const creatingStrategyRef = useRef(false);
  const copyingStrategyRef = useRef(false);
  const pendingStrategyCreateRef = useRef<{
    idempotencyKey: string;
    name: string;
  } | null>(null);
  const pendingStrategyCopyRef = useRef<{ sourceId: string; idempotencyKey: string } | null>(null);
  const [skipConfirmOpen, setSkipConfirmOpen] = useState(false);
  const [visitedByStrategy, setVisitedByStrategy] = useState<Record<string, number[]>>({});
  const [completedByStrategy, setCompletedByStrategy] = useState<Record<string, number[]>>({});
  const stepScopeKey = selectedId || "__none__";
  const draftRecoveryAttempted = useRef(false);
  const draftStorageKey = user?.userId ? `rextora.strategy-builder.draft:${user.userId}` : null;

  function resetChartAuthoringState() {
    previewRequestIdRef.current += 1;
    setPreview(null);
    setDrawnCandleIndices([]);
    setDrawnPriceZonePoints([]);
    setDrawnPriceLevelPoints([]);
    setDrawnTrendlinePoints([]);
    setCandleDrawingEnabled(false);
    setPriceZoneDrawingEnabled(false);
    setPriceLevelDrawingEnabled(false);
    setTrendlineDrawingEnabled(false);
  }

  const selected = strategies.find((s) => s.id === selectedId) ?? null;
  const isLocked = Boolean(selected?.locked);
  const selectedDefinition = canonicalDefinitionFor(selected);
  const hasEventSequence = selectedDefinition?.eventSequence != null;
  const hasActiveLiveTarget = selected?.liveActive === true;
  const hasUneditableConditions = definitionContainsUneditableCondition(selectedDefinition);
  const hasUnsupportedSchema = hasUnsupportedDefinitionSchema(selected);
  const hasUnsupportedStrategyType = Boolean(
    selected && !resolveStoredStrategyKind(selected),
  );
  const isReadOnly = isLocked || hasEventSequence || hasUneditableConditions || hasActiveLiveTarget || hasUnsupportedSchema || hasUnsupportedStrategyType;
  const selectedStrategyType = (selected as (StoredStrategy & { strategyType?: string }) | null)
    ?.strategyType;
  const invalidEventSequence = Boolean(
    selectedDefinition?.eventSequence &&
    !validateEventSequence(selectedDefinition.eventSequence).ok,
  );
  const paperExecutionUnsupported =
    hasUnsupportedSchema ||
    hasUnsupportedStrategyType ||
    (selectedStrategyType === "condition_builder" &&
      (selectedDefinition?.eventSequence == null || invalidEventSequence));
  const liveExecutionUnsupported = hasUnsupportedStrategyType || !(
    !hasUnsupportedSchema && selectedDefinition?.eventSequence &&
    validateEventSequence(selectedDefinition.eventSequence).ok
  );
  const navMode = getNavButtonMode(dirty);
  const showSaveActions = canShowSaveActions(step, isReadOnly);
  const selectedIntegrity = evaluateStrategyIntegrity({
    strategyType: selectedStrategyType,
    locked: isLocked,
    isSearchDerived: Boolean(selected && isSearchStrategy(selected)),
    hasParams: Boolean(selected?.params && Object.keys(selected.params).length > 0),
    hasEventSequence,
    invalidEventSequence,
    hasUnsupportedSchema,
    hasUnsupportedStrategyType,
    longGroup,
    shortGroup,
  });
  const incompleteSteps = new Set<number>(
    selectedIntegrity.kind === "invalid"
      ? [5]
      : selectedIntegrity.isValidForConfirmation
        ? []
        : [1, 2, 5],
  );

  const load = useCallback(async () => {
    const requestId = ++loadRequestIdRef.current;
    const requestedSelectedId = selectedIdRef.current;
    setListLoadState("loading");
    let sJson: { ok?: boolean; data?: StoredStrategy[] };
    let cJson: { ok?: boolean; data?: typeof catalog };
    try {
      const [sRes, cRes] = await Promise.all([
        fetch("/api/rextora/strategies"),
        fetch("/api/rextora/strategies?catalog=safe_params"),
      ]);
      [sJson, cJson] = await Promise.all([sRes.json(), cRes.json()]);
      if (!sRes.ok || !cRes.ok || !sJson.ok || !cJson.ok || !Array.isArray(sJson.data) || !Array.isArray(cJson.data)) {
        throw new Error("저장 전략 또는 파라미터 목록을 불러오지 못했습니다.");
      }
    } catch {
      if (requestId === loadRequestIdRef.current) setListLoadState("error");
      return;
    }
    if (requestId !== loadRequestIdRef.current) return;
    setListLoadState("ready");
    const list = (sJson.data ?? []) as StoredStrategy[];
    setStrategies(list);
    setCatalog(cJson.data ?? []);
    if (!draftRecoveryAttempted.current && draftStorageKey) {
      draftRecoveryAttempted.current = true;
      try {
        const raw = sessionStorage.getItem(draftStorageKey);
        const saved = raw ? JSON.parse(raw) : null;
        const draftStrategy = list.find((item) => item.id === saved?.selectedId);
        if (saved?.dirty === true && draftStrategy && saved.version === 1) {
          selectedIdRef.current = draftStrategy.id;
          setSelectedId(draftStrategy.id);
          setStep(Number.isInteger(saved.step) ? Math.max(0, Math.min(STEPS.length - 1, saved.step)) : 0);
          setStrategyQuery(typeof saved.strategyQuery === "string" ? saved.strategyQuery : "");
          setEditName(typeof saved.editName === "string" ? saved.editName : draftStrategy.name);
          setEditParams(saved.editParams && typeof saved.editParams === "object" ? saved.editParams : {...draftStrategy.params});
          setTimeframe(typeof saved.timeframe === "string" ? saved.timeframe : draftStrategy.timeframe);
          if (saved.longGroup?.type === "group" && saved.shortGroup?.type === "group") {
            setLongGroup(saved.longGroup);
            setShortGroup(saved.shortGroup);
          }
          if (Number.isFinite(saved.sl)) setSl(saved.sl);
          if (Number.isFinite(saved.tp)) setTp(saved.tp);
          if (Number.isFinite(saved.maxHold)) setMaxHold(saved.maxHold);
          if (Number.isFinite(saved.basePct)) setBasePct(saved.basePct);
          if (Number.isFinite(saved.costK)) setCostK(saved.costK);
          setEditBaseStrategyRevision(draftStrategy.strategyRevision);
          dirtyRef.current = true;
          setDirty(true);
          setMessage("이전 화면에서 작성 중이던 변경사항을 복원했습니다. 저장 전까지 전략에 반영되지 않습니다.");
          return;
        }
      } catch {
        try { sessionStorage.removeItem(draftStorageKey); } catch { /* storage unavailable */ }
      }
    }
    if (dirtyRef.current || requestedSelectedId !== selectedIdRef.current) return;
    let cur: StoredStrategy | undefined;
    if (urlStrategyId && urlSelectionAppliedRef.current !== urlStrategyId) {
      urlSelectionAppliedRef.current = urlStrategyId;
      const matched = list.find((s) => s.id === urlStrategyId);
      if (matched) {
        setStaleUrlStrategyId(null);
        cur = matched;
      } else {
        setStaleUrlStrategyId(urlStrategyId);
        selectedIdRef.current = "";
        setSelectedId("");
        setEditParams(null);
        setEditName("");
        setEditBaseStrategyRevision(undefined);
        return;
      }
    } else {
      cur = list.find((s) => s.id === requestedSelectedId) ?? list[0];
    }
    if (cur) {
      const definition = canonicalDefinitionFor(cur);
      selectedIdRef.current = cur.id;
      setSelectedId(cur.id);
      setEditParams({ ...cur.params });
      setEditName(cur.name);
      setEditBaseStrategyRevision(cur.strategyRevision);
      setTimeframe(
        definition?.timeframe ??
          (cur.timeframe === "unknown" ? "15m" : cur.timeframe),
      );
      setLongGroup(definition?.entryConditions.long ?? emptyGroup("AND"));
      setShortGroup(definition?.entryConditions.short ?? emptyGroup("AND"));
      setSl(definition?.risk.stopLossAtrMult ?? cur.params.sl_atr_mult);
      setTp(definition?.risk.takeProfitAtrMult ?? cur.params.tp_atr_mult);
      setMaxHold(definition?.risk.maxHoldBars ?? cur.params.max_hold_bars);
      setBasePct(
        definition?.positionSizing.baseBalancePct ?? cur.params.base_bal_pct,
      );
      setCostK(definition?.execution.costGuardK ?? cur.params.cost_guard_k);
    }
  }, [
    draftStorageKey,
    urlStrategyId,
    setStrategies,
    setCatalog,
    setSelectedId,
    setEditParams,
    setEditName,
    setEditBaseStrategyRevision,
    setTimeframe,
    setLongGroup,
    setShortGroup,
    setSl,
    setTp,
    setMaxHold,
    setBasePct,
    setCostK,
  ]);

  useEffect(() => {
    if (!draftStorageKey || !dirty || !selectedId) return;
    try {
      sessionStorage.setItem(draftStorageKey, JSON.stringify({
        version:1, dirty:true, selectedId, step, strategyQuery, editName,
        editParams, timeframe, longGroup, shortGroup, sl, tp, maxHold,
        basePct, costK, savedAt:Date.now(),
      }));
    } catch { /* retain in-memory draft if browser storage is unavailable */ }
  }, [draftStorageKey,dirty,selectedId,step,strategyQuery,editName,editParams,timeframe,longGroup,shortGroup,sl,tp,maxHold,basePct,costK]);

  useEffect(() => {
    const t = setTimeout(() => void load(), 0);
    return () => clearTimeout(t);
  }, [load]);

  async function act(
    action: string,
    extra: Record<string, unknown> = {},
    idempotencyKey?: string,
  ) {
    const res = await fetch("/api/rextora/strategies", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        ...(idempotencyKey ? { "Idempotency-Key": idempotencyKey } : {}),
      },
      body: JSON.stringify({ action, id: selectedId, ...extra }),
    });
    const json = await res.json();
    if (
      action === "create" &&
      idempotencyKey &&
      (typeof res.status !== "number" || res.status < 500) &&
      pendingStrategyCreateRef.current?.idempotencyKey === idempotencyKey
    ) pendingStrategyCreateRef.current = null;
    if (
      (action === "clone" || action === "copy") && idempotencyKey &&
      (typeof res.status !== "number" || res.status < 500) &&
      pendingStrategyCopyRef.current?.idempotencyKey === idempotencyKey
    ) {
      try { sessionStorage.removeItem(`rextora.strategy-copy:${pendingStrategyCopyRef.current.sourceId}`); } catch { /* storage can be unavailable */ }
      pendingStrategyCopyRef.current = null;
    }
    if (json.ok) {
      setMessage(action === "save" ? "저장되었습니다." : "완료");
      setDraftDirty(false);
      if (draftStorageKey) {
        try { sessionStorage.removeItem(draftStorageKey); } catch { /* storage unavailable */ }
      }
      if (action === "create" && json.data?.id) {
        const created = json.data as StoredStrategy;
        const definition = canonicalDefinitionFor(created);
        // Select and hydrate the just-created strategy before refreshing the
        // list. Otherwise the new row can render while the previous strategy's
        // condition trees are still in the editor, allowing a fast next action
        // to save those stale conditions into the new strategy.
        selectStrategy(created.id);
        setStrategies((current) => [created, ...current.filter((item) => item.id !== created.id)]);
        setEditParams({ ...created.params });
        setEditName(created.name);
        setEditBaseStrategyRevision(created.strategyRevision);
        setTimeframe(
          definition?.timeframe ??
            (created.timeframe === "unknown" ? "15m" : created.timeframe),
        );
        setLongGroup(definition?.entryConditions.long ?? emptyGroup("AND"));
        setShortGroup(definition?.entryConditions.short ?? emptyGroup("AND"));
        setSl(definition?.risk.stopLossAtrMult ?? created.params.sl_atr_mult);
        setTp(definition?.risk.takeProfitAtrMult ?? created.params.tp_atr_mult);
        setMaxHold(definition?.risk.maxHoldBars ?? created.params.max_hold_bars);
        setBasePct(
          definition?.positionSizing.baseBalancePct ?? created.params.base_bal_pct,
        );
        setCostK(definition?.execution.costGuardK ?? created.params.cost_guard_k);
        await load();
      } else {
        if (json.data?.id && json.data.id !== selectedIdRef.current) {
          selectStrategy(json.data.id);
        }
        await load();
      }
    } else {
      setMessage(json.error ?? "실패했습니다.");
    }
    return json;
  }

  async function createNewStrategy() {
    if (creatingStrategyRef.current) return;
    creatingStrategyRef.current = true;
    setCreatingStrategy(true);
    try {
      const pending = pendingStrategyCreateRef.current ?? {
        idempotencyKey: crypto.randomUUID(),
        name: `내전략_${Date.now().toString(36)}`,
      };
      pendingStrategyCreateRef.current = pending;
      await act("create", {
        name: pending.name,
        strategyType: "condition_builder",
        timeframe: "15m",
      }, pending.idempotencyKey);
    } catch {
      setMessage("응답을 확인할 수 없습니다. 다시 시도하면 같은 전략 생성 요청을 확인합니다.");
    } finally {
      creatingStrategyRef.current = false;
      setCreatingStrategy(false);
    }
  }

  async function copySelectedStrategy() {
    if (!selectedId || copyingStrategyRef.current) return;
    copyingStrategyRef.current = true;
    const sourceId = selectedId;
    try {
      let pending = pendingStrategyCopyRef.current?.sourceId === sourceId
        ? pendingStrategyCopyRef.current
        : null;
      if (!pending) {
        let idempotencyKey: string | null = null;
        try { idempotencyKey = sessionStorage.getItem(`rextora.strategy-copy:${sourceId}`); } catch { /* use in-memory fallback */ }
        pending = { sourceId, idempotencyKey: idempotencyKey || crypto.randomUUID() };
        pendingStrategyCopyRef.current = pending;
        try { sessionStorage.setItem(`rextora.strategy-copy:${sourceId}`, pending.idempotencyKey); } catch { /* keep in-memory key */ }
      }
      await act("clone", {}, pending.idempotencyKey);
    } catch {
      setMessage("응답을 확인할 수 없습니다. 다시 시도하면 같은 복사 요청을 확인합니다.");
    } finally {
      copyingStrategyRef.current = false;
    }
  }

  async function preparePaper() {
    if (!selectedId) return;
    const identity = `strategy:${selectedId}:hash:${selected?.strategyHash ?? selected?.paramsHash ?? "unknown"}`;
    const idempotencyKey = paperPrepareIdempotencyKey(identity);
    const result = await act("apply_paper", { idempotencyKey }, idempotencyKey);
    if (result?.ok) clearPaperPrepareIdempotencyKey(identity);
  }

  function validateCurrentStep(): string | null {
    if (!editName.trim()) return "전략 이름을 입력하세요.";
    if (!editParams) return "전략 파라미터가 없습니다.";
    const validation = validateCanonicalDefinition(structuredClone(buildDefinition()));
    if (!validation.ok) return validation.errors[0] ?? "전략 조건을 확인하세요.";
    return null;
  }

  async function persistCurrentStrategy(): Promise<boolean> {
    if (isReadOnly) {
      setMessage(
        hasActiveLiveTarget
          ? "활성 실전 전략의 실행 정의는 이 화면에서 변경할 수 없습니다. 복사본을 만든 뒤 검토하세요."
          : hasUnsupportedSchema
            ? "이 전략 정의 버전은 현재 앱에서 지원하지 않아 저장·복사할 수 없습니다. 원본 데이터를 보존했습니다."
          : hasEventSequence
          ? "이 전략은 현재 편집기에서 실행 정의를 완전히 표현할 수 없어 저장할 수 없습니다. 원본 정의를 보존했습니다."
          : hasUneditableConditions
            ? "현재 편집기에서 표현할 수 없는 조건이 포함되어 있어 원본 보존을 위해 저장할 수 없습니다."
            : "잠긴 전략은 저장할 수 없습니다. 복사본을 만드세요.",
      );
      return false;
    }
    if (!editBaseStrategyRevision) {
      setMessage("저장 기준 버전을 확인할 수 없습니다. 전략을 새로 불러온 뒤 다시 시도하세요.");
      return false;
    }
    const params = editParams
      ? {
          ...editParams,
          sl_atr_mult: sl,
          tp_atr_mult: tp,
          max_hold_bars: maxHold,
          base_bal_pct: basePct,
          cost_guard_k: costK,
        }
      : undefined;
    const definition = buildDefinition();
    const json = await act("save", {
      expectedStrategyRevision: editBaseStrategyRevision,
      patch: { name: editName, timeframe, params, definition },
    });
    return Boolean(json?.ok);
  }

  async function saveAndNext() {
    if (saving) return;
    setSkipConfirmOpen(false);
    setSaving(true);
    try {
      const stepAtSave = step;
      const { result, validationMessage } = await runSaveAndNext({
        isLocked: isReadOnly,
        saving: false,
        validate: validateCurrentStep,
        persist: persistCurrentStrategy,
        advance: () => {
          setCompletedByStrategy((map) => {
            const next = new Set(map[stepScopeKey] ?? []);
            next.add(stepAtSave);
            return { ...map, [stepScopeKey]: [...next] };
          });
          setStep((s) => Math.min(STEPS.length - 1, s + 1));
        },
      });
      if (result === "locked") {
        setMessage(hasActiveLiveTarget
          ? "활성 실전 전략은 읽기 전용입니다. 복사본을 편집한 뒤 별도 검토·승인 절차를 진행하세요."
          : "잠긴 전략은 저장할 수 없습니다. 복사본을 만드세요.");
        return;
      }
      if (result === "validation") {
        setMessage(validationMessage ?? "입력값을 확인하세요.");
        return;
      }
      if (result === "persist_failed") {
        return;
      }
    } finally {
      setSaving(false);
    }
  }

  function goNextWithoutSave() {
    if (shouldConfirmUnsavedNext(dirty)) {
      setSkipConfirmOpen(true);
      return;
    }
    setSkipConfirmOpen(false);
    setStep((s) => Math.min(STEPS.length - 1, s + 1));
  }

  function confirmSkipWithoutSave() {
    setSkipConfirmOpen(false);
    setStep((s) => Math.min(STEPS.length - 1, s + 1));
  }

  function buildDefinition(): CanonicalStrategyDefinition {
    const now = new Date().toISOString();
    const base =
      canonicalDefinitionFor(selected) ??
      defaultDefinition({
        strategyId: selectedId,
        strategyName: editName,
        description: selected?.description ?? "",
        strategyType:
          (selected as { strategyType?: string } | null)?.strategyType ===
          "condition_builder"
            ? "condition_builder"
            : "safe_params",
        sourceStrategyId:
          (selected as { sourceStrategyId?: string | null } | null)
            ?.sourceStrategyId ?? null,
        timeframe: timeframe as CanonicalStrategyDefinition["timeframe"],
        safeParams: editParams as unknown as Record<string, number | boolean>,
      });
    return {
      ...base,
      strategyId: selectedId,
      strategyName: editName,
      locked: false,
      updatedAt: now,
      timeframe: timeframe as CanonicalStrategyDefinition["timeframe"],
      entryConditions: {
        ...base.entryConditions,
        long: longGroup,
        short: shortGroup,
      },
      risk: {
        ...base.risk,
        stopLossAtrMult: sl,
        takeProfitAtrMult: tp,
        useTrailing: editParams?.use_trailing ?? base.risk.useTrailing,
        trailAtrMult: editParams?.trail_atr_mult ?? base.risk.trailAtrMult,
        maxHoldBars: maxHold,
      },
      positionSizing: {
        ...base.positionSizing,
        baseBalancePct: basePct,
        sizeMin: editParams?.size_min ?? base.positionSizing.sizeMin,
        sizeMax: editParams?.size_max ?? base.positionSizing.sizeMax,
        useVolTarget:
          editParams?.use_vol_target ?? base.positionSizing.useVolTarget,
        targetAtrPct:
          editParams?.target_atr_pct ?? base.positionSizing.targetAtrPct,
      },
      execution: {
        ...base.execution,
        costGuardEnabled:
          editParams?.cost_guard ?? base.execution.costGuardEnabled,
        costGuardK: costK,
        cooldownBars:
          editParams?.cooldown_bars ?? base.execution.cooldownBars,
      },
      paramsHash: selected?.paramsHash ?? base.paramsHash,
      safeParams: editParams as unknown as Record<string, number | boolean>,
    };
  }

  // Only prefetch the saved definition. Never reset drawing state on tab changes.
  useEffect(() => {
    if (!selectedId || hasUnsupportedSchema || dirty || preview) return;
    const controller = new AbortController();
    const requestId = previewRequestIdRef.current;
    const url = `/api/rextora/strategies/preview?id=${encodeURIComponent(selectedId)}&symbol=BTCUSDT&interval=${timeframe}`;
    void fetch(url, { signal: controller.signal }).then(response=>response.json()).then(json=>{
      if (json.ok && !controller.signal.aborted && requestId === previewRequestIdRef.current && selectedId === selectedIdRef.current) setPreview(json.data);
    }).catch(()=>{ /* Manual preview remains available. */ });
    return () => controller.abort();
  }, [selectedId, timeframe, hasUnsupportedSchema, dirty, preview]);

  async function loadPreview() {
    resetChartAuthoringState();
    const requestId = previewRequestIdRef.current;
    const requestedStrategyId = selectedIdRef.current;
    const res = await fetch(
      `/api/rextora/strategies/preview?id=${requestedStrategyId}&symbol=BTCUSDT&interval=${timeframe}`,
    );
    const json = await res.json();
    if (
      requestId !== previewRequestIdRef.current ||
      requestedStrategyId !== selectedIdRef.current
    ) return;
    if (!json.ok) {
      setMessage(json.error ?? "미리보기 실패");
      return;
    }
    setPreview(json.data);
  }

  function addDrawnCandleSequence() {
    if (!preview || isReadOnly) return;
    const target = drawTargetSide === "long" ? longGroup : shortGroup;
    if (target.children.length + 1 > MAX_CONDITIONS_PER_GROUP) {
      setMessage(`한 그룹에는 조건을 최대 ${MAX_CONDITIONS_PER_GROUP}개까지 추가할 수 있습니다.`);
      return;
    }
    const result = buildCandleSequenceConditions(
      preview.candles,
      drawnCandleIndices,
      drawTolerancePercent,
    );
    if (!result.ok) {
      setMessage(result.error);
      return;
    }
    const updated = { ...target, children: [...target.children, result.group] };
    if (drawTargetSide === "long") setLongGroup(updated);
    else setShortGroup(updated);
    setDraftDirty(true);
    setMessage(`${result.group.children.length}개 캔들 규칙을 ${drawTargetSide === "long" ? "매수" : "매도"} 조건에 추가했습니다. 저장 전 조건 단계에서 확인하세요.`);
    setDrawnCandleIndices([]);
    setCandleDrawingEnabled(false);
  }

  function addDrawnPriceZoneCondition() {
    if (!preview || isReadOnly || drawnPriceZonePoints.length !== 2) return;
    const target = drawTargetSide === "long" ? longGroup : shortGroup;
    if (target.children.length + 1 > MAX_CONDITIONS_PER_GROUP) {
      setMessage(`한 그룹에는 조건을 최대 ${MAX_CONDITIONS_PER_GROUP}개까지 추가할 수 있습니다.`);
      return;
    }
    const [left, right] = [...drawnPriceZonePoints].sort((a, b) => a.index - b.index);
    const result = buildDrawnPriceZoneCondition({
      candles: preview.candles,
      fromIndex: left!.index,
      toIndex: right!.index,
      firstPrice: left!.price,
      secondPrice: right!.price,
      side: drawTargetSide,
      trigger: drawnPriceZoneTrigger,
      invalidateOnCloseBeyond: drawnPriceZoneInvalidation,
      firstTouchOnly: drawnPriceZoneFirstTouchOnly,
      zoneKind: drawnPriceZoneKind,
    });
    if (!result.ok) {
      setMessage(result.error);
      return;
    }
    const updated = { ...target, children: [...target.children, result.condition] };
    if (drawTargetSide === "long") setLongGroup(updated);
    else setShortGroup(updated);
    setDraftDirty(true);
    const zoneLabel = drawnPriceZoneKind === "authored_order_block"
      ? "사용자 지정 오더블럭"
      : drawnPriceZoneKind === "authored_fair_value_gap"
        ? "사용자 지정 FVG"
        : "사용자 지정 가격 구간";
    setMessage(`${zoneLabel}을 ${drawTargetSide === "long" ? "매수" : "매도"} 조건으로 추가했습니다. 분류는 사용자가 그린 영역에 대한 표시이며 자동 감지 결과가 아닙니다.`);
    setDrawnPriceZonePoints([]);
    setPriceZoneDrawingEnabled(false);
  }

  function addDrawnPriceLevelCondition() {
    if (!preview || isReadOnly || drawnPriceLevelPoints.length !== 2) return;
    const target = drawTargetSide === "long" ? longGroup : shortGroup;
    if (target.children.length + 1 > MAX_CONDITIONS_PER_GROUP) {
      setMessage(`한 그룹에는 조건을 최대 ${MAX_CONDITIONS_PER_GROUP}개까지 추가할 수 있습니다.`);
      return;
    }
    const [anchor, signal] = [...drawnPriceLevelPoints].sort((a, b) => a.index - b.index);
    const result = buildDrawnPriceLevelCondition({
      candles: preview.candles,
      anchorIndex: anchor!.index,
      signalIndex: signal!.index,
      price: anchor!.price,
      trigger: drawnPriceLevelTrigger,
    });
    if (!result.ok) {
      setMessage(result.error);
      return;
    }
    const updated = { ...target, children: [...target.children, result.condition] };
    if (drawTargetSide === "long") setLongGroup(updated);
    else setShortGroup(updated);
    setDraftDirty(true);
    setMessage(`차트 지정 수평 가격선을 ${drawTargetSide === "long" ? "매수" : "매도"} 조건으로 추가했습니다. 동적 추세선·지지저항 감지와는 별도 규칙입니다.`);
    setDrawnPriceLevelPoints([]);
    setPriceLevelDrawingEnabled(false);
  }

  function addDrawnPriceTrendlineCondition() {
    if (!preview || isReadOnly || drawnTrendlinePoints.length !== 3) return;
    const target = drawTargetSide === "long" ? longGroup : shortGroup;
    if (target.children.length + 1 > MAX_CONDITIONS_PER_GROUP) {
      setMessage(`한 그룹에는 조건을 최대 ${MAX_CONDITIONS_PER_GROUP}개까지 추가할 수 있습니다.`);
      return;
    }
    const [start, end, signal] = [...drawnTrendlinePoints].sort((a, b) => a.index - b.index);
    const result = buildDrawnPriceTrendlineCondition({
      candles: preview.candles,
      startIndex: start!.index,
      endIndex: end!.index,
      signalIndex: signal!.index,
      startPrice: start!.price,
      endPrice: end!.price,
      side: drawnTrendlineSide,
      tolerancePct: drawnTrendlineTolerance,
      trigger: drawnTrendlineTrigger,
    });
    if (!result.ok) {
      setMessage(result.error);
      return;
    }
    const updated = { ...target, children: [...target.children, result.condition] };
    if (drawTargetSide === "long") setLongGroup(updated);
    else setShortGroup(updated);
    setDraftDirty(true);
    setMessage(`직접 그린 ${drawnTrendlineSide === "support" ? "지지" : "저항"} 추세선을 ${drawTargetSide === "long" ? "매수" : "매도"} 조건으로 추가했습니다. 피벗 자동 감지선과는 별도 규칙입니다.`);
    setDrawnTrendlinePoints([]);
    setTrendlineDrawingEnabled(false);
  }

  async function runCompare() {
    const ids = compareIds.length ? compareIds : [selectedId].filter(Boolean);
    if (!ids.length || compareBusy) return;
    const request = ++compareRequest.current;
    setCompareBusy(true);
    try {
      const res = await fetch("/api/rextora/strategies/compare", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ids }),
      });
      const json = await res.json();
      if (request !== compareRequest.current) return;
      if (!res.ok || !json.ok || !Array.isArray(json.data?.rows)) throw new Error(json.error || "전략 비교 결과를 불러오지 못했습니다.");
      setCompare(json.data);
      setCompareIds(ids);
      setMessage("");
      if (compareStorageKey) {
        try { sessionStorage.setItem(compareStorageKey, JSON.stringify({ ids, result: json.data })); } catch { /* optional session snapshot */ }
      }
    } catch (error) {
      if (request === compareRequest.current) {
        setCompare(null);
        setMessage(error instanceof Error ? error.message : "전략 비교 결과를 불러오지 못했습니다.");
      }
    } finally {
      if (request === compareRequest.current) setCompareBusy(false);
    }
  }

  const filteredLevels = useMemo(() => {
    if (!preview?.levels) return [];
    return preview.levels.filter((l) => {
      if (l.label.includes("OB") && !overlays.orderBlocks) return false;
      if (l.label.includes("FVG") && !overlays.fvg) return false;
      if (l.label.includes("추세") && !overlays.trendLines) return false;
      if (
        (l.label.includes("지지") || l.label.includes("저항")) &&
        !overlays.sr
      )
        return false;
      if (
        (l.label.includes("손절") || l.label.includes("익절")) &&
        !overlays.indicators
      )
        return false;
      return true;
    });
  }, [preview, overlays]);

  const drawnPriceZoneOverlay = useMemo<ZoneRect | null>(() => {
    if (drawnPriceZonePoints.length !== 2) return null;
    const [left, right] = [...drawnPriceZonePoints].sort((a, b) => a.index - b.index);
    if (!left || !right || right.index <= left.index) return null;
    return {
      high: Math.max(left.price, right.price),
      low: Math.min(left.price, right.price),
      fromTime: left.candle.time,
      toTime: right.candle.time,
      color: drawTargetSide === "long" ? CHART_THEME.entryLong : CHART_THEME.entryShort,
      label: drawTargetSide === "long" ? "차트 지정 매수 구간" : "차트 지정 매도 구간",
      opacity: 0.2,
    };
  }, [drawnPriceZonePoints, drawTargetSide]);

  const drawnPriceLevelSegments = useMemo<TimeBoundLineSegment[]>(() => {
    if (drawnPriceLevelPoints.length !== 2) return [];
    const [anchor, signal] = [...drawnPriceLevelPoints].sort((a, b) => a.index - b.index);
    if (!anchor || !signal || signal.index <= anchor.index) return [];
    const color = drawTargetSide === "long" ? CHART_THEME.entryLong : CHART_THEME.entryShort;
    return [{
      fromTime: anchor.candle.time,
      fromPrice: anchor.price,
      toTime: signal.candle.time,
      toPrice: anchor.price,
      color,
      dashed: true,
      label: "차트 지정 수평 가격선",
      tooltipLines: ["첫 클릭 가격을 기준 봉 종가 대비 비율로 저장", "두 번째 클릭은 평가 시점만 지정"],
    }];
  }, [drawnPriceLevelPoints, drawTargetSide]);

  const drawnTrendlineSegments = useMemo<TimeBoundLineSegment[]>(() => {
    if (drawnTrendlinePoints.length !== 3) return [];
    const [start, end, signal] = [...drawnTrendlinePoints].sort((a, b) => a.index - b.index);
    if (!start || !end || !signal || end.index <= start.index || signal.index <= end.index) return [];
    const ratio = (signal.index - start.index) / (end.index - start.index);
    const signalPrice = start.price + ratio * (end.price - start.price);
    if (!Number.isFinite(signalPrice) || signalPrice <= 0) return [];
    return [{
      fromTime: start.candle.time,
      fromPrice: start.price,
      toTime: signal.candle.time,
      toPrice: signalPrice,
      color: drawnTrendlineSide === "support" ? CHART_THEME.entryLong : CHART_THEME.entryShort,
      dashed: true,
      label: `직접 그린 ${drawnTrendlineSide === "support" ? "지지" : "저항"} 추세선`,
      tooltipLines: ["앞의 두 점이 선의 기울기를 정의", "세 번째 점은 평가 시점만 지정", "가격은 첫 기준 봉 종가 대비 비율로 저장"],
    }];
  }, [drawnTrendlinePoints, drawnTrendlineSide]);

  function isSearchStrategy(s: StoredStrategy | null | undefined): boolean {
    if (!s || s.locked) return false;
    const desc = (s.description ?? "").toString();
    return desc.includes("전략 탐색") || desc.includes("job=");
  }

  function statusBadge(s: StoredStrategy) {
    const def = canonicalDefinitionFor(s);
    const check = evaluateStrategyIntegrity({
      strategyType: (s as StoredStrategy & { strategyType?: string }).strategyType,
      locked: Boolean(s.locked),
      isSearchDerived: isSearchStrategy(s),
      hasParams: Boolean(s.params && Object.keys(s.params).length > 0),
      hasEventSequence: def?.eventSequence != null,
      invalidEventSequence: Boolean(def?.eventSequence && !validateEventSequence(def.eventSequence).ok),
      hasUnsupportedSchema: hasUnsupportedDefinitionSchema(s),
      hasUnsupportedStrategyType: !resolveStoredStrategyKind(s),
      longGroup: def?.entryConditions.long ?? null,
      shortGroup: def?.entryConditions.short ?? null,
    });
    if (s.locked) return <Badge tone="warning">잠긴 전략 · 파라미터 기반</Badge>;
    if (check.kind === "invalid" || check.kind === "incomplete_missing_conditions") {
      return <Badge tone={check.badgeTone === "danger" ? "danger" : "warning"}>{check.badgeLabelKo}</Badge>;
    }
    if (isSearchStrategy(s)) {
      return (
        <Badge tone="info">
          {check.kind === "parameter_driven" ? "탐색 전략 · 파라미터 기반" : "탐색 등록 전략"}
        </Badge>
      );
    }
    if (s.liveEligible) return <Badge tone="success">사용 가능</Badge>;
    return <Badge tone={check.badgeTone}>{check.badgeLabelKo}</Badge>;
  }

  return (
    <div className={`${styles.root} space-y-4`} data-testid="strategy-builder">
      <div className="sr-only" data-testid="strategy-manager" />
      {staleUrlStrategyId && (
        <div
          className="rounded-lg border border-rose-500/40 bg-rose-950/40 px-3 py-2 text-sm text-rose-100"
          role="alert"
          data-testid="builder-stale-strategy-notice"
        >
          요청한 전략({staleUrlStrategyId})을 찾을 수 없거나 접근 권한이 없습니다. 다른 전략으로 자동 대체하지 않았습니다.
        </div>
      )}
      {dirty && (
        <div
          className="rounded-lg border border-amber-500/40 bg-amber-500/10 px-3 py-2 text-sm text-amber-100"
          data-testid="strategy-unsaved-banner"
        >
          저장되지 않은 변경이 있습니다.
        </div>
      )}

      <div className={`${styles.toolbar} flex flex-wrap items-center gap-2`}>
        <strong className={styles.identity}>
          {selected
            ? `${selected.name} · ${formatStrategyDistinctIdentity(selected).meta}`
            : `전략 선택 · ${timeframe}`}
        </strong>
        <Button
          tone="muted"
          disabled={step === 0}
          onClick={() => setStep((s) => Math.max(0, s - 1))}
        >
          이전
        </Button>
        {step === 0 && (
          <>
            <Button
              variant="primary"
              data-testid="strategy-create"
              disabled={creatingStrategy}
              onClick={() => void createNewStrategy()}
            >
              {creatingStrategy ? "만드는 중..." : "새 전략 만들기"}
            </Button>
            {isLocked ? (
              <Button
                tone="success"
                data-testid="strategy-copy"
                disabled={!selected || hasUnsupportedSchema}
                onClick={() => void copySelectedStrategy()}
              >
                복사해서 수정하기
              </Button>
            ) : (
              <Button
                data-testid="strategy-copy"
                disabled={!selected || hasUnsupportedSchema}
                onClick={() => void copySelectedStrategy()}
              >
                복사본 만들기
              </Button>
            )}
          </>
        )}
        {showSaveActions && navMode === "dirty" && (
          <Button
            tone="success"
            data-testid="strategy-save"
            disabled={saving}
            onClick={() => void saveAndNext()}
          >
            {saving ? "저장 중..." : "저장 후 다음"}
          </Button>
        )}
        {(step === 6 || (step < 6 && selected && !dirty)) && (
          <Link
            prefetch={false}
            href={
              selectedId
                ? `/backtest?strategyId=${encodeURIComponent(selectedId)}`
                : "/backtest"
            }
            aria-disabled={hasUnsupportedSchema}
            tabIndex={hasUnsupportedSchema ? -1 : undefined}
            onClick={(event) => {
              if (hasUnsupportedSchema) event.preventDefault();
            }}
            className={`rounded-lg border px-3 py-2 text-sm ${hasUnsupportedSchema ? "cursor-not-allowed border-slate-700 bg-slate-900/50 text-slate-500" : "border-sky-600 bg-sky-600/20 text-sky-100"}`}
            data-testid="strategy-backtest-link"
          >
            백테스트 실행
          </Link>
        )}
        {step === 7 && (
          <Button
            tone="success"
            data-testid="strategy-apply-paper"
            disabled={paperExecutionUnsupported}
            aria-describedby={paperExecutionUnsupported ? "strategy-paper-execution-limit" : undefined}
            onClick={() => void preparePaper()}
          >
            모의 매매 적용
          </Button>
        )}
        {step === 8 && !isLocked && (
          <Button
            tone="warning"
            data-testid="strategy-apply-live"
            disabled={hasUnsupportedSchema}
            onClick={() => void act("mark_live_candidate")}
          >
            실전 후보 등록
          </Button>
        )}
        {step < STEPS.length - 1 && showSaveActions && navMode === "dirty" && (
          <Button
            tone="muted"
            data-testid="strategy-next-skip"
            disabled={saving}
            onClick={() => goNextWithoutSave()}
          >
            저장하지 않고 다음
          </Button>
        )}
        {step < STEPS.length - 1 &&
          (!showSaveActions || navMode === "clean") && (
            <Button
              data-testid="strategy-next"
              disabled={saving}
              onClick={() => goNextWithoutSave()}
            >
              다음
            </Button>
          )}
        <Button onClick={() => setAdvanced((v) => !v)}>
          {advanced ? "고급 설정 닫기" : "고급 설정"}
        </Button>
        {skipConfirmOpen && (
          <div
            className="w-full rounded-lg border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-50"
            data-testid="strategy-skip-confirm"
            role="alertdialog"
          >
            <p className="whitespace-pre-line">{SKIP_SAVE_CONFIRM_MESSAGE}</p>
            <div className="mt-2 flex flex-wrap gap-2">
              <Button
                tone="muted"
                data-testid="strategy-skip-cancel"
                onClick={() => setSkipConfirmOpen(false)}
              >
                취소
              </Button>
              <Button
                tone="warning"
                data-testid="strategy-skip-continue"
                onClick={() => confirmSkipWithoutSave()}
              >
                계속
              </Button>
            </div>
          </div>
        )}
        {advanced && (
          <details className="w-full rounded-lg border border-slate-700 p-2 text-sm text-slate-300">
            <summary className="cursor-pointer text-slate-200">
              추가 작업
            </summary>
            <div className="mt-2 flex flex-wrap gap-2">
              {!isReadOnly && <>
              <Button
                onClick={() => {
                  if (editParams && selected) {
                    setEditParams({ ...selected.params });
                    setDraftDirty(false);
                    setMessage("변경을 되돌렸습니다.");
                  }
                }}
              >
                초기화
              </Button>
              <Button disabled={isReadOnly} onClick={() => void act("restore")}>
                원본 값으로 복원
              </Button>
              <Button
                tone="danger"
                data-testid="strategy-delete"
                disabled={isReadOnly}
                onClick={() => void act("delete")}
              >
                복사본 삭제
              </Button>
              </>}
              <fieldset className="w-full space-y-2" disabled={compareBusy}>
                <legend>비교할 저장 전략 (최대 5개)</legend>
                {strategies.map((strategy) => (
                  <label key={strategy.id} className="mr-3 inline-flex items-center gap-1">
                    <input type="checkbox" checked={compareIds.includes(strategy.id)}
                      disabled={!compareIds.includes(strategy.id) && compareIds.length >= 5}
                      onChange={(event) => {
                        setCompareIds((current) => event.target.checked ? [...current, strategy.id] : current.filter((id) => id !== strategy.id));
                        setCompare(null);
                      }} />
                    {strategy.name}
                  </label>
                ))}
              </fieldset>
              <Button disabled={compareBusy || (!compareIds.length && !selectedId)} onClick={() => void runCompare()}>{compareBusy ? "비교 중…" : "선택 전략 비교"}</Button>
            </div>
          </details>
        )}
      </div>
      {message && <p role="status" className="text-sm text-slate-300">{message}</p>}
      {hasEventSequence && (
        <p
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100"
          role="note"
          data-testid="strategy-event-sequence-readonly"
        >
          이 전략은 이벤트 시퀀스 정의가 실제 백테스트에서 사용됩니다. 일반 조건 트리 편집은
          시퀀스 의미를 바꾸지 않도록 잠겨 있습니다. 아래 전용 편집기에서 현재 단계와 조합 설정을
          수정할 수 있습니다. 단계 추가·삭제나 패턴군 교체는 지원하지 않습니다.
        </p>
      )}
      {hasEventSequence && selectedDefinition && selected && (
        <div
          key={`${selected.id}:${selected.updatedAt}`}
          data-testid="event-sequence-editors"
        >
          <EventSequenceConditionEditor
            definition={selectedDefinition}
            disabled={isLocked || hasActiveLiveTarget || hasUnsupportedSchema}
            onSave={async (definition) => {
              if (isLocked || hasActiveLiveTarget || hasUnsupportedSchema) return false;
              if (!editBaseStrategyRevision) return false;
              const result = await act("save", { expectedStrategyRevision: editBaseStrategyRevision, patch: { definition } });
              return Boolean(result?.ok);
            }}
          />
          <EventSequenceRiskEditor
            definition={selectedDefinition}
            disabled={isLocked || hasActiveLiveTarget || hasUnsupportedSchema}
            onSave={async (definition) => {
              if (isLocked || hasActiveLiveTarget || hasUnsupportedSchema) return false;
              if (!editBaseStrategyRevision) return false;
              const result = await act("save", { expectedStrategyRevision: editBaseStrategyRevision, patch: { definition } });
              return Boolean(result?.ok);
            }}
          />
        </div>
      )}
      {hasUnsupportedSchema && (
        <p
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100"
          role="alert"
          data-testid="strategy-definition-schema-readonly"
        >
          이 전략은 현재 앱이 지원하지 않는 정의 버전입니다. 실행 의미를 보존하기 위해 편집, 저장, 복사, 백테스트 및 후보 등록을 비활성화했습니다. 지원 버전의 앱으로 열어 주세요.
        </p>
      )}
      {hasUnsupportedStrategyType && (
        <p
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100"
          role="note"
          data-testid="strategy-unsupported-type-readonly"
        >
          저장된 전략 유형이 지원되지 않거나 정의와 일치하지 않습니다. 원본 실행 의미를 보존하기 위해 편집과 저장을 비활성화했습니다.
        </p>
      )}
      {hasActiveLiveTarget && (
        <p
          className="rounded-lg border border-red-500/30 bg-red-500/10 p-3 text-sm text-red-100"
          role="note"
          data-testid="strategy-active-live-readonly"
        >
          현재 실전 활성 전략은 실행 정의가 읽기 전용입니다. 실행 정의를 바꾸려면 복사본을 편집하고 별도의 검토·승인 절차를 진행하세요. 이 화면에서는 실전 활성화나 주문을 실행하지 않습니다.
        </p>
      )}
      {hasUneditableConditions && !hasEventSequence && !isLocked && (
        <p
          className="rounded-lg border border-amber-500/30 bg-amber-500/10 p-3 text-sm text-amber-100"
          role="note"
          data-testid="strategy-condition-definition-readonly"
        >
          이 전략에는 현재 편집기에서 완전히 표현할 수 없는 조건이 포함되어 있습니다.
          원본 조건과 실행 의미를 보존하기 위해 전체 편집과 저장을 비활성화했습니다.
        </p>
      )}

      <div
        className={`${styles.stepRail} mt-2 flex flex-wrap gap-1`}
        data-testid="strategy-step-chips"
        ref={stepRail}
      >
        {STEPS.map((label, i) => {
          const completedSteps = new Set<number>(completedByStrategy[stepScopeKey] ?? []);
          const visitedSteps = new Set<number>([...(visitedByStrategy[stepScopeKey] ?? []), step]);
          const configuredSteps = new Set<number>(
            selected
              ? [
                  0,
                  ...(selectedIntegrity.entryLongCount > 0 ||
                  selectedIntegrity.kind === "parameter_driven" ||
                  selectedIntegrity.kind === "validated_event_sequence"
                    ? [1]
                    : []),
                  ...(selectedIntegrity.entryShortCount > 0 ? [2] : []),
                  ...(selectedIntegrity.isValidForConfirmation ? [3, 4] : []),
                ]
              : [],
          );
          const validatedSteps = new Set<number>(
            selected && selectedIntegrity.isValidForConfirmation && completedSteps.has(5)
              ? [5]
              : [],
          );
          const state = getStepChipState({
            index: i,
            currentStep: step,
            dirty,
            completedSteps,
            incompleteSteps,
            visitedSteps,
            configuredSteps,
            validatedSteps,
          });
          const chipClass =
            state === "completed" || state === "validated"
              ? "border-emerald-500/40 bg-emerald-500/10 text-emerald-200"
              : state === "configured"
                ? "border-cyan-500/40 bg-cyan-500/10 text-cyan-200"
                : state === "current"
                  ? "border-sky-500/50 bg-sky-500/15 text-sky-100"
                  : state === "unsaved" || state === "incomplete"
                    ? "border-amber-500/50 bg-amber-500/15 text-amber-100"
                    : state === "visited"
                      ? "border-slate-600/70 bg-slate-800/40 text-slate-300"
                      : "border-slate-700 bg-slate-900/40 text-slate-500";
          return (
            <button
              key={["전략","Long","Short","Exit","위험","검토","검증","Paper","Live"][i]}
              type="button"
              data-testid={`strategy-step-chip-${i}`}
              data-state={state}
              aria-current={i === step ? "step" : undefined}
              className={`${styles.stepChip} rounded border px-2 py-1 ${chipClass}`}
              onClick={() => {
                setVisitedByStrategy((map) => {
                  const prev = map[stepScopeKey] ?? [];
                  return prev.includes(i) ? map : { ...map, [stepScopeKey]: [...prev, i] };
                });
                setStep(i);
              }}
            >
              {state === "completed" || state === "validated" ? "✓ " : state === "unsaved" ? "● " : state === "incomplete" ? "! " : ""}
              {label}
            </button>
          );
        })}
      </div>

      <div
        className={`${styles.editorGrid} grid gap-4`}
        data-authoring={step <= 5}
      >
        {step <= 5 && (
          <section className={styles.canvas} aria-label="차트 작업 공간">
            <Card>
              <p className="mb-2 text-sm text-slate-300">BTCUSDT · {timeframe}{dirty && " · 신호는 저장된 전략 기준입니다."}</p>
              <div className="mb-2 flex flex-wrap gap-2">
                <Button disabled={!selected || hasUnsupportedSchema} onClick={() => void loadPreview()}>
                  차트 미리보기
                </Button>
                {(
                  [
                    ["entries", "진입·청산"],
                    ["orderBlocks", "오더블럭"],
                    ["fvg", "FVG"],
                    ["trendLines", "추세선"],
                    ["sr", "지지·저항"],
                    ["volume", "거래량"],
                    ["indicators", "기술지표"],
                  ] as const
                ).map(([key, label]) => (
                  <button
                    key={key}
                    type="button"
                    className={`rounded border px-2 py-1 text-xs ${overlays[key] ? "border-sky-500 text-sky-200" : "border-slate-700 text-slate-500"}`}
                    onClick={() =>
                      setOverlays((o) => ({ ...o, [key]: !o[key] }))
                    }
                  >
                    {label}
                  </button>
                ))}
              </div>
              {preview?.source === "binance" && preview.candles.length > 1 ? (
                  <div className={styles.drawBar}>
                    <button
                      type="button"
                      disabled={isReadOnly}
                      aria-pressed={candleDrawingEnabled}
                      data-testid="candle-sequence-drawing-toggle"
                      className={`rounded border px-3 py-2 text-sm ${candleDrawingEnabled ? "border-sky-400 bg-sky-500/15 text-sky-100" : "border-slate-700 text-slate-200"}`}
                      onClick={() => {
                        setCandleDrawingEnabled((enabled) => !enabled);
                        setPriceZoneDrawingEnabled(false);
                        setPriceLevelDrawingEnabled(false);
                        setTrendlineDrawingEnabled(false);
                        setDrawnPriceZonePoints([]);
                        setDrawnPriceLevelPoints([]);
                        setDrawnTrendlinePoints([]);
                      }}
                    >
                      {candleDrawingEnabled ? "캔들 선택 중" : "캔들 시퀀스"}
                    </button>
                    <button
                      type="button"
                      disabled={isReadOnly}
                      aria-pressed={priceZoneDrawingEnabled}
                      data-testid="drawn-price-zone-toggle"
                      className={`rounded border px-3 py-2 text-sm ${priceZoneDrawingEnabled ? "border-amber-400 bg-amber-500/15 text-amber-100" : "border-slate-700 text-slate-200"}`}
                      onClick={() => {
                        setPriceZoneDrawingEnabled((enabled) => !enabled);
                        setPriceLevelDrawingEnabled(false);
                        setTrendlineDrawingEnabled(false);
                        setCandleDrawingEnabled(false);
                        setDrawnCandleIndices([]);
                        setDrawnPriceLevelPoints([]);
                        setDrawnTrendlinePoints([]);
                        setDrawnPriceZonePoints([]);
                      }}
                    >
                      {priceZoneDrawingEnabled ? "가격 구간 지정 중" : "가격 구간"}
                    </button>
                    <button
                      type="button"
                      disabled={isReadOnly}
                      aria-pressed={priceLevelDrawingEnabled}
                      data-testid="drawn-price-level-toggle"
                      className={`rounded border px-3 py-2 text-sm ${priceLevelDrawingEnabled ? "border-cyan-400 bg-cyan-500/15 text-cyan-100" : "border-slate-700 text-slate-200"}`}
                      onClick={() => {
                        setPriceLevelDrawingEnabled((enabled) => !enabled);
                        setPriceZoneDrawingEnabled(false);
                        setTrendlineDrawingEnabled(false);
                        setCandleDrawingEnabled(false);
                        setDrawnCandleIndices([]);
                        setDrawnPriceZonePoints([]);
                        setDrawnPriceLevelPoints([]);
                        setDrawnTrendlinePoints([]);
                      }}
                    >
                      {priceLevelDrawingEnabled ? "수평선 지정 중" : "수평 가격선"}
                    </button>
                    <button
                      type="button"
                      disabled={isReadOnly}
                      aria-pressed={trendlineDrawingEnabled}
                      data-testid="drawn-trendline-toggle"
                      className={`rounded border px-3 py-2 text-sm ${trendlineDrawingEnabled ? "border-violet-400 bg-violet-500/15 text-violet-100" : "border-slate-700 text-slate-200"}`}
                      onClick={() => {
                        setTrendlineDrawingEnabled((enabled) => !enabled);
                        setPriceZoneDrawingEnabled(false);
                        setPriceLevelDrawingEnabled(false);
                        setCandleDrawingEnabled(false);
                        setDrawnCandleIndices([]);
                        setDrawnPriceZonePoints([]);
                        setDrawnPriceLevelPoints([]);
                        setDrawnTrendlinePoints([]);
                      }}
                    >
                      {trendlineDrawingEnabled ? "추세선 지정 중" : "추세선"}
                    </button>
                  </div>
              ) : null}
              {preview?.empty ? (
                <p className="text-sm text-slate-400">
                  {preview.emptyLabel ?? "캔들 데이터가 없습니다."}
                </p>
              ) : preview?.source === "binance" && preview.candles.length ? (
                <CandlestickChart
                  title={`${selected?.name ?? ""} 미리보기`}
                  candles={preview.candles}
                  markers={overlays.entries ? preview.markers : []}
                  levels={filteredLevels}
                  height={420}
                  showVolume={overlays.volume}
                  zones={[
                    ...(preview.zones ?? []),
                    ...(drawnPriceZoneOverlay ? [drawnPriceZoneOverlay] : []),
                  ]}
                  segments={[...drawnPriceLevelSegments, ...drawnTrendlineSegments]}
                  selectedCandleTimes={[
                    ...drawnCandleIndices
                      .map((index) => preview.candles[index]?.time)
                      .filter((time): time is number => time != null),
                    ...drawnPriceZonePoints.map((point) => point.candle.time),
                    ...drawnPriceLevelPoints.map((point) => point.candle.time),
                    ...drawnTrendlinePoints.map((point) => point.candle.time),
                  ]}
                  onSelectCandle={candleDrawingEnabled
                    ? (index) => setDrawnCandleIndices((current) =>
                        current.includes(index)
                          ? current.filter((selectedIndex) => selectedIndex !== index)
                          : [...current, index].sort((a, b) => a - b),
                      )
                    : undefined}
                  onSelectPricePoint={priceZoneDrawingEnabled
                    ? (index, candle, price) => setDrawnPriceZonePoints((current) =>
                        current.length >= 2
                          ? [{ index, candle, price }]
                          : [...current, { index, candle, price }],
                      )
                    : priceLevelDrawingEnabled
                      ? (index, candle, price) => setDrawnPriceLevelPoints((current) =>
                          current.length >= 2
                            ? [{ index, candle, price }]
                            : [...current, { index, candle, price }],
                        )
                      : trendlineDrawingEnabled
                        ? (index, candle, price) => setDrawnTrendlinePoints((current) =>
                            current.length >= 3
                              ? [{ index, candle, price }]
                              : [...current, { index, candle, price }],
                          )
                        : undefined}
                />
              ) : (
                <div className={styles.emptyChart}>
                  <strong>미리보기를 실행하세요.</strong>
                  <p>전략을 선택하면 완료된 캔들 위에서 조건을 그릴 수 있습니다.</p>
                </div>
              )}
              {preview?.source === "binance" && preview.candles.length > 1 ? (
                <div className="mt-3 rounded-lg border border-slate-800 bg-slate-950/60 p-3" data-testid="candle-sequence-drawing">
                  <div className="flex flex-wrap items-center gap-2">
                    <label className="flex items-center gap-2 text-sm text-slate-300">
                      적용 방향
                      <select
                        aria-label="시퀀스 조건 적용 방향"
                        value={drawTargetSide}
                        disabled={isReadOnly || step === 1 || step === 2}
                        onChange={(event) => setDrawTargetSide(event.target.value as "long" | "short")}
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-1"
                      >
                        <option value="long">매수 진입</option>
                        <option value="short">매도 진입</option>
                      </select>
                    </label>
                    <label className="flex items-center gap-2 text-sm text-slate-300">
                      형태 허용 오차
                      <input
                        aria-label="형태 허용 오차(%)"
                        type="number"
                        min={0}
                        max={50}
                        step={1}
                        value={drawTolerancePercent}
                        disabled={isReadOnly}
                        onChange={(event) => setDrawTolerancePercent(Number(event.target.value))}
                        className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-1"
                      />
                      %
                    </label>
                  </div>
                  <p className="mt-2 text-xs text-slate-400" aria-live="polite" data-testid="candle-sequence-selection-count">
                    {priceZoneDrawingEnabled
                      ? `과거 기준 봉과 뒤쪽 신호 봉에서 가격을 두 번 지정하세요. ${drawnPriceZonePoints.length}/2개 지점 선택됨. 저장 조건은 기준 종가 대비 상대 가격 구간으로 정규화됩니다. OB/FVG 분류는 직접 그린 구간의 이름이며 자동 탐지하지 않습니다. ${DIRECT_DRAWING_EXECUTION_NOTICE}`
                      : priceLevelDrawingEnabled
                      ? `첫 클릭은 수평선 가격과 과거 기준 봉, 두 번째 클릭은 평가 시점입니다. ${drawnPriceLevelPoints.length}/2개 지점 선택됨. 저장 가격은 기준 종가 대비 비율이며, 동적 추세선 감지와 별도 규칙입니다. ${DIRECT_DRAWING_EXECUTION_NOTICE}`
                      : trendlineDrawingEnabled
                      ? `첫 두 점으로 선의 방향을 지정하고 세 번째 점으로 평가 시점을 정하세요. ${drawnTrendlinePoints.length}/3개 지점 선택됨. 선은 첫 기준 종가 대비 비율로 정규화되며 자동 피벗 감지선과 별도 규칙입니다. ${DIRECT_DRAWING_EXECUTION_NOTICE}`
                      : candleDrawingEnabled
                      ? `차트에서 상승·하락 캔들을 하나 이상 시간 순서대로 선택하세요. ${drawnCandleIndices.length}개 선택됨. 선택한 마지막 봉이 조건의 기준 봉이며, 모든 규칙은 그 시점과 과거 데이터만 사용합니다.`
                      : "차트에서 지정한 캔들의 몸통·꼬리 비율을 명시적 조건으로 변환합니다. 생성 후 매수/매도 조건 단계에서 각 값을 수정할 수 있습니다."}
                  </p>
                  {priceZoneDrawingEnabled ? (
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-300" data-testid="drawn-price-zone-settings">
                      <label className="flex items-center gap-2">
                        직접 지정 구간 분류
                        <select
                          aria-label="직접 지정 구간 분류"
                          value={drawnPriceZoneKind}
                        disabled={isReadOnly}
                          onChange={(event) => setDrawnPriceZoneKind(event.target.value as typeof drawnPriceZoneKind)}
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
                        >
                          <option value="custom_zone">가격 구간</option>
                          <option value="authored_order_block">사용자 지정 오더블럭</option>
                          <option value="authored_fair_value_gap">사용자 지정 FVG</option>
                        </select>
                      </label>
                      <label className="flex items-center gap-2">
                        신호 기준
                        <select
                          aria-label="가격 구간 신호 기준"
                          value={drawnPriceZoneTrigger}
                        disabled={isReadOnly}
                          onChange={(event) => setDrawnPriceZoneTrigger(event.target.value as "touch" | "close_inside")}
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
                        >
                          <option value="touch">봉이 구간에 닿음</option>
                          <option value="close_inside">종가가 구간 안에서 마감</option>
                        </select>
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={drawnPriceZoneInvalidation}
                          disabled={isReadOnly}
                          onChange={(event) => setDrawnPriceZoneInvalidation(event.target.checked)}
                        />
                        방향 반대쪽 종가 이탈 시 무효화
                      </label>
                      <label className="flex items-center gap-2">
                        <input
                          type="checkbox"
                          checked={drawnPriceZoneFirstTouchOnly}
                          disabled={isReadOnly}
                          onChange={(event) => setDrawnPriceZoneFirstTouchOnly(event.target.checked)}
                        />
                        첫 접촉만 허용
                      </label>
                    </div>
                  ) : null}
                  {priceLevelDrawingEnabled ? (
                    <label className="mt-2 flex w-fit items-center gap-2 text-sm text-slate-300">
                      신호 방식
                      <select
                        aria-label="수평 가격선 신호 방식"
                        value={drawnPriceLevelTrigger}
                        disabled={isReadOnly}
                        onChange={(event) => setDrawnPriceLevelTrigger(event.target.value as DrawnPriceLevelTrigger)}
                        className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
                      >
                        <option value="touch">봉이 수평선에 닿음</option>
                        <option value="close_above">종가가 선 위에서 마감</option>
                        <option value="close_below">종가가 선 아래에서 마감</option>
                        <option value="cross_above">종가가 선을 상향 돌파</option>
                        <option value="cross_below">종가가 선을 하향 돌파</option>
                      </select>
                    </label>
                  ) : null}
                  {trendlineDrawingEnabled ? (
                    <div className="mt-2 flex flex-wrap items-center gap-3 text-xs text-slate-300" data-testid="drawn-trendline-settings">
                      <label className="flex items-center gap-2">
                        선 유형
                        <select
                          aria-label="직접 그린 선 유형"
                          value={drawnTrendlineSide}
                        disabled={isReadOnly}
                          onChange={(event) => setDrawnTrendlineSide(event.target.value as DrawnPriceTrendlineSide)}
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
                        >
                          <option value="support">지지선</option>
                          <option value="resistance">저항선</option>
                        </select>
                      </label>
                      <label className="flex items-center gap-2">
                        허용 오차
                        <input
                          aria-label="직접 그린 추세선 허용 오차(%)"
                          type="number"
                          min={0}
                          max={10}
                          step={0.01}
                          value={drawnTrendlineTolerance}
                          disabled={isReadOnly}
                          onChange={(event) => setDrawnTrendlineTolerance(Number(event.target.value))}
                          className="w-20 rounded border border-slate-700 bg-slate-950 px-2 py-1"
                        />
                        %
                      </label>
                      <label className="flex items-center gap-2">
                        신호 방식
                        <select
                          aria-label="직접 그린 추세선 신호 방식"
                          value={drawnTrendlineTrigger}
                        disabled={isReadOnly}
                          onChange={(event) => setDrawnTrendlineTrigger(event.target.value as DrawnPriceTrendlineTrigger)}
                          className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5"
                        >
                          <option value="touch">선 접촉</option>
                          <option value="close_above">종가가 선 위에서 마감</option>
                          <option value="close_below">종가가 선 아래에서 마감</option>
                          <option value="cross_above">종가가 선을 상향 돌파</option>
                          <option value="cross_below">종가가 선을 하향 돌파</option>
                        </select>
                      </label>
                    </div>
                  ) : null}
                  <div className="mt-2 flex gap-2">
                    <Button
                      tone="success"
                      disabled={isReadOnly || !candleDrawingEnabled || drawnCandleIndices.length < 1}
                      data-testid="candle-sequence-add-condition"
                      onClick={addDrawnCandleSequence}
                    >
                      선택한 캔들 조건 추가
                    </Button>
                    <Button
                      tone="success"
                      disabled={isReadOnly || !priceZoneDrawingEnabled || drawnPriceZonePoints.length !== 2}
                      data-testid="drawn-price-zone-add-condition"
                      onClick={addDrawnPriceZoneCondition}
                    >
                      지정 구간을 조건으로 추가
                    </Button>
                    <Button
                      tone="success"
                      disabled={isReadOnly || !priceLevelDrawingEnabled || drawnPriceLevelPoints.length !== 2}
                      data-testid="drawn-price-level-add-condition"
                      onClick={addDrawnPriceLevelCondition}
                    >
                      수평 가격선을 조건으로 추가
                    </Button>
                    <Button
                      tone="success"
                      disabled={isReadOnly || !trendlineDrawingEnabled || drawnTrendlinePoints.length !== 3}
                      data-testid="drawn-trendline-add-condition"
                      onClick={addDrawnPriceTrendlineCondition}
                    >
                      추세선을 조건으로 추가
                    </Button>
                    <Button
                      tone="muted"
                      disabled={isReadOnly || (!drawnCandleIndices.length && !drawnPriceZonePoints.length && !drawnPriceLevelPoints.length && !drawnTrendlinePoints.length)}
                      onClick={() => {
                        setDrawnCandleIndices([]);
                        setDrawnPriceZonePoints([]);
                        setDrawnPriceLevelPoints([]);
                        setDrawnTrendlinePoints([]);
                      }}
                    >
                      선택 지우기
                    </Button>
                  </div>
                </div>
              ) : null}
              {preview?.source === "binance" && preview.candles.length ? (
                <p
                  className="mt-2 text-xs text-slate-400"
                  data-testid="strategy-preview-data-source"
                >
                  {preview.source === "binance"
                    ? "실제 Binance 완료 캔들 기반 미리보기 · 진행 중인 봉 제외 · 백테스트 결과가 아닙니다."
                    : "실제 시장 데이터가 확인되지 않아 미리보기를 표시하지 않습니다."}
                </p>
              ) : preview && !preview.empty ? (
                <p
                  className="mt-2 text-xs text-amber-200"
                  data-testid="strategy-preview-data-unavailable"
                >
                  실제 시장 데이터가 확인되지 않아 미리보기를 표시하지 않습니다.
                </p>
              ) : null}
            </Card>
          </section>
        )}
        <div className={styles.inspector}>
          <h2 className={styles.panelTitle}>조건 편집</h2>
          {step === 0 && selected && !hasEventSequence && !hasUneditableConditions && !isLocked && (
            <Card title="Long · 진입 조건">
              <ConditionList group={longGroup} locked={isReadOnly} baseTimeframe={timeframe}
                onChange={handleLongGroupChange}/>
            </Card>
          )}
        {step === 0 && (
          <Card title="전략 목록" data-testid="strategy-list">
            <input
              type="search"
              className="rextora-input mb-2 w-full"
              aria-label="저장 전략 검색"
              placeholder="전략명 · ID · 시간 단위 검색"
              value={strategyQuery}
              onChange={(event) => { setStrategyQuery(event.target.value); setStrategyPage(0); }}
            />
            {listLoadState === "loading" && <p role="status">저장 전략을 불러오는 중입니다.</p>}
            {listLoadState === "error" && <p role="alert">저장 전략을 확인하지 못했습니다. 기존 목록이 있으면 그대로 표시합니다. <button type="button" className="underline" onClick={() => void load()}>다시 시도</button></p>}
            {listLoadState === "ready" && visibleStrategies.length === 0 && <p role="status">{strategyQuery.trim() ? "검색 조건에 맞는 전략이 없습니다." : "저장된 전략이 없습니다."}</p>}
            {strategyQuery.trim() && (
              <div className="mb-2 flex items-center justify-between text-sm text-slate-300">
                <span role="status">검색 결과 {visibleStrategies.length}개</span>
                <button type="button" className="p-2 text-emerald-300" onClick={() => setStrategyQuery("")}>전체 보기</button>
              </div>
            )}
            <div className="max-h-[520px] space-y-2 overflow-y-auto">
              {visibleStrategies.slice(currentStrategyPage * 30, (currentStrategyPage + 1) * 30).map((s) => (
                <button
                  key={s.id}
                  type="button"
                  data-testid={`strategy-row-${s.id}`}
                  aria-pressed={selectedId === s.id}
                  className={`w-full rounded-lg border px-3 py-2 text-left text-sm ${selectedId === s.id ? "border-sky-500 bg-sky-500/10" : "border-slate-800"}`}
                  onClick={() => {
                    if (selectedId === s.id) return;
                    const definition = canonicalDefinitionFor(s);
                    selectStrategy(s.id);
                    setEditBaseStrategyRevision(s.strategyRevision);
                    setEditParams({ ...s.params });
                    setEditName(s.name);
                    setTimeframe(
                      definition?.timeframe ??
                        (s.timeframe === "unknown" ? "15m" : s.timeframe),
                    );
                    setLongGroup(
                      definition?.entryConditions.long ?? emptyGroup("AND"),
                    );
                    setShortGroup(
                      definition?.entryConditions.short ?? emptyGroup("AND"),
                    );
                    setSl(definition?.risk.stopLossAtrMult ?? s.params.sl_atr_mult);
                    setTp(definition?.risk.takeProfitAtrMult ?? s.params.tp_atr_mult);
                    setMaxHold(
                      definition?.risk.maxHoldBars ?? s.params.max_hold_bars,
                    );
                    setBasePct(
                      definition?.positionSizing.baseBalancePct ??
                        s.params.base_bal_pct,
                    );
                    setCostK(
                      definition?.execution.costGuardK ?? s.params.cost_guard_k,
                    );
                    setDraftDirty(false);
                    void load();
                  }}
                >
                  <div className="font-medium text-white">{s.name}</div>
                  <div className="mt-0.5 text-[11px] text-slate-400">
                    {formatStrategyDistinctIdentity(s).meta}
                  </div>
                  <div className="mt-1 flex flex-wrap gap-1">
                    {statusBadge(s)}
                  </div>
                </button>
              ))}
            </div>
            {strategyPageCount > 1 && <nav aria-label="전략 목록 페이지" className="mt-2 flex items-center gap-3">
              <button type="button" disabled={currentStrategyPage === 0} onClick={() => setStrategyPage(currentStrategyPage - 1)}>이전</button>
              <span>{currentStrategyPage + 1} / {strategyPageCount}</span>
              <button type="button" disabled={currentStrategyPage + 1 >= strategyPageCount} onClick={() => setStrategyPage(currentStrategyPage + 1)}>다음</button>
            </nav>}
          </Card>
        )}

        <div className="space-y-4 min-w-0">
          {step === 0 && (
            <Card title="전략 속성">
              <div className="grid gap-3 md:grid-cols-2">
                <label className="text-sm text-slate-300">
                  전략 이름
                  <input
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2"
                    value={editName}
                    disabled={isReadOnly}
                    onChange={(e) => {
                      setEditName(e.target.value);
                      setDraftDirty(true);
                    }}
                  />
                </label>
                <label className="text-sm text-slate-300">
                  적용 시간봉
                  <select
                    className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2"
                    value={timeframe}
                    disabled={isReadOnly}
                    onChange={(e) => {
                      resetChartAuthoringState();
                      setTimeframe(e.target.value);
                      setDraftDirty(true);
                    }}
                  >
                    {["1m", "3m", "5m", "15m", "1h"].map((tf) => (
                      <option key={tf} value={tf}>
                        {tf === "1h" ? "1시간봉" : `${tf.replace("m", "")}분봉`}
                      </option>
                    ))}
                  </select>
                </label>
              </div>
              <div className="mt-3 grid grid-cols-2 gap-2">
                <Metric
                  label="전략 구분"
                  value={
                    isLocked
                      ? "잠긴 전략"
                      : isSearchStrategy(selected)
                        ? "탐색 합격 전략"
                        : "사용자 복사 전략"
                  }
                />
                <Metric
                  label="출처"
                  value={
                    isLocked
                      ? "잠김"
                      : isSearchStrategy(selected)
                        ? "전략 탐색"
                        : "사용자"
                  }
                />
                <Metric
                  label="모의 적용"
                  value={selected?.paperActive ? "예" : "아니오"}
                />
                <Metric
                  label="실전 후보"
                  value={selected?.liveEligible ? "예" : "아니오"}
                />
              </div>
              {isSearchStrategy(selected) ? (
                <p className="mt-3 text-sm text-slate-400">
                  전략 탐색에서 등록된 합격 후보입니다. 백테스트·모의·실전 후보는
                  별도 단계에서만 진행됩니다.
                </p>
              ) : null}
            </Card>
          )}

          {(step === 1 || step === 2) && (
            <Card
              title={step === 1 ? "2. 매수 조건 설정" : "3. 매도 조건 설정"}
            >
              <div className="mb-2 flex flex-wrap gap-2">
                <Badge>
                  {step === 1 ? longGroup.operator : shortGroup.operator} 그룹
                </Badge>
              </div>
              <ConditionList
                group={step === 1 ? longGroup : shortGroup}
                locked={isReadOnly}
                baseTimeframe={timeframe}
                onChange={step === 1 ? handleLongGroupChange : handleShortGroupChange}
              />
              {selectedIntegrity.kind === "parameter_driven" ? (
                <p className="mt-2 rounded border border-sky-500/30 bg-sky-500/10 p-2.5 text-xs text-sky-100" data-testid="builder-parameter-mode-note">
                  {selectedIntegrity.summaryKo}
                </p>
              ) : !selectedIntegrity.isValidForConfirmation ? (
                <p className="mt-2 rounded border border-amber-500/40 bg-amber-500/10 p-2.5 text-xs text-amber-100" data-testid="builder-incomplete-condition-note">
                  {selectedIntegrity.summaryKo}
                </p>
              ) : null}
            </Card>
          )}

          {step === 3 && (
            <Card title="4. 손절·익절 설정">
              <div className="grid gap-3 md:grid-cols-3">
                <Num
                  label="손절 기준 (ATR 배수)"
                  value={sl}
                  disabled={isReadOnly}
                  onChange={(v) => {
                    setSl(v);
                    setDraftDirty(true);
                  }}
                />
                <Num
                  label="익절 기준 (ATR 배수)"
                  value={tp}
                  disabled={isReadOnly}
                  onChange={(v) => {
                    setTp(v);
                    setDraftDirty(true);
                  }}
                />
                <Num
                  label="최대 보유 시간 (봉)"
                  value={maxHold}
                  disabled={isReadOnly}
                  onChange={(v) => {
                    setMaxHold(v);
                    setDraftDirty(true);
                  }}
                />
              </div>
            </Card>
          )}

          {step === 4 && (
            <Card title="5. 자금 관리 설정">
              <div className="grid gap-3 md:grid-cols-2">
                <Num
                  label="진입 금액 비율"
                  value={basePct}
                  step={0.001}
                  disabled={isReadOnly}
                  onChange={(v) => {
                    setBasePct(v);
                    setDraftDirty(true);
                  }}
                />
                <Num
                  label="거래 비용 제한 배수"
                  value={costK}
                  step={0.1}
                  disabled={isReadOnly}
                  onChange={(v) => {
                    setCostK(v);
                    setDraftDirty(true);
                  }}
                />
              </div>
            </Card>
          )}

          {step === 5 && (
            <Card title="6. 조건 확인 · 미리보기">
              <div className="mb-3 flex gap-2">
                {(["long", "short"] as const).map(side => (
                  <button type="button" key={side} aria-pressed={drawTargetSide === side}
                    className={styles.side} onClick={() => setDrawTargetSide(side)}>
                    {side === "long" ? "매수 조건" : "매도 조건"}
                  </button>
                ))}
              </div>
              <ConditionList
                group={drawTargetSide === "long" ? longGroup : shortGroup}
                locked={isReadOnly}
                baseTimeframe={timeframe}
                onChange={(group) => {
                  if (drawTargetSide === "long") setLongGroup(group);
                  else setShortGroup(group);
                  setDraftDirty(true);
                }}
              />
            </Card>
          )}

          {step === 6 && (
            <Card title="7. 백테스트 검증">
              <p className="text-sm text-slate-300">
                과거 데이터에서 수익률·낙폭·거래 비용을 검증한 뒤 결과를
                저장하세요.
              </p>
            </Card>
          )}
          {step === 7 && (
            <Card title="8. 모의 매매 적용" data-testid="strategy-paper-panel">
              {!selected ? (
                <p className="text-sm text-slate-300">먼저 전략을 선택하세요.</p>
              ) : (
                <div className="space-y-3">
                  <div className="grid gap-2 rounded-lg border border-slate-800 bg-slate-950/50 p-3 text-xs sm:grid-cols-2 lg:grid-cols-3">
                    <div>
                      <span className="text-slate-400">선택 전략</span>
                      <p className="mt-0.5 font-medium text-slate-100">{selected.name}</p>
                      <p className="text-[11px] text-slate-400">{formatStrategyDistinctIdentity(selected).meta}</p>
                    </div>
                    <div>
                      <span className="text-slate-400">검증 상태</span>
                      <p className="mt-0.5 font-medium text-slate-100">{selectedIntegrity.badgeLabelKo}</p>
                      <p className="text-[11px] text-slate-400">{selectedIntegrity.summaryKo}</p>
                    </div>
                    <div>
                      <span className="text-slate-400">적용 파라미터</span>
                      <p className="mt-0.5 text-slate-100">
                        SL ×{sl} · TP ×{tp} · 최대 {maxHold}봉 · 비중 {(basePct * 100).toFixed(1)}% · 비용배수 ×{costK}
                      </p>
                      <p className="text-[11px] text-slate-400">
                        모의 적용 상태: {selected.paperActive ? "등록됨" : "미등록"} (실행 권한은 별도 승인 필요)
                      </p>
                    </div>
                  </div>
                  {paperExecutionUnsupported ? (
                    <p
                      id="strategy-paper-execution-limit"
                      className="rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100"
                      data-testid="strategy-paper-execution-unsupported"
                      role="note"
                    >
                      {hasUnsupportedStrategyType ? (
                        <>저장된 전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Paper 실행을 차단했습니다. 원본 정의를 보존하기 위해 편집과 저장도 잠겨 있습니다.</>
                      ) : invalidEventSequence ? (
                        <>저장된 이벤트 시퀀스 정의가 유효하지 않아 Paper를 준비할 수 없습니다. 전략 정의를 점검한 뒤 유효한 설정으로 다시 저장해 주세요.</>
                      ) : !selectedIntegrity.isValidForConfirmation ? (
                        <>{selectedIntegrity.blockingReasonsKo[0]}</>
                      ) : (
                        <>
                          Paper 준비에는 동일 전략의 완료 Backtest와 비용 근거가 필요합니다. 먼저 Backtest에서 이 전략을 검증한 뒤 해당 결과에서 Paper를 준비하세요.{" "}
                          <Link prefetch={false}
                            href={`/backtest?strategyId=${encodeURIComponent(selectedId)}`}
                            className="font-medium text-sky-200 underline underline-offset-2 hover:text-white focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-sky-300"
                            data-testid="strategy-paper-backtest-link"
                          >
                            백테스트 실행
                          </Link>
                          {" "}Live 실행은 지원되지 않습니다.
                        </>
                      )}
                    </p>
                  ) : (
                    <div className="flex flex-wrap items-center justify-between gap-2 rounded-md border border-slate-800 bg-slate-900/40 p-3 text-sm text-slate-200">
                      <span>백테스트 근거를 확인한 뒤 실제 주문 없는 모의 매매(Paper)에 적용할 수 있습니다.</span>
                      <div className="flex gap-2">
                        <Link href={`/backtest?strategyId=${encodeURIComponent(selectedId)}`} className="rounded border border-slate-600 px-3 py-1.5 text-xs text-slate-100 hover:border-slate-400">
                          백테스트 확인
                        </Link>
                        <Link href="/paper-trading" className="rounded border border-emerald-500/50 bg-emerald-500/10 px-3 py-1.5 text-xs text-emerald-200 hover:bg-emerald-500/20">
                          모의매매 화면
                        </Link>
                      </div>
                    </div>
                  )}
                </div>
              )}
            </Card>
          )}
          {step === 8 && (
            <Card title="9. 실전 후보 등록">
              <p className="text-sm text-slate-300">
                모의 검증을 마친 전략만 실전 후보로 등록하세요. 등록만으로 실전
                주문이 실행되지는 않습니다.
              </p>
              {liveExecutionUnsupported ? (
                <p
                  className="mt-3 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 text-sm text-amber-100"
                  data-testid="strategy-live-execution-unsupported"
                  role="note"
                >
                {hasUnsupportedStrategyType
                  ? "저장된 전략 유형이 지원되지 않거나 전략 정의와 일치하지 않아 Live 실행 경로를 확인할 수 없습니다. 후보 등록은 자격 상태만 기록하며, 실전 활성화나 주문을 시작하지 않습니다."
                  : "이 전략에는 현재 지원되는 실전 실행 경로(유효한 이벤트 시퀀스)가 없습니다. 후보 등록은 자격 상태만 기록하며, 실전 활성화나 주문을 시작하지 않습니다."}
                </p>
              ) : null}
            </Card>
          )}

          {advanced && (
            <Card
              title="고급 설정 · 파라미터"
            >
              <div className="grid gap-3 md:grid-cols-2 xl:grid-cols-3">
                {catalog.map((entry) => {
                  const confirmed = entry.confirmedInDataFile;
                  const raw = editParams?.[entry.key];
                  const display = confirmed
                    ? String(raw ?? "")
                    : "설정되지 않음";
                  const canEdit = !isReadOnly && confirmed;
                  return (
                    <details
                      key={entry.key}
                      className="rounded-lg border border-slate-800 p-3 text-sm"
                    >
                      <summary className="cursor-pointer font-medium text-white">
                        {entry.koreanName}
                      </summary>
                      <div className="mt-2 text-xs text-slate-500">
                        {displayParamSourceLabel(entry.sourceLabel)} ·{" "}
                        {entry.unit}
                      </div>
                      {canEdit && typeof raw === "number" ? (
                        <input
                          type="number"
                          className="mt-2 w-full rounded border border-slate-700 bg-slate-950 px-2 py-1"
                          value={raw}
                          onChange={(e) => {
                            setEditParams((p) =>
                              p
                                ? { ...p, [entry.key]: Number(e.target.value) }
                                : p,
                            );
                            setDraftDirty(true);
                          }}
                        />
                      ) : canEdit && typeof raw === "boolean" ? (
                        <label className="mt-2 flex items-center gap-2 text-sm">
                          <input
                            type="checkbox"
                            checked={raw}
                            onChange={(e) => {
                              setEditParams((p) =>
                                p ? { ...p, [entry.key]: e.target.checked } : p,
                              );
                              setDraftDirty(true);
                            }}
                          />
                          {raw ? "켜짐" : "꺼짐"}
                        </label>
                      ) : (
                        <div
                          className={`mt-2 ${confirmed ? "text-slate-200" : "text-amber-200"}`}
                        >
                          {display}
                        </div>
                      )}
                      <p className="mt-2 text-[11px] text-slate-400">
                        {entry.explanation}
                      </p>
                      <p className="mt-1 text-[10px] text-slate-500">
                        높이면: {entry.increaseEffect} / 낮추면:{" "}
                        {entry.decreaseEffect}
                        {entry.min != null && entry.max != null
                          ? ` · 범위 ${String(entry.min)}~${String(entry.max)}`
                          : ""}
                      </p>
                    </details>
                  );
                })}
              </div>
            </Card>
          )}

          {compare && (
            <Card title="전략 비교 (저장된 백테스트 기준)">
              <p className="mb-2 text-xs text-slate-400">
                저장된 최근 백테스트 결과 기준으로 최근 50건 범위의 현재 전략 버전을 비교합니다. 비교 결과는 이 브라우저 세션의 조회 시점 스냅샷이며 다시 조회할 수 있습니다.
              </p>
              {compare.comparisonStatus !== "compatible" && <p role="note" className="mb-2 text-sm text-amber-200">
                {compare.comparisonStatus === "incompatible" ? "기간·시장 데이터 또는 비용 조건이 달라 동등 비교할 수 없습니다." : "비교 조건의 일치 여부를 확인할 수 없습니다. 개별 지표만 표시합니다."}
              </p>}
              <Button disabled={compareBusy} onClick={() => void runCompare()}>비교 결과 다시 조회</Button>
              <div className={styles.comparison}>
              <div className={styles.comparisonCards}>
                {compare.rows.map((r) => {
                  const percent = (value: unknown, digits = 2) => typeof value === "number" && Number.isFinite(value) ? `${(value * 100).toFixed(digits)}%` : "데이터 없음";
                  const amount = (value: unknown) => typeof value === "number" && Number.isFinite(value) ? String(value) : "데이터 없음";
                  const metrics = [
                    ["순수익", percent(r.netReturn)], ["최대낙폭", percent(r.mdd)], ["승률", percent(r.winRate, 1)],
                    ["손익비", amount(r.profitFactor)], ["거래수", amount(r.tradeCount)], ["평균거래", percent(r.averageTrade)],
                    ["수수료", amount(r.fee)], ["펀딩", amount(r.funding)], ["슬리피지", amount(r.slippage)],
                  ];
                  return <article key={String(r.id)} className={styles.comparisonCard}>
                    <strong className="break-words">{String(r.name)}</strong>
                    {typeof r.missingLabel === "string" && <p className="text-xs text-slate-400">{r.missingLabel}</p>}
                    <dl className={styles.comparisonMetrics}>{metrics.map(([label, value]) => <div key={label}><dt>{label}</dt><dd>{value}</dd></div>)}</dl>
                  </article>;
                })}
              </div>
              <div className={styles.comparisonTable}>
                <table className="w-full min-w-[900px] text-left text-sm">
                  <thead className="text-slate-400">
                    <tr>
                      <th>전략</th>
                      <th>순수익</th>
                      <th>최대낙폭</th>
                      <th>승률</th>
                      <th>손익비</th>
                      <th>거래수</th>
                      <th>평균거래</th>
                      <th>수수료</th>
                      <th>펀딩</th>
                      <th>슬리피지</th>
                    </tr>
                  </thead>
                  <tbody>
                    {compare.rows.map((r) => (
                      <tr
                        key={String(r.id)}
                        className="border-t border-slate-900"
                      >
                        <td className="py-2">{String(r.name)}</td>
                        <td>
                          {r.netReturn == null
                            ? "데이터 없음"
                            : `${(Number(r.netReturn) * 100).toFixed(2)}%`}
                        </td>
                        <td>
                          {r.mdd == null
                            ? "데이터 없음"
                            : `${(Number(r.mdd) * 100).toFixed(2)}%`}
                        </td>
                        <td>
                          {r.winRate == null
                            ? "데이터 없음"
                            : `${(Number(r.winRate) * 100).toFixed(1)}%`}
                        </td>
                        <td>
                          {r.profitFactor == null
                            ? "데이터 없음"
                            : String(r.profitFactor)}
                        </td>
                        <td>
                          {r.tradeCount == null
                            ? "데이터 없음"
                            : String(r.tradeCount)}
                        </td>
                        <td>
                          {r.averageTrade == null
                            ? "데이터 없음"
                            : `${(Number(r.averageTrade) * 100).toFixed(2)}%`}
                        </td>
                        <td>{r.fee == null ? "데이터 없음" : String(r.fee)}</td>
                        <td>
                          {r.funding == null
                            ? "데이터 없음"
                            : String(r.funding)}
                        </td>
                        <td>
                          {r.slippage == null
                            ? "데이터 없음"
                            : String(r.slippage)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              </div>
              <div className="mt-4 grid gap-4 lg:grid-cols-2">
                {compare.comparisonStatus === "compatible" && compare.scatter.length > 0 && <ScatterChart
                  title="위험 대비 수익"
                  points={compare.scatter}
                  height={200}
                />}
                <p className="text-sm text-slate-400">이 요약에는 자산 시계열이 포함되지 않습니다.</p>
              </div>
            </Card>
          )}
        </div>
        </div>
      </div>
    </div>
  );
}

function Num({
  label,
  value,
  onChange,
  disabled,
  step = 0.01,
}: {
  label: string;
  value: number;
  onChange: (v: number) => void;
  disabled?: boolean;
  step?: number;
}) {
  return (
    <label className="text-sm text-slate-300">
      {label}
      <input
        type="number"
        step={step}
        disabled={disabled}
        className="mt-1 w-full rounded border border-slate-700 bg-slate-950 px-3 py-2"
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
    </label>
  );
}

type ConditionGroupUpdater =
  | ConditionGroup
  | ((prev: ConditionGroup) => ConditionGroup);

function applyGroupUpdater(
  prev: ConditionGroup,
  updater: ConditionGroupUpdater,
): ConditionGroup {
  return typeof updater === "function" ? updater(prev) : updater;
}

const ConditionGroupBranch = memo(function ConditionGroupBranch({
  group,
  index,
  locked,
  depth,
  baseTimeframe,
  onUpdateGroupAt,
}: {
  group: ConditionGroup;
  index: number;
  locked: boolean;
  depth: number;
  baseTimeframe: string;
  onUpdateGroupAt: (index: number, updater: ConditionGroupUpdater) => void;
}) {
  const handleChange = useCallback(
    (updater: ConditionGroupUpdater) => onUpdateGroupAt(index, updater),
    [index, onUpdateGroupAt],
  );
  return (
    <ConditionGroupEditor
      group={group}
      onChange={handleChange}
      locked={locked}
      depth={depth}
      baseTimeframe={baseTimeframe}
    />
  );
});

const ConditionLeafRow = memo(function ConditionLeafRow({
  child,
  idx,
  isFirst,
  childEditorLocked,
  locked,
  baseTimeframe,
  timeframeOptions,
  onUpdateLeaf,
  onUpdateChild,
  onMoveUp,
  onRemove,
}: {
  child: LeafCondition;
  idx: number;
  isFirst: boolean;
  childEditorLocked: boolean;
  locked: boolean;
  baseTimeframe: string;
  timeframeOptions: string[];
  onUpdateLeaf: (index: number, patch: Partial<LeafCondition>) => void;
  onUpdateChild: (index: number, next: ConditionGroup | LeafCondition) => void;
  onMoveUp: (index: number) => void;
  onRemove: (id: string) => void;
}) {
  const timeframeLabel = (timeframe: string) => timeframe === "1h"
    ? "1시간봉"
    : `${timeframe.replace("m", "")}분봉`;
  const parameterFields = CONDITION_PARAMETER_FIELDS[child.type] ?? [];
  const usesComparison = COMPARISON_CAPABLE_LEAF_TYPES.has(child.type);
  const usesNumericValue = usesComparison || [
    "cost_guard", "min_quote_volume", "quote_volume_rank", "min_volatility",
    "max_volatility", "spread_limit", "breakout_volume_multiplier",
  ].includes(child.type);
  const priceIndicatorMode =
    ["sma", "ema", "vwap"].includes(child.type) &&
    child.parameters.compare_to_price !== false;
  const indicatorSlopeMode =
    ["sma", "ema", "vwap"].includes(child.type) &&
    ["increasing", "decreasing"].includes(child.comparison);
  const indicatorSlopeModeHintId = `condition-${child.id}-indicator-slope-mode-hint`;
  const comparisonUsesNumericValue =
    !usesComparison || (
      child.comparison !== "increasing" &&
      child.comparison !== "decreasing" &&
      child.comparison !== "true"
    );
  const comparisonUsesBooleanValue = usesComparison && child.comparison === "true";
  const showNumericValue =
    usesNumericValue &&
    comparisonUsesNumericValue &&
    (!priceIndicatorMode || child.comparison === "between");
  const numericValueMin = child.type === "cost_guard"
    ? 1
    : child.type === "candle_body_ratio"
      ? 0
      : ["min_volatility", "max_volatility", "spread_limit", "breakout_volume_multiplier"].includes(child.type)
      ? 0
      : child.type === "min_quote_volume"
        ? 0
        : child.type === "quote_volume_rank"
        ? 1
        : undefined;
  const numericValueMax = child.type === "candle_body_ratio" ? 1 : undefined;
  const numericValue = resolveLeafNumericValue(child) ?? 0;
  const range = Array.isArray(child.value) ? child.value : [numericValue, numericValue];
  const disabledParameterField = parameterFields.find((field) =>
    field.disabledHint && field.disabledWhen &&
    matchesParameterDependency(
      child.parameters[field.disabledWhen.parameter],
      field.disabledWhen.equals,
      getParameterDependencyDefault(parameterFields, field.disabledWhen.parameter),
    ),
  );
  const disabledHintId = `condition-${child.id}-parameter-disabled-hint`;
  const supportResistanceSemantics =
    child.type === "support_zone" || child.type === "resistance_zone"
      ? {
          boundary: child.type === "support_zone" ? "지지 구간 하단 아래" : "저항 구간 상단 위",
          zoneName: child.type === "support_zone" ? "지지" : "저항",
        }
      : null;

  return (
    <div
      className="rounded border border-slate-800 px-2 py-2 text-sm"
      data-testid={`condition-node-${child.id}`}
    >
      {childEditorLocked && !locked ? (
        <p className="mb-2 text-xs text-amber-300" role="note">
          이 조건은 현재 편집기에서 완전히 표현할 수 없어 원본 보존을 위해 읽기 전용입니다.
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        <label className="flex shrink-0 items-center gap-1.5 whitespace-nowrap text-sm">
          <input
            type="checkbox"
            disabled={childEditorLocked}
            checked={child.enabled}
            onChange={(e) =>
              onUpdateChild(idx, { ...child, enabled: e.target.checked })
            }
          />
          사용
        </label>
        <span className="text-slate-200">
          {child.description ?? child.type}
        </span>
        <label className="grid gap-1 text-sm text-slate-300">
          조건 시간봉
          <select
            aria-label={`조건 ${child.description ?? child.id} 시간봉`}
            className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm"
            disabled={childEditorLocked}
            value={child.timeframeOverride ?? ""}
            onChange={(event) => onUpdateLeaf(idx, {
              timeframeOverride: event.target.value || undefined,
            })}
          >
            <option value="">전략 기본 시간봉 ({timeframeLabel(baseTimeframe)})</option>
            {child.timeframeOverride && !timeframeOptions.includes(child.timeframeOverride) ? (
              <option value={child.timeframeOverride}>
                {child.timeframeOverride} · 현재 기본 시간봉에서 지원되지 않음
              </option>
            ) : null}
            {timeframeOptions.filter((timeframe) => timeframe !== baseTimeframe).map((timeframe) => (
              <option key={timeframe} value={timeframe}>{timeframeLabel(timeframe)}</option>
            ))}
          </select>
        </label>
      </div>
      {parameterFields.length === 0 && !usesNumericValue ? null : (
        <div className="mt-3 grid gap-2 sm:grid-cols-2" data-testid={`condition-settings-${child.id}`}>
          {priceIndicatorMode && child.comparison === "between" ? (
            <p className="text-xs text-slate-400 sm:col-span-2">
              현재 종가가 입력한 범위 안에 있는지 확인합니다. 지표선 값의 범위 비교는 아닙니다.
              {child.type === "vwap" ? " VWAP 선은 현재 분석 구간 시작부터 누적 계산합니다." : ""}
            </p>
          ) : child.type === "vwap" ? (
            <p className="text-xs text-slate-400 sm:col-span-2">
              현재 분석 구간 시작부터 계산한 누적 거래량 가중 평균가격과 비교합니다.
            </p>
          ) : indicatorSlopeMode ? (
            <p id={indicatorSlopeModeHintId} className="text-xs text-slate-400 sm:col-span-2">
              이 비교 방식은 계산된 지표선 자체의 변화 방향만 평가합니다. 종가 비교 설정은 적용되지 않으며 저장된 값은 유지됩니다.
            </p>
          ) : priceIndicatorMode && child.comparison !== "between" ? (
            <p className="text-xs text-slate-400 sm:col-span-2">
              {child.comparison === "true"
                ? "지표 값이 유효하게 계산되면 조건이 참입니다."
                : child.comparison === "increasing" || child.comparison === "decreasing"
                ? "계산된 지표선 자체의 변화 방향을 비교합니다."
                : "종가와 계산된 지표선의 위치·교차를 비교합니다."}
            </p>
          ) : null}
          {disabledParameterField?.disabledHint ? (
            <p id={disabledHintId} className="text-xs text-slate-400 sm:col-span-2">
              {disabledParameterField.disabledHint}
            </p>
          ) : null}
          {supportResistanceSemantics ? (
            <p className="text-xs text-slate-400 sm:col-span-2" data-testid={`condition-semantics-${child.id}`}>
              {child.parameters?.breakout_confirmation === true
                ? `돌파 확인을 켜면 확인된 ${supportResistanceSemantics.zoneName} 구간의 ${supportResistanceSemantics.boundary}에서 종가가 마감해야 조건이 참입니다.`
                : `돌파 확인을 끄면 확인된 ${supportResistanceSemantics.zoneName} 구간의 허용 오차 범위에 다시 닿을 때 조건이 참입니다.`}
              {" 최종 매수·매도 방향은 이 조건이 속한 진입 그룹을 따릅니다."}
            </p>
          ) : null}
          {parameterFields.map((field) => {
            const parameterKeys = field.keys ?? [field.key];
            const legacyEvaluatorDefault =
              field.key === "period" &&
              ["sma", "ema", "roc"].includes(child.type) &&
              typeof child.parameters?.period !== "number"
                ? 20
                : field.defaultValue;
            const current = field.keys
              ? !field.keys.every((key) => child.parameters[key] === false)
              : child.parameters[field.key] ?? legacyEvaluatorDefault;
            const inputId = `condition-${child.id}-${field.key}`;
            const disabledByDependency = Boolean(
              field.disabledWhen &&
              matchesParameterDependency(
                child.parameters[field.disabledWhen.parameter],
                field.disabledWhen.equals,
                getParameterDependencyDefault(parameterFields, field.disabledWhen.parameter),
              ),
            );
            const disabledByComparison = field.key === "compare_to_price" && indicatorSlopeMode;
            const fieldDisabled = childEditorLocked || disabledByDependency || disabledByComparison;
            return field.kind === "boolean" ? (
              <label key={field.key} htmlFor={inputId} className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  id={inputId}
                  type="checkbox"
                  disabled={fieldDisabled}
                  aria-describedby={disabledByComparison
                    ? indicatorSlopeModeHintId
                    : fieldDisabled && disabledParameterField
                      ? disabledHintId
                      : undefined}
                  checked={typeof current === "boolean" ? current : field.defaultValue === true}
                  onChange={(event) => onUpdateLeaf(idx, {
                    parameters: {
                      ...child.parameters,
                      ...Object.fromEntries(parameterKeys.map((key) => [key, event.target.checked])),
                    },
                  })}
                />
                {field.label}
              </label>
            ) : field.kind === "select" ? (
              <label key={field.key} htmlFor={inputId} className="grid gap-1 text-sm text-slate-300">
                {field.label}
                <select
                  id={inputId}
                  aria-label={field.label}
                  disabled={fieldDisabled}
                  aria-describedby={fieldDisabled && disabledParameterField ? disabledHintId : undefined}
                  value={
                    Object.prototype.hasOwnProperty.call(child.parameters ?? {}, field.key)
                      ? String(current)
                      : String(field.defaultValue)
                  }
                  onChange={(event) => onUpdateLeaf(idx, { parameters: { ...child.parameters, [field.key]: event.target.value } })}
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
                >
                  {Object.prototype.hasOwnProperty.call(child.parameters ?? {}, field.key) &&
                  !field.options?.some((option) => option.value === current) ? (
                    <option value={String(current)}>{String(current)} · 지원되지 않는 저장값</option>
                  ) : null}
                  {(field.options ?? []).map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
            ) : (
              <label key={field.key} htmlFor={inputId} className="grid gap-1 text-sm text-slate-300">
                {field.label}
                <input
                  id={inputId}
                  type="number"
                  min={field.min}
                  max={field.max}
                  step={field.step ?? "any"}
                  disabled={fieldDisabled}
                  aria-describedby={fieldDisabled && disabledParameterField ? disabledHintId : undefined}
                  value={
                    typeof current === "number"
                      ? current
                      : typeof field.defaultValue === "number"
                        ? field.defaultValue
                        : 0
                  }
                  onChange={(event) => onUpdateLeaf(idx, { parameters: { ...child.parameters, [field.key]: Number(event.target.value) } })}
                  className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
                />
              </label>
            );
          })}
          {usesComparison ? (
            <label htmlFor={`condition-${child.id}-comparison`} className="grid gap-1 text-sm text-slate-300">
              비교 방식
              <select
                id={`condition-${child.id}-comparison`}
                aria-label={`${child.description ?? child.type} 비교 방식`}
                disabled={childEditorLocked}
                value={child.comparison}
                onChange={(event) => onUpdateLeaf(idx, { comparison: event.target.value as LeafCondition["comparison"] })}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
              >
                {!COMPARISON_OPTIONS.some((option) => option.value === child.comparison) ? (
                  <option value={child.comparison}>{child.comparison} · 지원되지 않는 비교 방식</option>
                ) : null}
                {COMPARISON_OPTION_ELEMENTS}
              </select>
            </label>
          ) : null}
          {comparisonUsesBooleanValue ? (
            <label className="flex items-center gap-2 text-sm text-slate-300">
              <input
                type="checkbox"
                aria-label="조건이 참"
                disabled={childEditorLocked}
                checked={Boolean(child.value ?? true)}
                onChange={(event) => onUpdateLeaf(idx, { value: event.target.checked })}
              />
              조건이 참
            </label>
          ) : null}
          {showNumericValue ? child.comparison === "between" && usesComparison ? (
            <div className="grid grid-cols-2 gap-2">
              {[0, 1].map((rangeIndex) => (
                <label key={rangeIndex} htmlFor={`condition-${child.id}-value-${rangeIndex}`} className="grid gap-1 text-sm text-slate-300">
                  {child.type === "candle_body_ratio"
                    ? rangeIndex === 0 ? "최소 몸통 비율" : "최대 몸통 비율"
                    : rangeIndex === 0 ? "범위 최솟값" : "범위 최댓값"}
                  <input
                    id={`condition-${child.id}-value-${rangeIndex}`}
                    type="number"
                    min={child.type === "candle_body_ratio" ? 0 : undefined}
                    max={child.type === "candle_body_ratio" ? 1 : undefined}
                    step="any"
                    disabled={childEditorLocked}
                    value={range[rangeIndex]}
                    onChange={(event) => {
                      const next: [number, number] = [...range] as [number, number];
                      next[rangeIndex] = Number(event.target.value);
                      onUpdateLeaf(idx, { value: next });
                    }}
                    className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
                  />
                </label>
              ))}
            </div>
          ) : (
            <label htmlFor={`condition-${child.id}-value`} className="grid gap-1 text-sm text-slate-300">
              {child.type === "candle_body_ratio" ? candleBodyRatioThresholdLabel(child.comparison) : child.type === "rsi" ? "기준 RSI" : child.type === "roc" ? "ROC 기준 변화율(%)" : child.type === "cost_guard" ? "비용 대비 기대수익 배수" : child.type === "breakout_volume_multiplier" ? "평균 대비 거래량 배수" : child.type === "min_quote_volume" ? "최소 거래대금" : child.type === "quote_volume_rank" ? "최대 거래대금 순위" : child.type === "min_volatility" ? "최소 변동성(%)" : child.type === "max_volatility" ? "최대 변동성(%)" : child.type === "spread_limit" ? "최대 스프레드(%)" : "기준값"}
              <input
                id={`condition-${child.id}-value`}
                type="number"
                min={numericValueMin}
                max={numericValueMax}
                step={child.type === "quote_volume_rank" ? 1 : "any"}
                disabled={childEditorLocked}
                value={numericValue}
                onChange={(event) => onUpdateLeaf(idx, { value: Number(event.target.value) })}
                className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm text-slate-100"
              />
            </label>
          ) : null}
          {child.type === "min_quote_volume" && numericValue <= 0 ? (
            <p role="alert" className="text-xs text-amber-300 sm:col-span-2">
              최소 거래대금은 0보다 큰 값을 입력해야 합니다.
            </p>
          ) : null}
          {child.type === "breakout_volume_multiplier" && numericValue <= 0 ? (
            <p role="alert" className="text-xs text-amber-300 sm:col-span-2">
              돌파 거래량 배수는 0보다 큰 값을 입력해야 합니다.
            </p>
          ) : null}
        </div>
      )}
      <div className="mt-2 flex gap-3">
        <button
          type="button"
          disabled={childEditorLocked || isFirst}
          className="text-xs text-slate-400"
          onClick={() => onMoveUp(idx)}
        >
          위로
        </button>
        <button
          type="button"
          disabled={childEditorLocked}
          className="text-xs text-red-300"
          onClick={() => onRemove(child.id)}
        >
          삭제
        </button>
      </div>
    </div>
  );
});

function ConditionList({
  group,
  onChange,
  locked,
  baseTimeframe,
}: {
  group: ConditionGroup;
  onChange: (g: ConditionGroupUpdater) => void;
  locked: boolean;
  baseTimeframe: string;
}) {
  return (
    <ConditionGroupEditor
      group={group}
      onChange={onChange}
      locked={locked}
      depth={1}
      baseTimeframe={baseTimeframe}
    />
  );
}

const ConditionGroupEditor = memo(function ConditionGroupEditor({
  group,
  onChange,
  locked,
  depth,
  baseTimeframe,
}: {
  group: ConditionGroup;
  onChange: (g: ConditionGroupUpdater) => void;
  locked: boolean;
  depth: number;
  baseTimeframe: string;
}) {
  const timeframeOptions = useMemo(
    () => compatibleConditionTimeframes(baseTimeframe),
    [baseTimeframe],
  );
  const timeframeLabel = (timeframe: string) => timeframe === "1h"
    ? "1시간봉"
    : `${timeframe.replace("m", "")}분봉`;

  const updateChild = useCallback(
    (index: number, child: ConditionGroup | LeafCondition) => {
      onChange((prev) => {
        const children = [...prev.children];
        children[index] = child;
        return { ...prev, children };
      });
    },
    [onChange],
  );

  const updateLeaf = useCallback(
    (index: number, patch: Partial<LeafCondition>) => {
      onChange((prev) => {
        const child = prev.children[index];
        if (!child || child.type === "group") return prev;
        const children = [...prev.children];
        children[index] = { ...child, ...patch };
        return { ...prev, children };
      });
    },
    [onChange],
  );

  const updateGroupAt = useCallback(
    (index: number, updater: ConditionGroupUpdater) => {
      onChange((prev) => {
        const child = prev.children[index];
        if (!child || child.type !== "group") return prev;
        const children = [...prev.children];
        children[index] = applyGroupUpdater(child, updater);
        return { ...prev, children };
      });
    },
    [onChange],
  );

  const moveChildUp = useCallback(
    (index: number) => {
      onChange((prev) => {
        if (index <= 0 || index >= prev.children.length) return prev;
        const children = [...prev.children];
        [children[index - 1], children[index]] = [
          children[index],
          children[index - 1],
        ];
        return { ...prev, children };
      });
    },
    [onChange],
  );

  const removeChild = useCallback(
    (id: string) => {
      onChange((prev) => ({
        ...prev,
        children: prev.children.filter((child) => child.id !== id),
      }));
    },
    [onChange],
  );

  return (
    <div
      className={`space-y-2 ${depth > 1 ? "rounded-lg border border-slate-700/80 bg-slate-950/50 p-3" : ""}`}
      data-testid={`condition-group-${group.id}`}
      data-condition-depth={depth}
    >
      {depth > 1 ? (
        <div className="text-xs font-medium text-slate-300">
          하위 조건 그룹 · {group.operator}
        </div>
      ) : null}
      <div className="flex flex-wrap items-center gap-2">
        {group.operator !== "AND" && group.operator !== "OR" ? (
          <p
            role="note"
            data-testid={`condition-group-unsupported-operator-${group.id}`}
            className="basis-full rounded border border-amber-700/60 bg-amber-950/30 p-2 text-xs text-amber-100"
          >
            저장된 그룹 연산자 “{String(group.operator)}”는 지원되지 않습니다. 원본을 보존하며 이 전략의 조건 편집과 저장을 비활성화했습니다.
          </p>
        ) : null}
        <button
          type="button"
          disabled={locked}
          className={`rounded border px-2 py-1 text-xs ${group.operator === "AND" ? "border-sky-500" : "border-slate-700"}`}
          onClick={() => onChange((prev) => ({ ...prev, operator: "AND" }))}
        >
          그리고(AND)
        </button>
        <button
          type="button"
          disabled={locked}
          className={`rounded border px-2 py-1 text-xs ${group.operator === "OR" ? "border-sky-500" : "border-slate-700"}`}
          onClick={() => onChange((prev) => ({ ...prev, operator: "OR" }))}
        >
          또는(OR)
        </button>
        <label className="grid gap-1 text-sm text-slate-300">
          그룹 시간봉
          <select
            aria-label={`그룹 ${group.id} 시간봉`}
            className="rounded border border-slate-700 bg-slate-950 px-2 py-1.5 text-sm"
            disabled={locked}
            value={group.timeframeOverride ?? ""}
            onChange={(event) => onChange((prev) => ({
              ...prev,
              timeframeOverride: event.target.value || undefined,
            }))}
          >
            <option value="">전략 기본 시간봉 ({timeframeLabel(baseTimeframe)})</option>
            {group.timeframeOverride && !timeframeOptions.includes(group.timeframeOverride) ? (
              <option value={group.timeframeOverride}>
                {group.timeframeOverride} · 현재 기본 시간봉에서 지원되지 않음
              </option>
            ) : null}
            {timeframeOptions.filter((timeframe) => timeframe !== baseTimeframe).map((timeframe) => (
              <option key={timeframe} value={timeframe}>{timeframeLabel(timeframe)}</option>
            ))}
          </select>
        </label>
        {!locked && depth < MAX_CONDITION_DEPTH ? (
          <button
            type="button"
            className="rounded border border-slate-700 px-2 py-1 text-xs text-slate-300"
            onClick={() =>
              onChange((prev) => ({
                ...prev,
                children: [
                  ...prev.children,
                  {
                    id: newLeafId(),
                    type: "group",
                    category: "group",
                    enabled: true,
                    validationStatus: "ok",
                    operator: "AND",
                    children: [],
                  },
                ],
              }))
            }
          >
            하위 그룹 추가
          </button>
        ) : null}
        <label className="sr-only" htmlFor={`condition-add-${group.id}`}>
          그룹 {group.id}에 조건 추가
        </label>
        <select
          id={`condition-add-${group.id}`}
          aria-label={`그룹 ${group.id}에 조건 추가`}
          className="rounded border border-slate-700 bg-slate-950 px-2 py-1 text-sm"
          disabled={locked}
          value=""
          onChange={(event) => {
            const type = event.target.value as LeafConditionType;
            const option = CONDITION_OPTIONS.find((item) => item.type === type);
            if (!option) return;
            onChange((prev) => ({
              ...prev,
              children: [...prev.children, makeLeaf(type, option.category)],
            }));
          }}
        >
          <option value="">조건 추가…</option>
          {CONDITION_OPTION_ELEMENTS}
        </select>
        {depth >= MAX_CONDITION_DEPTH ? (
          <span className="text-xs text-slate-500">
            최대 중첩 깊이 {MAX_CONDITION_DEPTH}단계
          </span>
        ) : null}
      </div>
      {group.children.length === 0 && (
        <p className="text-xs text-slate-500">
          조건이 없습니다. 조건을 추가하세요.
        </p>
      )}
      {group.children.map((child, idx) => {
        const childEditorLocked = locked || conditionContainsUneditableLeaf(child);
        if (child.type === "group") {
          return (
            <div
              key={child.id}
              className="rounded border border-slate-800 px-2 py-2 text-sm"
              data-testid={`condition-node-${child.id}`}
            >
              {childEditorLocked && !locked ? (
                <p className="mb-2 text-xs text-amber-300" role="note">
                  이 그룹에는 현재 편집기에서 완전히 표현할 수 없는 조건이 있어 원본 보존을 위해 읽기 전용입니다.
                </p>
              ) : null}
              <ConditionGroupBranch
                group={child}
                index={idx}
                locked={childEditorLocked}
                depth={depth + 1}
                baseTimeframe={baseTimeframe}
                onUpdateGroupAt={updateGroupAt}
              />
              <div className="mt-2 flex gap-3">
                <button
                  type="button"
                  disabled={childEditorLocked || idx === 0}
                  className="text-xs text-slate-400"
                  onClick={() => moveChildUp(idx)}
                >
                  위로
                </button>
                <button
                  type="button"
                  disabled={childEditorLocked}
                  className="text-xs text-red-300"
                  onClick={() => removeChild(child.id)}
                >
                  삭제
                </button>
              </div>
            </div>
          );
        }
        return (
          <ConditionLeafRow
            key={child.id}
            child={child}
            idx={idx}
            isFirst={idx === 0}
            childEditorLocked={childEditorLocked}
            locked={locked}
            baseTimeframe={baseTimeframe}
            timeframeOptions={timeframeOptions}
            onUpdateLeaf={updateLeaf}
            onUpdateChild={updateChild}
            onMoveUp={moveChildUp}
            onRemove={removeChild}
          />
        );
      })}
    </div>
  );
});
