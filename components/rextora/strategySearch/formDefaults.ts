/**
 * Operator-facing Strategy Search form defaults and engine preset mapping.
 * Client-safe mirror of server operatorProfiles — do NOT import from
 * @/src/lib/rextora/strategySearch in client components.
 */

import type {
  PatternCombinationBlockConfig,
  PatternFamilyId,
  StrategySearchCreateJobBody,
  StrategySearchOperatorPlan,
} from "./types";
import { PATTERN_PARAMETER_CATALOG } from "@/src/lib/rextora/patternParameterCatalog";
import {
  resolvePatternSelectionMode,
  selectedSpaceIdsForSelectionMode,
  type PatternSelectionMode,
} from "@/src/lib/rextora/patternSelectionMode";
import { resolveResearchEffectiveEnd } from "@/src/lib/rextora/data/researchPeriodEnd";
import {
  isSupportedTimeframe,
  resolveTimeframe,
} from "@/src/lib/rextora/data/timeframes";
import { formatTimeframeCustomerKo } from "./customerTimeframeKo";
import {
  maxDrawdownPercentToPolicy,
  percentInputToRatio,
  ratioToPercentInput,
  winRatePercentToRatio,
} from "./unitMapping";

// Client-safe mirror of the canonical defaults in src/lib/rextora/strategySearch/jitterDefaults.ts.
const DEFAULT_JITTER_MINIMUM_PASS_RATE = 0.5;
const DEFAULT_JITTER_MAXIMUM_SCORE_DROP_RATIO = 0.35;

export type SearchDepthProfileId = "fast" | "standard" | "deep";
export type QualificationProfileId =
  | "conservative"
  | "balanced"
  | "aggressive"
  | "custom";
export type HistoricalPeriodPresetId =
  | "short"
  | "standard"
  | "long"
  | "extended"
  | "custom";
export type QualifiedTargetPreset = "1" | "3" | "5" | "custom";
export type MarketMode = "recommended" | "manual";
export type DurationPresetId =
  | "60"
  | "180"
  | "360"
  | "720"
  | "1440"
  | "custom";
export type MddPresetId = "10" | "15" | "20" | "25" | "custom";
export type TradingStyleId = "scalping" | "balanced" | "stable";

/** Same mapping JobCreateForm uses when a beginner preset is applied. */
export const TRADING_STYLE_MAP: Record<
  TradingStyleId,
  {
    qualification: Exclude<QualificationProfileId, "custom">;
    depth: SearchDepthProfileId;
  }
> = {
  scalping: { qualification: "aggressive", depth: "fast" },
  balanced: { qualification: "balanced", depth: "standard" },
  stable: { qualification: "conservative", depth: "deep" },
};

/** Beginner-facing preset aliases mapped onto verified trading styles. */
export type BeginnerPresetId = "safe" | "balanced" | "aggressive";

export type LeverageModeId =
  | "automatic"
  | "fixed"
  | "range"
  | "disabled";

export const SEARCHABLE_SPACE_OPTIONS = [
  { id: "ema_core", labelKo: "EMA / 추세 추종" },
  { id: "rsi_pullback", labelKo: "RSI / 되돌림" },
  { id: "breakout", labelKo: "변동성 돌파" },
  { id: "risk_exits", labelKo: "ATR 위험 관리" },
  { id: "full_safe", labelKo: "통합 기술 전략" },
] as const;

/** Pattern Search spaces selectable from the capability matrix (not full-stack families). */
export const SEARCHABLE_PATTERN_SPACE_OPTIONS = [
  { id: "order_block", labelKo: "오더블럭" },
  { id: "fvg", labelKo: "FVG" },
  { id: "trendline", labelKo: "추세선" },
  { id: "support_resistance", labelKo: "지지·저항" },
  { id: "supply_demand", labelKo: "공급·수요" },
] as const;

export const BEGINNER_PRESET_MAP: Record<
  BeginnerPresetId,
  {
    labelKo: string;
    tradingStyle: TradingStyleId;
    /** Compact chips for beginner UI scan. */
    criteriaChips: string[];
    /** Longer lines kept for accessibility / tests. */
    criteriaKo: string[];
  }
> = {
  safe: {
    labelKo: "안전형",
    tradingStyle: "stable",
    criteriaChips: [
      "최대낙폭 15%",
      "최소거래 20회",
      "최소수익 5%",
      "비용반영",
      "거래 안정성",
      "파라미터 민감도",
    ],
    criteriaKo: [
      "합격 기준: 안정형 (최대 낙폭 15%, 최소 거래 20회, 최소 수익 5%)",
      "탐색 깊이: 심층 (비용·안정성 검증 강화)",
      "수수료·슬리피지 반영 필수",
      "거래 안정성 검증 사용",
      "파라미터 민감도 검증 사용",
    ],
  },
  balanced: {
    labelKo: "균형형",
    tradingStyle: "balanced",
    criteriaChips: [
      "최대낙폭 25%",
      "최소거래 10회",
      "최소수익 0%",
      "비용반영",
      "거래 안정성",
      "파라미터 민감도",
    ],
    criteriaKo: [
      "합격 기준: 균형형 (최대 낙폭 25%, 최소 거래 10회, 최소 수익 0%)",
      "탐색 깊이: 표준 (비용 검증 포함)",
      "수수료·슬리피지 반영 필수",
      "거래 안정성 검증 사용",
      "파라미터 민감도 검증 사용",
    ],
  },
  aggressive: {
    labelKo: "공격형",
    tradingStyle: "scalping",
    criteriaChips: [
      "최대낙폭 40%",
      "최소거래 5회",
      "빠른 탐색",
      "비용반영",
      "거래 안정성",
      "파라미터 민감도",
    ],
    criteriaKo: [
      "합격 기준: 수익형 (최대 낙폭 40%, 최소 거래 5회)",
      "탐색 깊이: 빠른 탐색 (비용 검증 포함)",
      "수수료·슬리피지 반영 필수",
      "빠른 탐색 전략 평가",
      "파라미터 민감도 검증 사용",
    ],
  },
};
export type ResearchBasisId =
  | "fresh"
  | "improve_best"
  | "backtest_supplement"
  | "paper_supplement"
  | "live_supplement";

