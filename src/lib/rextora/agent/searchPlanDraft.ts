/**
 * Conversational search-plan draft builder.
 * Creates a validated typed draft only — never starts a search job.
 */

import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
  SEARCHABLE_SPACE_OPTIONS,
  SEARCHABLE_PATTERN_SPACE_OPTIONS,
  buildWalkForwardProtocolRequest,
  getDepthProfile,
  resolveDepthProfileId,
  type LeverageModeId,
  type StrategySearchOperatorFormState,
} from "@/components/rextora/strategySearch/formDefaults";
import { validateCreateSearchJobBody } from "../strategySearch/jobApiValidation";
import {
  OPERATOR_SUPPORTED_SYMBOLS,
  OPERATOR_SUPPORTED_TIMEFRAMES,
} from "../strategySearch/operatorProfiles";
import {
  MAX_RESEARCH_RUNTIME_MS,
  MIN_RESEARCH_RUNTIME_MS,
} from "../researchExecutionBudget";
import {
  normalizeResearchObjectiveKo,
  SAFETY_BUDGET_CEILING,
} from "../strategySearch/searchPlan";
import type { FactItem } from "./types";
import { createProposedAction, type ProposedAction } from "./proposedAction";
import {
  extractExplicitSearchSymbol,
  extractExplicitSearchSymbols,
  extractExplicitSearchTimeframe,
} from "./intentParser";
import { buildStrategySearchDraftHref } from "@/components/rextora/strategySearch/draftQuery";
import {
  STRATEGY_SEARCH_RANKING_DEFINITIONS,
  parseExplicitSearchRankingObjective,
} from "../strategySearch/rankingObjective";

export interface SearchPlanDraft {
  symbol: string;
  symbols: string[];
  timeframe: string;
  patternSpaceIds: string[];
  patternLabelsKo: string[];
  patternConfigLevel: "automatic" | "basic" | "expert";
  leverageMode: "automatic" | "fixed" | "range" | "disabled";
  interpretedLeverage: ObjectiveLeverageSetting | null;
  depthProfile: string;
  estimatedScopeKo: string;
  whySettings: Array<{ key: string; value: string; reasonKo: string; source: "automatic" | "evidence" | "schema" | "context" }>;
  validationOk: boolean;
  validationIssues: string[];
  formState: StrategySearchOperatorFormState;
  createBody: unknown;
  proposedAction: ProposedAction;
  researchObjectiveKo?: string | null;
  rankingObjective: import("../strategySearch/rankingObjective").StrategySearchRankingObjective;
  interpretedConstraints: Array<{ key: string; value: string }>;
  unresolvedConstraintTerms: string[];
  unresolvedBudgetTerms: string[];
  unresolvedCostTerms: string[];
  explicitAnalysisPeriod: { fromDate: string; toDate: string } | null;
  unresolvedPeriodTerms: string[];
  walkForwardProtocolRequest: Omit<ReturnType<typeof buildWalkForwardProtocolRequest>, "createdAt"> | null;
}

/** Invalid Search plans are fully explained by persisted validation facts; provider calls cannot make them executable. */
export function shouldSkipProviderForInvalidSearchPlan(input: {
  intentType: string;
  validationOk: boolean | null | undefined;
}): boolean {
  return input.intentType === "prepare_search_plan" && input.validationOk === false;
}

type ExplicitCostAssumption = {
  key: "feeRate" | "slippageRate" | "spreadRate" | "fundingRate";
  value: string;
  percent: string;
};

type ExplicitAnalysisPeriod = { fromDate: string; toDate: string };

/** Return only Search families explicitly named by canonical ID or customer label. */
export function extractExplicitSearchPatternSpaceIds(
  researchObjectiveKo: string | null | undefined,
): string[] {
  const objective = researchObjectiveKo?.trim();
  if (!objective) return [];
  return SEARCHABLE_PATTERN_SPACE_OPTIONS
    .filter((space) => {
      const escapedId = space.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const canonicalId = new RegExp(`(?:^|[^a-z0-9_])${escapedId}(?:$|[^a-z0-9_])`, "i");
      return canonicalId.test(objective) || objective.includes(space.labelKo);
    })
    .map((space) => space.id);
}

/** Resolve explicit names across the complete Search catalog, not just visual patterns. */
export function extractExplicitSearchSpaceIds(
  researchObjectiveKo: string | null | undefined,
): string[] {
  const objective = researchObjectiveKo?.trim();
  if (!objective) return [];
  const aliases: Record<string, string[]> = {
    order_block: ["order block", "orderblock", "오더 블록", "오더블록", "오더 블럭", "오더블럭"],
    fvg: ["fair value gap", "fair-value gap"],
    trendline: ["trend line"],
    support_resistance: [
      "support/resistance",
      "support resistance",
      "support and resistance",
      "support-and-resistance",
      "support & resistance",
      "지지/저항",
      "지지 저항",
      "지지와 저항",
      "지지 및 저항",
    ],
    supply_demand: [
      "supply/demand",
      "supply demand",
      "supply and demand",
      "supply-and-demand",
      "supply & demand",
      "공급 수요",
      "수요 공급",
      "공급/수요",
      "수요/공급",
      "공급 및 수요",
      "수요 및 공급",
    ],
    ema_core: ["EMA 추세", "EMA trend", "EMA trend-following", "EMA trend following"],
    rsi_pullback: ["RSI pullback", "RSI 되돌림"],
    breakout: ["volatility breakout", "변동성 돌파"],
    risk_exits: [
      "ATR risk management",
      "ATR exits",
      "ATR 위험 관리",
      "ATR stop loss",
      "ATR stop-loss",
      "ATR take profit",
      "ATR take-profit",
      "ATR-based exits",
    ],
    full_safe: ["full SafeV44", "SAFE 종합", "통합 기술 전략"],
  };
  const spaces = [...SEARCHABLE_SPACE_OPTIONS, ...SEARCHABLE_PATTERN_SPACE_OPTIONS];
  return spaces
    .filter((space) => {
      const escapedId = space.id.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      const canonicalId = new RegExp(`(?:^|[^a-z0-9_])${escapedId}(?:$|[^a-z0-9_])`, "i");
      return canonicalId.test(objective) ||
        objective.includes(space.labelKo) ||
        (aliases[space.id] ?? []).some((alias) =>
          objective.toLocaleLowerCase().includes(alias.toLocaleLowerCase()),
        );
    })
    .map((space) => space.id);
}

interface ObjectiveLeverageSetting {
  mode: LeverageModeId;
  fixed: number | null;
  min: number | null;
  max: number | null;
  valueKo: string;
  reasonKo: string;
}

const KOREAN_COUNT_VALUES: Record<string, number> = {
  한: 1, 하나: 1, 두: 2, 둘: 2, 세: 3, 셋: 3, 네: 4, 넷: 4,
  다섯: 5, 여섯: 6, 일곱: 7, 여덟: 8, 아홉: 9, 열: 10,
};
const KOREAN_COMPOUND_UNITS = ["", "한", "두", "세", "네", "다섯", "여섯", "일곱", "여덟", "아홉"];
const KOREAN_TENS = [
  { value: 20, stem: "스물", exact: ["스무", "스물"] },
  { value: 30, stem: "서른", exact: ["서른"] },
  { value: 40, stem: "마흔", exact: ["마흔"] },
  { value: 50, stem: "쉰", exact: ["쉰"] },
  { value: 60, stem: "예순", exact: ["예순"] },
  { value: 70, stem: "일흔", exact: ["일흔"] },
  { value: 80, stem: "여든", exact: ["여든"] },
  { value: 90, stem: "아흔", exact: ["아흔"] },
] as const;
for (let unit = 1; unit <= 9; unit += 1) {
  KOREAN_COUNT_VALUES[`열${KOREAN_COMPOUND_UNITS[unit]}`] = 10 + unit;
}
for (const tens of KOREAN_TENS) {
  for (const exact of tens.exact) KOREAN_COUNT_VALUES[exact] = tens.value;
  for (let unit = 1; unit <= 9; unit += 1) {
    KOREAN_COUNT_VALUES[`${tens.stem}${KOREAN_COMPOUND_UNITS[unit]}`] = tens.value + unit;
  }
}
const KOREAN_MAGNITUDE_PATTERN =
  "(?:(?:\\d+(?:\\.\\d+)?|일|이|삼|사|오|육|칠|팔|구|십)?(?:백|천|만|억))";
const NUMERIC_COUNT_PATTERN = "(?:\\d{1,3}(?:,\\d{3})+|\\d+(?:\\.\\d+)?)";
const KOREAN_COUNT_PATTERN = Object.keys(KOREAN_COUNT_VALUES)
  .sort((left, right) => right.length - left.length)
  .join("|");
const EXPLICIT_COUNT_PATTERN = `(?:${KOREAN_COUNT_PATTERN}|${KOREAN_MAGNITUDE_PATTERN})`;
const KOREAN_UNSUPPORTED_COUNT_PATTERN =
  `(?:${EXPLICIT_COUNT_PATTERN}|두세|서너|몇|여러)`;

function parseExplicitCountToken(token: string): number | null {
  if (/^[\d,]+(?:\.\d+)?$/.test(token)) return Number(token.replaceAll(",", ""));
  const direct = KOREAN_COUNT_VALUES[token];
  if (direct != null) return direct;
  const magnitude = token.match(/^(\d+(?:\.\d+)?|일|이|삼|사|오|육|칠|팔|구|십)?(백|천|만|억)$/);
  if (!magnitude?.[2]) return null;
  const leading = magnitude[1]
    ? /^\d/.test(magnitude[1])
      ? Number(magnitude[1])
      : ({ 일: 1, 이: 2, 삼: 3, 사: 4, 오: 5, 육: 6, 칠: 7, 팔: 8, 구: 9, 십: 10 } as Record<string, number>)[magnitude[1]]
    : 1;
  const multiplier = ({ 백: 100, 천: 1_000, 만: 10_000, 억: 100_000_000 } as Record<string, number>)[magnitude[2]];
  const value = leading * multiplier;
  return Number.isFinite(value) ? value : null;
}

/** Parse only an explicit candidate-count limit, not unrelated counts such as trades. */
function explicitCandidateBudget(objective: string | null | undefined): number | null {
  if (!objective) return null;
  if (/(?:단일\s*후보|하나의\s*후보|(?:a\s+)?single\s+candidate|one\s+candidate)/i.test(objective)) return 1;
  const count = `(${NUMERIC_COUNT_PATTERN}|${EXPLICIT_COUNT_PATTERN})`;
  const patterns = [
    new RegExp(`(?:최대|max(?:imum)?)\\s*(?:후보(?:\\s*(?:수|개수))?|candidate(?:\\s+count)?|candidates?)\\s*[:=]?\\s*${count}(?:\\s*개)?`, "i"),
    new RegExp(`후보(?:를|는|을)?\\s*(?:최대\\s*)?${count}\\s*개?(?:까지만|까지|만)?`, "i"),
    new RegExp(`(?:최대|max(?:imum)?)\\s*${count}\\s*개\\s*(?:의\\s*)?후보`, "i"),
  ];
  for (const pattern of patterns) {
    const match = objective.match(pattern);
    if (!match?.[1]) continue;
    const parsed = parseExplicitCountToken(match[1]);
    if (parsed != null && Number.isInteger(parsed) && parsed >= 1 && parsed <= SAFETY_BUDGET_CEILING) return parsed;
  }
  return null;
}

function hasUnresolvedCandidateBudget(objective: string | null | undefined): boolean {
  return Boolean(objective && (
    new RegExp(`(?:최대|max(?:imum)?)\\s*(?:후보(?:\\s*(?:수|개수))?|candidate(?:\\s+count)?|candidates?)\\s*[:=]?\\s*(?:${NUMERIC_COUNT_PATTERN}|${KOREAN_UNSUPPORTED_COUNT_PATTERN})`, "i").test(objective) ||
    new RegExp(`후보(?:를|는|을)?\\s*(?:최대\\s*)?(?:${NUMERIC_COUNT_PATTERN}|${KOREAN_UNSUPPORTED_COUNT_PATTERN})\\s*개?(?:까지만|까지|만)`, "i").test(objective) ||
    new RegExp(`(?:최대|max(?:imum)?)\\s*(?:${NUMERIC_COUNT_PATTERN}|${KOREAN_UNSUPPORTED_COUNT_PATTERN})\\s*개\\s*(?:의\\s*)?후보`, "i").test(objective)
  ));
}

/** Parse an explicit experiment ceiling separately from a candidate target. */
function explicitExperimentBudget(objective: string | null | undefined): number | null {
  if (!objective) return null;
  const count = `(${NUMERIC_COUNT_PATTERN}|${EXPLICIT_COUNT_PATTERN})`;
  const patterns = [
    new RegExp(`(?:최대|max(?:imum)?)\\s*(?:실험(?:\\s*(?:횟수|수))?|탐색(?:\\s*횟수)?|experiments?(?:\\s+count)?)\\s*[:=]?\\s*${count}`, "i"),
    new RegExp(`(?:최대|max(?:imum)?|no more than)\\s*${count}\\s*(?:회|번)?\\s*(?:의\\s*)?(?:실험|탐색|experiment(?:s)?)`, "i"),
    new RegExp(`(?:실험|탐색)\\s*(?:횟수|수)?\\s*[:=]?\\s*${count}\\s*(?:회|번)`, "i"),
    new RegExp(`(?:실험|탐색|experiment(?:s)?)[^\\n]{0,12}?(?:최대|at most|up to)\\s*${count}\\s*(?:회|번)?`, "i"),
  ];
  for (const pattern of patterns) {
    const match = objective.match(pattern);
    if (!match?.[1]) continue;
    const value = parseExplicitCountToken(match[1]);
    if (value != null && Number.isSafeInteger(value) && value >= 1 && value <= SAFETY_BUDGET_CEILING) return value;
    return null;
  }
  return null;
}

function hasUnresolvedExperimentBudget(objective: string | null | undefined): boolean {
  return Boolean(objective && (
    new RegExp(`(?:최대|max(?:imum)?)\\s*(?:실험(?:\\s*(?:횟수|수))?|탐색(?:\\s*횟수)?|experiments?(?:\\s+count)?)\\s*[:=]?\\s*(?:${NUMERIC_COUNT_PATTERN}|${KOREAN_UNSUPPORTED_COUNT_PATTERN})`, "i").test(objective) ||
    new RegExp(`(?:최대|max(?:imum)?|no more than|at most|up to)\\s*(?:${NUMERIC_COUNT_PATTERN}|${KOREAN_UNSUPPORTED_COUNT_PATTERN})\\s*(?:회|번)?\\s*(?:의\\s*)?\\s*(?:실험|탐색|experiment(?:s)?)`, "i").test(objective)
  ));
}

