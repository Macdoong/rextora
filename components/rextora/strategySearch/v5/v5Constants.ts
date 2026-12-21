import {
  BEGINNER_PRESET_MAP,
  HISTORICAL_PERIOD_PRESETS,
  OPERATOR_SUPPORTED_SYMBOLS,
  OPERATOR_SUPPORTED_TIMEFRAMES,
  resolveMaxRuntimeMs,
  resolveQualifiedTarget,
  type BeginnerPresetId,
  type HistoricalPeriodPresetId,
  type StrategySearchOperatorFormState,
} from "../formDefaults";
import { resolvePatternSelectionMode } from "@/src/lib/rextora/patternSelectionMode";
import type {
  ResearchResultsSummaryView,
  StrategySearchActivityEvent,
  StrategySearchJobDetail,
  StrategySearchTrialRow,
} from "../types";

export function isV5ReducedMotion(): boolean {
  if (typeof window === "undefined") return false;
  if (document.documentElement.dataset.reducedMotion === "true") return true;
  if (typeof window.matchMedia === "function") {
    return window.matchMedia("(prefers-reduced-motion: reduce)").matches;
  }
  return false;
}

export type V5BuilderStepId =
  | "market"
  | "approach"
  | "strategy"
  | "validation"
  | "review";

export type V5TerminalTabId =
  | "candidates"
  | "charts"
  | "validation"
  | "activity";

export type V5FamilyBucket = "safe" | "pattern_canonical";

export interface TimeframeSpecV5 {
  id: (typeof OPERATOR_SUPPORTED_TIMEFRAMES)[number];
  label: string;
  ko: string;
  minutes: number;
  perDay: number;
  candleCount: number;
  amp: number;
  desc: string;
}

export const V5_TIMEFRAMES: readonly TimeframeSpecV5[] = [
  {
    id: "1m",
    label: "1m",
    ko: "1분봉",
    minutes: 1,
    perDay: 1440,
    candleCount: 64,
    amp: 0.72,
    desc: "초단기 고밀도 캔들 · 체결 슬리피지·수수료 민감도가 큼",
  },
  {
    id: "3m",
    label: "3m",
    ko: "3분봉",
    minutes: 3,
    perDay: 480,
    candleCount: 50,
    amp: 0.62,
    desc: "초단기 미세 파동 · 빠른 진입 반응 시험",
  },
  {
    id: "5m",
    label: "5m",
    ko: "5분봉",
    minutes: 5,
    perDay: 288,
    candleCount: 40,
    amp: 0.54,
    desc: "단기 변동성 · 빈번한 돌파·되돌림 시험",
  },
  {
    id: "15m",
    label: "15m",
    ko: "15분봉",
    minutes: 15,
    perDay: 96,
    candleCount: 28,
    amp: 0.42,
    desc: "추세 지속과 가격 되돌림 균형 탐색 표준 단위",
  },
  {
    id: "1h",
    label: "1h",
    ko: "1시간봉",
    minutes: 60,
    perDay: 24,
    candleCount: 18,
    amp: 0.30,
    desc: "중기 추세 · 노이즈 완화 및 구조 패턴 검증",
  },
] as const;

export const EXECUTABLE_SYMBOL_SET = new Set<string>(OPERATOR_SUPPORTED_SYMBOLS);

export const V5_KNOWN_ASSET_META: Record<
  string,
  { ko: string; note: string }
> = {
  BTCUSDT: { ko: "비트코인", note: "표준 유동성 · 전략 탐색 실행 지원" },
  ETHUSDT: { ko: "이더리움", note: "표준 유동성 · 전략 탐색 실행 지원" },
  SOLUSDT: { ko: "솔라나", note: "높은 일중 진폭 · 단기 탐색 적합" },
  BNBUSDT: { ko: "바이낸스코인", note: "완만한 추세 지속 흐름" },
  XRPUSDT: { ko: "리플", note: "돌파 구간 민감" },
  DOGEUSDT: { ko: "도지코인", note: "변동성 점검 필요 · 실행 지원" },
  ADAUSDT: { ko: "에이다", note: "중기 스윙 호환" },
  AVAXUSDT: { ko: "아발란체", note: "표준 유동성" },
  LINKUSDT: { ko: "체인링크", note: "추세 지속 시험 적합" },
  DOTUSDT: { ko: "폴카닷", note: "표준 유동성" },
};