/** Markets used elsewhere in Rextora backtest UI (mirrored from server). */
export const OPERATOR_SUPPORTED_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
  "ADAUSDT",
  "DOGEUSDT",
  "AVAXUSDT",
  "LINKUSDT",
  "DOTUSDT",
] as const;

/** Matches server OPERATOR_SUPPORTED_TIMEFRAMES (no 4h). */
export const OPERATOR_SUPPORTED_TIMEFRAMES = [
  "1m",
  "3m",
  "5m",
  "15m",
  "1h",
] as const;

export interface SearchDepthProfileMirror {
  id: SearchDepthProfileId;
  labelKo: string;
  descriptionKo: string;
  stageBatchSize: number;
  candidateBudget: number;
  maxRuntimeMs: number | null;
  stressEnabled: boolean;
  stressFeeMultiplier: number;
  stressSlippageMultiplier: number;
  jitterEnabled: boolean;
  jitterSamples: number;
  jitterMutationScale: number;
}

export interface QualificationProfileMirror {
  id: QualificationProfileId;
  labelKo: string;
  descriptionKo: string;
  minTradeCount: number | null;
  minTotalReturn: number | null;
  maxMddAbs: number | null;
  minWinRate: number | null;
  minScore: number | null;
  returnWeight: number;
  mddWeight: number;
}

/** Mirrored from src/lib/rextora/strategySearch/operatorProfiles.ts */
export const SEARCH_DEPTH_PROFILES: Record<
  SearchDepthProfileId,
  SearchDepthProfileMirror
> = {
  fast: {
    id: "fast",
    labelKo: "빠른 탐색",
    descriptionKo: "빠르게 탐색 전략을 확인합니다.",
    stageBatchSize: 20,
    candidateBudget: 100,
    maxRuntimeMs: 10 * 60 * 1000,
    stressEnabled: true,
    stressFeeMultiplier: 1.5,
    stressSlippageMultiplier: 1.5,
    jitterEnabled: false,
    jitterSamples: 2,
    jitterMutationScale: 0.2,
  },
  standard: {
    id: "standard",
    labelKo: "표준 탐색",
    descriptionKo: "속도와 검증 범위를 균형 있게 적용합니다.",
    stageBatchSize: 40,
    candidateBudget: 200,
    maxRuntimeMs: 30 * 60 * 1000,
    stressEnabled: true,
    stressFeeMultiplier: 1.5,
    stressSlippageMultiplier: 1.5,
    jitterEnabled: true,
    jitterSamples: 2,
    jitterMutationScale: 0.2,
  },
  deep: {
    id: "deep",
    labelKo: "심층 탐색",
    descriptionKo: "더 넓은 범위를 오래 검증합니다.",
    stageBatchSize: 80,
    candidateBudget: 500,
    maxRuntimeMs: 90 * 60 * 1000,
    stressEnabled: true,
    stressFeeMultiplier: 1.5,
    stressSlippageMultiplier: 1.5,
    jitterEnabled: true,
    jitterSamples: 3,
    jitterMutationScale: 0.2,
  },
};

export const QUALIFICATION_PROFILES: Record<
  Exclude<QualificationProfileId, "custom">,
  QualificationProfileMirror
> = {
  conservative: {
    id: "conservative",
    labelKo: "안정형",
    descriptionKo: "낙폭을 낮게 제한하고 안정성을 우선합니다.",
    minTradeCount: 20,
    minTotalReturn: 0.05,
    maxMddAbs: 0.15,
    minWinRate: 0.45,
    minScore: null,
    returnWeight: 0.8,
    mddWeight: 1.2,
  },
  balanced: {
    id: "balanced",
    labelKo: "균형형",
    descriptionKo: "수익성과 안정성을 함께 평가합니다. 최소 수익률 0% 이상.",
    minTradeCount: 10,
    minTotalReturn: 0,
    maxMddAbs: 0.25,
    minWinRate: null,
    minScore: null,
    returnWeight: 1,
    mddWeight: 0.5,
  },
  aggressive: {
    id: "aggressive",
    labelKo: "수익형",
    descriptionKo: "최소 수익률 제한 없음. 낙폭 허용 폭이 넓어 손실 전략도 합격할 수 있습니다.",
    minTradeCount: 5,
    minTotalReturn: null,
    maxMddAbs: 0.4,
    minWinRate: null,
    minScore: null,
    returnWeight: 1.4,
    mddWeight: 0.4,
  },
};

export type AutoSearchObjective = "time_budget" | "qualified_target";

export function normalizeAutoSearchObjective(value: unknown): AutoSearchObjective {
  return value === "qualified_target" ? "qualified_target" : "time_budget";
}

export const HISTORICAL_PERIOD_PRESETS: Record<
  Exclude<HistoricalPeriodPresetId, "custom">,
  { labelKo: string; days: number }
> = {
  short: { labelKo: "단기 (30일)", days: 30 },
  standard: { labelKo: "표준 (60일)", days: 60 },
  long: { labelKo: "장기 (120일)", days: 120 },
  extended: { labelKo: "확장 (365일)", days: 365 },
};

