/**
 * Follow-up Strategy Search suggestions from paper/live/backtest/strategy context.
 * Returns a suggested create-job body — never starts a job.
 */

import { buildPaperFeedback, type PaperFeedback } from "./paperFeedback";
import {
  SEARCH_DEPTH_PROFILES,
  QUALIFICATION_PROFILES,
  OPERATOR_SUPPORTED_TIMEFRAMES,
} from "./operatorProfiles";
import { getDefaultSafeV44SearchSpace } from "./paramSpace";
import {
  applySearchSpaceMutation,
  type SearchSpaceMutationRecord,
} from "./searchSpaceMutation";
import type { StrategySearchAdjustmentPlan } from "./weaknessAnalysis";
import {
  DEFAULT_JITTER_MAXIMUM_SCORE_DROP_RATIO,
  DEFAULT_JITTER_MINIMUM_PASS_RATE,
} from "./jitterDefaults";
import { resolveTimeframe } from "../data/timeframes";

export type FollowUpSource = "paper" | "live" | "backtest" | "strategy";

export type FollowUpResearchRequest = {
  source: FollowUpSource;
  strategyId?: string;
  paperSessionId?: string | null;
  notes?: string;
  paperRealizedPnl?: number | null;
  paperUnrealizedPnl?: number | null;
  paperTradeCount?: number | null;
  /** Persisted counts; null when this session predates evaluation tracking. */
  paperSignalCount?: number | null;
  paperEvaluationCount?: number | null;
  /** Verified linked-Backtest comparison inputs, when available. */
  paperExpectedTrades?: number | null;
  paperExpectedMdd?: number | null;
  /** Realized-close drawdown only; null when session coverage is unavailable. */
  paperMdd?: number | null;
  strategyHash?: string;
  strategyParamsHash?: string;
  backtestResultId?: string | null;
  /** Exact saved Backtest run used as the source evidence for this proposal. */
  backtestRunId?: string | null;
  strategyName?: string;
  /** Persisted Paper session market identity when source is paper. */
  symbol?: string;
  /** Canonical source market set when a strategy source is available. */
  symbols?: string[];
  timeframe?: string;
  /** Safe session state. Raw error text is not accepted here. */
  paperOperational?: {
    status: "pending_approval" | "ready" | "active" | "paused" | "risk_halted" | "stopped" | "failed";
    heartbeatAt?: string | null;
    failureRecorded?: boolean;
    stopReasonCategory?: "risk_halt" | "failed" | "operator_stop" | "replaced" | "other" | null;
  } | null;
  paperDataWarning?:
    | "market_data_unavailable"
    | "position_data_unavailable"
    | "invalid_position_mark"
    | null;
};

export type FollowUpResearchResult = {
  ok: true;
  mutationBlocked: false;
  researchBasis: {
    source: FollowUpSource;
    strategyId: string | null;
    notes: string | null;
    suggestedResearchBasisId:
      | "paper_supplement"
      | "live_supplement"
      | "backtest_supplement"
      | "improve_best"
      | "fresh";
  };
  paperFeedback: PaperFeedback | null;
  /** Suggested POST /api/rextora/strategy-search body — operator must submit manually. */
  suggestedCreateJobBody: Record<string, unknown>;
  /** Applied search-space mutation record for UI (advisory suggestion only). */
  searchSpaceMutation: SearchSpaceMutationRecord | null;
  messageKo: string;
};

export class FollowUpResearchError extends Error {
  readonly code: string;
  readonly httpStatus: number;

  constructor(message: string, code: string, httpStatus = 400) {
    super(message);
    this.name = "FollowUpResearchError";
    this.code = code;
    this.httpStatus = httpStatus;
  }
}

const VALID_SOURCES: FollowUpSource[] = [
  "paper",
  "live",
  "backtest",
  "strategy",
];

function mapResearchBasisId(
  source: FollowUpSource,
): FollowUpResearchResult["researchBasis"]["suggestedResearchBasisId"] {
  if (source === "paper") return "paper_supplement";
  if (source === "live") return "live_supplement";
  if (source === "backtest") return "backtest_supplement";
  return "improve_best";
}