export interface ObjectiveDemoMeta {
  id: BeginnerPresetId;
  title: string;
  badge: string;
  shortTag: string;
  summary: string;
  timeframe: "1h" | "15m" | "5m";
  durationPreset: "720" | "360" | "180";
  budgetHours: number;
  maxMdd: number;
  minTrades: number;
  minReturn: number;
  periodPreset: Exclude<HistoricalPeriodPresetId, "custom">;
  stepsKo: readonly [string, string, string];
}

export const V5_BEGINNER_OBJECTIVES: Record<BeginnerPresetId, ObjectiveDemoMeta> = {
  safe: {
    id: "safe",
    title: "엄격한 하락폭 · 중기 흐름 탐색",
    badge: `기존 분류: ${BEGINNER_PRESET_MAP.safe.labelKo} (stable / conservative)`,
    shortTag: "안정형 (MDD 15%)",
    summary:
      "보수적 하락폭(15%)·최소 거래 20회·최소 수익 5% 기준과 심층 탐색 깊이로 안정성을 우선 검증합니다. 과거 필터이며 미래 손실 보장이 아닙니다.",
    timeframe: "1h",
    durationPreset: "720",
    budgetHours: 12,
    maxMdd: 15,
    minTrades: 20,
    minReturn: 5,
    periodPreset: "long",
    stepsKo: [
      "1/3 · 중기 캔들 흐름 및 EMA 지지 형성",
      "2/3 · 추세 채널 내 완만한 눌림 확인",
      "3/3 · -15% MDD 허용 경계 내 유지 설명 완료",
    ],
  },
  balanced: {
    id: "balanced",
    title: "추세 · 가격 반응 균형 탐색",
    badge: `기존 분류: ${BEGINNER_PRESET_MAP.balanced.labelKo} (balanced)`,
    shortTag: "균형형 (MDD 25%)",
    summary:
      "15분봉에서 추세 지속과 되돌림·반응 구간 재테스트를 균형 있게 탐색합니다. 최대 낙폭 25%, 최소 거래 10회 기준을 적용합니다.",
    timeframe: "15m",
    durationPreset: "360",
    budgetHours: 6,
    maxMdd: 25,
    minTrades: 10,
    minReturn: 0,
    periodPreset: "standard",
    stepsKo: [
      "1/3 · 주 추세 방향 및 고점 구조 형성",
      "2/3 · 되돌림 구간(FVG/OB 반응 영역) 진입",
      "3/3 · 반등 확인 조건 포착 및 25% MDD 필터 적용",
    ],
  },
  aggressive: {
    id: "aggressive",
    title: "단기 변동성 · 빠른 기회 탐색",
    badge: `기존 분류: ${BEGINNER_PRESET_MAP.aggressive.labelKo} (scalping / aggressive)`,
    shortTag: "공격형 (MDD 40%)",
    summary:
      "단기 압축 박스권 이후 돌파를 빠르게 탐색합니다. 허용 하락폭(40%)이 넓어 손실 전략이나 변동폭이 큰 후보도 통과할 수 있습니다.",
    timeframe: "5m",
    durationPreset: "180",
    budgetHours: 3,
    maxMdd: 40,
    minTrades: 5,
    minReturn: 0,
    periodPreset: "short",
    stepsKo: [
      "1/3 · 단기 횡보 압축 박스 상·하단 형성",
      "2/3 · 거래량 증가 동반 박스 상단 돌파 발생",
      "3/3 · 고변동성(최대 40% MDD) · 회전 비용 주의",
    ],
  },
};

export const V5_SAFE_FAMILIES = [
  { id: "ema_core", label: "EMA 추세 추종", sub: "이동평균 교차·기울기" },
  { id: "rsi_pullback", label: "RSI 되돌림", sub: "과매도·과매수 반전" },
  { id: "breakout", label: "변동성 돌파", sub: "박스권 이탈 포착" },
  { id: "risk_exits", label: "ATR 위험·청산", sub: "변동성 연동 손절" },
  { id: "full_safe", label: "통합 기술 (SAFE)", sub: "EMA+RSI+ATR 결합" },
] as const;