export interface StrategySearchOperatorFormState {
  parentSearchJobId?: string;
  searchName: string;
  /** Candidate-ordering basis; independent of the hard qualification gates. */
  rankingObjective: NonNullable<StrategySearchCreateJobBody["rankingObjective"]>;
  symbol: string;
  timeframe: string;
  periodPreset: HistoricalPeriodPresetId;
  depthProfile: SearchDepthProfileId;
  qualificationProfile: QualificationProfileId;
  qualifiedTargetPreset: QualifiedTargetPreset;
  qualifiedTargetCustom: string;
  /** Explicit hard stop when qualified target is met (default false). */
  stopWhenQualifiedTarget: boolean;
  /**
   * Customer automatic-search objective.
   * time_budget keeps stopWhenQualifiedTarget false.
   * qualified_target sets it true only while selection mode is automatic.
   */
  autoSearchObjective: AutoSearchObjective;
  minTradeCount: string;
  minTotalReturn: string;
  maxMdd: string;
  minWinRate: string;
  minScore: string;
  availableFromDate: string;
  availableToDate: string;
  /** Optional fixed chronological Search partitions for CSCV evidence. */
  cscvPartitionCount?: "off" | "4" | "6" | "8";
  /** Optional post-search holdout reservation; never part of search scoring. */
  heldOutValidationEnabled: boolean;
  heldOutFromDate: string;
  heldOutToDate: string;
  heldOutSecondPeriodEnabled: boolean;
  heldOutSecondFromDate: string;
  heldOutSecondToDate: string;
  /** Explicit sequential, expanding-window robustness research opt-in. */
  walkForwardEnabled: boolean;
  walkForwardRankingGroup:
    | "safe_execution_price_v1"
    | "event_sequence_execution_price_v1";
  /** Primary UX: recommended coin vs manual symbol pick. */
  marketMode: MarketMode;
  /** Primary UX: runtime budget preset (minutes as string id). */
  durationPreset: DurationPresetId;
  /** Primary UX: max drawdown preset (percent string id). */
  mddPreset: MddPresetId;
  /** Primary UX: trading style mapped to qual + depth. */
  tradingStyle: TradingStyleId;
  /** Primary UX: research intent metadata for follow-up jobs. */
  researchBasis: ResearchBasisId;
  /** Advanced (collapsed) */
  seed: string;
  balance: string;
  feeRate: string;
  slippageRate: string;
  fundingRate: string;
  spreadRate: string;
  applyFunding: boolean;
  applySpread: boolean;
  stressEnabled: boolean;
  stressFeeMultiplier: string;
  stressSlippageMultiplier: string;
  jitterEnabled: boolean;
  jitterSamples: string;
  jitterMutationScale: string;
  /** Empty = use depth profile candidateBudget */
  candidateBudgetOverride: string;
  /** Empty = retain the system-wide hard maximum. */
  maxExperimentsOverride: string;
  /** Empty = use depth profile; minutes when set */
  maxRuntimeMinutesOverride: string;
  /** Advanced: auto-pause when error rate exceeds thresholds */
  errorWarningRate: string;
  errorAutoPauseRate: string;
  repeatedSignatureThreshold: string;
  showAdvanced: boolean;
  /** Strategy family spaces (SafeV44 only). Empty = depth profile default. */
  selectedSpaceIds: string[];
  /**
   * When true, use depth-profile space list automatically.
   * Canonical selection mode is derived via resolvePatternSelectionMode —
   * autoStrategyCombo and patternConfigLevel="automatic" both imply automatic.
   */
  autoStrategyCombo: boolean;
  /** Pattern Search configuration depth (UI → applied ranges). */
  patternConfigLevel: "automatic" | "basic" | "expert";
  /** Basic pattern knobs (applied when patternConfigLevel is basic/expert). */
  patternDirection: "both" | "long" | "short";
  patternRetestMode: "required" | "optional" | "disabled";
  patternConfirmStrength: "standard" | "strict";
  /** @deprecated prefer patternConfirmationMode */
  patternConfirmClose: "required" | "disabled";
  patternConfirmationMode:
    | "none"
    | "single_close"
    | "consecutive_closes"
    | "threshold_count";
  patternConfirmationCandleCount: string;
  patternConfirmationWindow: string;
  patternExpiryBars: string;
  patternRiskStyle: "conservative" | "balanced" | "aggressive";
  patternStrength: "loose" | "standard" | "strict";
  patternSrSensitivity: "tight" | "standard" | "loose";
  /** Multi-pattern combination template (persisted into Search plan). */
  patternCombinationTemplate:
    | "single"
    | "confluence"
    | "entry_confirmation"
    | "ordered_sequence"
    | "breakout_retest"
    | "zone_confluence"
    | "invalidation_composite";
  patternCombinationOperator:
    | "and"
    | "or"
    | "sequence"
    | "weighted_score"
    | "priority";
  patternCombinationFailurePolicy: "any" | "all" | "majority";
  patternCombinationWeightedThreshold: string;
  patternCombinationFamilies: string[];
  /** Canonical block configs; omitted by legacy/single-family forms. */
  patternCombinationBlocks?: PatternCombinationBlockConfig[];
  leverageMode: LeverageModeId;
  leverageFixed: string;
  leverageMin: string;
  leverageMax: string;
  /**
   * Legacy aliases kept for older unit tests / transitional callers.
   * Prefer symbol / depthProfile / qualificationProfile / minTotalReturn.
   */
  symbols?: string;
  intensity?: SearchDepthProfileId | "balanced";
  goal?: Exclude<QualificationProfileId, "custom">;
  targetReturn?: string;
  maxSearchCount?: string;
  /** @deprecated client campaign flag — server operatorPlan always runs to target */
  runUntilQualified?: boolean;
}

const PATTERN_FAMILIES = new Set<PatternFamilyId>([
  "order_block",
  "fvg",
  "trendline",
  "support_resistance",
  "supply_demand",
]);

export function isPatternFamilyId(value: string): value is PatternFamilyId {
  return PATTERN_FAMILIES.has(value as PatternFamilyId);
}

type PatternRole = PatternCombinationBlockConfig["role"];

function rolesForTemplate(
  template: StrategySearchOperatorFormState["patternCombinationTemplate"],
): PatternRole[] {
  switch (template) {
    case "entry_confirmation":
    case "ordered_sequence":
    case "breakout_retest":
      return ["entry_zone", "confirmation"];
    case "zone_confluence":
      return ["entry_zone", "trend_filter", "confirmation"];
    case "invalidation_composite":
      return ["entry_zone", "invalidation"];
    case "confluence":
      return ["entry_zone", "trend_filter"];
    default:
      return ["entry_zone"];
  }
}

/** Build a complete, server-valid persisted block snapshot from the catalog. */
export function buildCatalogPatternBlocks(
  families: readonly string[],
  template: StrategySearchOperatorFormState["patternCombinationTemplate"],
  previous: readonly PatternCombinationBlockConfig[] = [],
): PatternCombinationBlockConfig[] {
  const roles = rolesForTemplate(template);
  return families
    .filter(isPatternFamilyId)
    .filter((family, index, all) => all.indexOf(family) === index)
    .slice(0, 4)
    .map((family, order) => {
      const prior = previous.find((block) => block.family === family);
      const defaults = Object.fromEntries(
        PATTERN_PARAMETER_CATALOG[family].map((entry) => [
          entry.key,
          prior?.params[entry.key] ?? entry.default,
        ]),
      );
      return {
        id: prior?.id || `${family}_${order}`,
        family,
        role: order === 0 ? "entry_zone" : (prior?.role ?? roles[Math.min(order, roles.length - 1)] ?? "confirmation"),
        order,
        required: prior?.required ?? true,
        weight: prior?.weight ?? 1,
        priority: prior?.priority ?? order,
        params: defaults,
      };
    });
}