/**
 * Build a synthetic adjustment plan from paper feedback weakness text.
 * Maps known Korean weakness phrases to mutation triggers.
 */
function adjustmentFromPaperFeedback(
  paperFeedback: PaperFeedback | null,
): {
  adjustmentPlan: StrategySearchAdjustmentPlan | null;
  weaknessCategories: string[];
} {
  if (!paperFeedback) {
    return { adjustmentPlan: null, weaknessCategories: [] };
  }
  if (
    paperFeedback.performanceAdjustmentBlocked === "session_failed" ||
    paperFeedback.performanceAdjustmentBlocked === "risk_halt" ||
    paperFeedback.performanceAdjustmentBlocked === "unverified_stop" ||
    paperFeedback.performanceAdjustmentBlocked === "monitoring_interrupted" ||
    paperFeedback.performanceAdjustmentBlocked === "data_warning"
  ) {
    return { adjustmentPlan: null, weaknessCategories: [] };
  }

  const categories: string[] = [];
  const actions: StrategySearchAdjustmentPlan["actions"] = [];

  if (paperFeedback.feedbackCodes.includes("paper_drawdown_high")) {
    categories.push("excessive_drawdown");
    actions.push(
      { type: "tighten_risk", reasonKo: "모의 낙폭·손실 보완" },
      { type: "prefer_lower_mdd", reasonKo: "모의 피드백 기반 MDD 강화" },
    );
  }

  if (
    paperFeedback.performanceAdjustmentBlocked !== "zero_completed_trades" &&
    paperFeedback.feedbackCodes.includes("paper_trade_count_low") &&
    paperFeedback.paperMetrics.tradeCount != null &&
    paperFeedback.paperMetrics.tradeCount > 0
  ) {
    categories.push("insufficient_trades");
    actions.push(
      { type: "widen_entry_filters", reasonKo: "모의 거래 수 부족 보완" },
      { type: "prefer_more_trades", reasonKo: "진입 필터 완화" },
    );
  }

  if (paperFeedback.feedbackCodes.includes("paper_trade_count_high")) {
    categories.push("excessive_trades");
    actions.push({
      type: "prefer_fewer_trades",
      reasonKo: "모의 거래 과다 보완",
    });
  }

  if (actions.length === 0) return { adjustmentPlan: null, weaknessCategories: [] };

  return {
    adjustmentPlan: {
      version: 1,
      actions,
      nextFamilyHint: null,
    },
    weaknessCategories: categories,
  };
}