export const V5_PATTERN_FAMILIES = [
  { id: "order_block", label: "오더블럭", sub: "대량 주문 반응 구간" },
  { id: "fvg", label: "FVG (가격 공백)", sub: "3캔들 불균형 공백" },
  { id: "trendline", label: "추세선", sub: "기울기 지지·이탈" },
  { id: "support_resistance", label: "지지·저항", sub: "수평 주요 가격대" },
  { id: "supply_demand", label: "공급·수요", sub: "매물 출발 불균형" },
] as const;

export const V5_FAMILY_KEY_MAP: Record<string, string[]> = {
  ema_core: ["ema_fast", "ema_mid", "ema_slow", "slope_min", "slope_lookback"],
  rsi_pullback: ["ema_fast", "rsi_period", "rsi_max_long", "rsi_min_short", "pullback_max_dist", "vol_ratio_min", "confirm_bear"],
  breakout: ["break_lookback", "break_margin", "vol_ratio_min_break", "max_atr_pct_break", "max_atr_pct", "confirm_bull"],
  risk_exits: ["sl_atr_mult", "tp_atr_mult", "use_trailing", "trail_atr_mult", "max_hold_bars", "cooldown_bars"],
  full_safe: ["ema_fast", "ema_mid", "ema_slow", "rsi_period", "sl_atr_mult", "tp_atr_mult", "break_lookback"],
  order_block: ["ob_lookback", "ob_impulse_mult", "sl_atr_mult"],
  fvg: ["fvg_min_gap_atr", "fvg_expiry_bars", "sl_atr_mult"],
  trendline: ["tl_pivot_left", "tl_pivot_right", "tl_touch_min"],
  support_resistance: ["sr_pivot_window", "sr_zone_tol_atr", "sr_min_touches"],
  supply_demand: ["sd_base_bars", "sd_departure_mult", "sl_atr_mult"],
};

export const V5_CONTEXT_HELP: Record<
  string,
  { title: string; body: string; caveat: string }
> = {
  ema_core: {
    title: "이동평균 추세 (EMA)",
    body: "단기·중기·장기 EMA 기울기 배열로 추세 방향을 판별합니다.",
    caveat: "개념 예시이며 미래 수익을 보장하지 않습니다.",
  },
  rsi_pullback: {
    title: "상대강도지수 (RSI)",
    body: "과매도·과매수 이후 되돌림 구간 진입을 탐색합니다.",
    caveat: "강한 추세장에서는 역추세 손실이 연속될 수 있습니다.",
  },
  breakout: {
    title: "변동성 돌파 (Breakout)",
    body: "압축 박스 상·하단 이탈 가속 구간을 시험합니다.",
    caveat: "거짓 돌파 필터와 1.5x 비용 검증이 필수입니다.",
  },
  risk_exits: {
    title: "ATR 기반 위험 · 청산",
    body: "평균 진폭(ATR)에 연동해 손절·익절 거리를 조절합니다.",
    caveat: "가격 점프(슬리피지)까지 완벽히 막지는 못합니다.",
  },
  full_safe: {
    title: "통합 기술 전략 (SAFE 조합)",
    body: "EMA·RSI·ATR·돌파 조건 전체를 결합해 탐색합니다.",
    caveat: "파라미터가 많아 과적합 점검(PBO·민감도)이 중요합니다.",
  },
  order_block: {
    title: "오더블럭 (Order Block)",
    body: "강한 출발 직전의 마지막 반대 캔들 가격대를 추적합니다.",
    caveat: "SAFE 계열과 별도 독립 순위 그룹으로만 평가됩니다.",
  },
  fvg: {
    title: "불균형 가격 공백 (FVG)",
    body: "연속 3캔들 사이 가격이 비어 있는 공백 영역을 탐색합니다.",
    caveat: "공백 되돌림이 항상 발생하지는 않습니다.",
  },
  trendline: {
    title: "추세선 (Trendline)",
    body: "고점·저점 추세선 지지 및 이탈 반응을 점검합니다.",
    caveat: "규칙 민감도와 거래 수 충분성을 함께 확인해야 합니다.",
  },
  support_resistance: {
    title: "지지 · 저항 (S/R)",
    body: "과거 반복 반등·저항 수평 가격대를 시험합니다.",
    caveat: "과거 가격대 반응이 미래에도 유지된다는 보장은 없습니다.",
  },
  supply_demand: {
    title: "공급 · 수요 구간 (S/D)",
    body: "매물 불균형 출발 구간과 재테스트를 탐색합니다.",
    caveat: "거래 횟수 부족으로 탈락할 수 있습니다.",
  },
  params: {
    title: "전략군별 적용 파라미터 안내",
    body: "각 전략군(SAFE / PATTERN)은 실제로 사용하는 파라미터만 적용합니다. 자동 조합 모드에서는 탐색 깊이 프로필에 맞춰 엔진이 전략군과 범위를 적응형으로 탐색합니다.",
    caveat: "고급 파라미터·비용 상세 설정은 전문가 모드 또는 /strategy-search/advanced에서 세밀하게 제어할 수 있습니다.",
  },
  costs_val: {
    title: "MDD · 편도/왕복 비용 · 독립 검증",
    body: "기본 수수료(0.04%)와 슬리피지(0.02%)는 진입 또는 청산 1회(편도) 기준이며, 왕복 1회 매매 시 2배(0.12%), 1.5x 스트레스 시 0.18%가 적용됩니다.",
    caveat: "과거 MDD 한도는 연구 통과 필터이며 실전 손실 상한 보장이 아닙니다.",
  },
};