function daysAgoMs(days: number): number {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - days);
  return d.getTime();
}

function toDateInput(ms: number): string {
  return new Date(ms).toISOString().slice(0, 10);
}

export function generateDefaultSearchName(
  symbol: string,
  timeframe: string,
): string {
  const s = symbol.trim().toUpperCase() || "BTCUSDT";
  const tfRaw = timeframe.trim() || "15m";
  const tfLabel = formatTimeframeCustomerKo(tfRaw);
  return `${s} ${tfLabel} 탐색`;
}

/** Matches auto-filled / default search names (incl. legacy raw timeframe tokens). */
export function isSystemGeneratedSearchName(
  name: string,
  symbol: string,
  timeframe: string,
): boolean {
  const n = name.trim();
  if (!n) return true;
  const s = symbol.trim().toUpperCase() || "BTCUSDT";
  const tfRaw = timeframe.trim() || "15m";
  if (n === generateDefaultSearchName(symbol, timeframe)) return true;
  if (n === `${s} ${tfRaw} 탐색`) return true;
  if (/^[A-Z0-9]+ \S+ 탐색$/.test(n)) return true;
  return false;
}

export function datesForPeriodPreset(
  preset: Exclude<HistoricalPeriodPresetId, "custom">,
): { from: string; to: string } {
  const days = HISTORICAL_PERIOD_PRESETS[preset].days;
  return {
    from: toDateInput(daysAgoMs(days)),
    to: toDateInput(daysAgoMs(0)),
  };
}

export function getDepthProfile(
  id: SearchDepthProfileId,
): SearchDepthProfileMirror {
  return SEARCH_DEPTH_PROFILES[id];
}

export function getQualificationProfile(
  id: Exclude<QualificationProfileId, "custom">,
): QualificationProfileMirror {
  return QUALIFICATION_PROFILES[id];
}

export function qualificationFieldDefaults(
  profile: QualificationProfileId,
): Pick<
  StrategySearchOperatorFormState,
  "minTradeCount" | "minTotalReturn" | "maxMdd" | "minWinRate" | "minScore"
> {
  if (profile === "custom") {
    return {
      minTradeCount: "10",
      minTotalReturn: "0",
      maxMdd: "25",
      minWinRate: "",
      minScore: "",
    };
  }
  const q = getQualificationProfile(profile);
  return {
    minTradeCount: q.minTradeCount == null ? "" : String(q.minTradeCount),
    minTotalReturn: ratioToPercentInput(q.minTotalReturn),
    maxMdd: ratioToPercentInput(q.maxMddAbs),
    minWinRate: ratioToPercentInput(q.minWinRate),
    minScore: q.minScore == null ? "" : String(q.minScore),
  };
}

export function depthFieldDefaults(
  depth: SearchDepthProfileId,
): Pick<
  StrategySearchOperatorFormState,
  | "stressEnabled"
  | "stressFeeMultiplier"
  | "stressSlippageMultiplier"
  | "jitterEnabled"
  | "jitterSamples"
  | "jitterMutationScale"
  | "candidateBudgetOverride"
  | "maxExperimentsOverride"
  | "maxRuntimeMinutesOverride"
> {
  const d = getDepthProfile(depth);
  return {
    stressEnabled: d.stressEnabled,
    stressFeeMultiplier: String(d.stressFeeMultiplier),
    stressSlippageMultiplier: String(d.stressSlippageMultiplier),
    jitterEnabled: d.jitterEnabled,
    jitterSamples: String(d.jitterSamples),
    jitterMutationScale: String(d.jitterMutationScale),
    candidateBudgetOverride: "",
    maxExperimentsOverride: "",
    maxRuntimeMinutesOverride: "",
  };
}

export function resolveDepthProfileId(
  form: StrategySearchOperatorFormState,
): SearchDepthProfileId {
  const raw = form.intensity ?? form.depthProfile;
  if (raw === "balanced") return "standard";
  return raw;
}

export function resolveQualificationProfileId(
  form: StrategySearchOperatorFormState,
): QualificationProfileId {
  return form.goal ?? form.qualificationProfile;
}

export function resolveSymbol(form: StrategySearchOperatorFormState): string {
  if (typeof form.symbols === "string") {
    const first = form.symbols
      .split(/[\s,]+/)
      .map((s) => s.trim().toUpperCase())
      .filter(Boolean)[0];
    return first ?? "";
  }
  return form.symbol.trim().toUpperCase();
}

/** Resolve the reviewed market scope, preserving the single-symbol default. */
export function resolveSymbols(form: StrategySearchOperatorFormState): string[] {
  if (typeof form.symbols !== "string") {
    const symbol = resolveSymbol(form);
    return symbol ? [symbol] : [];
  }
  const parsed = form.symbols
    .split(/[\s,]+/)
    .map((symbol) => symbol.trim().toUpperCase())
    .filter(Boolean);
  return [...new Set(parsed.length > 0 ? parsed : [resolveSymbol(form)])].filter(Boolean);
}

export function resolveMinTotalReturn(
  form: StrategySearchOperatorFormState,
): string {
  if (typeof form.targetReturn === "string") return form.targetReturn;
  return form.minTotalReturn;
}

export function resolveQualifiedTarget(
  form: StrategySearchOperatorFormState,
): number {
  if (form.qualifiedTargetPreset === "custom") {
    const n = Math.trunc(Number(form.qualifiedTargetCustom));
    return Number.isFinite(n) && n >= 1 ? n : 1;
  }
  return Math.trunc(Number(form.qualifiedTargetPreset)) || 1;
}

export function resolveCandidateBudget(
  form: StrategySearchOperatorFormState,
): number {
  const depth = getDepthProfile(resolveDepthProfileId(form));
  if (form.candidateBudgetOverride.trim() !== "") {
    const n = Math.trunc(Number(form.candidateBudgetOverride));
    if (Number.isFinite(n) && n >= 1) return n;
  }
  if (typeof form.maxSearchCount === "string" && form.maxSearchCount.trim() !== "") {
    const n = Math.trunc(Number(form.maxSearchCount));
    if (Number.isFinite(n) && n >= 1) return n;
  }
  return depth.candidateBudget;
}