/** Parse a runtime ceiling only when the duration is explicitly tied to execution. */
function explicitRuntimeBudgetMs(objective: string | null | undefined): number | null {
  if (!objective) return null;
  const duration = `(${NUMERIC_COUNT_PATTERN}|${EXPLICIT_COUNT_PATTERN})`;
  const unit = "(초|분|시간|일|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)";
  const patterns = [
    new RegExp(`(?:최대|max(?:imum)?|no more than|at most|up to)\\s*${duration}\\s*${unit}(?:\\s*(?:동안|이내|까지만|만))?[^\\n]{0,16}(?:탐색|실험|검색|실행|research|run|experiment)`, "i"),
    new RegExp(`(?:탐색|실험|검색|실행|research|run|experiment)[^\\n]{0,16}?${duration}\\s*${unit}(?:\\s*(?:동안|이내|까지만|만))?`, "i"),
  ];
  for (const pattern of patterns) {
    const match = objective.match(pattern);
    if (!match?.[1] || !match[2]) continue;
    const amount = parseExplicitCountToken(match[1]);
    if (amount == null) continue;
    const unit = match[2].toLowerCase();
    const multiplier = unit === "초" || unit.startsWith("sec")
      ? 1_000
      : unit === "분" || unit.startsWith("min")
        ? 60_000
        : unit === "시간" || unit.startsWith("hour") || unit.startsWith("hr")
          ? 3_600_000
          : 86_400_000;
    const milliseconds = amount * multiplier;
    if (
      Number.isFinite(milliseconds) &&
      milliseconds >= MIN_RESEARCH_RUNTIME_MS &&
      milliseconds <= MAX_RESEARCH_RUNTIME_MS
    ) {
      return Math.round(milliseconds);
    }
  }
  return null;
}

/** A signed MDD bound is directionally ambiguous because reports store MDD as negative. */
function hasAmbiguousSignedDrawdownBound(objective: string | null | undefined): boolean {
  if (!objective) return false;
  return objective
    .split(/[\n,;，；]+|(?<!\d)[.!?。]+|[.!?。]+(?!\d)/)
    .some((clause) =>
      /(?:MDD|낙폭|drawdown)/i.test(clause) &&
      /(?<!\d)[-−]\s*\d+(?:\.\d+)?\s*%?/.test(clause) &&
      /(?:최대|최소|이내|이상|초과|이하|미만|상한|하한|한도|기준|조건|cap|limit|maximum|minimum|at\s+least|at\s+most|above|below|under|over|>=|<=|≥|≤)/i.test(clause),
    );
}

function hasUnresolvedRuntimeBudget(
  objective: string | null | undefined,
  runtimeBudgetMs: number | null,
): boolean {
  if (!objective || runtimeBudgetMs != null || explicitAnalysisPeriod(objective)) return false;
  const duration = `(?:${NUMERIC_COUNT_PATTERN}|${KOREAN_UNSUPPORTED_COUNT_PATTERN})`;
  const unit = "(?:초|분|시간|일|seconds?|secs?|minutes?|mins?|hours?|hrs?|days?)";
  if (new RegExp(`${duration}\\s*${unit}[^\\n]{0,12}(?:데이터|캔들|봉|기간)`, "i").test(objective)) return false;
  const operation = "(?:탐색|실험|검색|실행|research|run|experiment)";
  const prefix = new RegExp(`(?:최대|max(?:imum)?|no more than|at most|up to)\\s*${duration}\\s*${unit}(?:\\s*(?:동안|이내|까지만|만))?[^\\n]{0,16}${operation}`, "i");
  const suffix = new RegExp(`${operation}[^\\n]{0,16}?${duration}\\s*${unit}(?:\\s*(?:동안|이내|까지만|만))?`, "i");
  return prefix.test(objective) || suffix.test(objective);
}

function runtimeBudgetLabel(milliseconds: number): string {
  return milliseconds < 60_000
    ? `최대 ${milliseconds / 1_000}초`
    : `최대 ${milliseconds / 60_000}분`;
}

const PERIOD_SPECIFIC_RETURN_TERM = /(?:(?:daily|weekly|monthly|quarterly|annual(?:ized)?|yearly)\s+(?:total\s+)?returns?|\breturns?\s+(?:per|each)\s+(?:day|week|month|quarter|year)|(?:일간|일일|매일|주간|주별|매주|월간|월별|매월|분기(?:별)?|매분기|연간|연별|매년)\s*(?:총\s*)?수익률)/i;

function removePeriodSpecificReturnClauses(objective: string): string {
  return objective
    .split(/[\n,;，；]+|(?<!\d)[.!?。]+(?!\d)|\s+(?:그리고|또한|and|also)\s+/i)
    .filter((clause) =>
      !PERIOD_SPECIFIC_RETURN_TERM.test(clause) ||
      !/[-+]?\d+(?:\.\d+)?\s*%/.test(clause),
    )
    .join(" ");
}

/** Extract only explicit numeric thresholds; qualitative language is never guessed. */
function explicitObjectiveThresholds(objective: string | null | undefined) {
  if (!objective) return [] as Array<{ key: "maxMdd" | "minTradeCount" | "minTotalReturn"; value: string; labelKo: string }>;
  const constraints: Array<{ key: "maxMdd" | "minTradeCount" | "minTotalReturn" | "minWinRate"; value: string; labelKo: string }> = [];
  const captureAll = (patterns: RegExp[], source = objective): string[] => {
    const values: string[] = [];
    for (const pattern of patterns) {
      const flags = pattern.flags.includes("g") ? pattern.flags : `${pattern.flags}g`;
      for (const match of source.matchAll(new RegExp(pattern.source, flags))) {
        if (match[1]) values.push(match[1]);
      }
    }
    return values;
  };
  const strictestCapture = (
    patterns: RegExp[],
    direction: "min" | "max",
    parse: (value: string) => number = Number,
    source = objective,
  ): string | null => {
    let selected: string | null = null;
    let selectedNumber: number | null = null;
    for (const value of captureAll(patterns, source)) {
      const number = parse(value);
      if (!Number.isFinite(number)) continue;
      if (
        selectedNumber == null ||
        (direction === "min" ? number < selectedNumber : number > selectedNumber)
      ) {
        selected = value;
        selectedNumber = number;
      }
    }
    return selected;
  };

  const maxMdd = hasAmbiguousSignedDrawdownBound(objective) ? null : strictestCapture([
    /(?:maximum|max\.?|최대\s*)\s*(?:drawdown|MDD|낙폭)\s*(?:<=|≤|under|below)\s*(\d+(?:\.\d+)?)\s*%/i,
    /(?:최대\s*(?:낙폭|MDD)|maximum\s*(?:drawdown|MDD)|max\.?\s*(?:drawdown|MDD))\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%/i,
    /(?:최대\s*)?(?:낙폭|MDD|drawdown)[^\d\n]{0,20}(\d+(?:\.\d+)?)\s*%\s*(?:이하|미만|under|below|at most|<=|≤)/i,
    /(\d+(?:\.\d+)?)\s*%\s*(?:이하|미만|under|below|at most)[^\n]{0,24}(?:최대\s*)?(?:낙폭|MDD|drawdown)/i,
    /(?:낙폭|MDD|drawdown)[^\d\n]{0,32}(?:should\s+not\s+exceed|must\s+not\s+exceed|not\s+exceed|no\s+more\s+than|is\s+at\s+most)\s*(\d+(?:\.\d+)?)\s*%/i,
    /(?:limit|cap)\s+(?:the\s+)?(?:drawdown|MDD)\s+(?:to|at)\s*(\d+(?:\.\d+)?)\s*%/i,
    /(?:낙폭|MDD|drawdown)[^\d\n]{0,16}(\d+(?:\.\d+)?)\s*%\s*(?:를\s*)?(?:넘지\s*않(?:게|도록|는)|초과하지\s*않(?:게|도록|는)|초과할\s*수\s*없(?:게|도록))/i,
    /(\d+(?:\.\d+)?)\s*%\s*(?:를\s*)?(?:넘지\s*않(?:게|도록|는)|초과하지\s*않(?:게|도록|는))[^\n]{0,24}(?:낙폭|MDD|drawdown)/i,
  ], "min");
  if (maxMdd) constraints.push({ key: "maxMdd", value: maxMdd, labelKo: `최대 낙폭 ${maxMdd}%` });

  const minTradeCount = strictestCapture([
    /(?:(?:minimum|min\.?)\s*)?(?:trade\s*count|number\s+of\s+trades?|trades?)\s*(?:>=|≥|at\s+least)\s*(\d+)/i,
    /(?:minimum|min\.?)\s*(\d+|한|하나|두|둘|세|셋|네|넷|다섯|여섯|일곱|여덟|아홉|열)\s*trades?/i,
    /최소\s*(\d+|한|하나|두|둘|세|셋|네|넷|다섯|여섯|일곱|여덟|아홉|열)\s*(?:회|건)?\s*거래/i,
    /(?:최소\s*거래(?:\s*횟수)?|거래\s*횟수\s*최소|minimum\s*(?:number\s+of\s*)?trades?|minimum\s+trade\s+count|min\.?\s*trades?)\s*[:=]?\s*(\d+|한|하나|두|둘|세|셋|네|넷|다섯|여섯|일곱|여덟|아홉|열)/i,
    /(?:no\s+fewer\s+than|not\s+less\s+than|at\s+least)\s*(\d+)\s*trades?/i,
    /(?:거래|거래\s*횟수)[^\d\n]{0,16}(\d+)\s*(?:회|건)?\s*(?:보다\s*)?(?:적지\s*않게|미만이\s*아니(?:게|도록)|이상이어야)/i,
    /(?:최소\s*거래\s*)?(\d+)\s*(?:회|건|trades?)\s*(?:이상|at least|or more)/i,
  ], "max", (value) => /^\d+$/.test(value) ? Number(value) : KOREAN_COUNT_VALUES[value] ?? NaN);
  if (minTradeCount) {
    const value = /^\d+$/.test(minTradeCount)
      ? minTradeCount
      : KOREAN_COUNT_VALUES[minTradeCount]?.toString();
    if (value) constraints.push({ key: "minTradeCount", value, labelKo: `최소 거래 ${value}회` });
  }

  const minTotalReturn = strictestCapture([
    /(?:최소\s*(?:수익률|총수익)|minimum\s*(?:total\s*)?return|min\.?\s*(?:total\s*)?return)\s*[:=]?\s*(?:of\s*)?([+-]?\d+(?:\.\d+)?)\s*%/i,
    /(?:최소\s*)?(?:수익률|총수익|return|total return)[^\d\n+-]{0,20}([+-]?\d+(?:\.\d+)?)\s*%\s*(?:이상|초과|at least|above|over|>=|≥)/i,
    /([+-]?\d+(?:\.\d+)?)\s*%\s*(?:이상|초과|at least|above|over|>=|≥)[^\n]{0,24}(?:최소\s*)?(?:수익률|총수익|return|total return)/i,
    /(?:return|total\s+return)[^\d\n]{0,24}(?:must\s+be\s+)?(?:at\s+least|no\s+less\s+than|not\s+less\s+than|must\s+exceed|should\s+exceed)\s*([+-]?\d+(?:\.\d+)?)\s*%/i,
    /(?:수익률|총수익)[^\d\n+-]{0,16}([+-]?\d+(?:\.\d+)?)\s*%\s*(?:보다\s*)?(?:낮지\s*않(?:게|도록|는)|밑돌지\s*않(?:게|도록|는)|미달하지\s*않(?:게|도록|는)|넘어야|초과해야)/i,
    /(?:return|total\s+return)\s*(?:>=|≥)\s*([+-]?\d+(?:\.\d+)?)\s*%/i,
  ], "max", Number, removePeriodSpecificReturnClauses(objective));
  if (minTotalReturn) constraints.push({ key: "minTotalReturn", value: minTotalReturn, labelKo: `최소 수익률 ${minTotalReturn}%` });
  const minWinRate = strictestCapture([
    /(?:(?:minimum|min\.?)\s*)?(?:win\s*rate|승률)\s*(?:>=|≥|at\s+least)\s*(\d+(?:\.\d+)?)\s*%/i,
    /(?:최소\s*승률|minimum\s*win\s*rate|min\.?\s*win\s*rate)\s*[:=]?\s*(\d+(?:\.\d+)?)\s*%/i,
    /(?:최소\s*)?(?:승률|win\s*rate)[^\d\n]{0,20}(\d+(?:\.\d+)?)\s*%\s*(?:이상|초과|at least|above|>=|≥)/i,
    /(\d+(?:\.\d+)?)\s*%\s*(?:이상|초과|at least|above|>=|≥)[^\n]{0,24}(?:최소\s*)?(?:승률|win\s*rate)/i,
    /(?:win\s*rate)[^\d\n]{0,24}(?:must\s+)?(?:exceed|be\s+at\s+least|not\s+below|no\s+less\s+than)\s*(\d+(?:\.\d+)?)\s*%/i,
    /(?:승률|win\s*rate)[^\d\n]{0,20}(\d+(?:\.\d+)?)\s*%\s*(?:를\s*)?(?:넘어야|초과해야|밑돌지\s*않(?:게|도록|는))/i,
  ], "max");
  if (minWinRate) constraints.push({ key: "minWinRate", value: minWinRate, labelKo: `최소 승률 ${minWinRate}%` });
  return constraints;
}