export const V5_PIPELINE_STAGES = [
  { id: 0, title: "계획 · 준비", sub: "조건 및 안전 검토" },
  { id: 1, title: "대기 · 데이터", sub: "과거 캔들 무결성" },
  { id: 2, title: "후보 탐색", sub: "파라미터 조합 평가" },
  { id: 3, title: "정규 백테스트", sub: "동일 체결 재계산" },
  { id: 4, title: "재무 · 강건성", sub: "OOS · PBO · 비용" },
  { id: 5, title: "결과 정리", sub: "계열별 독립 보존" },
] as const;

export function detectMatchedBeginnerPreset(
  form: StrategySearchOperatorFormState,
): BeginnerPresetId | "custom" {
  const auto =
    resolvePatternSelectionMode({
      patternConfigLevel: form.patternConfigLevel,
      autoStrategyCombo: form.autoStrategyCombo,
    }) === "automatic";
  if (
    auto &&
    form.tradingStyle === "stable" &&
    form.qualificationProfile === "conservative" &&
    form.depthProfile === "deep"
  ) {
    return "safe";
  }
  if (
    auto &&
    form.tradingStyle === "balanced" &&
    form.qualificationProfile === "balanced" &&
    form.depthProfile === "standard"
  ) {
    return "balanced";
  }
  if (
    auto &&
    form.tradingStyle === "scalping" &&
    form.qualificationProfile === "aggressive" &&
    form.depthProfile === "fast"
  ) {
    return "aggressive";
  }
  return "custom";
}

export function getPeriodSummaryV5(form: StrategySearchOperatorFormState): {
  label: string;
  days: number;
  from: string;
  to: string;
  rawCandles: number;
  candlesFormatted: string;
} {
  const from = form.availableFromDate;
  const to = form.availableToDate;
  const fromMs = Date.parse(`${from}T00:00:00.000Z`);
  const toMs = Date.parse(`${to}T23:59:59.999Z`);
  const days =
    Number.isFinite(fromMs) && Number.isFinite(toMs) && toMs >= fromMs
      ? Math.max(1, Math.round((toMs - fromMs) / 86_400_000))
      : form.periodPreset !== "custom"
        ? HISTORICAL_PERIOD_PRESETS[form.periodPreset].days
        : 60;
  const tf =
    V5_TIMEFRAMES.find((t) => t.id === form.timeframe) ?? V5_TIMEFRAMES[3];
  const rawCandles = days * tf.perDay;
  const label =
    form.periodPreset === "custom"
      ? "직접 날짜 지정"
      : HISTORICAL_PERIOD_PRESETS[form.periodPreset].labelKo;
  return {
    label,
    days,
    from,
    to,
    rawCandles,
    candlesFormatted: rawCandles.toLocaleString("ko-KR"),
  };
}