export function isAutomaticQualifiedTargetMode(
  form: Pick<
    StrategySearchOperatorFormState,
    "autoSearchObjective" | "patternConfigLevel" | "autoStrategyCombo"
  >,
): boolean {
  return (
    resolvePatternSelectionMode({
      patternConfigLevel: form.patternConfigLevel,
      autoStrategyCombo: form.autoStrategyCombo,
    }) === "automatic" &&
    normalizeAutoSearchObjective(form.autoSearchObjective) === "qualified_target"
  );
}

/** Request flag: true only for automatic target-outcome mode. */
export function resolveStopWhenQualifiedTarget(
  form: StrategySearchOperatorFormState,
): boolean {
  return isAutomaticQualifiedTargetMode(form);
}

export function resolveMaxRuntimeMs(
  form: StrategySearchOperatorFormState,
): number | null {
  if (form.maxRuntimeMinutesOverride.trim() !== "") {
    const minutes = Number(form.maxRuntimeMinutesOverride);
    if (Number.isFinite(minutes) && minutes > 0) {
      return Math.round(minutes * 60 * 1000);
    }
  }
  return getDepthProfile(resolveDepthProfileId(form)).maxRuntimeMs;
}

export function resolveScoreWeights(
  form: StrategySearchOperatorFormState,
): {
  returnWeight: number;
  mddWeight: number;
} {
  const profile = resolveQualificationProfileId(form);
  if (profile === "custom") {
    return { returnWeight: 1, mddWeight: 0.5 };
  }
  const q = getQualificationProfile(profile);
  return { returnWeight: q.returnWeight, mddWeight: q.mddWeight };
}

/** Proven operator-form defaults for guided Step 1 (market) badges. */
export const GUIDED_STEP1_FIELD_DEFAULTS = {
  symbol: "BTCUSDT",
  timeframe: "15m",
  periodPreset: "standard" as HistoricalPeriodPresetId,
} as const;

export function createDefaultOperatorFormState(): StrategySearchOperatorFormState {
  const dates = datesForPeriodPreset("standard");
  const qual = qualificationFieldDefaults("balanced");
  const depth = depthFieldDefaults("standard");
  const symbol = "BTCUSDT";
  const timeframe = "15m";
  return {
    searchName: generateDefaultSearchName(symbol, timeframe),
    rankingObjective: "balanced_composite",
    symbol,
    timeframe,
    periodPreset: "standard",
    depthProfile: "standard",
    qualificationProfile: "balanced",
    qualifiedTargetPreset: "3",
    qualifiedTargetCustom: "3",
    /** Soft goal only — research continues until time budget by default. */
    stopWhenQualifiedTarget: false,
    autoSearchObjective: "time_budget",
    minTradeCount: qual.minTradeCount,
    minTotalReturn: qual.minTotalReturn,
    maxMdd: qual.maxMdd,
    minWinRate: qual.minWinRate,
    minScore: qual.minScore,
    availableFromDate: dates.from,
    availableToDate: dates.to,
    cscvPartitionCount: "off",
    heldOutValidationEnabled: false,
    heldOutFromDate: "",
    heldOutToDate: "",
    heldOutSecondPeriodEnabled: false,
    heldOutSecondFromDate: "",
    heldOutSecondToDate: "",
    walkForwardEnabled: false,
    walkForwardRankingGroup: "safe_execution_price_v1",
    marketMode: "recommended",
    durationPreset: "180",
    mddPreset: "25",
    tradingStyle: "balanced",
    researchBasis: "fresh",
    seed: "42",
    balance: "10000",
    feeRate: "0.0004",
    slippageRate: "0.0002",
    fundingRate: "0.0001",
    spreadRate: "0.0001",
    applyFunding: false,
    applySpread: true,
    stressEnabled: depth.stressEnabled,
    stressFeeMultiplier: depth.stressFeeMultiplier,
    stressSlippageMultiplier: depth.stressSlippageMultiplier,
    jitterEnabled: depth.jitterEnabled,
    jitterSamples: depth.jitterSamples,
    jitterMutationScale: depth.jitterMutationScale,
    /** Empty = use depth profile candidateBudget (not a hard total evaluation count). */
    candidateBudgetOverride: "",
    maxExperimentsOverride: "",
    /** Primary duration default: 3 hours. */
    maxRuntimeMinutesOverride: "180",
    errorWarningRate: "0.35",
    errorAutoPauseRate: "0.55",
    repeatedSignatureThreshold: "25",
    showAdvanced: false,
    selectedSpaceIds: SEARCHABLE_SPACE_OPTIONS.map((s) => s.id),
    autoStrategyCombo: true,
    patternConfigLevel: "automatic",
    patternDirection: "both",
    patternRetestMode: "required",
    patternConfirmStrength: "standard",
    patternConfirmClose: "required",
    patternConfirmationMode: "single_close",
    patternConfirmationCandleCount: "2",
    patternConfirmationWindow: "4",
    patternExpiryBars: "48",
    patternRiskStyle: "balanced",
    patternStrength: "standard",
    patternSrSensitivity: "standard",
    patternCombinationTemplate: "single",
    patternCombinationOperator: "and",
    patternCombinationFailurePolicy: "any",
    patternCombinationWeightedThreshold: "1",
    patternCombinationFamilies: [],
    patternCombinationBlocks: [],
    leverageMode: "automatic",
    leverageFixed: "3",
    leverageMin: "1",
    leverageMax: "5",
  };
}

function parseDateStart(dateStr: string): number {
  return Date.parse(`${dateStr}T00:00:00.000Z`);
}

function parseDateEnd(dateStr: string): number {
  return Date.parse(`${dateStr}T23:59:59.999Z`);
}

/** Convert a selected UTC calendar date to its last finalized candle open. */
export function lastOpenTimeForDate(
  dateStr: string,
  intervalMs: number,
  nowMs = Date.now(),
): number {
  const requestedEndMs = parseDateEnd(dateStr);
  const effectiveCloseBoundary = resolveResearchEffectiveEnd({
    requestedEndMs,
    nowMs,
    intervalMs,
  }).effectiveEndMs;
  return Math.floor(effectiveCloseBoundary / intervalMs) * intervalMs;
}