/** Market exclusions have no Search request contract and must block auto-planning. */
function detectExplicitMarketExclusion(objective: string, marketForms: string[]): boolean {
  const explicitMarkets = new Set(marketForms.map((symbol) => symbol.toUpperCase()));
  const marketToken = /\b([A-Z][A-Z0-9]{1,11}USDT|BTC|ETH|SOL|BNB|XRP|ADA|DOGE|AVAX|MATIC|DOT|LINK)\b/gi;
  return [...objective.matchAll(marketToken)].some((match) => {
    const token = match[1]?.toUpperCase();
    if (!token || !explicitMarkets.has(token)) return false;
    const start = match.index ?? 0;
    const before = objective.slice(Math.max(0, start - 48), start);
    const after = objective.slice(start + match[0].length, start + match[0].length + 36);
    const excludedBefore = /(?:^|[\s,;])(?:exclude|excluding|except(?:\s+for)?|avoid|avoiding|without|omit|no|not|instead\s+of|rather\s+than|do\s+not\s+(?:trade|use|include)|don't\s+(?:trade|use|include)|제외(?:하고|할)?|빼고|거래하지\s*말고|사용하지\s*말고|포함하지\s*말고)\s+(?:the\s+)?$/i.test(before);
    const excludedAfter = /^\s*(?:(?:는|은|를|을|이|가|만)\s*)?(?:제외(?:하고|하여|한)?|빼고|말고|대신|없이|피하고|회피(?:하고|하여)?|거래하지\s*말(?:고|아)|사용하지\s*말(?:고|아)|포함하지\s*말(?:고|아))/i.test(after) ||
      /^\s+(?:(?:is|are|should\s+be)\s+)?(?:excluded|not\s+(?:included|traded|used)|avoided|omitted)\b/i.test(after);
    return excludedBefore || excludedAfter;
  });
}

function unresolvedObjectiveConstraintTerms(
  objective: string | null | undefined,
  interpreted: readonly { key: string }[],
): string[] {
  if (!objective) return [];
  const supported = new Set(interpreted.map((constraint) => constraint.key));
  const rankingIntent = parseExplicitSearchRankingObjective(objective);
  let constraintObjective = objective;
  for (const phrase of rankingIntent.recognizedPhrases) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    constraintObjective = constraintObjective.replace(new RegExp(escaped, "gi"), " ");
  }
  const marketForms = extractExplicitSearchSymbols(objective).flatMap((symbol) => [
    symbol,
    symbol.replace(/USDT$/i, ""),
  ]);
  const hasExplicitMarketExclusion = detectExplicitMarketExclusion(objective, marketForms);
  const explicitBreakoutFamilyPhrase = /(?:변동성\s*돌파|\bvolatility\s+breakout\b)/gi;
  const unsupportedMetricConstraintObjective = constraintObjective.replace(explicitBreakoutFamilyPhrase, " ");
  const hasHardNumericBound = (term: RegExp, source = constraintObjective) => {
    const comparator = "(?:(?:maximum|minimum|max|min)\\b|(?:최대|최소|이상|초과|이하|미만|이내|넘지\\s*않(?:게|도록|는)|초과하지\\s*않(?:게|도록|는)|적지\\s*않(?:게|도록)|낮지\\s*않(?:게|도록)|넘어야|초과해야|at\\s+least|at\\s+most|above|below|under|less\\s+than|greater\\s+than|no\\s+more\\s+than|no\\s+fewer\\s+than|not\\s+less\\s+than|not\\s+below|not\\s+exceed|should\\s+not\\s+exceed|must\\s+not\\s+exceed|should\\s+exceed|must\\s+exceed|must\\s+be\\s+at\\s+least|should\\s+be\\s+at\\s+least|>=|<=|>|<|≥|≤))";
    const metricFirst = new RegExp(
      `(?:${term.source})[^\\n]{0,40}${comparator}\\s*\\d+(?:\\.\\d+)?`,
      "i",
    );
    const valueFirst = new RegExp(
      `[-+]?\\d+(?:\\.\\d+)?\\s*%?\\s*(?:를\\s*)?${comparator}[^\\n]{0,32}(?:${term.source})`,
      "i",
    );
    const metricValueBound = new RegExp(
      `(?:${term.source})[^\\d\\n]{0,24}[-+]?\\d+(?:\\.\\d+)?\\s*(?:%|회|건|번|배|x|trades?)?\\s*(?:를\\s*)?${comparator}`,
      "i",
    );
    const qualifierBeforeMetric = new RegExp(
      `(?:최대|최소|(?:maximum|minimum|max|min)\\b)[^\\n]{0,20}(?:${term.source})[^\\n]{0,16}\\d+(?:\\.\\d+)?\\s*(?:%|회|건|번|배|x|trades?)?`,
      "i",
    );
    const qualifierAmountBeforeMetric = new RegExp(
      `(?:최대|최소|maximum|minimum|max|min)\\s*\\d+(?:\\.\\d+)?\\s*(?:%|회|건|번|배|x|trades?)?[^\\n]{0,20}(?:${term.source})`,
      "i",
    );
    return metricFirst.test(source) || valueFirst.test(source) ||
      metricValueBound.test(source) || qualifierBeforeMetric.test(source) ||
      qualifierAmountBeforeMetric.test(source);
  };
  const unresolved: string[] = [];
  // These named strategy families are not represented by any canonical
  // Search space. Do not silently substitute the default Order Block/FVG
  // plan or reinterpret them as a superficially similar supported family.
  if (/(?:\bmean[ -]?(?:reversion|reverting)\b|평균\s*회귀|\bpairs?[ -]+trading\b|페어\s*트레이딩|\bstatistical[ -]+arbitrage\b|통계적\s*차익거래|\bmarket[ -]+making\b|마켓\s*메이킹|\bgrid[ -]+trading\b|그리드\s*트레이딩|\bmomentum[ -]+(?:trading|strategy)\b|모멘텀\s*(?:매매|전략|트레이딩))/i.test(objective)) {
    unresolved.push("지원하지 않는 전략 유형");
  }
  if (hasExplicitMarketExclusion) unresolved.push("시장 제외 조건");
  if (/(?:나스닥|\bnasdaq\b|코스피|\bkospi\b|금\s*현물|\bgold\b|미국\s*주식|\bstocks?\b)/i.test(objective)) {
    unresolved.push("지원하지 않는 시장");
  }
  if (hasAmbiguousSignedDrawdownBound(constraintObjective)) {
    unresolved.push("최대 낙폭 부호·방향 조건");
  }
  const hasPeriodSpecificReturnBound = hasHardNumericBound(PERIOD_SPECIFIC_RETURN_TERM);
  if (hasPeriodSpecificReturnBound) unresolved.push("기간별 수익률 조건");
  const durationUnit = "(?:시간|일|주|개월|달|h|hours?|hrs?|days?|weeks?|months?)";
  const explicitHoldingDuration = new RegExp(
    `(?:보유(?:\\s*(?:시간|기간))?|포지션(?:\\s*(?:유지|보유))?\\s*(?:시간|기간|한도)|holding\\s*(?:time|period)|position\\s*(?:holding\\s*)?(?:time|duration|period)|hold(?:ing)?\\s+duration)[^\\d\\n]{0,20}\\d+(?:\\.\\d+)?\\s*${durationUnit}|\\bhold(?:ing)?\\s+(?:(?:for|no\\s+more\\s+than|no\\s+longer\\s+than|at\\s+most|up\\s+to)\\s*)?\\d+(?:\\.\\d+)?\\s*${durationUnit}\\b|\\d+(?:\\.\\d+)?\\s*${durationUnit}[^\\d\\n]{0,16}(?:보유(?:\\s*(?:시간|기간))?|포지션(?:\\s*(?:유지|보유))?\\s*(?:시간|기간|한도)|holding\\s*(?:time|period)|position\\s*(?:holding\\s*)?(?:time|duration|period))`,
    "i",
  );
  const explicitHoldingBars = /(?:최대|max(?:imum)?|at\s+most|no\s+more\s+than)?[^\n]{0,16}(?:보유|holding|hold)[^\d\n]{0,20}\d+(?:\.\d+)?\s*(?:봉|bars?)|(?:hold(?:ing)?\s+(?:at\s+most|no\s+more\s+than)\s*\d+(?:\.\d+)?\s*bars?)/i;
  if (explicitHoldingDuration.test(objective) || explicitHoldingBars.test(objective)) {
    unresolved.push("보유 시간·기간 제한 조건");
  }
  const metricGates: Array<{ key: string; term: RegExp; label: string }> = [
    { key: "maxMdd", term: /(?:MDD|낙폭|drawdown)/i, label: "최대 낙폭 조건" },
    {
      key: "minTradeCount",
      term: /(?:최소\s*(?:거래|\d+\s*(?:회|건)?\s*거래)|거래\s*횟수|trade\s*count|(?:minimum|min\.?)\s*(?:number\s+of\s*)?trades?)/i,
      label: "최소 거래 조건",
    },
    { key: "minTotalReturn", term: /(?:수익률|총수익|total\s+return|return)/i, label: "최소 수익률 조건" },
    { key: "minWinRate", term: /(?:승률|win\s*rate)/i, label: "최소 승률 조건" },
  ];
  const hasMaximumTradeCountBound = /(?:최대\s*(?:거래(?!\s*당)(?:\s*횟수)?|trades?)|maximum\s*(?:(?:number\s+of\s*)?trades?|trade\s+count)|max\.?\s*trades?)[^\d\n]{0,20}\d+(?:\.\d+)?\s*(?:회|건|trades?)?/i.test(objective);
  for (const metric of metricGates) {
    if (metric.key === "minTradeCount" && hasMaximumTradeCountBound) continue;
    if (metric.key === "minTotalReturn" && hasPeriodSpecificReturnBound) continue;
    if (!supported.has(metric.key) && hasHardNumericBound(metric.term)) unresolved.push(metric.label);
  }
  const unsupportedMetrics: Array<{ term: RegExp; label: string }> = [
    { term: /(?:변동성|volatility)/i, label: "변동성 한도 조건" },
    { term: /\bbeta\b|베타/i, label: "베타 한도 조건" },
    { term: /\bcorrelation\b|상관(?:관계)?/i, label: "상관관계 한도 조건" },
    { term: /\b(?:C?VaR|value\s+at\s+risk|expected\s+shortfall)\b|위험가치|꼬리손실/i, label: "꼬리 손실 한도 조건" },
    { term: /risk[\s/-]*reward(?:\s+ratio)?|risk[\s/-]*return\s+ratio|손익비/i, label: "손익비 조건" },
    { term: /\bexposure\b|(?:자산|포트폴리오)\s*노출/i, label: "자산 노출 한도 조건" },
    { term: /(?:샤프(?:\s*비율)?|sharpe(?:\s*ratio)?)/i, label: "샤프 비율 조건" },
    { term: /(?:수익계수|profit\s*factor)/i, label: "수익계수 조건" },
    { term: /(?:소르티노(?:\s*비율)?|sortino(?:\s*ratio)?)/i, label: "소르티노 비율 조건" },
    { term: /(?:칼마(?:\s*비율)?|calmar(?:\s*ratio)?)/i, label: "칼마 비율 조건" },
    { term: /(?:연속\s*(?:손실|패배)|consecutive\s+(?:losses?|losing\s+trades?)|loss(?:es)?\s+streak)/i, label: "연속 손실 한도 조건" },
    { term: /(?:(?:포지션|position)\s*(?:크기|규모|비중|size|sizing)|allocation|capital\s+allocation)/i, label: "포지션 규모 조건" },
    { term: /(?:손절(?:폭|비율|가격)?|stop\s*loss|stoploss)/i, label: "손절 기준 조건" },
    { term: /(?:익절(?:폭|목표|가격)?|take\s*profit|takeprofit)/i, label: "익절 기준 조건" },
  ];
  for (const metric of unsupportedMetrics) {
    if (hasHardNumericBound(metric.term, unsupportedMetricConstraintObjective)) unresolved.push(metric.label);
  }
  const explicitOptimizationIntent = /(?:\b(?:maximize|optimise|optimize|highest|greatest|best|improve|increase|minimize|lowest|reduce)\b|극대화|극소화|최대화|최소화|최고|가장\s*(?:높|낮|좋)|높이(?:기|는)|낮추(?:기|는)|개선)/i;
  let optimizationRemainder = objective;
  for (const phrase of rankingIntent.recognizedPhrases) {
    const escaped = phrase.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    optimizationRemainder = optimizationRemainder.replace(
      new RegExp(escaped, "gi"),
      " ",
    );
  }
  optimizationRemainder = optimizationRemainder.replace(explicitBreakoutFamilyPhrase, " ");
  const koreanMaxSingleMetricIntent = /최대\s*(?:샤프(?:\s*비율)?|수익계수|소르티노(?:\s*비율)?|칼마(?:\s*비율)?|베타|상관(?:관계)?|변동성|위험가치|꼬리손실|손익비|노출)/i;
  for (const metric of unsupportedMetrics) {
    if (metric.term.test(optimizationRemainder) && (explicitOptimizationIntent.test(optimizationRemainder) || koreanMaxSingleMetricIntent.test(optimizationRemainder))) {
      unresolved.push(`최적화 목표 미지원: ${metric.label}`);
    }
  }
  // Reject ranking language that is not represented by the persisted objective
  // contract. Supported single-metric intents have already been removed above.
  const compositeOnlyOptimizationMetrics: Array<{ term: RegExp; label: string }> = [
    { term: /(?:수익률|총수익|total\s+return|return)/i, label: "수익률 순위 기준" },
    { term: /(?:MDD|낙폭|drawdown)/i, label: "낙폭 순위 기준" },
    { term: /(?:승률|win\s*rate)/i, label: "승률 순위 기준" },
    { term: /(?:거래\s*(?:횟수|빈도)|trade\s*(?:count|frequency)|number\s+of\s+trades?)/i, label: "거래 수 순위 기준" },
  ];
  for (const metric of compositeOnlyOptimizationMetrics) {
    if (metric.term.test(optimizationRemainder) && explicitOptimizationIntent.test(optimizationRemainder)) {
      unresolved.push(`최적화 목표 미지원: ${metric.label}`);
    }
  }
  if (rankingIntent.ambiguous) {
    unresolved.push("서로 다른 복수 순위 최적화 목표");
  }
  const lowTradeFrequencyObjective = /(?:거래\s*빈도|trade\s*frequency|trade\s*count)/i.test(objective) &&
    /(?:낮|적은|최소|low|few|lowest|least|minimize|reduce)/i.test(objective);
  if (lowTradeFrequencyObjective) unresolved.push("낮은 거래 빈도 최적화 목표 미지원");
  const perTradeRiskTerm = /(?:(?:거래|매매|포지션)\s*당\s*(?:위험|리스크)|(?:risk|리스크)\s*(?:per|\/)\s*(?:trade|position)|(?:trade|position)\s+(?:risk|risks?))/i;
  const perTradeRiskLimitPatterns = [
    /(?:risk|리스크|위험)[^\n]{0,36}\d+(?:\.\d+)?\s*%[^\n]{0,20}(?:per\s+trade|per\s+position|거래당|매매당|포지션당)/i,
    /(?:risk|리스크|위험)[^\n]{0,36}(?:최대|이하|미만|maximum|max(?:imum)?|at\s+most|no\s+more\s+than|제한|한도)[^\n]{0,16}\d+(?:\.\d+)?\s*%[^\n]{0,20}(?:per\s+trade|per\s+position|거래당|매매당|포지션당)/i,
    new RegExp(
      `${perTradeRiskTerm.source}[^\\n]{0,48}\\d+(?:\\.\\d+)?\\s*%`,
      "i",
    ),
    new RegExp(
      `\\d+(?:\\.\\d+)?\\s*%[^\\n]{0,32}${perTradeRiskTerm.source}`,
      "i",
    ),
    new RegExp(
      `${perTradeRiskTerm.source}[^\\n]{0,24}(?:최대|이하|미만|maximum|max(?:imum)?|at\\s+most|no\\s+more\\s+than|<=|≤)\\s*\\d+(?:\\.\\d+)?\\s*%?`,
      "i",
    ),
    new RegExp(
      `(?:최대|maximum|max(?:imum)?)[^\\n]{0,12}${perTradeRiskTerm.source}[^\\n]{0,16}\\d+(?:\\.\\d+)?\\s*%?`,
      "i",
    ),
    new RegExp(
      `(?:최대|maximum|max(?:imum)?)\\s*\\d+(?:\\.\\d+)?\\s*%?[^\\n]{0,20}${perTradeRiskTerm.source}`,
      "i",
    ),
    new RegExp(
      `${perTradeRiskTerm.source}[^\\n]{0,36}\\d+(?:\\.\\d+)?\\s*%?[^\\n]{0,12}(?:제한|한도|limit|cap)`,
      "i",
    ),
    new RegExp(
      `(?:제한|한도|limit|cap)[^\\n]{0,20}${perTradeRiskTerm.source}[^\\n]{0,20}\\d+(?:\\.\\d+)?\\s*%?`,
      "i",
    ),
    new RegExp(
      `\\d+(?:\\.\\d+)?\\s*%?\\s*(?:이하|미만|at\\s+most|no\\s+more\\s+than|<=|≤)[^\\n]{0,24}${perTradeRiskTerm.source}`,
      "i",
    ),
  ];
  if (perTradeRiskLimitPatterns.some((pattern) => pattern.test(objective))) {
    unresolved.push("거래당 위험 한도 조건");
  }
  const directionalOnlyPatterns = [
    /(?:롱(?:\s*(?:포지션|전략))?\s*(?:만|전용)|\blong[\s-]*only\b|\bno\s+short(?:ing)?\b|\bshorts?\s+(?:are\s+)?(?:not\s+allowed|prohibited)\b|공매도\s*(?:를\s*)?(?:금지|하지\s*말)|숏\s*(?:은\s*)?(?:제외|금지)|숏\s*없이)/i,
    /(?:숏(?:\s*(?:포지션|전략))?\s*(?:만|전용)|\bshort[\s-]*only\b|\bno\s+long(?:ing)?\b|\blongs?\s+(?:are\s+)?(?:not\s+allowed|prohibited)\b|롱\s*(?:은\s*)?(?:제외|금지)|롱\s*없이)/i,
  ];
  if (directionalOnlyPatterns.some((pattern) => pattern.test(objective))) {
    unresolved.push("방향 제한 조건");
  }
  const accountAllocationLimit = objective
    .split(/[\n,;，；]+|(?<!\d)[.!?。]+(?!\d)/)
    .some((clause) =>
      /(?:계좌(?:\s*(?:잔고|자산))?|잔고|자본|equity|account\s+balance|capital)/i.test(clause) &&
      /(?:사용|투입|배분|할당|운용|투자|포지션|allocation|use|deploy|allocate|exposure)/i.test(clause) &&
      /\d+(?:\.\d+)?\s*%/.test(clause),
    );
  if (accountAllocationLimit) unresolved.push("계좌 자본 사용 비율 조건");
  const calendarOrEventTradeFilter =
    (/(?:weekend|weekends|weekday|weekdays|주말|평일|holiday|공휴일)/i.test(objective) &&
      /(?:only|avoid|exclude|no\s+trad|not\s+trad|금지|제외|않|없이|거래하지)/i.test(objective)) ||
    (/(?:news|earnings|economic\s+event|뉴스|실적\s*발표|경제\s*지표|이벤트)/i.test(objective) &&
      /(?:avoid|exclude|no\s+trad|not\s+trad|around|during|금지|제외|피하|회피|거래하지)/i.test(objective));
  if (calendarOrEventTradeFilter) unresolved.push("거래 시간·이벤트 필터 조건");
  const dailyTradeLimit = /(?:(?:최대|max(?:imum)?|at\s+most|no\s+more\s+than)\s*\d+(?:\.\d+)?\s*(?:회|건|trades?)\s*(?:per\s+day|daily|하루|일일)|(?:하루|일일|per\s+day|daily)[^\n]{0,20}(?:최대|max(?:imum)?|at\s+most|no\s+more\s+than)[^\d\n]{0,12}\d+(?:\.\d+)?\s*(?:회|건|trades?)|(?:하루|일일)[^\n]{0,20}\d+(?:\.\d+)?\s*(?:회|건)\s*(?:이하|미만|at\s+most|below|under))/i;
  if (dailyTradeLimit.test(objective)) unresolved.push("일일 거래 횟수 상한 조건");
  const concurrentPositionLimit = /(?:\b(?:maximum|max(?:imum)?|at\s+most|no\s+more\s+than)\s*\d+(?:\.\d+)?\s*(?:open\s+)?positions?\b|\b\d+(?:\.\d+)?\s*(?:open\s+)?positions?\s*(?:at\s+once|maximum|max(?:imum)?|limit)\b|동시(?:에)?\s*(?:보유\s*)?(?:포지션|position)[^\d\n]{0,12}(?:최대|max|이하|한도)\s*\d+(?:\.\d+)?|(?:최대|max)\s*\d+(?:\.\d+)?\s*(?:개\s*)?(?:동시\s*)?(?:보유\s*)?(?:포지션|positions?))/i;
  if (concurrentPositionLimit.test(objective)) unresolved.push("동시 포지션 한도 조건");
  const dailyLossLimit = /(?:(?:최대|max(?:imum)?)[^\n]{0,16}(?:하루|일일|daily)[^\n]{0,16}(?:손실|loss)|(?:하루|일일|daily)[^\n]{0,16}(?:최대|max(?:imum)?)[^\n]{0,16}(?:손실|loss)|(?:하루|일일|daily)[^\n]{0,16}(?:손실|loss)[^\n]{0,16}(?:최대|max(?:imum)?|제한|한도|limit|이하|미만|at\s+most|must\s+not\s+exceed|should\s+not\s+exceed|not\s+exceed|must\s+be\s+at\s+most|<=|≤))[^\d\n]{0,12}\d+(?:\.\d+)?\s*%/i.test(objective) ||
    /(?:하루|일일|daily)[^\n]{0,20}(?:손실|loss)[^\d\n]{0,12}\d+(?:\.\d+)?\s*%\s*(?:를\s*)?(?:넘지\s*않(?:게|도록|는)|초과하지\s*않(?:게|도록|는)|must\s+not\s+exceed|should\s+not\s+exceed|not\s+exceed|must\s+not\s+be\s+above)/i.test(objective);
  if (dailyLossLimit) unresolved.push("일일 손실 한도 조건");
  if (/(?:손절(?:폭|비율|가격)?|stop\s*loss|stoploss)[^\d\n]{0,20}\d+(?:\.\d+)?\s*(?:%|ATR|배|x)|\d+(?:\.\d+)?\s*(?:%|ATR|배|x)[^\d\n]{0,20}(?:손절(?:폭|비율|가격)?|stop\s*loss|stoploss)/i.test(objective)) {
    unresolved.push("손절 기준 조건");
  }
  if (/(?:익절(?:폭|목표|가격)?|take\s*profit|takeprofit)[^\d\n]{0,20}\d+(?:\.\d+)?\s*(?:%|ATR|배|x)|\d+(?:\.\d+)?\s*(?:%|ATR|배|x)[^\d\n]{0,20}(?:익절(?:폭|목표|가격)?|take\s*profit|takeprofit)/i.test(objective)) {
    unresolved.push("익절 기준 조건");
  }
  const unsupportedDirectionalBounds: Array<{ label: string; patterns: RegExp[] }> = [
    {
      label: "최대 수익률 상한 조건",
      patterns: [
        /(?:최대\s*(?:수익률|총수익)|maximum\s*(?:total\s*)?return|max\.?\s*(?:total\s*)?return)[^\d\n]{0,20}\d+(?:\.\d+)?\s*%/i,
        /(?:수익률|총수익|total\s+return|return)[^\d\n]{0,20}\d+(?:\.\d+)?\s*%\s*(?:이하|미만|at\s+most|below|under|<=|≤)/i,
        /\d+(?:\.\d+)?\s*%\s*(?:이하|미만|at\s+most|below|under|<=|≤)[^\n,，;；.!?。]{0,24}(?:수익률|총수익|total\s+return|return)/i,
      ],
    },
    {
      label: "최소 낙폭 하한 조건",
      patterns: [
        /(?:최소\s*(?:낙폭|MDD)|minimum\s*(?:drawdown|MDD)|min\.?\s*(?:drawdown|MDD))[^\d\n]{0,20}\d+(?:\.\d+)?\s*%/i,
        /(?:낙폭|MDD|drawdown)[^\d\n]{0,20}\d+(?:\.\d+)?\s*%\s*(?:이상|초과|at\s+least|above|over|>=|≥)/i,
        /\d+(?:\.\d+)?\s*%\s*(?:이상|초과|at\s+least|above|over|>=|≥)[^\n,，;；.!?。]{0,24}(?:낙폭|MDD|drawdown)/i,
      ],
    },
    {
      label: "최대 거래 횟수 상한 조건",
      patterns: [
        /(?:최대\s*(?:거래(?!\s*당)(?:\s*횟수)?|trades?)|maximum\s*(?:number\s+of\s*)?trades?|max\.?\s*trades?)[^\d\n]{0,20}\d+(?:\.\d+)?\s*(?:회|건|trades?)?/i,
        /\d+(?:\.\d+)?\s*(?:회|건|trades?)\s*(?:이하|미만|at\s+most|below|under|<=|≤)[^\n,，;；.!?。]{0,24}(?:거래|trades?)/i,
      ],
    },
    {
      label: "최대 승률 상한 조건",
      patterns: [
        /(?:최대\s*승률|maximum\s*win\s*rate|max\.?\s*win\s*rate)[^\d\n]{0,20}\d+(?:\.\d+)?\s*%/i,
        /(?:승률|win\s*rate)[^\d\n]{0,20}\d+(?:\.\d+)?\s*%\s*(?:이하|미만|at\s+most|below|under|<=|≤)/i,
        /\d+(?:\.\d+)?\s*%\s*(?:이하|미만|at\s+most|below|under|<=|≤)[^\n,，;；.!?。]{0,24}(?:승률|win\s*rate)/i,
      ],
    },
    {
      label: "연속 손실 한도 조건",
      patterns: [
        /(?:최대|max(?:imum)?|max\.?)\s*(?:연속\s*(?:손실|패배)|consecutive\s+(?:losses?|losing\s+trades?)|loss(?:es)?\s+streak)[^\d\n]{0,24}\d+(?:\.\d+)?\s*(?:회|번|건|trades?)?/i,
      ],
    },
  ];
  for (const bound of unsupportedDirectionalBounds) {
    if (bound.label === "최대 거래 횟수 상한 조건" && dailyTradeLimit.test(objective)) continue;
    if (bound.patterns.some((pattern) => pattern.test(objective))) unresolved.push(bound.label);
  }
  if (resolveObjectiveLeverage(objective).unresolved) unresolved.push("레버리지 조건");
  return [...new Set(unresolved)];
}

