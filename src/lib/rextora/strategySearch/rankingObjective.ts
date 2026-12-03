/**
 * Explicit, auditable ranking objectives for Strategy Search.
 *
 * These rank values are deliberately separate from the legacy diagnostic
 * composite score. Public job creation must not expose these objectives until
 * the selected objective is persisted and consumed by every ranking surface.
 */

export const STRATEGY_SEARCH_RANKING_OBJECTIVES = [
  "balanced_composite",
  "maximize_total_return",
  "minimize_max_drawdown",
  "maximize_win_rate",
] as const;

export type StrategySearchRankingObjective =
  (typeof STRATEGY_SEARCH_RANKING_OBJECTIVES)[number];

export interface RankingObjectiveWindowEvidence {
  requiredForPass?: boolean | null;
  totalReturn?: unknown;
  mdd?: unknown;
  winRate?: unknown;
}

export interface StrategySearchRankingDefinition {
  id: StrategySearchRankingObjective;
  labelKo: string;
  metricKey: "compositeScore" | "totalReturn" | "maxDrawdown" | "winRate";
  direction: "maximize" | "minimize";
  unitKo: string;
}

export const STRATEGY_SEARCH_RANKING_DEFINITIONS: Record<
  StrategySearchRankingObjective,
  StrategySearchRankingDefinition
> = {
  balanced_composite: {
    id: "balanced_composite",
    labelKo: "균형 종합 평가",
    metricKey: "compositeScore",
    direction: "maximize",
    unitKo: "내부 종합 점수",
  },
  maximize_total_return: {
    id: "maximize_total_return",
    labelKo: "총수익률 우선",
    metricKey: "totalReturn",
    direction: "maximize",
    unitKo: "필수 평가 구간의 평균 총수익률",
  },
  minimize_max_drawdown: {
    id: "minimize_max_drawdown",
    labelKo: "최대 낙폭 최소화",
    metricKey: "maxDrawdown",
    direction: "minimize",
    unitKo: "필수 평가 구간의 평균 낙폭 크기",
  },
  maximize_win_rate: {
    id: "maximize_win_rate",
    labelKo: "승률 우선",
    metricKey: "winRate",
    direction: "maximize",
    unitKo: "필수 평가 구간의 평균 승률",
  },
};

export function isStrategySearchRankingObjective(
  value: unknown,
): value is StrategySearchRankingObjective {
  return typeof value === "string" &&
    (STRATEGY_SEARCH_RANKING_OBJECTIVES as readonly string[]).includes(value);
}

export interface ParsedSearchRankingObjective {
  objective: Exclude<StrategySearchRankingObjective, "balanced_composite"> | null;
  recognizedPhrases: string[];
  ambiguous: boolean;
}

/**
 * Parse only direct, unambiguous metric-ranking language. Hard constraints
 * (for example “maximum drawdown 20%”) are deliberately not ranking intents.
 */