/** Build contiguous, candle-aligned required windows over the selected range. */
export function buildSearchEvaluationWindows(input: {
  fromOpenTime: number;
  toOpenTime: number;
  intervalMs: number;
  partitionCount: number;
}) {
  const { fromOpenTime, toOpenTime, intervalMs, partitionCount } = input;
  if (
    !Number.isSafeInteger(fromOpenTime) ||
    !Number.isSafeInteger(toOpenTime) ||
    !Number.isSafeInteger(intervalMs) ||
    intervalMs <= 0 ||
    fromOpenTime % intervalMs !== 0 ||
    toOpenTime % intervalMs !== 0 ||
    toOpenTime < fromOpenTime ||
    ![1, 4, 6, 8].includes(partitionCount)
  ) {
    throw new Error("분석 기간을 검증 구간으로 나눌 수 없습니다.");
  }
  const totalBars = Math.floor((toOpenTime - fromOpenTime) / intervalMs) + 1;
  if (totalBars < partitionCount * 2) {
    throw new Error("각 검증 구간에 최소 2개 캔들이 필요합니다.");
  }
  const baseBars = Math.floor(totalBars / partitionCount);
  const remainderBars = totalBars % partitionCount;
  let cursor = fromOpenTime;
  return Array.from({ length: partitionCount }, (_, index) => {
    const bars = baseBars + (index < remainderBars ? 1 : 0);
    const window = {
      id: partitionCount === 1 ? "full" : `cscv-${index + 1}`,
      label: partitionCount === 1 ? "전체 구간" : `검증 구간 ${index + 1}/${partitionCount}`,
      fromOpenTime: cursor,
      toOpenTime: cursor + (bars - 1) * intervalMs,
      requiredForPass: true,
    };
    cursor = window.toOpenTime + intervalMs;
    return window;
  });
}

export function buildWalkForwardProtocolRequest(
  form: StrategySearchOperatorFormState,
  createdAt: string,
): {
  createdAt: string;
  rankingCompatibilityGroup: StrategySearchOperatorFormState["walkForwardRankingGroup"];
  folds: Array<{
    id: string;
    training: { fromOpenTime: number; toOpenTime: number };
    test: { fromOpenTime: number; toOpenTime: number };
  }>;
  acceptance: { minimumTradesPerSymbolPerFold: number; maximumDrawdown: number };
  executionBudget: { maxExperimentsPerFold: number; maxRuntimeMsPerFold: number };
} {
  const body = operatorFormToCreateBody(form);
  const firstTest = body.heldOutValidationWindow;
  const training = body.evaluationWindows[0];
  const intervalMs = resolveTimeframe(body.timeframe).intervalMs;
  const createdAtMs = Date.parse(createdAt);
  const secondTest = {
    fromOpenTime: parseDateStart(form.heldOutSecondFromDate),
    toOpenTime: lastOpenTimeForDate(
      form.heldOutSecondToDate,
      intervalMs,
      createdAtMs,
    ),
  };
  const maxDrawdown = body.passPolicy.thresholds.maxMdd;
  const minimumTrades = body.passPolicy.thresholds.minTradeCount;
  const maxExperiments = body.operatorPlan?.maxExperiments;
  const maxRuntimeMs = body.operatorPlan?.maxRuntimeMs;
  if (
    !firstTest || !training || !Number.isFinite(createdAtMs) ||
    !Number.isSafeInteger(secondTest.fromOpenTime) || !Number.isSafeInteger(secondTest.toOpenTime) ||
    !Number.isSafeInteger(minimumTrades) || (minimumTrades ?? 0) <= 0 ||
    !Number.isFinite(maxDrawdown) || (maxDrawdown ?? 0) >= 0 ||
    !Number.isSafeInteger(maxExperiments) || (maxExperiments ?? 0) <= 0 ||
    !Number.isSafeInteger(maxRuntimeMs) || (maxRuntimeMs ?? 0) <= 0
  ) {
    throw new Error("워크포워드 설정에 필요한 기간, 합격 기준 또는 실행 한도가 없습니다.");
  }
  const firstTrainingEnd = Math.floor(training.toOpenTime / intervalMs) * intervalMs;
  return {
    createdAt: new Date(createdAtMs).toISOString(),
    rankingCompatibilityGroup: form.walkForwardRankingGroup,
    folds: [
      {
        id: "fold-1",
        training: { fromOpenTime: training.fromOpenTime, toOpenTime: firstTrainingEnd },
        test: { ...firstTest },
      },
      {
        id: "fold-2",
        training: { fromOpenTime: training.fromOpenTime, toOpenTime: firstTest.toOpenTime },
        test: { ...secondTest },
      },
    ],
    acceptance: {
      minimumTradesPerSymbolPerFold: minimumTrades!,
      maximumDrawdown: maxDrawdown!,
    },
    executionBudget: {
      maxExperimentsPerFold: maxExperiments!,
      maxRuntimeMsPerFold: maxRuntimeMs!,
    },
  };
}

function num(s: string): number {
  return Number(s);
}

function optionalNum(s: string): number | null {
  if (s.trim() === "") return null;
  return num(s);
}

/** Placeholder range — server replaces with space ranges when operatorPlan is set. */
const PLACEHOLDER_PARAM_RANGE = {
  key: "ema_fast",
  min: 8,
  max: 40,
  step: 1,
  valueType: "integer" as const,
};