/** Apply only unambiguous leverage requests that map exactly to Search's saved policy. */
function resolveObjectiveLeverage(objective: string | null | undefined): {
  setting: ObjectiveLeverageSetting | null;
  unresolved: boolean;
} {
  if (!objective || !/(?:레버리지|\bleverage\b)/i.test(objective)) {
    return { setting: null, unresolved: false };
  }
  const noLeverage = /(?:무레버리지|레버리지\s*(?:없이|사용하지\s*않고|사용\s*안\s*함|미사용)|\b(?:no|without)\s+leverage\b|\bunleveraged\b)/i.test(objective);
  const automatic = /(?:자동\s*레버리지|레버리지\s*자동|\bautomatic\s+leverage\b)/i.test(objective);
  const modeCount = Number(noLeverage) + Number(automatic);
  if (modeCount > 1) return { setting: null, unresolved: true };
  if (noLeverage) {
    if (/\d+(?:\.\d+)?\s*(?:배|x)/i.test(objective)) return { setting: null, unresolved: true };
    return {
      setting: {
        mode: "disabled", fixed: null, min: 1, max: 1,
        valueKo: "레버리지 사용 안 함",
        reasonKo: "사용자가 레버리지를 사용하지 않도록 요청해 Search 레버리지 정책을 비활성화했습니다.",
      },
      unresolved: false,
    };
  }
  if (automatic) {
    if (/\d+(?:\.\d+)?\s*(?:배|x)/i.test(objective)) return { setting: null, unresolved: true };
    return {
      setting: {
        mode: "automatic", fixed: null, min: 1, max: 5,
        valueKo: "자동 레버리지 (기본 범위 1~5배)",
        reasonKo: "사용자가 자동 레버리지를 요청해 Search의 자동 레버리지 정책을 적용했습니다.",
      },
      unresolved: false,
    };
  }

  // Multiple explicit multipliers can express intersecting or conflicting
  // bounds. Do not silently select one unless the whole request is a single
  // supported range token (for example, "2~4배").
  const leverageMultipliers = objective.match(/\d+(?:\.\d+)?\s*(?:배|x)/gi) ?? [];
  if (leverageMultipliers.length > 1) return { setting: null, unresolved: true };

  const range = objective.match(/(\d+(?:\.\d+)?)\s*(?:~|–|부터|to)\s*(\d+(?:\.\d+)?)\s*(?:배|x)(?:\s*(?:레버리지|leverage))?|(?:레버리지|leverage)\s*(\d+(?:\.\d+)?)\s*(?:~|–|부터|to)\s*(\d+(?:\.\d+)?)\s*(?:배|x)/i);
  if (range) {
    const min = Number(range[1] ?? range[3]);
    const max = Number(range[2] ?? range[4]);
    if (Number.isFinite(min) && Number.isFinite(max) && min >= 1 && max >= min && max <= 100) {
      return {
        setting: {
          mode: "range", fixed: null, min, max,
          valueKo: `레버리지 범위 ${min}~${max}배`,
          reasonKo: "사용자가 지정한 레버리지 범위를 Search 후보 탐색 범위에 적용했습니다.",
        },
        unresolved: false,
      };
    }
  }

  const maximum = objective.match(/(?:레버리지|leverage)[^\n]{0,24}(?:최대|이하|미만|max(?:imum)?|at\s+most|no\s+more\s+than)\s*(\d+(?:\.\d+)?)\s*(?:배|x)|(?:최대|max(?:imum)?|at\s+most|no\s+more\s+than)\s*(\d+(?:\.\d+)?)\s*(?:배|x)[^\n]{0,24}(?:레버리지|leverage)|(?:레버리지|leverage)[^\n]{0,24}(\d+(?:\.\d+)?)\s*(?:배|x)\s*(?:이하|미만|maximum|max)|(\d+(?:\.\d+)?)\s*(?:배|x)\s*(?:이하|미만|maximum|max)[^\n]{0,24}(?:레버리지|leverage)|\b(\d+(?:\.\d+)?)\s*x\s+(?:leverage\s+)?(?:maximum|max)\b|(?:최대|max(?:imum)?|at\s+most|no\s+more\s+than)\s*(?:레버리지|leverage)[^\n]{0,16}(\d+(?:\.\d+)?)\s*(?:배|x)/i);
  if (maximum) {
    const max = Number(maximum[1] ?? maximum[2] ?? maximum[3] ?? maximum[4] ?? maximum[5] ?? maximum[6]);
    if (/(?:고정|fixed)/i.test(objective)) return { setting: null, unresolved: true };
    if (Number.isFinite(max) && max >= 1 && max <= 100) {
      return {
        setting: {
          mode: "range", fixed: null, min: 1, max,
          valueKo: `최대 레버리지 ${max}배`,
          reasonKo: "사용자가 지정한 최대 레버리지 이하로 Search 후보 범위를 제한했습니다.",
        },
        unresolved: false,
      };
    }
  }

  const fixed = objective.match(/(?:고정|fixed)[^\n]{0,20}(?:레버리지|leverage)[^\n]{0,20}(\d+(?:\.\d+)?)\s*(?:배|x)|(?:레버리지|leverage)[^\n]{0,20}(\d+(?:\.\d+)?)\s*(?:배|x)[^\n]{0,20}(?:고정|fixed)|\b(\d+(?:\.\d+)?)\s*x\s+(?:fixed\s+)?leverage\b|(?:레버리지\s*)?(\d+(?:\.\d+)?)\s*배\s*레버리지\b/i);
  if (fixed) {
    const value = Number(fixed[1] ?? fixed[2] ?? fixed[3] ?? fixed[4]);
    if (Number.isFinite(value) && value >= 1 && value <= 100) {
      return {
        setting: {
          mode: "fixed", fixed: value, min: value, max: value,
          valueKo: `고정 레버리지 ${value}배`,
          reasonKo: "사용자가 지정한 레버리지 배수를 고정 Search 설정에 적용했습니다.",
        },
        unresolved: false,
      };
    }
  }
  return { setting: null, unresolved: true };
}