export function formatDurationLabelKo(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "제한 없음";
  const mins = Math.round(ms / 60_000);
  if (mins < 60) return `${mins}분`;
  const hrs = mins / 60;
  return Number.isInteger(hrs) ? `${hrs}시간` : `${hrs.toFixed(1)}시간`;
}

export function resolveFormRuntimeLabelKo(
  form: StrategySearchOperatorFormState,
): string {
  return formatDurationLabelKo(resolveMaxRuntimeMs(form));
}

export function resolveSearchSpaceSummaryV5(
  form: StrategySearchOperatorFormState,
): {
  isAutomatic: boolean;
  spaceCount: number;
  applicableKeysCount: number;
  formulaText: string;
} {
  const mode = resolvePatternSelectionMode({
    patternConfigLevel: form.patternConfigLevel,
    autoStrategyCombo: form.autoStrategyCombo,
  });
  if (mode === "automatic") {
    return {
      isAutomatic: true,
      spaceCount: form.selectedSpaceIds.length || 5,
      applicableKeysCount: 0,
      formulaText: `적응형 탐색 (총 조합 수 미고정 · 예산 ${resolveFormRuntimeLabelKo(form)} · 목표 ${resolveQualifiedTarget(form)}건)`,
    };
  }
  const uniqueKeys = new Set<string>();
  for (const id of form.selectedSpaceIds) {
    for (const k of V5_FAMILY_KEY_MAP[id] ?? ["sl_atr_mult"]) {
      uniqueKeys.add(k);
    }
  }
  return {
    isAutomatic: false,
    spaceCount: form.selectedSpaceIds.length,
    applicableKeysCount: uniqueKeys.size,
    formulaText:
      form.selectedSpaceIds.length === 0
        ? "선택된 전략군 0개 — 전략군을 1개 이상 선택하세요"
        : `${form.selectedSpaceIds.length}개 전략군 직접 선택 (${uniqueKeys.size}개 고유 파라미터 축 적용)`,
  };
}

export function translateFailureReasonCodeKo(code: string): string {
  switch (code) {
    case "MIN_TOTAL_RETURN":
      return "최소 수익률 미달";
    case "MIN_TRADE_COUNT":
      return "최소 거래 횟수 미달";
    case "MIN_WIN_RATE":
      return "최소 승률 미달";
    case "MIN_PROFIT_FACTOR":
      return "손익비(PF) 미달";
    case "MIN_ENDING_BALANCE":
      return "최종 자산 기준 미달";
    case "MAX_NEGATIVE_MONTHS":
      return "연속/누적 손실 개월 초과";
    case "MAX_MDD":
      return "최대 하락폭(MDD) 한도 초과";
    case "MIN_MONTHLY_RETURN":
      return "월간 최소 수익률 미달";
    case "MAX_MONTHLY_RETURN_DISPERSION":
      return "월별 성과 편차 과다";
    case "PARAMETER_JITTER_NOT_PASSED":
      return "파라미터 민감도(지터) 미통과";
    case "JITTER_EVALUATION_FAILED":
      return "파라미터 민감도 검증 실패";
    case "COST_STRESS_NOT_PASSED":
    case "COST_STRESS":
      return "1.5x 비용 스트레스 미달";
    case "EVALUATION_FAILED_GATES":
      return "1차 검증 게이트 기준 미달";
    case "COMPLETE_EVALUATION_FAILED":
      return "후보 전체 평가 실패";
    case "EVALUATION_FAILED":
      return "후보 평가 연산 실패";
    case "COST_STRESS_FAILED":
      return "비용 스트레스 검증 오류";
    case "INVALID_JITTER_CONFIG":
      return "지터 검증 설정 오류";
    case "JITTER_DUPLICATE_EXHAUSTED":
      return "지터 인접 표본 소진";
    default:
      return code;
  }
}