/** Build one create body from operator form (single job; server orchestrates). */
export function operatorFormToCreateBody(
  form: StrategySearchOperatorFormState,
): StrategySearchCreateJobBody {
  const availableFrom = parseDateStart(form.availableFromDate);
  const symbol = resolveSymbol(form) || "BTCUSDT";
  const timeframe = form.timeframe.trim() || "15m";
  const intervalMs = isSupportedTimeframe(timeframe)
    ? resolveTimeframe(timeframe).intervalMs
    : 900_000;
  const availableTo = resolveResearchEffectiveEnd({
    requestedEndMs: parseDateEnd(form.availableToDate),
    nowMs: Date.now(),
    intervalMs,
    isCurrentPeriodPreset: form.periodPreset !== "custom" ? true : undefined,
  }).effectiveEndMs;
  const includeHeldOut = form.heldOutValidationEnabled || form.walkForwardEnabled;
  const heldOutFrom = includeHeldOut
    ? parseDateStart(form.heldOutFromDate)
    : null;
  const heldOutTo = includeHeldOut
    ? lastOpenTimeForDate(form.heldOutToDate, intervalMs)
    : null;
  const heldOutSecondTo =
    includeHeldOut && (form.walkForwardEnabled || form.heldOutSecondPeriodEnabled)
      ? lastOpenTimeForDate(form.heldOutSecondToDate, intervalMs)
      : null;
  const depthId = resolveDepthProfileId(form);
  const qualId = resolveQualificationProfileId(form);
  const depth = getDepthProfile(depthId);
  const weights = resolveScoreWeights(form);
  const requestedMaxExperiments = optionalNum(form.maxExperimentsOverride);
  const candidateBudget = Math.min(
    resolveCandidateBudget(form),
    Number.isInteger(requestedMaxExperiments) && (requestedMaxExperiments ?? 0) > 0
      ? requestedMaxExperiments!
      : Number.MAX_SAFE_INTEGER,
  );
  // The protocol freezes a fixed per-fold budget. Keep the ordinary Search
  // budget semantics unchanged unless the explicit walk-forward option is on.
  const maxExperiments = form.walkForwardEnabled ? candidateBudget : requestedMaxExperiments;
  const stageBatchSize = depth.stageBatchSize;
  const maxRuntimeMs = resolveMaxRuntimeMs(form);
  const qualifiedTarget = isAutomaticQualifiedTargetMode(form)
    ? 1
    : resolveQualifiedTarget(form);
  const minScore = optionalNum(form.minScore);
  const minTotalReturn = resolveMinTotalReturn(form);
  const searchName =
    form.searchName.trim() || generateDefaultSearchName(symbol, timeframe);
  const partitionCount =
    form.cscvPartitionCount && form.cscvPartitionCount !== "off"
      ? Number(form.cscvPartitionCount)
      : 1;
  const evaluationWindows =
    partitionCount === 1
      ? [
          {
            id: "full",
            label: "전체 구간",
            fromOpenTime: availableFrom,
            toOpenTime: availableTo,
            requiredForPass: true,
          },
        ]
      : buildSearchEvaluationWindows({
          fromOpenTime: availableFrom,
          // The form stores an inclusive date end; use the last candle open.
          toOpenTime: Math.floor(availableTo / intervalMs) * intervalMs,
          intervalMs,
          partitionCount,
        });

  const costStressScenarios = form.stressEnabled
    ? [
        {
          id: "stress_1_5x",
          label: "비용 1.5배",
          requiredForPass: false,
          feeMultiplier: num(form.stressFeeMultiplier),
          slippageMultiplier: num(form.stressSlippageMultiplier),
          fundingMultiplier: 1,
          spreadMultiplier: num(form.stressFeeMultiplier),
          costGuardKMultiplier: 1,
        },
      ]
    : [];

  const warnRate = optionalNum(form.errorWarningRate);
  const autoPauseRate = optionalNum(form.errorAutoPauseRate);
  const repeatedSig = optionalNum(form.repeatedSignatureThreshold);
  const operatorPlan: StrategySearchOperatorPlan = {
    depthProfile: depthId,
    qualificationProfile: qualId,
    qualifiedTarget,
    stopWhenQualifiedTarget: resolveStopWhenQualifiedTarget(form),
    candidateBudget,
    maxExperiments,
    stageBatchSize,
    maxRuntimeMs,
    minScore,
    searchName: searchName.slice(0, 80),
    errorWarningRate:
      warnRate != null && warnRate >= 0 && warnRate <= 1 ? warnRate : 0.35,
    errorAutoPauseRate:
      autoPauseRate != null && autoPauseRate >= 0 && autoPauseRate <= 1
        ? autoPauseRate
        : 0.55,
    repeatedSignatureThreshold:
      repeatedSig != null && Number.isFinite(repeatedSig)
        ? Math.max(1, Math.trunc(repeatedSig))
        : 25,
    patternSelectionMode: resolvePatternSelectionMode({
      patternConfigLevel: form.patternConfigLevel,
      autoStrategyCombo: form.autoStrategyCombo,
    }) satisfies PatternSelectionMode,
    selectedSpaceIds: selectedSpaceIdsForSelectionMode(
      resolvePatternSelectionMode({
        patternConfigLevel: form.patternConfigLevel,
        autoStrategyCombo: form.autoStrategyCombo,
      }),
      form.selectedSpaceIds,
    ),
    leverageMode: form.leverageMode,
    leverageFixed:
      form.leverageMode === "fixed"
        ? Math.max(1, Number(form.leverageFixed) || 1)
        : null,
    leverageMin:
      form.leverageMode === "range" || form.leverageMode === "automatic"
        ? Math.max(1, Number(form.leverageMin) || 1)
        : form.leverageMode === "disabled"
          ? 1
          : null,
    leverageMax:
      form.leverageMode === "range" || form.leverageMode === "automatic"
        ? Math.max(1, Number(form.leverageMax) || 1)
        : form.leverageMode === "disabled"
          ? 1
          : form.leverageMode === "fixed"
            ? Math.max(1, Number(form.leverageFixed) || 1)
            : null,
    adaptiveLeverageEnabled: form.leverageMode === "automatic",
    patternConfigLevel: form.patternConfigLevel,
    patternDirection: form.patternDirection,
    patternRetestMode: form.patternRetestMode,
    patternConfirmStrength: form.patternConfirmStrength,
    patternConfirmClose:
      form.patternConfirmationMode === "none" ? "disabled" : "required",
    patternConfirmationMode: form.patternConfirmationMode,
    patternConfirmationCandleCount: Math.max(
      1,
      Math.min(8, Math.trunc(Number(form.patternConfirmationCandleCount) || 1)),
    ),
    patternConfirmationWindow: Math.max(
      1,
      Math.min(24, Math.trunc(Number(form.patternConfirmationWindow) || 1)),
    ),
    patternExpiryBars: Math.max(
      12,
      Math.min(96, Math.trunc(Number(form.patternExpiryBars) || 48)),
    ),
    patternRiskStyle: form.patternRiskStyle,
    patternStrength: form.patternStrength,
    patternSrSensitivity: form.patternSrSensitivity,
    patternCombinationTemplate:
      form.patternCombinationFamilies.length > 1
        ? form.patternCombinationTemplate
        : form.patternCombinationTemplate === "single"
          ? "single"
          : form.patternCombinationTemplate,
    patternCombinationOperator: form.patternCombinationOperator,
    // Canonical failure policy; invalidationMode mirrors it (no silent collapse).
    patternCombinationInvalidationMode: form.patternCombinationFailurePolicy,
    patternCombinationFailurePolicy: form.patternCombinationFailurePolicy,
    patternCombinationWeightedThreshold:
      form.patternCombinationOperator === "weighted_score"
        ? Number(form.patternCombinationWeightedThreshold)
        : null,
    patternCombinationFamilies:
      form.patternCombinationFamilies.length > 0
        ? [...form.patternCombinationFamilies].slice(0, 4)
        : null,
    patternCombinationSpec:
      form.patternCombinationBlocks &&
      form.patternCombinationBlocks.length > 0
        ? {
            version: 1,
            templateId: form.patternCombinationTemplate,
            operator: form.patternCombinationOperator,
            failurePolicy: form.patternCombinationFailurePolicy,
            invalidationMode: form.patternCombinationFailurePolicy,
            ...(form.patternCombinationOperator === "weighted_score"
              ? {
                  weightedThreshold: Number(
                    form.patternCombinationWeightedThreshold,
                  ),
                }
              : {}),
            blocks: form.patternCombinationBlocks.map((block) => ({
              ...block,
              required: block.required ?? true,
              weight: block.weight ?? 1,
              priority: block.priority ?? block.order,
              params: { ...block.params },
            })),
          }
        : null,
  };

  return {
    ...(form.rankingObjective !== "balanced_composite"
      ? { rankingObjective: form.rankingObjective }
      : {}),
    ...(form.parentSearchJobId ? { parentSearchJobId: form.parentSearchJobId } : {}),
    searchVersion: "1",
    strategyTemplateId: searchName.slice(0, 80),
    symbols: resolveSymbols(form),
    timeframe,
    dataVersion: "binance-v1",
    seed: Math.trunc(num(form.seed)),
    generatorType: "random",
    maxIterations: Math.min(stageBatchSize, candidateBudget),
    parameterRanges: [PLACEHOLDER_PARAM_RANGE],
    evaluationWindows,
    ...(includeHeldOut && heldOutFrom != null && heldOutTo != null
      ? form.walkForwardEnabled
        ? { heldOutValidationWindow: { fromOpenTime: heldOutFrom, toOpenTime: heldOutTo } }
        : form.heldOutSecondPeriodEnabled
        ? {
            heldOutValidationWindows: [
              { fromOpenTime: heldOutFrom, toOpenTime: heldOutTo },
              {
                fromOpenTime: parseDateStart(form.heldOutSecondFromDate),
                toOpenTime: heldOutSecondTo ?? heldOutTo,
              },
            ],
          }
        : { heldOutValidationWindow: { fromOpenTime: heldOutFrom, toOpenTime: heldOutTo } }
      : {}),
    balance: num(form.balance),
    baseCostConfig: {
      feeRate: num(form.feeRate),
      slippageRate: num(form.slippageRate),
      fundingRate: num(form.fundingRate),
      applyFunding: form.applyFunding,
      applySpread: form.applySpread,
      spreadRate: num(form.spreadRate),
    },
    passPolicy: {
      thresholds: {
        minTradeCount: optionalNum(form.minTradeCount),
        minTotalReturn: percentInputToRatio(minTotalReturn),
        maxMdd: maxDrawdownPercentToPolicy(form.maxMdd),
        minWinRate: winRatePercentToRatio(form.minWinRate),
      },
    },
    scoreWeights: {
      returnWeight: weights.returnWeight,
      mddWeight: weights.mddWeight,
      profitFactorWeight: 0.25,
      winRateWeight: 0.25,
      tradeAdequacyWeight: 0.25,
      negativeMonthWeight: 0.1,
      consistencyWeight: 0.1,
    },
    costStressScenarios,
    jitterConfig: {
      enabled: form.jitterEnabled,
      sampleCount: Math.trunc(num(form.jitterSamples)) || 2,
      mutationScale: num(form.jitterMutationScale) || 0.2,
      seed: 7,
      minimumPassRate: DEFAULT_JITTER_MINIMUM_PASS_RATE,
      maximumScoreDropRatio: DEFAULT_JITTER_MAXIMUM_SCORE_DROP_RATIO,
      parameterRanges: [PLACEHOLDER_PARAM_RANGE],
    },
    dataRef: {
      source: "binance_historical",
      availableFrom,
      availableTo: Math.max(availableTo, heldOutTo ?? availableTo, heldOutSecondTo ?? availableTo),
    },
    operatorPlan,
    marketMode: form.marketMode,
  };
}