const FEE_ROLE_QUALIFIER = /(?:메이커|테이커|지정가|시장가|\bmaker\b|\btaker\b)/i;

function feeRoleQualified(objective: string, matchIndex: number, matchLength: number): boolean {
  const start = Math.max(0, matchIndex - 32);
  const end = Math.min(objective.length, matchIndex + matchLength + 32);
  return FEE_ROLE_QUALIFIER.test(objective.slice(start, end));
}

const EXPLICIT_COST_APPLICATION = "(?:적용|계산|가정|반영|appl(?:y|ied)|calculat(?:e|ed)|assum(?:e|ed)|reflect(?:ed)?|us(?:e|ed))";
const EXPLICIT_COST_APPLICATION_EN = "(?:\\bappl(?:y|ied)\\b|\\bcalculat(?:e|ed)\\b|\\bassum(?:e|ed)\\b|\\breflect(?:ed)?\\b|\\bus(?:e|ed)\\b)";
const COST_TERM_RATE_SEPARATOR = "(?:\\s*(?:(?:is|at|of)|[:=])?\\s*|(?:이|가|은|는|을|를)?\\s*)";

/** Map only an explicitly stated, percentage-based cost model assumption. */
function explicitCostAssumptions(objective: string | null | undefined): ExplicitCostAssumption[] {
  if (!objective) return [];
  const specs: Array<{
    key: ExplicitCostAssumption["key"];
    patterns: RegExp[];
  }> = [
    {
      key: "feeRate",
      patterns: [
        new RegExp(`(?:수수료(?:율)?|commission(?:\\s*rate)?|fee(?:s|\\s*rate)?)${COST_TERM_RATE_SEPARATOR}(\\d+(?:\\.\\d+)?)\\s*%(?=(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION})`, "i"),
        new RegExp(`${EXPLICIT_COST_APPLICATION_EN}(?:[^.!?;\\n]|\\.\\d){0,80}(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*%\\s*(?:commission(?:\\s*rate)?|fee(?:s|\\s*rate)?)\\b`, "i"),
        new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*%\\s*(?:commission(?:\\s*rate)?|fee(?:s|\\s*rate)?)\\b(?=(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION})`, "i"),
      ],
    },
    {
      key: "slippageRate",
      patterns: [
        new RegExp(`(?:슬리피지(?:율)?|slippage(?:\\s*rate)?)${COST_TERM_RATE_SEPARATOR}(\\d+(?:\\.\\d+)?)\\s*%(?=(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION})`, "i"),
        new RegExp(`${EXPLICIT_COST_APPLICATION_EN}(?:[^.!?;\\n]|\\.\\d){0,80}(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*%\\s*slippage(?:\\s*rate)?\\b`, "i"),
        new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*%\\s*slippage(?:\\s*rate)?\\b(?=(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION})`, "i"),
      ],
    },
    {
      key: "spreadRate",
      patterns: [
        new RegExp(`(?:스프레드(?:율)?|spread(?:\\s*rate)?)${COST_TERM_RATE_SEPARATOR}(\\d+(?:\\.\\d+)?)\\s*%(?=(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION})`, "i"),
        new RegExp(`${EXPLICIT_COST_APPLICATION_EN}(?:[^.!?;\\n]|\\.\\d){0,80}(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*%\\s*spread(?:\\s*rate)?\\b`, "i"),
        new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*%\\s*spread(?:\\s*rate)?\\b(?=(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION})`, "i"),
      ],
    },
    {
      key: "fundingRate",
      patterns: [
        new RegExp(`(?:펀딩(?:비|률|율)?|funding(?:\\s*(?:rate|fee))?)${COST_TERM_RATE_SEPARATOR}(\\d+(?:\\.\\d+)?)\\s*%(?=(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION})`, "i"),
        new RegExp(`${EXPLICIT_COST_APPLICATION_EN}(?:[^.!?;\\n]|\\.\\d){0,80}(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*%\\s*funding(?:\\s*(?:rate|fee))?\\b`, "i"),
        new RegExp(`(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*%\\s*funding(?:\\s*(?:rate|fee))?\\b(?=(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION})`, "i"),
      ],
    },
  ];
  const assumptions: ExplicitCostAssumption[] = [];
  for (const spec of specs) {
    for (const pattern of spec.patterns) {
      const match = objective.match(pattern);
      const percent = match?.[1] ? Number(match[1]) : NaN;
      if (!Number.isFinite(percent) || percent < 0 || percent > 100) continue;
      if (
        spec.key === "feeRate" &&
        match?.index != null &&
        feeRoleQualified(objective, match.index, match[0].length)
      ) continue;
      assumptions.push({ key: spec.key, value: String(percent / 100), percent: String(percent) });
      break;
    }
  }
  return assumptions;
}

function unresolvedCostMentions(
  objective: string | null | undefined,
  assumptions: readonly ExplicitCostAssumption[],
): string[] {
  if (!objective) return [];
  const mentioned = new Set<string>();
  if (/(?:수수료|commission|\bfees?\b)/i.test(objective)) mentioned.add("feeRate");
  if (/(?:슬리피지|\bslippage\b)/i.test(objective)) mentioned.add("slippageRate");
  if (/(?:스프레드|\bspread\b)/i.test(objective)) mentioned.add("spreadRate");
  if (/(?:펀딩|\bfunding\b)/i.test(objective)) mentioned.add("funding");
  if (/(?:거래\s*비용|transaction\s*costs?)/i.test(objective)) mentioned.add("general");
  if (mentioned.size === 0) return [];

  const mapped = new Set(assumptions.map((assumption) => assumption.key));
  const incompleteOrConflicting = new Set<string>();
  const rateMentions: Array<{
    key: ExplicitCostAssumption["key"];
    term: RegExp;
    label: string;
  }> = [
    { key: "feeRate", term: /(?:수수료(?:율)?|\bcommission(?:\s*rate)?\b|\b(?:fees?|fee\s*rate)\b)/gi, label: "수수료" },
    { key: "slippageRate", term: /(?:슬리피지(?:율)?|\bslippage(?:\s*rate)?\b)/gi, label: "슬리피지" },
    { key: "spreadRate", term: /(?:스프레드(?:율)?|\bspread(?:\s*rate)?\b)/gi, label: "스프레드" },
    { key: "fundingRate", term: /(?:펀딩(?:비|률|율)?|\bfunding(?:\s*(?:rate|fee))?\b)/gi, label: "펀딩 비용" },
  ];
  for (const spec of rateMentions) {
    const occurrences = [...objective.matchAll(spec.term)];
    if (occurrences.length === 0) continue;
    const parsedValues: number[] = [];
    let hasUnmappedOccurrence = false;
    for (const occurrence of occurrences) {
      const after = objective
        .slice((occurrence.index ?? 0) + occurrence[0].length)
        .split("\n", 1)[0]!
        .slice(0, 48);
      const explicitAfter = after.match(new RegExp(`^${COST_TERM_RATE_SEPARATOR}(\\d+(?:\\.\\d+)?)\\s*%(?=(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION})`, "i"));
      const before = objective
        .slice(Math.max(0, (occurrence.index ?? 0) - 96), occurrence.index ?? 0);
      const explicitApplicationBefore = before.match(new RegExp(`${EXPLICIT_COST_APPLICATION_EN}(?:[^.!?;\\n]|\\.\\d){0,72}(?<![\\d.])(\\d+(?:\\.\\d+)?)\\s*%\\s*[^\\d.!?;\\n]{0,20}$`, "i"));
      const explicitBeforeRate = before.match(/(?<![\d.])(\d+(?:\.\d+)?)\s*%\s*$/);
      const applicationAfterTerm = new RegExp(`^(?:[^.!?;\\n]|\\.\\d){0,64}${EXPLICIT_COST_APPLICATION}`, "i").test(after);
      const explicit = explicitAfter ?? explicitApplicationBefore ?? (applicationAfterTerm ? explicitBeforeRate : null);
      const percent = explicit?.[1] == null ? NaN : Number(explicit[1]);
      const roleQualified = spec.key === "feeRate" && feeRoleQualified(
        objective,
        occurrence.index ?? 0,
        occurrence[0].length,
      );
      if (roleQualified || !Number.isFinite(percent) || percent < 0 || percent > 100) {
        hasUnmappedOccurrence = true;
      } else {
        parsedValues.push(Number((percent / 100).toFixed(12)));
      }
    }
    if (hasUnmappedOccurrence || new Set(parsedValues).size > 1 || !mapped.has(spec.key)) {
      incompleteOrConflicting.add(spec.label);
    }
  }
  const labels: Record<string, string> = {
    feeRate: "수수료",
    slippageRate: "슬리피지",
    spreadRate: "스프레드",
    funding: "펀딩 비용",
    general: "거래 비용 조건",
  };
  return [...mentioned]
    .filter((key) => {
      if (key === "general") return true;
      if (key === "funding") {
        return !mapped.has("fundingRate") || incompleteOrConflicting.has("펀딩 비용");
      }
      return !mapped.has(key as ExplicitCostAssumption["key"]) ||
        incompleteOrConflicting.has(labels[key] ?? "거래 비용 조건");
    })
    .map((key) => labels[key] ?? "거래 비용 조건");
}

function formatCostPercent(value: number): string {
  return `${Number((value * 100).toFixed(6)).toString()}%`;
}

function isUtcCalendarDate(value: string): boolean {
  const parsed = Date.parse(`${value}T00:00:00.000Z`);
  return Number.isFinite(parsed) && new Date(parsed).toISOString().slice(0, 10) === value;
}

/** Resolve exact ISO ranges and explicit recent/past day, week, month, or year counts. */
function explicitAnalysisPeriod(
  objective: string | null | undefined,
): ExplicitAnalysisPeriod | null {
  if (!objective) return null;
  const range = objective.match(
    /(\d{4}-\d{2}-\d{2})\s*(?:부터|~|–|to)\s*(\d{4}-\d{2}-\d{2})(?:\s*까지)?/i,
  );
  if (range?.[1] && range[2] && isUtcCalendarDate(range[1]) && isUtcCalendarDate(range[2])) {
    const todayUtc = new Date().toISOString().slice(0, 10);
    if (range[1] <= range[2] && range[2] <= todayUtc) {
      return { fromDate: range[1], toDate: range[2] };
    }
    return null;
  }

  const relative = objective.match(
    /(?:최근|지난|직전|past|last)\s*(\d+)\s*(일|days?|주|weeks?|개월|months?|년|years?)/i,
  );
  const quantity = relative?.[1] ? Number(relative[1]) : NaN;
  const unit = relative?.[2]?.toLowerCase();
  if (!Number.isInteger(quantity) || quantity < 1 || !unit) return null;

  const end = new Date();
  end.setUTCHours(0, 0, 0, 0);
  const toDate = end.toISOString().slice(0, 10);
  if (unit === "일" || unit === "day" || unit === "days") {
    if (quantity > 3_650) return null;
    end.setUTCDate(end.getUTCDate() - quantity);
  } else if (unit === "주" || unit === "week" || unit === "weeks") {
    if (quantity > 520) return null;
    end.setUTCDate(end.getUTCDate() - quantity * 7);
  } else {
    const months = unit === "개월" || unit === "month" || unit === "months"
      ? quantity
      : quantity * 12;
    if (months > 120) return null;
    const originalDay = end.getUTCDate();
    end.setUTCDate(1);
    end.setUTCMonth(end.getUTCMonth() - months);
    const lastTargetDay = new Date(Date.UTC(end.getUTCFullYear(), end.getUTCMonth() + 1, 0)).getUTCDate();
    end.setUTCDate(Math.min(originalDay, lastTargetDay));
  }
  return { fromDate: end.toISOString().slice(0, 10), toDate };
}

function unresolvedPeriodMentions(
  objective: string | null | undefined,
  period: ExplicitAnalysisPeriod | null,
): string[] {
  if (!objective || period) return [];
  const mentionsRelativePeriod = /(?:최근|지난|직전|past|last)\s*(?:\d+\s*(?:일|days?|주|weeks?|개월|months?|년|years?)|올해|지난해)/i.test(objective);
  const mentionsUnsupportedDataWindow = /(?:최대\s*)?\d+(?:\.\d+)?\s*(?:시간|hours?|hrs?)(?!\s*봉)\s*(?:단위\s*)?(?:데이터|캔들|봉|기간)/i.test(objective);
  const mentionsIsoDate = /\b\d{4}-\d{2}-\d{2}\b/.test(objective);
  const mentionsPartialDateRange = /\b\d{4}[-/]\d{1,2}\s*(?:to|through|~|–|부터)\s*\d{4}[-/]\d{1,2}\b/i.test(objective);
  const mentionsOtherDateRange = /(?:부터|~|–|\bto\b).*(?:까지|\bthrough\b)/i.test(objective) || /\bfrom\b[^\n]{0,32}\bto\b/i.test(objective);
  return mentionsRelativePeriod || mentionsUnsupportedDataWindow || mentionsIsoDate || mentionsPartialDateRange || mentionsOtherDateRange
    ? ["분석 기간 조건"]
    : [];
}

/** Search jobs have no per-job currency budget; do not confuse it with trading capital or fees. */
function hasExplicitResearchSpendLimit(objective: string | null | undefined): boolean {
  if (!objective) return false;
  const researchScope = /(?:연구|탐색|실험|리서치|research|search|experiment)/i;
  const spendTerms = /(?:비용|지출|예산|cost|spend|budget|compute|API\s+(?:usage|cost)|token\s+(?:usage|cost))/i;
  // Currency codes must be whole tokens. Without boundaries, `BTCUSDT 15m`
  // is misread as `USDT 15` and an unrelated mention of research costs then
  // looks like an explicit per-research spend cap.
  const currencyAmount = /(?:\$\s*\d[\d,.]*|\d[\d,.]*\s*(?:원|달러|\b(?:USD|USDT|KRW|dollars?|euros?)\b)|\b(?:USD|USDT|KRW|EUR)\s*\d[\d,.]*)/i;
  return researchScope.test(objective) && spendTerms.test(objective) && currencyAmount.test(objective);
}

function requestedWalkForward(objective: string | null | undefined): boolean {
  return Boolean(objective && /워크\s*포워드|walk[\s-]?forward/i.test(objective));
}

/** Build a chronological 50/25/25 plan only from a user-resolved period. */
function configureWalkForwardForm(
  form: StrategySearchOperatorFormState,
  period: ExplicitAnalysisPeriod | null,
): string | null {
  if (!period) return "워크포워드 탐색은 명시적으로 해석 가능한 분석 기간이 필요합니다. 날짜 범위를 지정하세요.";
  const start = Date.parse(`${period.fromDate}T00:00:00.000Z`);
  const end = Date.parse(`${period.toDate}T00:00:00.000Z`);
  const dayMs = 86_400_000;
  const dayCount = Math.floor((end - start) / dayMs) + 1;
  const firstCut = Math.floor(dayCount * 0.5);
  const secondCut = Math.floor(dayCount * 0.75);
  if (dayCount < 28 || firstCut < 14 || secondCut - firstCut < 7 || dayCount - secondCut < 7) {
    return "워크포워드 탐색에는 학습 구간 14일 이상과 각 검증 구간 7일 이상의 분석 기간이 필요합니다.";
  }
  const dateAt = (dayIndex: number) => new Date(start + dayIndex * dayMs).toISOString().slice(0, 10);
  form.periodPreset = "custom";
  form.availableFromDate = period.fromDate;
  form.availableToDate = dateAt(firstCut - 1);
  form.heldOutValidationEnabled = true;
  form.heldOutFromDate = dateAt(firstCut);
  form.heldOutToDate = dateAt(secondCut - 1);
  form.heldOutSecondPeriodEnabled = true;
  form.heldOutSecondFromDate = dateAt(secondCut);
  form.heldOutSecondToDate = period.toDate;
  form.walkForwardEnabled = true;
  // AI drafts select the explicit pattern spaces above; their compatible
  // persisted ranking group is the canonical event-sequence cost model.
  form.walkForwardRankingGroup = "event_sequence_execution_price_v1";
  return null;
}

function fact(
  labelKo: string,
  value: string,
  source: FactItem["source"] = "system_status",
): FactItem {
  return {
    labelKo,
    value,
    source,
    fetchedAt: new Date().toISOString(),
  };
}

function customerSearchSettingLabel(key: string): string {
  switch (key) {
    case "symbol": return "심볼";
    case "timeframe": return "타임프레임";
    case "patterns": return "패턴";
    case "patternConfigLevel": return "패턴 설정";
    case "leverageMode": return "레버리지";
    case "maxMdd": return "최대 낙폭";
    case "minTradeCount": return "최소 거래";
    case "minTotalReturn": return "최소 수익률";
    case "minWinRate": return "최소 승률";
    case "budget": return "탐색 한도";
    case "runtimeBudget": return "실행 시간 한도";
    case "analysisPeriod": return "분석 기간";
    case "walkForward": return "워크포워드 계획";
    case "feeRate": return "수수료율";
    case "slippageRate": return "슬리피지율";
    case "fundingRate": return "펀딩률";
    case "spreadRate": return "스프레드율";
    case "applyFunding": return "펀딩 비용";
    case "applySpread": return "스프레드 비용";
    default: return "설정";
  }
}

function customerSearchSetting(setting: { key: string; value: string }): string {
  switch (setting.key) {
    case "symbol":
    case "timeframe":
    case "patterns":
      return `${customerSearchSettingLabel(setting.key)} ${setting.value}`;
    case "patternConfigLevel":
      return `패턴 설정 ${{ automatic: "자동", basic: "기본", expert: "전문가" }[setting.value] ?? "미확인"}`;
    case "leverageMode":
      return `레버리지 ${{ automatic: "자동 제어", fixed: "고정", range: "범위", disabled: "사용 안 함" }[setting.value] ?? "미확인"}`;
    case "maxMdd": return `${customerSearchSettingLabel(setting.key)} ${setting.value}%`;
    case "minTradeCount": return `${customerSearchSettingLabel(setting.key)} ${setting.value}회`;
    case "minTotalReturn": return `${customerSearchSettingLabel(setting.key)} ${setting.value}%`;
    case "minWinRate": return `${customerSearchSettingLabel(setting.key)} ${setting.value}%`;
    case "feeRate":
    case "slippageRate":
    case "fundingRate":
    case "spreadRate":
      return `${customerSearchSettingLabel(setting.key)} ${formatCostPercent(Number(setting.value))}`;
    case "applyFunding":
    case "applySpread":
      return `${customerSearchSettingLabel(setting.key)} ${setting.value}`;
    case "budget": return setting.value;
    case "runtimeBudget": return setting.value;
    case "analysisPeriod": return setting.value;
    default: return `${customerSearchSettingLabel(setting.key)} ${setting.value}`;
  }
}

function normalizeSymbol(raw?: string | null): string {
  if (raw == null) return "BTCUSDT";
  const s = raw.toUpperCase().replace(/[^A-Z0-9]/g, "");
  if (!s) return "";
  const paired = s.endsWith("USDT") ? s : `${s}USDT`;
  return OPERATOR_SUPPORTED_SYMBOLS.includes(
    paired as (typeof OPERATOR_SUPPORTED_SYMBOLS)[number],
  )
    ? paired
    : s;
}

function normalizeTimeframe(raw?: string | null): string {
  if (raw == null) return "15m";
  return raw.trim().toLowerCase();
}

const REUSE_PREVIOUS_SEARCH_OBJECTIVE_RE = /(?:같은|동일한)\s*(?:조건|기준|설정|목표)|이전\s*(?:조건|기준|설정|목표)|same\s+(?:conditions?|criteria|constraints?|settings?)/i;

/**
 * Resolve explicit “same conditions” follow-ups without guessing. The caller
 * must supply a previously persisted, owner-verified objective; absent context
 * is returned as null so the caller can ask the operator to restate it.
 */
export function resolveSearchPlanResearchObjective(
  query: string,
  previousObjective?: string | null,
): { isFollowUp: boolean; objective: string | null } {
  const current = normalizeResearchObjectiveKo(query);
  if (!REUSE_PREVIOUS_SEARCH_OBJECTIVE_RE.test(query)) {
    return { isFollowUp: false, objective: current };
  }
  const previous = normalizeResearchObjectiveKo(previousObjective);
  if (!current || !previous) return { isFollowUp: true, objective: null };
  const currentOverrides = explicitObjectiveThresholds(current).map((constraint) => {
    if (constraint.key === "maxMdd") return `최대 낙폭 ${constraint.value}% 이하`;
    if (constraint.key === "minTradeCount") return `최소 거래 ${constraint.value}회 이상`;
    if (constraint.key === "minTotalReturn") return `최소 수익률 ${constraint.value}% 이상`;
    return `최소 승률 ${constraint.value}% 이상`;
  });
  const combined = normalizeResearchObjectiveKo(
    `후속 요청: ${current}${currentOverrides.length ? `\n후속 요청에서 새로 지정한 기준: ${currentOverrides.join("; ")}` : ""}\n기존 목표의 조건 유지: ${previous}`,
  );
  return { isFollowUp: true, objective: combined };
}

/**
 * Build a draft search plan from conversation evidence.
 * Prefers filling missing-symbol gaps (e.g. ETH) when compare evidence is incomplete.
 */
export function buildSearchPlanDraft(input: {
  requestedSymbol?: string | null;
  requestedSymbolSource?: "context";
  requestedTimeframe?: string | null;
  requestedTimeframeSource?: "context";
  missingSymbolHint?: string | null;
  preferPatterns?: boolean;
  depthProfile?: "fast" | "standard" | "deep";
  patternSpaceIds?: string[];
  researchObjectiveKo?: string | null;
}): SearchPlanDraft {
  const missing = input.missingSymbolHint
    ? normalizeSymbol(input.missingSymbolHint)
    : null;
  const objectiveSymbols = extractExplicitSearchSymbols(input.researchObjectiveKo ?? "");
  const multiMarketObjective = objectiveSymbols.length > 1;
  const symbol = normalizeSymbol(
    multiMarketObjective
      ? objectiveSymbols[0]
      : input.requestedSymbol ?? missing ?? "ETHUSDT",
  );
  const symbols = multiMarketObjective ? objectiveSymbols : [symbol];
  const timeframe = normalizeTimeframe(input.requestedTimeframe ?? "15m");
  const objectiveSymbol = extractExplicitSearchSymbol(input.researchObjectiveKo ?? "");
  const objectiveTimeframe = extractExplicitSearchTimeframe(input.researchObjectiveKo ?? "");
  const objectiveSymbolMismatch = Boolean(objectiveSymbol && normalizeSymbol(objectiveSymbol) !== symbol);
  const objectiveTimeframeMismatch = Boolean(
    objectiveTimeframe && normalizeTimeframe(objectiveTimeframe) !== timeframe,
  );
  const symbolSupported = OPERATOR_SUPPORTED_SYMBOLS.includes(
    symbol as (typeof OPERATOR_SUPPORTED_SYMBOLS)[number],
  );
  const timeframeSupported = OPERATOR_SUPPORTED_TIMEFRAMES.includes(
    timeframe as (typeof OPERATOR_SUPPORTED_TIMEFRAMES)[number],
  );

  const explicitPatternSpaceIds = extractExplicitSearchSpaceIds(input.researchObjectiveKo);
  const patternSpaceIds = input.patternSpaceIds ??
    (explicitPatternSpaceIds.length > 0 ? explicitPatternSpaceIds : ["order_block", "fvg"]);
  const patternLabelsKo = [...SEARCHABLE_SPACE_OPTIONS, ...SEARCHABLE_PATTERN_SPACE_OPTIONS].filter((o) =>
    patternSpaceIds.includes(o.id),
  ).map((o) => o.labelKo);

  const form = createDefaultOperatorFormState();
  const rankingIntent = parseExplicitSearchRankingObjective(input.researchObjectiveKo);
  const rankingObjective = rankingIntent.objective ?? "balanced_composite";
  form.rankingObjective = rankingObjective;
  const interpretedConstraints = explicitObjectiveThresholds(input.researchObjectiveKo);
  const leverageResolution = resolveObjectiveLeverage(input.researchObjectiveKo);
  const interpretedLeverage = leverageResolution.setting;
  const unresolvedConstraintTerms = unresolvedObjectiveConstraintTerms(
    input.researchObjectiveKo,
    interpretedConstraints,
  );
  const costAssumptions = explicitCostAssumptions(input.researchObjectiveKo);
  const unresolvedCostTerms = unresolvedCostMentions(input.researchObjectiveKo, costAssumptions);
  const analysisPeriod = explicitAnalysisPeriod(input.researchObjectiveKo);
  const walkForwardRequested = requestedWalkForward(input.researchObjectiveKo);
  const unresolvedPeriodTerms = unresolvedPeriodMentions(input.researchObjectiveKo, analysisPeriod);
  const candidateBudget = explicitCandidateBudget(input.researchObjectiveKo);
  const experimentBudget = explicitExperimentBudget(input.researchObjectiveKo);
  const runtimeBudgetMs = explicitRuntimeBudgetMs(input.researchObjectiveKo);
  const explicitResearchSpendLimit = hasExplicitResearchSpendLimit(input.researchObjectiveKo);
  const serialConcurrencyCeilingPattern = /(?:(?:최대|max(?:imum)?|at\s+most|no\s+more\s+than|up\s+to)\s*(?:동시\s*(?:실행|처리|작업)|concurrenc(?:y|ies))\s*[:=]?\s*(?:1|한)\s*(?:개|회|workers?)?|(?:동시\s*(?:실행|처리|작업)|concurrenc(?:y|ies))\s*[:=]?\s*(?:최대|max(?:imum)?)\s*(?:1|한)\s*(?:개|회|workers?)?)/i;
  const serialConcurrencyRequested = serialConcurrencyCeilingPattern.test(
    input.researchObjectiveKo ?? "",
  );
  // Search's authoritative job runner awaits each candidate evaluation before
  // generating the next one. An explicit ceiling of one is therefore already
  // guaranteed; strip only that exact clause before rejecting unsupported
  // requests for parallelism or higher concurrency.
  const concurrencyRequestRemainder = (input.researchObjectiveKo ?? "")
    .replace(serialConcurrencyCeilingPattern, "");
  const explicitConcurrencyRequest = /(?:동시\s*(?:실행|처리|작업)|병렬\s*(?:실험|실행|처리|작업)|(?:maximum|max(?:imum)?|max\.)\s+concurrenc(?:y|ies)|concurrenc(?:y|ies)\s*[:=]|parallel\s+(?:experiments?|execution|workers?|jobs?)|(?:workers?|jobs?)\s+in\s+parallel)/i
    .test(concurrencyRequestRemainder);
  const unresolvedBudgetTerms = [
    ...(hasUnresolvedExperimentBudget(input.researchObjectiveKo) && experimentBudget == null ? ["실험 횟수 제한"] : []),
    ...(hasUnresolvedCandidateBudget(input.researchObjectiveKo) && candidateBudget == null ? ["후보 수 제한"] : []),
    ...(hasUnresolvedRuntimeBudget(input.researchObjectiveKo, runtimeBudgetMs) ? ["실행 시간 제한"] : []),
    ...(explicitConcurrencyRequest ? ["동시 실행 한도"] : []),
    ...(explicitResearchSpendLimit ? ["연구 비용 한도"] : []),
  ];
  if (analysisPeriod) {
    form.periodPreset = "custom";
    form.availableFromDate = analysisPeriod.fromDate;
    form.availableToDate = analysisPeriod.toDate;
  }
  const walkForwardIssue = walkForwardRequested
    ? configureWalkForwardForm(form, analysisPeriod)
    : null;
  for (const constraint of interpretedConstraints) {
    form[constraint.key] = constraint.value;
  }
  for (const assumption of costAssumptions) {
    form[assumption.key] = assumption.value;
    if (assumption.key === "fundingRate") form.applyFunding = true;
  }
  const appliedExperimentBudget = Math.min(
    experimentBudget ?? Number.MAX_SAFE_INTEGER,
    candidateBudget ?? Number.MAX_SAFE_INTEGER,
  );
  if (candidateBudget != null) {
    // The user-stated candidate count is a hard execution cap.
    form.candidateBudgetOverride = String(candidateBudget);
  }
  if (appliedExperimentBudget !== Number.MAX_SAFE_INTEGER) {
    form.maxExperimentsOverride = String(appliedExperimentBudget);
  }
  if (runtimeBudgetMs != null) {
    form.maxRuntimeMinutesOverride = String(runtimeBudgetMs / 60_000);
  }
  form.symbol = symbol;
  if (multiMarketObjective) form.symbols = symbols.join(", ");
  form.timeframe = timeframe;
  form.depthProfile = input.depthProfile ?? form.depthProfile;
  form.autoStrategyCombo = false;
  form.selectedSpaceIds = patternSpaceIds;
  form.patternConfigLevel = "basic";
  if (interpretedLeverage) {
    form.leverageMode = interpretedLeverage.mode;
    if (interpretedLeverage.fixed != null) form.leverageFixed = String(interpretedLeverage.fixed);
    if (interpretedLeverage.min != null) form.leverageMin = String(interpretedLeverage.min);
    if (interpretedLeverage.max != null) form.leverageMax = String(interpretedLeverage.max);
  } else {
    form.leverageMode = "automatic";
  }
  form.marketMode = "manual";
  form.searchName = `agent_draft_${symbol}_${timeframe}`;

  const walkForwardExperimentBudget = walkForwardRequested && !walkForwardIssue
    ? Math.min(
        appliedExperimentBudget === Number.MAX_SAFE_INTEGER
          ? getDepthProfile(resolveDepthProfileId(form)).candidateBudget
          : appliedExperimentBudget,
        getDepthProfile(resolveDepthProfileId(form)).stageBatchSize,
      )
    : null;
  if (walkForwardExperimentBudget != null) {
    // The existing Search source job caps one persisted batch at stageBatchSize;
    // keep the protocol's per-fold cap consistent with that authoritative input.
    form.maxExperimentsOverride = String(walkForwardExperimentBudget);
  }

  const createBody = operatorFormToCreateBody(form);
  let walkForwardProtocolRequest: SearchPlanDraft["walkForwardProtocolRequest"] = null;
  const operatorPlan = createBody.operatorPlan!;
  const appliedCandidateBudget = operatorPlan.candidateBudget;
  const appliedSearchExecutionCap = operatorPlan.maxExperiments ?? operatorPlan.candidateBudget;
  const objectiveSymbolsSupported = symbols.every((item) =>
    OPERATOR_SUPPORTED_SYMBOLS.includes(
      item as (typeof OPERATOR_SUPPORTED_SYMBOLS)[number],
    ),
  );
  let validationOk = symbolSupported && objectiveSymbolsSupported && timeframeSupported && !objectiveSymbolMismatch &&
    !objectiveTimeframeMismatch && unresolvedCostTerms.length === 0 && unresolvedPeriodTerms.length === 0 &&
    unresolvedConstraintTerms.length === 0 && unresolvedBudgetTerms.length === 0 &&
    !walkForwardIssue;
  const validationIssues: string[] = [];
  if (walkForwardIssue) validationIssues.push(walkForwardIssue);
  if (walkForwardRequested && !walkForwardIssue) {
    try {
      const { createdAt: _createdAt, ...reservation } = buildWalkForwardProtocolRequest(form, new Date().toISOString());
      walkForwardProtocolRequest = reservation;
    } catch (error) {
      validationOk = false;
      validationIssues.push(error instanceof Error ? error.message : "워크포워드 계획 검증 실패");
    }
  }
  if (!symbolSupported) {
    validationIssues.push(
      symbol
        ? `요청한 심볼 ${symbol}은 현재 탐색에서 지원되지 않습니다.`
        : "요청한 심볼을 확인할 수 없습니다.",
    );
  }
  if (!timeframeSupported) {
    validationIssues.push(
      timeframe
        ? `요청한 타임프레임 ${timeframe}은 현재 탐색에서 지원되지 않습니다.`
        : "요청한 타임프레임을 확인할 수 없습니다.",
    );
  }
  if (objectiveSymbolMismatch) {
    validationIssues.push(
      `사용자 목표에 명시된 심볼 ${objectiveSymbol}과 탐색 설정 ${symbol}이 달라 실행을 차단했습니다. 목표 또는 심볼을 일치시킨 뒤 다시 검토하세요.`,
    );
  }
  if (!objectiveSymbolsSupported) {
    validationIssues.push(
      `사용자 목표에 명시된 마켓(${symbols.join(", ")}) 중 현재 탐색에서 지원하지 않는 심볼이 있어 실행을 차단했습니다. 지원되는 마켓으로 수정하세요.`,
    );
  }
  if (objectiveTimeframeMismatch) {
    validationIssues.push(
      `사용자 목표에 명시된 타임프레임 ${objectiveTimeframe}과 탐색 설정 ${timeframe}이 달라 실행을 차단했습니다. 목표 또는 타임프레임을 일치시킨 뒤 다시 검토하세요.`,
    );
  }
  if (unresolvedCostTerms.length > 0) {
    validationIssues.push(
      `사용자 목표의 거래 비용 조건(${unresolvedCostTerms.join("·")})을 안전하게 비용 설정에 연결할 수 없습니다. 탐색 화면에서 비용 가정을 직접 확인한 뒤 실행하세요.`,
    );
  }
  if (unresolvedPeriodTerms.length > 0) {
    validationIssues.push(
      "사용자 목표의 분석 기간을 현재 지원하는 날짜 범위로 정확히 해석할 수 없습니다. 탐색 화면에서 시작일과 종료일을 직접 확인한 뒤 실행하세요.",
    );
  }
  if (unresolvedConstraintTerms.length > 0) {
    validationIssues.push(
      `사용자 목표의 요구 조건(${unresolvedConstraintTerms.join("·")})을 현재 탐색 설정에 정확히 연결할 수 없어 자동 실행을 차단했습니다. 지원되는 전략 유형과 기준으로 수정하거나 탐색 화면에서 조건을 확인하세요.`,
    );
  }
  if (unresolvedBudgetTerms.length > 0) {
    const concurrencyOnly = unresolvedBudgetTerms.length === 1 && unresolvedBudgetTerms[0] === "동시 실행 한도";
    const researchSpendOnly = unresolvedBudgetTerms.length === 1 && unresolvedBudgetTerms[0] === "연구 비용 한도";
    validationIssues.push(concurrencyOnly
      ? "사용자 목표의 동시 실행 한도는 현재 개별 연구 요청에 적용할 수 없습니다. 해당 조건을 실행 환경에 연결할 때까지 자동 실행을 차단했습니다."
      : researchSpendOnly
        ? "요청한 연구별 금액 한도는 현재 탐색 실행에 적용할 수 없습니다. 월간 AI 제공자 사용 한도와는 별개이므로, 연구별 지출을 보장할 때까지 자동 실행을 차단했습니다."
        : `사용자 목표의 실행 한도(${unresolvedBudgetTerms.join("·")})를 지원 범위에 안전하게 연결할 수 없어 자동 실행을 차단했습니다. 1회부터 ${SAFETY_BUDGET_CEILING.toLocaleString("ko-KR")}회 사이로 지정하세요.`);
  }
  try {
    validateCreateSearchJobBody(createBody);
  } catch (err) {
    validationOk = false;
    validationIssues.push(
      err instanceof Error ? err.message : "계획 검증 실패",
    );
  }

  const baseCostConfig = (createBody as {
    baseCostConfig: {
      feeRate: number;
      slippageRate: number;
      fundingRate: number;
      applyFunding: boolean;
      spreadRate: number;
      applySpread: boolean;
    };
  }).baseCostConfig;
  const explicitCostKeys = new Set(costAssumptions.map((assumption) => assumption.key));
  const costSource = (key: ExplicitCostAssumption["key"]) => explicitCostKeys.has(key) ? "evidence" as const : "automatic" as const;
  const whySettings: SearchPlanDraft["whySettings"] = [
    {
      key: "symbol",
      value: symbols.join(", "),
      reasonKo: multiMarketObjective
        ? "사용자 목표에 명시된 모든 지원 마켓을 포함했습니다. 결과는 시장별로 분리되며 통합 성과나 단일 추천을 만들지 않습니다."
        : !symbolSupported
        ? "요청한 심볼을 지원하는 거래 데이터로 확인할 수 없어 계획을 차단했습니다."
        : input.requestedSymbolSource === "context"
            ? "이전 연구 또는 현재 대화 맥락에서 가져온 심볼입니다. 이번 목표의 명시 요구사항은 아닙니다."
            : input.requestedSymbol
              ? "사용자가 요청한 지원 심볼입니다."
              : missing
                ? `${missing} 검증 데이터가 부족해 비교·연구 공백을 메우기 위해 선택했습니다.`
                : "사용자가 지정하지 않아 기본 심볼(ETHUSDT)을 사용했습니다.",
      source: multiMarketObjective ? "evidence" : !symbolSupported ? "schema" : input.requestedSymbolSource === "context" ? "context" : input.requestedSymbol ? "evidence" : missing ? "evidence" : "automatic",
    },
    {
      key: "timeframe",
      value: timeframe,
      reasonKo: !timeframeSupported
        ? "요청한 타임프레임은 현재 탐색에서 지원되지 않아 계획을 차단했습니다."
        : input.requestedTimeframeSource === "context"
          ? "이전 연구 또는 현재 대화 맥락에서 가져온 타임프레임입니다. 이번 목표의 명시 요구사항은 아닙니다."
        : input.requestedTimeframe
          ? "사용자가 요청한 지원 타임프레임입니다."
          : "사용자가 지정하지 않아 기본 타임프레임(15m)을 사용했습니다.",
      source: !timeframeSupported ? "schema" : input.requestedTimeframeSource === "context" ? "context" : input.requestedTimeframe ? "evidence" : "automatic",
    },
    {
      key: "rankingObjective",
      value: STRATEGY_SEARCH_RANKING_DEFINITIONS[rankingObjective].labelKo,
      reasonKo: rankingIntent.objective
        ? "사용자가 명시한 순위 최적화 목표입니다. 합격 기준을 완화하지 않으며 동일 실행 비용 모델 안에서만 탐색 순위를 정합니다. 최종 추천은 별도 증거 검토를 통과해야 합니다."
        : "사용자가 단일 지표 최적화를 지정하지 않아 기존 균형 종합 순위를 유지합니다.",
      source: rankingIntent.objective ? "evidence" : "automatic",
    },
    {
      key: "analysisPeriod",
      value: `${form.availableFromDate} — ${form.availableToDate} (UTC 날짜; 최신 미완료 캔들 제외)`,
      reasonKo: analysisPeriod
        ? "사용자가 요청한 기간을 UTC 날짜 범위로 적용했으며 최신 미완료 캔들은 제외합니다."
        : "사용자가 기간을 지정하지 않아 Search 기본 표준 기간을 사용합니다.",
      source: analysisPeriod ? "evidence" : "automatic",
    },
    ...(walkForwardRequested
      ? [{
          key: "walkForward",
          value: walkForwardProtocolRequest
            ? "학습 50% + 순차 검증 25% + 25% · 폴드당 실험 최대 " +
              String((createBody as { operatorPlan?: { maxExperiments?: number } }).operatorPlan?.maxExperiments ?? "미확인") +
              "회 · 동시 실행 1 · 재시도 없음"
            : "실행 차단 · 기간 또는 워크포워드 설정을 확인해야 합니다.",
          reasonKo: `사용자가 워크포워드를 명시 요청했습니다. 기존 Search 단계당 ${getDepthProfile(resolveDepthProfileId(form)).stageBatchSize}회 상한과 더 낮은 사용자 한도를 적용합니다. 일정과 고정 한도를 승인 후 예약하며, 검증 완료 자체는 추천 적격이나 거래 승인이 아닙니다.`,
          source: "evidence" as const,
        }]
      : []),
    {
      key: "patterns",
      value: patternLabelsKo.join(" + ") || "Order Block + FVG",
      reasonKo: explicitPatternSpaceIds.length > 0 && input.patternSpaceIds == null
        ? "사용자가 연구 목표에 명시한 지원 Search 공간만 탐색 범위에 반영했습니다."
        : "에이전트 초안에서 선택한 Search 공간이며 탐색 계획에 수동 선택으로 반영됩니다.",
      source: explicitPatternSpaceIds.length > 0 && input.patternSpaceIds == null
        ? "evidence"
        : "schema",
    },
    {
      key: "patternConfigLevel",
      value: "basic",
      reasonKo: "선택한 패턴을 엔진 요청에 명시적으로 포함합니다.",
      source: "schema",
    },
    {
      key: "leverageMode",
      value: interpretedLeverage?.valueKo ?? "automatic",
      reasonKo: interpretedLeverage?.reasonKo ?? "사용자가 지정하지 않아 기본 자동 레버리지 정책을 사용합니다.",
      source: interpretedLeverage ? "evidence" : "automatic",
    },
    {
      key: "feeRate",
      value: String(baseCostConfig.feeRate),
      reasonKo: explicitCostKeys.has("feeRate")
        ? "사용자가 명시한 수수료율 가정을 비용 모델에 반영했습니다."
        : "사용자가 다른 값을 지정하지 않아 기본 수수료율을 사용합니다.",
      source: costSource("feeRate"),
    },
    {
      key: "slippageRate",
      value: String(baseCostConfig.slippageRate),
      reasonKo: explicitCostKeys.has("slippageRate")
        ? "사용자가 명시한 슬리피지율 가정을 비용 모델에 반영했습니다."
        : "사용자가 다른 값을 지정하지 않아 기본 슬리피지율을 사용합니다.",
      source: costSource("slippageRate"),
    },
    {
      key: "spreadRate",
      value: String(baseCostConfig.spreadRate),
      reasonKo: explicitCostKeys.has("spreadRate")
        ? `사용자가 명시한 스프레드율을 반영했습니다 (${baseCostConfig.applySpread ? "적용" : "미적용"}).`
        : `기본 스프레드율을 사용합니다 (${baseCostConfig.applySpread ? "적용" : "미적용"}).`,
      source: costSource("spreadRate"),
    },
    {
      key: "fundingRate",
      value: String(baseCostConfig.fundingRate),
      reasonKo: explicitCostKeys.has("fundingRate")
        ? `사용자가 명시한 펀딩률을 비용 모델에 적용했습니다.`
        : `기본 펀딩률 가정 · ${baseCostConfig.applyFunding ? "적용" : "미적용"}`,
      source: explicitCostKeys.has("fundingRate") ? "evidence" as const : "automatic",
    },
    ...interpretedConstraints.map((constraint) => ({
      key: constraint.key,
      value: constraint.value,
      reasonKo: `사용자 목표에 명시된 수치 제약을 탐색 합격 기준에 반영했습니다 (${constraint.labelKo}).`,
      source: "evidence" as const,
    })),
    ...(candidateBudget != null || experimentBudget != null
      ? [{
          key: "budget",
          value: [
            candidateBudget != null
              ? appliedCandidateBudget < candidateBudget
                ? `후보 상한 ${candidateBudget}개 요청 → ${appliedCandidateBudget}개 적용`
                : `후보 최대 ${walkForwardExperimentBudget ?? appliedCandidateBudget}개`
              : null,
            walkForwardExperimentBudget != null
              ? `폴드당 최대 ${walkForwardExperimentBudget}회 실험`
              : appliedExperimentBudget !== Number.MAX_SAFE_INTEGER
                ? `최대 ${appliedExperimentBudget}회 실험`
                : null,
          ].filter(Boolean).join(" · "),
          reasonKo: candidateBudget != null && appliedCandidateBudget < candidateBudget
            ? `사용자의 후보 상한 ${candidateBudget}개와 실험 한도 ${appliedSearchExecutionCap}회를 모두 지키기 위해 실제 후보 탐색을 ${appliedCandidateBudget}개로 제한했습니다.`
            : candidateBudget != null
              ? "사용자가 요청한 후보 수를 초과하지 않도록 후보와 실험 한도를 제한했습니다."
              : "사용자가 지정한 총 실험 한도를 Search 실행 계획에 적용했습니다.",
          source: "evidence" as const,
        }]
      : []),
    ...(runtimeBudgetMs != null
      ? [{
          key: "runtimeBudget",
          value: runtimeBudgetLabel(runtimeBudgetMs),
          reasonKo: "사용자가 명시한 최대 실행 시간을 탐색 계획에 반영했습니다.",
          source: "evidence" as const,
        }]
      : []),
    ...(serialConcurrencyRequested
      ? [{
          key: "concurrency",
          value: "최대 1개 · 순차 실행",
          reasonKo: "현재 Search 실행기는 후보 평가를 한 번에 하나씩 처리합니다. 요청한 동시 실행 상한 1개가 실제 실행 경계와 일치합니다.",
          source: "evidence" as const,
        }]
      : []),
    ...(unresolvedCostTerms.length > 0
      ? [{
          key: "costReview",
          value: unresolvedCostTerms.join(" · "),
          reasonKo: "비용 관련 목표를 해석하지 못해 Search 자동 실행을 차단했습니다. 화면에서 비용 값과 적용 여부를 직접 확인하세요.",
          source: "schema" as const,
        }]
      : []),
    ...(unresolvedPeriodTerms.length > 0
      ? [{
          key: "periodReview",
          value: unresolvedPeriodTerms.join(" · "),
          reasonKo: "분석 기간을 안전하게 해석하지 못해 Search 실행을 차단했습니다. 시작일과 종료일을 직접 확인하세요.",
          source: "schema" as const,
        }]
      : []),
    ...(unresolvedConstraintTerms.length > 0
      ? [{
          key: "constraintReview",
          value: unresolvedConstraintTerms.join(" · "),
          reasonKo: "요청한 수치 성과 기준을 탐색 합격 게이트에 연결할 수 없어 자동 실행을 차단했습니다.",
          source: "schema" as const,
        }]
      : []),
    ...(unresolvedBudgetTerms.length > 0
      ? [{
          key: "budgetReview",
          value: unresolvedBudgetTerms.join(" · "),
          reasonKo: "요청한 실행 한도를 지원 범위에 연결할 수 없어 자동 실행을 차단했습니다.",
          source: "schema" as const,
        }]
      : []),
  ];

  const estimatedScopeKo = validationOk
    ? `${symbols.join(", ")} · ${timeframe} · ${form.availableFromDate}—${form.availableToDate} UTC · 탐색 공간 ${patternSpaceIds.length}개 · 깊이 ${form.depthProfile} · ${interpretedLeverage?.valueKo ?? "기본 자동 레버리지"}${candidateBudget != null ? ` · 후보 최대 ${appliedCandidateBudget}개` : ""}${runtimeBudgetMs != null ? ` · ${runtimeBudgetLabel(runtimeBudgetMs)} 실행` : ""}${serialConcurrencyRequested ? " · 최대 동시 실행 1개(순차)" : ""}`
    : "검증 실패 — 계획을 수정해야 합니다.";

  const href = buildStrategySearchDraftHref({
    symbol,
    timeframe,
    spaces: patternSpaceIds,
    createBody,
  });

  const proposedAction = createProposedAction({
    actionType: "prepare_search_plan",
    summary: "탐색 계획 검토",
    reason: `${symbols.join(", ")} ${timeframe} 초안을 전략 탐색 화면에서 검토하세요. 에이전트는 탐색을 자동 시작하지 않습니다.`,
    targetRoute: href,
    strategyId: null,
    jobId: null,
    runId: null,
    symbol,
    timeframe,
    parameters: {
      draft: true,
      symbol,
      timeframe,
      patternSpaceIds,
      patternConfigLevel: "basic",
      leverageMode: operatorPlan.leverageMode,
      leverageFixed: operatorPlan.leverageFixed,
      leverageMin: operatorPlan.leverageMin,
      leverageMax: operatorPlan.leverageMax,
      validationOk,
      createBodyPreview: {
        symbols,
        timeframe,
        selectedSpaceIds: patternSpaceIds,
        leverageMode: operatorPlan.leverageMode,
        leverageFixed: operatorPlan.leverageFixed,
        leverageMin: operatorPlan.leverageMin,
        leverageMax: operatorPlan.leverageMax,
      },
    },
    requiresApproval: true,
    riskLevel: validationOk ? "low" : "blocked",
    blockedReason: validationOk
      ? null
      : validationIssues.slice(0, 3).join("; ") || "계획 검증 실패",
  });

  return {
    symbol,
    symbols,
    timeframe,
    patternSpaceIds,
    patternLabelsKo,
    patternConfigLevel: "basic",
    leverageMode: form.leverageMode,
    interpretedLeverage,
    depthProfile: String(form.depthProfile),
    estimatedScopeKo,
    whySettings,
    validationOk,
    validationIssues,
    rankingObjective,
    formState: form,
    createBody,
    proposedAction,
    interpretedConstraints: interpretedConstraints.map(({ key, value }) => ({ key, value })),
    unresolvedConstraintTerms,
    unresolvedBudgetTerms,
    unresolvedCostTerms,
    explicitAnalysisPeriod: analysisPeriod,
    unresolvedPeriodTerms,
    walkForwardProtocolRequest,
    ...(normalizeResearchObjectiveKo(input.researchObjectiveKo)
      ? { researchObjectiveKo: normalizeResearchObjectiveKo(input.researchObjectiveKo) }
      : {}),
  };
}

export function searchPlanDraftToFacts(draft: SearchPlanDraft): FactItem[] {
  const facts: FactItem[] = [
    fact("초안 심볼", draft.symbol, "strategy_search_jobs"),
    ...(draft.symbols.length > 1
      ? [fact("초안 조사 시장", draft.symbols.join(", "), "strategy_search_jobs")]
      : []),
    fact("초안 타임프레임", draft.timeframe, "strategy_search_jobs"),
    fact(
      "초안 탐색 공간",
      draft.patternLabelsKo.join(" + ") || draft.patternSpaceIds.join(", "),
      "strategy_search_jobs",
    ),
    fact("초안 패턴 설정", draft.patternConfigLevel, "strategy_search_jobs"),
    fact("초안 레버리지", draft.interpretedLeverage?.valueKo ?? "기본 자동 레버리지", "strategy_search_jobs"),
    fact("초안 범위", draft.estimatedScopeKo, "strategy_search_jobs"),
    fact(
      "초안 분석 기간",
      draft.whySettings.find((setting) => setting.key === "analysisPeriod")?.value ?? "미확인",
      "strategy_search_jobs",
    ),
    fact(
      "초안 비용 가정",
      draft.whySettings
        .filter((setting) => ["feeRate", "slippageRate", "spreadRate", "fundingRate"].includes(setting.key))
        .map(customerSearchSetting)
        .join(" · "),
      "strategy_search_jobs",
    ),
    ...(draft.unresolvedCostTerms.length > 0
      ? [fact("비용 가정 검토", draft.validationIssues.find((issue) => issue.includes("비용 설정")) ?? "비용 조건을 Search 설정에서 직접 확인해야 합니다.", "system_status")]
      : []),
    ...(draft.unresolvedPeriodTerms.length > 0
      ? [fact("기간 가정 검토", draft.validationIssues.find((issue) => issue.includes("분석 기간")) ?? "분석 기간을 직접 확인해야 합니다.", "system_status")]
      : []),
    ...(draft.unresolvedConstraintTerms.length > 0
      ? [fact("요구 조건 검토", `자동 실행 차단 — ${draft.unresolvedConstraintTerms.join(" · ")}. ${draft.validationIssues.find((issue) => issue.includes("요구 조건")) ?? "지원되는 요구 조건으로 수정해야 합니다."}`, "system_status")]
      : []),
    ...(draft.unresolvedBudgetTerms.length > 0
      ? [fact("실행 한도 검토", `자동 실행 차단 — ${draft.unresolvedBudgetTerms.join(" · ")}. ${draft.validationIssues.find((issue) => issue.includes("실행 한도")) ?? "지원 범위의 실험 횟수를 지정해야 합니다."}`, "system_status")]
      : []),
    ...(draft.researchObjectiveKo
      ? [fact("사용자 연구 목표", draft.researchObjectiveKo, "strategy_search_jobs")]
      : []),
    fact(
      "초안 검증",
      draft.validationOk ? "통과" : `실패: ${draft.validationIssues[0] ?? "오류"}`,
      "system_status",
    ),
    fact(
      "초안 사유",
      draft.whySettings.map(customerSearchSetting).join(" · "),
      "strategy_search_jobs",
    ),
    fact(
      "데이터 공백",
      draft.whySettings.find((w) => w.source === "evidence")?.reasonKo ?? "없음",
      "strategy_search_jobs",
    ),
    fact("권장 다음 작업", "탐색 계획 검토", "system_status"),
    fact("권장 이동 경로", draft.proposedAction.targetRoute, "system_status"),
    fact("권장 작업 키", "open_search", "system_status"),
    fact(
      "권장 사유",
      "에이전트는 탐색을 자동 시작하지 않습니다. 계획 검토 후 기존 제어면으로 승인하세요.",
      "system_status",
    ),
  ];
  for (const setting of draft.whySettings) {
    facts.push(
      fact(
        `설정 이유:${customerSearchSettingLabel(setting.key)}`,
        `${customerSearchSetting(setting)} — ${setting.reasonKo}`,
        "strategy_search_jobs",
      ),
    );
  }
  return facts;
}