export function classifyFamilyBucket(
  familyOrLabel?: string | null,
): V5FamilyBucket {
  if (!familyOrLabel) return "safe";
  const s = familyOrLabel.toLowerCase();
  if (
    s.includes("pattern") ||
    s.includes("event_sequence") ||
    s.includes("order_block") ||
    s.includes("fvg") ||
    s.includes("trendline") ||
    s.includes("support_resistance") ||
    s.includes("supply_demand") ||
    s.includes("오더블럭") ||
    s.includes("추세선") ||
    s.includes("지지") ||
    s.includes("공급")
  ) {
    return "pattern_canonical";
  }
  return "safe";
}

/**
 * Authoritative single-source derivation of the 6-stage lifecycle state from real backend detail.
 * Guarantees stage index, header sentence, counter (X/6), footer, and Engine Core never disagree.
 */
export function deriveAuthoritativeLifecycle(
  detail: StrategySearchJobDetail | null,
  _summary: ResearchResultsSummaryView | null,
): {
  activeStage: number;
  failedStage: number;
  coreState:
    | "preparing"
    | "queued"
    | "running"
    | "paused"
    | "backtesting"
    | "validating"
    | "completed"
    | "error";
  statusTone: "mint" | "amber" | "danger" | "sky";
  stageSentence: string;
} {
  if (!detail) {
    return {
      activeStage: 0,
      failedStage: -1,
      coreState: "preparing",
      statusTone: "sky",
      stageSentence: "저장된 탐색 작업을 선택하거나 새 탐색을 시작하세요.",
    };
  }
  const st = detail.status;
  const evalCount =
    detail.evaluatedCount ??
    detail.statistics?.evaluated ??
    detail.completedIterations ??
    null;
  const hasEvaluation = evalCount != null && evalCount > 0;
  const evaluationLabel = evalCount == null ? "평가 건수 미확인" : `평가 ${evalCount.toLocaleString("ko-KR")}건`;

  if (st === "failed") {
    const failedIdx = detail.failedStage?.includes("data")
      ? 1
      : detail.failedStage?.includes("valid") || detail.failedStage?.includes("robust")
        ? 4
        : hasEvaluation
          ? 2
          : 1;
    return {
      activeStage: failedIdx,
      failedStage: failedIdx,
      coreState: "error",
      statusTone: "danger",
      stageSentence:
        detail.failureMessage ??
        "연구 실행 중 오류가 발생했습니다. 기록과 원인을 확인하세요.",
    };
  }

  if (st === "interrupted") {
    return {
      activeStage: hasEvaluation ? 2 : 1,
      failedStage: -1,
      coreState: "paused",
      statusTone: "amber",
      stageSentence: `작업이 중단되었습니다. 체크포인트를 확인하세요 (${evaluationLabel}).`,
    };
  }

  if (st === "paused" || st === "pause_requested") {
    return {
      activeStage: hasEvaluation ? 2 : 1,
      failedStage: -1,
      coreState: "paused",
      statusTone: "amber",
      stageSentence:
        st === "pause_requested"
          ? "현재 평가를 안전하게 마친 뒤 일시정지할 준비를 하고 있습니다."
          : `사용자 요청으로 일시정지되었습니다. ${evaluationLabel}.`,
    };
  }

  if (st === "cancelled" || st === "cancel_requested" || st === "cancelling") {
    return {
      activeStage: hasEvaluation ? 2 : 1,
      failedStage: -1,
      coreState: st === "cancelled" ? "paused" : "running",
      statusTone: "amber",
      stageSentence:
        st === "cancelled"
          ? `탐색이 중지되었습니다. ${evaluationLabel}.`
          : "안전하게 탐색을 종료하고 있습니다.",
    };
  }

  if (st === "completed") {
    const qual = detail.qualifiedCount ?? null;
    return {
      activeStage: 5,
      failedStage: -1,
      coreState: "completed",
      statusTone: qual != null && qual > 0 ? "mint" : "amber",
      stageSentence:
        qual == null
          ? "탐색이 완료되었습니다. 확정 합격 집계를 확인할 수 없습니다."
          : qual > 0
            ? `탐색이 완료되었습니다. 확정 합격 ${qual.toLocaleString("ko-KR")}건이며, 독립 검증과는 구분됩니다.`
            : "탐색이 완료되었습니다. 확정 합격 후보가 없어 추천 없이(NO_RECOMMENDATION) 종료되었습니다.",
    };
  }

  if (st === "queued") {
    return {
      activeStage: 0,
      failedStage: -1,
      coreState: "queued",
      statusTone: "sky",
      stageSentence: "작업이 대기열에 등록되었습니다. 실행 상태를 기다립니다.",
    };
  }

  // Active running progression
  const imp = (detail.currentImprovementStage ?? "").toLowerCase();
  if (imp.includes("valid") || imp.includes("holdout") || imp.includes("cscv")) {
    return {
      activeStage: 4,
      failedStage: -1,
      coreState: "validating",
      statusTone: "mint",
      stageSentence: "통과 후보에 대한 재무·비용 스트레스 및 강건성 검증을 진행하고 있습니다.",
    };
  }
  if (imp.includes("backtest") || imp.includes("canonical")) {
    return {
      activeStage: 3,
      failedStage: -1,
      coreState: "backtesting",
      statusTone: "mint",
      stageSentence: "선정 후보의 동일 체결 정규 백테스트를 재계산하고 있습니다.",
    };
  }
  return {
    activeStage: hasEvaluation ? 2 : 0,
    failedStage: -1,
    coreState: detail.executionActive ? "running" : "queued",
    statusTone: "mint",
    stageSentence:
      hasEvaluation
        ? `후보 탐색 실행 중 — ${detail.currentSearchFamily ? `${detail.currentSearchFamily} 전략군` : "선택 전략군"} 조합을 평가하고 있습니다.`
        : "연구 준비 중 · 첫 평가 결과를 기다립니다. 세부 준비 단계는 확인되지 않았습니다.",
  };
}