export function parseExplicitSearchRankingObjective(
  value: string | null | undefined,
): ParsedSearchRankingObjective {
  if (!value?.trim()) return { objective: null, recognizedPhrases: [], ambiguous: false };
  const patterns: Array<{
    objective: Exclude<StrategySearchRankingObjective, "balanced_composite">;
    patterns: RegExp[];
  }> = [
    {
      objective: "maximize_total_return",
      patterns: [
        /\b(?:maximize|optimise|optimize|increase|improve|highest|greatest)\b[^\n.!?。;]{0,24}\b(?:total\s+)?returns?\b/gi,
        /\b(?:total\s+)?returns?\b[^\n.!?。;]{0,18}\b(?:maximize|optimise|optimize|increase|improve)\b/gi,
        /(?:총수익률?|수익률)\s*(?:을|를)?\s*(?:극대화|최대화|높이(?:기|는)|개선)/g,
        /(?:극대화|최대화|높이(?:기|는)|개선)\s*(?:할|하는|하는\s*것은)?\s*(?:총수익률?|수익률)/g,
      ],
    },
    {
      objective: "minimize_max_drawdown",
      patterns: [
        /\b(?:minimize|minimise|reduce|lower|lowest)\b[^\n.!?。;]{0,28}\b(?:(?:maximum|max)\s+)?drawdown\b/gi,
        /\b(?:(?:maximum|max)\s+)?drawdown\b[^\n.!?。;]{0,18}\b(?:minimize|minimise|reduce|lower)\b/gi,
        /(?:최대\s*)?(?:낙폭|MDD)\s*(?:을|를)?\s*(?:최소화|줄이(?:기|는)|낮추(?:기|는)|개선)/gi,
        /(?:최소화|줄이(?:기|는)|낮추(?:기|는)|개선)\s*(?:할|하는|하는\s*것은)?\s*(?:최대\s*)?(?:낙폭|MDD)/gi,
      ],
    },
    {
      objective: "maximize_win_rate",
      patterns: [
        /\b(?:maximize|optimise|optimize|increase|improve|highest|greatest)\b[^\n.!?。;]{0,24}\bwin\s*rate\b/gi,
        /\bwin\s*rate\b[^\n.!?。;]{0,18}\b(?:maximize|optimise|optimize|increase|improve)\b/gi,
        /승률\s*(?:을|를)?\s*(?:극대화|최대화|높이(?:기|는)|개선)/g,
        /(?:극대화|최대화|높이(?:기|는)|개선)\s*(?:할|하는|하는\s*것은)?\s*승률/g,
      ],
    },
  ];
  const matches = patterns.flatMap(({ objective, patterns: metricPatterns }) => {
    const phrases = metricPatterns.flatMap((pattern) =>
      [...value.matchAll(new RegExp(pattern.source, pattern.flags))].map((match) => match[0]),
    );
    return phrases.length > 0 ? [{ objective, phrases }] : [];
  });
  const recognizedPhrases = matches.flatMap((match) => match.phrases);
  const objectives = [...new Set(matches.map((match) => match.objective))];
  return {
    objective: objectives.length === 1 ? objectives[0]! : null,
    recognizedPhrases,
    ambiguous: objectives.length > 1,
  };
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/**
 * Derive a raw, unclamped objective value from all required evaluation
 * windows. Missing/invalid required evidence returns null; it is never
 * silently averaged over only the available subset.
 */
export function deriveStrategySearchRankingValue(
  objective: Exclude<StrategySearchRankingObjective, "balanced_composite">,
  windows: readonly RankingObjectiveWindowEvidence[],
): number | null {
  const required = windows.filter((window) => window.requiredForPass !== false);
  if (required.length === 0) return null;

  const values: number[] = [];
  for (const window of required) {
    const raw = objective === "maximize_total_return"
      ? finiteNumber(window.totalReturn)
      : objective === "minimize_max_drawdown"
        ? finiteNumber(window.mdd)
        : finiteNumber(window.winRate);
    if (raw == null) return null;

    if (objective === "minimize_max_drawdown") {
      // Backtest reports encode drawdown as a non-positive fraction.
      if (raw > 0) return null;
      values.push(Math.abs(raw));
    } else if (objective === "maximize_win_rate") {
      if (raw < 0 || raw > 1) return null;
      values.push(raw);
    } else {
      values.push(raw);
    }
  }

  const mean = values.reduce((sum, value) => sum + value, 0) / values.length;
  return Number.isFinite(mean) ? mean : null;
}

/** Sort comparator: negative means `left` ranks ahead of `right`. */
export function compareStrategySearchRankingValues(
  objective: StrategySearchRankingObjective,
  left: number | null | undefined,
  right: number | null | undefined,
): number {
  const a = finiteNumber(left);
  const b = finiteNumber(right);
  if (a == null && b == null) return 0;
  if (a == null) return 1;
  if (b == null) return -1;
  return STRATEGY_SEARCH_RANKING_DEFINITIONS[objective].direction === "maximize"
    ? b - a
    : a - b;
}

/**
 * A single objective rank is meaningful only when every candidate shares one
 * verified execution-compatibility group. Unknown/missing groups fail closed.
 */
export function hasComparableRankingCompatibilityGroups(
  objective: StrategySearchRankingObjective,
  groups: readonly (string | null | undefined)[],
): boolean {
  if (objective === "balanced_composite") return true;
  if (groups.length === 0 || groups.some((group) => !group?.trim())) return false;
  return new Set(groups).size === 1;
}