function buildSuggestedCreateJobBody(input: {
  source: FollowUpSource;
  strategyId: string | null;
  strategyHash?: string;
  strategyParamsHash?: string;
  notes: string | null;
  paperFeedback: PaperFeedback | null;
  symbols: string[];
  timeframe: string;
  backtestRunId?: string | null;
}): {
  body: Record<string, unknown>;
  searchSpaceMutation: SearchSpaceMutationRecord | null;
} {
  const depth = SEARCH_DEPTH_PROFILES.standard;
  const qual = QUALIFICATION_PROFILES.balanced;
  const now = Date.now();
  const intervalMs = resolveTimeframe(input.timeframe).intervalMs;
  const fromOpenTime = Math.floor((now - 90 * 24 * 60 * 60 * 1000) / intervalMs) * intervalMs;
  // Exclude the currently forming interval; these are requested bounds, not
  // proof that historical market data is available for the entire period.
  const toOpenTime = Math.floor(now / intervalMs) * intervalMs - intervalMs;
  const searchName = `followup_${input.source}_${(input.strategyId ?? "custom").slice(0, 24)}`;

  const baseRanges = getDefaultSafeV44SearchSpace();
  const { adjustmentPlan, weaknessCategories } = adjustmentFromPaperFeedback(
    input.paperFeedback,
  );

  let parameterRanges = baseRanges;
  let mutationRecord: SearchSpaceMutationRecord | null = null;
  if (adjustmentPlan) {
    const applied = applySearchSpaceMutation(
      baseRanges,
      adjustmentPlan,
      weaknessCategories,
    );
    parameterRanges = applied.ranges;
    mutationRecord = applied.record;
  }

  const body: Record<string, unknown> = {
    searchVersion: "1",
    strategyTemplateId: searchName.slice(0, 80),
    symbols: input.symbols,
    timeframe: input.timeframe,
    dataVersion: "binance-v1",
    seed: 42,
    generatorType: "random",
    maxIterations: Math.min(depth.stageBatchSize, depth.candidateBudget),
    parameterRanges,
    evaluationWindows: [
      {
        id: "full",
        label: "전체 구간",
        fromOpenTime,
        toOpenTime,
        requiredForPass: true,
      },
    ],
    balance: 10_000,
    baseCostConfig: {
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: false,
      applySpread: true,
      spreadRate: 0.0001,
    },
    passPolicy: {
      thresholds: {
        minTradeCount: qual.minTradeCount,
        minTotalReturn: qual.minTotalReturn,
        maxMdd: qual.maxMddAbs != null ? -qual.maxMddAbs : null,
        minWinRate: qual.minWinRate,
      },
    },
    scoreWeights: {
      returnWeight: qual.returnWeight,
      mddWeight: qual.mddWeight,
      profitFactorWeight: 0.25,
      winRateWeight: 0.25,
      tradeAdequacyWeight: 0.25,
      negativeMonthWeight: 0.1,
      consistencyWeight: 0.1,
    },
    costStressScenarios: depth.stressEnabled
      ? [
          {
            id: "stress_1_5x",
            label: "비용 1.5배",
            requiredForPass: false,
            feeMultiplier: depth.stressFeeMultiplier,
            slippageMultiplier: depth.stressSlippageMultiplier,
            fundingMultiplier: 1,
            spreadMultiplier: depth.stressFeeMultiplier,
            costGuardKMultiplier: 1,
          },
        ]
      : [],
    jitterConfig: {
      enabled: depth.jitterEnabled,
      sampleCount: depth.jitterSamples,
      mutationScale: depth.jitterMutationScale,
      seed: 42,
      minimumPassRate: DEFAULT_JITTER_MINIMUM_PASS_RATE,
      maximumScoreDropRatio: DEFAULT_JITTER_MAXIMUM_SCORE_DROP_RATIO,
      parameterRanges,
    },
    dataRef: {
      source: "binance_historical",
      // This is the requested follow-up analysis window, not a claim that
      // every candle has already been verified as present. The Search data
      // loader remains authoritative and may reject missing market history.
      availableFrom: fromOpenTime,
      availableTo: toOpenTime,
      symbols: input.symbols,
      timeframe: input.timeframe,
    },
    operatorPlan: {
      depthProfile: depth.id,
      qualificationProfile: qual.id,
      qualifiedTarget: 1,
      stopWhenQualifiedTarget: false,
      candidateBudget: depth.candidateBudget,
      stageBatchSize: depth.stageBatchSize,
      maxRuntimeMs: depth.maxRuntimeMs,
      minScore: qual.minScore,
      searchName: searchName.slice(0, 80),
      mutatedParameterRanges: parameterRanges,
      searchSpaceMutation: mutationRecord,
    },
    researchBasis: {
      source: input.source,
      strategyId: input.strategyId,
      ...(input.source === "strategy" && input.strategyHash
        ? { strategyHash: input.strategyHash }
        : {}),
      ...(input.source === "strategy" && input.strategyParamsHash
        ? { paramsHash: input.strategyParamsHash }
        : {}),
      notes: input.notes,
      suggestedResearchBasisId: mapResearchBasisId(input.source),
      ...(input.source === "paper" && input.paperFeedback?.comparison?.paperSessionId
        ? { paperSessionId: input.paperFeedback.comparison.paperSessionId }
        : {}),
      ...(input.source === "backtest" && input.backtestRunId
        ? { backtestRunId: input.backtestRunId }
        : {}),
      paperFeedbackSummary: input.paperFeedback
        ? {
            weaknesses: input.paperFeedback.identifiedWeaknessesKo,
            adjustments: input.paperFeedback.recommendedAdjustmentsKo,
          }
        : null,
    },
    autoStart: false,
    noteKo:
      "이 본문은 제안만 합니다. POST /api/rextora/strategy-search 로 직접 생성하세요.",
  };

  return { body, searchSpaceMutation: mutationRecord };
}