export interface ScatterPointV5 {
  id: string;
  fam: V5FamilyBucket;
  name: string;
  mdd: number; // negative or positive ratio; canvas plots |mdd|
  netReturn: number;
  grossReturn: number | null;
  stressedReturn: number | null;
  trades: number | null;
  pass: boolean;
  source: "trial" | "liveTop10" | "activity";
  iteration?: number;
}

export function extractRealScatterPoints(
  detail: StrategySearchJobDetail | null,
  trials: StrategySearchTrialRow[] | null,
): ScatterPointV5[] {
  const map = new Map<string, ScatterPointV5>();

  // The worker emits an evaluation and a decision for the same ordinal.
  // Only the decision is a classified point; the tail index is not identity.
  const events: StrategySearchActivityEvent[] = detail?.recentActivityEvents ?? [];
  const live = detail?.status === "running" && detail.executionActive;
  const hasTrialMetrics = trials?.some((trial) =>
    trial.totalReturn != null && trial.mdd != null &&
    Number.isFinite(trial.totalReturn) && Number.isFinite(trial.mdd));
  for (const ev of live || !hasTrialMetrics ? events : []) {
    if (ev.type !== "candidate_rejected" && ev.type !== "candidate_gate_passed") continue;
    const m = ev.metrics;
    if (m == null || m.netReturn == null || m.mdd == null) continue;
    if (!Number.isFinite(m.netReturn) || !Number.isFinite(m.mdd)) continue;
    const id = `decision-${ev.evaluatedCount}`;
    const pass = ev.type === "candidate_gate_passed";
    const fam = classifyFamilyBucket(ev.familyLabel);
    map.set(id, {
      id,
      fam,
      name: `${ev.familyLabel ?? "후보"} #${ev.evaluatedCount}`,
      mdd: m.mdd,
      netReturn: m.netReturn,
      grossReturn: null,
      stressedReturn: null,
      trades: m.tradeCount ?? null,
      pass,
      source: "activity",
    });
  }
  // Decision and stored-trial payloads do not share a documented identity.
  // Do not mix them into a single plot and accidentally double-count one trial.
  if (map.size > 0) return [...map.values()];

  // 2) Passed trials overwrite / add rich candidate metadata
  if (trials) {
    for (const t of trials) {
      if (t.totalReturn == null || t.mdd == null) continue;
      if (!Number.isFinite(t.totalReturn) || !Number.isFinite(t.mdd)) continue;
      const id = `trial-${t.paramsHash || t.iteration}`;
      map.set(id, {
        id,
        fam: classifyFamilyBucket(
          t.rankingCompatibilityGroup ?? t.strategyFamilyLabelKo,
        ),
        name: t.readableName?.trim() || `후보 #${t.iteration}`,
        mdd: t.mdd,
        netReturn: t.totalReturn,
        grossReturn: null,
        stressedReturn: null,
        trades: t.trades ?? null,
        pass: t.passed,
        source: "trial",
        iteration: t.iteration,
      });
    }
  }

  // 3) Live Top10 entries if no trial rows for those hashes yet
  if (map.size > 0) return [...map.values()];
  for (const e of detail?.liveTop10?.entries ?? []) {
    if (e.netReturn == null || e.maxDrawdown == null) continue;
    const id = `trial-${e.strategyHash}`;
    if (map.has(id)) continue;
    map.set(id, {
      id,
      fam: classifyFamilyBucket(e.strategyFamily),
      name: e.readableName || e.displayAlias,
      mdd: e.maxDrawdown,
      netReturn: e.netReturn,
      grossReturn: null,
      stressedReturn: null,
      trades: e.tradeCount ?? null,
      pass: true,
      source: "liveTop10",
    });
  }

  return Array.from(map.values());
}