/** @deprecated — kept for older unit tests that import legacy form helpers */
export {
  createDefaultOperatorFormState as createDefaultFormState,
};

export type StrategySearchFormState = StrategySearchOperatorFormState;

export function formStateToCreateBody(
  form: StrategySearchOperatorFormState,
): StrategySearchCreateJobBody {
  return operatorFormToCreateBody(form);
}

/** @deprecated alias — depth stage batch size */
export function intensityBatchSize(
  intensity: SearchDepthProfileId | "balanced",
): number {
  const id = intensity === "balanced" ? "standard" : intensity;
  return getDepthProfile(id).stageBatchSize;
}

/** @deprecated alias */
export function intensityDefaults(
  intensity: SearchDepthProfileId | "balanced",
): {
  stressEnabled: boolean;
  jitterEnabled: boolean;
  jitterSamples: string;
} {
  const id = intensity === "balanced" ? "standard" : intensity;
  const d = depthFieldDefaults(id);
  return {
    stressEnabled: d.stressEnabled,
    jitterEnabled: d.jitterEnabled,
    jitterSamples: d.jitterSamples,
  };
}

/** @deprecated alias */
export function goalDefaults(goal: Exclude<QualificationProfileId, "custom">): {
  minTradeCount: string;
  maxMdd: string;
  targetReturn: string;
  returnWeight: number;
  mddWeight: number;
} {
  const q = getQualificationProfile(goal);
  return {
    minTradeCount: q.minTradeCount == null ? "" : String(q.minTradeCount),
    maxMdd: ratioToPercentInput(q.maxMddAbs),
    targetReturn: ratioToPercentInput(q.minTotalReturn),
    returnWeight: q.returnWeight,
    mddWeight: q.mddWeight,
  };
}