/**
 * Build follow-up research suggestion.
 */
export function buildFollowUpResearch(
  input: FollowUpResearchRequest,
): FollowUpResearchResult {
  const source = input.source;
  if (!VALID_SOURCES.includes(source)) {
    throw new FollowUpResearchError(
      "source must be paper|live|backtest|strategy",
      "INVALID_SOURCE",
    );
  }

  const strategyId = input.strategyId?.trim() || null;
  const requestedSymbols = input.symbols !== undefined
    ? input.symbols
    : input.symbol
      ? [input.symbol]
      : source === "paper"
        ? []
        : ["BTCUSDT"];
  const symbols = requestedSymbols.map((value) => value.trim().toUpperCase());
  const symbol = symbols[0] ?? "";
  const timeframe = input.timeframe?.trim() || (source === "paper" ? "" : "15m");
  if (source === "paper" && (!input.symbol || !symbol || !timeframe)) {
    throw new FollowUpResearchError(
      "Paper session market identity is unavailable",
      "PAPER_MARKET_CONTEXT_REQUIRED",
    );
  }
  if (
    symbols.length === 0 ||
    new Set(symbols).size !== symbols.length ||
    symbols.some((value) => !/^[A-Z0-9]{3,20}$/.test(value))
  ) {
    throw new FollowUpResearchError("Invalid follow-up symbol", "INVALID_SYMBOL");
  }
  if (!timeframe) {
    throw new FollowUpResearchError("Unsupported follow-up timeframe", "INVALID_TIMEFRAME");
  }
  if (!(OPERATOR_SUPPORTED_TIMEFRAMES as readonly string[]).includes(timeframe)) {
    throw new FollowUpResearchError("Unsupported follow-up timeframe", "INVALID_TIMEFRAME");
  }

  let paperFeedback: PaperFeedback | null = null;
  if (source === "paper") {
    paperFeedback = buildPaperFeedback({
      strategyId: strategyId ?? "paper_active",
      strategyName: input.strategyName ?? strategyId ?? "모의 전략",
      strategyHash: input.strategyHash,
      paperSessionId: input.paperSessionId,
      backtestResultId: input.backtestResultId,
      paperRealizedPnl: input.paperRealizedPnl,
      paperUnrealizedPnl: input.paperUnrealizedPnl,
      paperTradeCount: input.paperTradeCount,
      paperSignalCount: input.paperSignalCount,
      paperEvaluationCount: input.paperEvaluationCount,
      expectedTrades: input.paperExpectedTrades,
      expectedMdd: input.paperExpectedMdd,
    paperMdd: input.paperMdd,
    paperOperational: input.paperOperational,
    paperDataWarning: input.paperDataWarning,
  });
  }

  const notes = input.notes?.trim() || null;
  const { body: suggestedCreateJobBody, searchSpaceMutation } =
    buildSuggestedCreateJobBody({
      source,
      strategyId,
      strategyHash: input.strategyHash,
      strategyParamsHash: input.strategyParamsHash,
      notes,
      paperFeedback,
      symbols,
      timeframe,
      backtestRunId: input.backtestRunId ?? null,
    });

  return {
    ok: true,
    mutationBlocked: false,
    researchBasis: {
      source,
      strategyId,
      notes,
      suggestedResearchBasisId: mapResearchBasisId(source),
    },
    paperFeedback,
    suggestedCreateJobBody,
    searchSpaceMutation,
    messageKo:
      "새 Safe Params 후보를 탐색하는 제안이 준비되었습니다. 기존 전략을 수정하거나 복제하지 않으며, 승인 전에는 탐색 작업을 생성하거나 시작하지 않습니다.",
  };
}