export interface ThroughputPointV5 {
  timeLabel: string;
  evaluated: number;
  passed: number | null;
}

export function extractRealThroughputSeries(
  detail: StrategySearchJobDetail | null,
): ThroughputPointV5[] {
  if (!detail) return [];
  const observations = new Map<number, { at: string; passed: boolean | null }>();
  for (const ev of detail.recentActivityEvents ?? []) {
    if (
      ev.type === "candidate_gate_passed" ||
      ev.type === "candidate_evaluated" ||
      ev.type === "candidate_rejected"
    ) {
      const previous = observations.get(ev.evaluatedCount);
      observations.set(ev.evaluatedCount, {
        at: previous?.at ?? ev.at,
        passed: ev.type === "candidate_evaluated" ? previous?.passed ?? null : ev.type === "candidate_gate_passed",
      });
    }
  }
  const timeLabel = (at: string) => {
    const date = new Date(at);
    return Number.isFinite(date.getTime()) ? date.toTimeString().slice(0, 8) : "—";
  };
  const ordinals = [...observations.keys()].sort((a, b) => a - b);
  const totals = new Map<number, number>();
  const statEval = detail.evaluatedCount ?? detail.statistics?.evaluated ?? null;
  const statPass = detail.gatePassedCount ?? detail.statistics?.passed ?? null;
  if (statEval != null && statPass != null && statPass >= 0 && statPass <= statEval) {
    totals.set(statEval, statPass);
    let total = statPass;
    // Prior cumulative values are recoverable only across adjacent, classified
    // ordinals ending at the same aggregate snapshot.
    for (let ordinal = statEval; observations.has(ordinal - 1); ordinal--) {
      const decision = observations.get(ordinal)?.passed;
      if (decision == null) break;
      total -= Number(decision);
      if (total < 0 || total > ordinal - 1) break;
      totals.set(ordinal - 1, total);
    }
  }
  const series = ordinals.map((evaluated) => ({
    timeLabel: timeLabel(observations.get(evaluated)!.at),
    evaluated,
    passed: totals.get(evaluated) ?? null,
  }));
  if (statEval != null && statEval > (ordinals.at(-1) ?? 0)) {
    series.push({ timeLabel: timeLabel(detail.updatedAt), evaluated: statEval, passed: totals.get(statEval) ?? null });
  }
  return series;
}
