/**
 * Validate Strategy Search API create-job payloads.
 * Manual validation (repository convention — no zod).
 */

import { validateCostStressScenarios } from "./costStress";
import { validatePassPolicy, validateScoreWeights } from "./evaluationPolicy";
import { validateJitterConfig } from "./jitterEvaluator";
import {
  isStrategySearchRankingObjective,
  type StrategySearchRankingObjective,
} from "./rankingObjective";
import { validateSearchParameterRanges } from "./paramSpace";
import type {
  StrategySearchBacktestCostConfig,
  StrategySearchConfig,
  StrategySearchCostStressScenario,
  StrategySearchJitterConfig,
  StrategySearchPassPolicy,
  StrategySearchScoreWeights,
  StrategySearchWindow,
} from "./types";
import type {
  StrategySearchDataReference,
  StrategySearchExecutionProfile,
} from "./jobExecutionProfile";
import {
  NEW_JOB_EVENT_SEQUENCE_COST_MODEL,
  STRATEGY_SEARCH_EXECUTION_PROFILE_VERSION,
} from "./jobExecutionProfile";
import type {
  QualificationProfileId,
  SearchDepthProfileId,
} from "./operatorProfiles";
import { SEARCH_DEPTH_PROFILES } from "./operatorProfiles";
import { ALL_SEARCH_SPACES } from "./searchSpaces";
import {
  MAX_RESEARCH_RUNTIME_MS,
  MIN_RESEARCH_RUNTIME_MS,
  MAX_SEARCH_EVALUATION_WINDOWS,
} from "../researchExecutionBudget";
import {
  inspectSearchEvaluationWorkload,
  searchEvaluationWorkloadErrorKo,
} from "./searchEvaluationBudget";
import { SAFETY_BUDGET_CEILING } from "./searchPlan";
import {
  normalizePatternCombinationSpec,
  type PatternCombinationSpec,
} from "./patternCombination";
import { resolveResearchEffectiveEnd } from "../data/researchPeriodEnd";
import { expectedBarCount, isSupportedTimeframe, resolveTimeframe } from "../data/timeframes";

/** Bound opt-in holdout requests before historical data is loaded/persisted. */
export const MAX_HELD_OUT_VALIDATION_CANDLES = 100_000;

export interface ValidatedOperatorPlanInput {
  depthProfile: SearchDepthProfileId;
  qualificationProfile: QualificationProfileId;
  qualifiedTarget: number;
  /** Default false — continue past first PASS until runtime/budget. */
  stopWhenQualifiedTarget: boolean;
  candidateBudget: number;
  maxExperiments: number;
  stageBatchSize: number;
  maxRuntimeMs: number | null;
  minScore: number | null;
  searchName: string;
  errorWarningRate?: number | null;
  errorAutoPauseRate?: number | null;
  repeatedSignatureThreshold?: number | null;
  selectedSpaceIds?: string[] | null;
  patternSelectionMode?: "automatic" | "manual" | null;
  leverageMode?: "automatic" | "fixed" | "range" | "disabled" | null;
  leverageFixed?: number | null;
  leverageMin?: number | null;
  leverageMax?: number | null;
  adaptiveLeverageEnabled?: boolean | null;
  patternConfigLevel?: "automatic" | "basic" | "expert" | null;
  patternDirection?: "both" | "long" | "short" | null;
  patternRetestMode?: "required" | "optional" | "disabled" | null;
  patternConfirmStrength?: "standard" | "strict" | null;
  patternConfirmClose?: "required" | "disabled" | null;
  patternConfirmationMode?:
    | "none"
    | "single_close"
    | "consecutive_closes"
    | "threshold_count"
    | null;
  patternConfirmationCandleCount?: number | null;
  patternConfirmationWindow?: number | null;
  patternExpiryBars?: number | null;
  patternRiskStyle?: "conservative" | "balanced" | "aggressive" | null;
  patternStrength?: "loose" | "standard" | "strict" | null;
  patternSrSensitivity?: "tight" | "standard" | "loose" | null;
  patternCombinationTemplate?: string | null;
  patternCombinationOperator?:
    | "and"
    | "or"
    | "sequence"
    | "weighted_score"
    | "priority"
    | null;
  patternCombinationFailurePolicy?: "any" | "all" | "majority" | null;
  patternCombinationWeightedThreshold?: number | null;
  patternCombinationInvalidationMode?: "any" | "all" | "majority" | null;
  patternCombinationFamilies?: string[] | null;
  patternCombinationSpec?: PatternCombinationSpec | null;
}

export class StrategySearchApiValidationError extends Error {
  readonly code: string;
  readonly details: string[];

  constructor(code: string, message: string, details: string[] = []) {
    super(message);
    this.name = "StrategySearchApiValidationError";
    this.code = code;
    this.details = details;
  }
}

const DENY_KEYS = new Set([
  "candles",
  "preloadedCandles",
  "preloadedCandlesByKey",
  "saveStrategy",
  "strategyPath",
  "strategiesDir",
  "ownerUserId",
  "ownerId",
]);

function isObject(value: unknown): value is Record<string, unknown> {
  return value != null && typeof value === "object" && !Array.isArray(value);
}

function requireFiniteNumber(
  value: unknown,
  label: string,
  details: string[],
): number | null {
  if (typeof value !== "number" || !Number.isFinite(value)) {
    details.push(`${label} must be a finite number`);
    return null;
  }
  return value;
}

function parseCostConfig(
  raw: unknown,
  details: string[],
): StrategySearchBacktestCostConfig | null {
  if (!isObject(raw)) {
    details.push("baseCostConfig must be an object");
    return null;
  }
  const feeRate = requireFiniteNumber(raw.feeRate, "baseCostConfig.feeRate", details);
  const slippageRate = requireFiniteNumber(
    raw.slippageRate,
    "baseCostConfig.slippageRate",
    details,
  );
  const fundingRate = requireFiniteNumber(
    raw.fundingRate,
    "baseCostConfig.fundingRate",
    details,
  );
  const spreadRate = requireFiniteNumber(
    raw.spreadRate,
    "baseCostConfig.spreadRate",
    details,
  );
  if (
    feeRate == null ||
    slippageRate == null ||
    fundingRate == null ||
    spreadRate == null
  ) {
    return null;
  }
  for (const [name, value] of [
    ["feeRate", feeRate],
    ["slippageRate", slippageRate],
    ["spreadRate", spreadRate],
  ] as const) {
    if (value < 0) {
      details.push(`baseCostConfig.${name} must be >= 0`);
    }
  }
  if (typeof raw.applyFunding !== "boolean") {
    details.push("baseCostConfig.applyFunding must be a boolean");
    return null;
  }
  if (typeof raw.applySpread !== "boolean") {
    details.push("baseCostConfig.applySpread must be a boolean");
    return null;
  }
  if ("costGuardK" in raw || "costGuardKOverride" in raw) {
    details.push("baseCostConfig must not include costGuardK fields");
    return null;
  }
  return {
    feeRate,
    slippageRate,
    fundingRate,
    applyFunding: raw.applyFunding,
    applySpread: raw.applySpread,
    spreadRate,
  };
}

function parseWindows(raw: unknown, details: string[]): StrategySearchWindow[] | null {
  if (!Array.isArray(raw) || raw.length === 0) {
    details.push("evaluationWindows must be a non-empty array");
    return null;
  }
  if (raw.length > MAX_SEARCH_EVALUATION_WINDOWS) {
    details.push(`evaluationWindows must contain no more than ${MAX_SEARCH_EVALUATION_WINDOWS} windows`);
    return null;
  }
  const windows: StrategySearchWindow[] = [];
  let requiredCount = 0;
  for (let i = 0; i < raw.length; i += 1) {
    const w = raw[i];
    if (!isObject(w)) {
      details.push(`evaluationWindows[${i}] must be an object`);
      return null;
    }
    if (typeof w.id !== "string" || !w.id) {
      details.push(`evaluationWindows[${i}].id is required`);
      return null;
    }
    if (typeof w.label !== "string") {
      details.push(`evaluationWindows[${i}].label must be a string`);
      return null;
    }
    const fromOpenTime = requireFiniteNumber(
      w.fromOpenTime,
      `evaluationWindows[${i}].fromOpenTime`,
      details,
    );
    const toOpenTime = requireFiniteNumber(
      w.toOpenTime,
      `evaluationWindows[${i}].toOpenTime`,
      details,
    );
    if (fromOpenTime == null || toOpenTime == null) return null;
    if (fromOpenTime > toOpenTime) {
      details.push(`evaluationWindows[${i}] fromOpenTime must be <= toOpenTime`);
      return null;
    }
    const requiredForPass =
      w.requiredForPass === undefined ? true : w.requiredForPass === true;
    if (w.requiredForPass !== undefined && typeof w.requiredForPass !== "boolean") {
      details.push(`evaluationWindows[${i}].requiredForPass must be a boolean`);
      return null;
    }
    if (requiredForPass) requiredCount += 1;
    windows.push({
      id: w.id,
      label: w.label,
      fromOpenTime,
      toOpenTime,
      requiredForPass,
    });
  }
  if (requiredCount === 0) {
    details.push("at least one evaluation window must be requiredForPass");
    return null;
  }
  return windows;
}

function parseDataRef(
  raw: unknown,
  details: string[],
): StrategySearchDataReference | null {
  if (!isObject(raw)) {
    details.push("dataRef must be an object");
    return null;
  }
  if (raw.source !== "binance_historical") {
    details.push('dataRef.source must be "binance_historical"');
    return null;
  }
  const availableFrom = requireFiniteNumber(
    raw.availableFrom,
    "dataRef.availableFrom",
    details,
  );
  const availableTo = requireFiniteNumber(
    raw.availableTo,
    "dataRef.availableTo",
    details,
  );
  if (availableFrom == null || availableTo == null) return null;
  if (availableFrom > availableTo) {
    details.push("dataRef.availableFrom must be <= availableTo");
    return null;
  }
  return {
    source: "binance_historical",
    availableFrom,
    availableTo,
  };
}

export interface ValidatedCreateSearchJob {
  config: StrategySearchConfig;
  execution: StrategySearchExecutionProfile;
  operatorPlan: ValidatedOperatorPlanInput | null;
  heldOutValidationWindow: { fromOpenTime: number; toOpenTime: number } | null;
  heldOutValidationWindows: Array<{ fromOpenTime: number; toOpenTime: number }> | null;
}

/**
 * Validate and normalize a create-job API body.
 * Does not mutate the input object.
 */
export function validateCreateSearchJobBody(
  body: unknown,
): ValidatedCreateSearchJob {
  const details: string[] = [];
  if (!isObject(body)) {
    throw new StrategySearchApiValidationError(
      "INVALID_REQUEST",
      "request body must be a JSON object",
    );
  }

  for (const key of Object.keys(body)) {
    if (DENY_KEYS.has(key)) {
      details.push(`field "${key}" is not allowed`);
    }
  }
  const rankingObjective: StrategySearchRankingObjective = body.rankingObjective === undefined
    ? "balanced_composite"
    : isStrategySearchRankingObjective(body.rankingObjective)
      ? body.rankingObjective
      : "balanced_composite";
  if (body.rankingObjective !== undefined && !isStrategySearchRankingObjective(body.rankingObjective)) {
    details.push("rankingObjective is not supported");
  }

  if (
    typeof body.searchVersion !== "string" ||
    !body.searchVersion.trim()
  ) {
    details.push("searchVersion is required");
  }
  if (
    typeof body.strategyTemplateId !== "string" ||
    !body.strategyTemplateId.trim()
  ) {
    details.push("strategyTemplateId is required");
  }
  // Template id may reference SAFE as a read-only template name, but never
  // as a write target. Explicit overwrite flags are rejected above.
  if (
    typeof body.strategyTemplateId === "string" &&
    /data[/\\]strategies/i.test(body.strategyTemplateId)
  ) {
    details.push("strategyTemplateId must not be a filesystem path");
  }

  if (!Array.isArray(body.symbols) || body.symbols.length === 0) {
    details.push("symbols must be a non-empty array");
  } else if (!body.symbols.every((s) => typeof s === "string" && s.length > 0)) {
    details.push("symbols entries must be non-empty strings");
  }

  if (typeof body.timeframe !== "string" || !body.timeframe) {
    details.push("timeframe is required");
  }
  if (typeof body.dataVersion !== "string" || !body.dataVersion) {
    details.push("dataVersion is required");
  }

  const seed = requireFiniteNumber(body.seed, "seed", details);
  if (seed != null && !Number.isInteger(seed)) {
    details.push("seed must be an integer");
  }

  if (
    body.generatorType !== "random" &&
    body.generatorType !== "local"
  ) {
    details.push(
      'generatorType must be "random" or "local"; "genetic" generation is not implemented.',
    );
  }

  let maxIterations: number | null = null;
  if (body.maxIterations === null) {
    maxIterations = null;
  } else if (
    typeof body.maxIterations !== "number" ||
    !Number.isInteger(body.maxIterations) ||
    body.maxIterations < 1
  ) {
    details.push("maxIterations must be null or an integer >= 1");
  } else {
    maxIterations = body.maxIterations;
  }

  const rangesResult = validateSearchParameterRanges(
    Array.isArray(body.parameterRanges)
      ? (body.parameterRanges as StrategySearchConfig["parameterRanges"])
      : [],
  );
  if (!Array.isArray(body.parameterRanges) || body.parameterRanges.length === 0) {
    details.push("parameterRanges must be a non-empty array");
  } else if (!rangesResult.ok) {
    for (const issue of rangesResult.issues) {
      details.push(issue.message);
    }
  }

  const windows = parseWindows(body.evaluationWindows, details);
  const balance = requireFiniteNumber(body.balance, "balance", details);
  if (balance != null && balance <= 0) {
    details.push("balance must be > 0");
  }
  const baseCostConfig = parseCostConfig(body.baseCostConfig, details);
  const dataRef = parseDataRef(body.dataRef, details);
  let heldOutValidationWindow: { fromOpenTime: number; toOpenTime: number } | null = null;
  let heldOutValidationWindows: Array<{ fromOpenTime: number; toOpenTime: number }> | null = null;
  if (body.heldOutValidationWindow !== undefined && body.heldOutValidationWindows !== undefined) {
    details.push("provide heldOutValidationWindow or heldOutValidationWindows, not both");
  } else if (body.heldOutValidationWindows !== undefined) {
    if (!Array.isArray(body.heldOutValidationWindows) || body.heldOutValidationWindows.length < 2 || body.heldOutValidationWindows.length > 4) {
      details.push("heldOutValidationWindows must contain 2 to 4 windows");
    } else {
      heldOutValidationWindows = body.heldOutValidationWindows.flatMap((raw, index) => {
        if (!isObject(raw)) {
          details.push(`heldOutValidationWindows[${index}] must be an object`);
          return [];
        }
        const fromOpenTime = requireFiniteNumber(
          raw.fromOpenTime,
          `heldOutValidationWindows[${index}].fromOpenTime`,
          details,
        );
        const toOpenTime = requireFiniteNumber(
          raw.toOpenTime,
          `heldOutValidationWindows[${index}].toOpenTime`,
          details,
        );
        if (fromOpenTime == null || toOpenTime == null) return [];
        if (fromOpenTime >= toOpenTime) {
          details.push(`heldOutValidationWindows[${index}] must have a non-empty range`);
          return [];
        }
        return [{ fromOpenTime, toOpenTime }];
      });
      heldOutValidationWindow = heldOutValidationWindows[0] ?? null;
    }
  } else if (body.heldOutValidationWindow !== undefined) {
    if (!isObject(body.heldOutValidationWindow)) {
      details.push("heldOutValidationWindow must be an object when provided");
    } else {
      const fromOpenTime = requireFiniteNumber(
        body.heldOutValidationWindow.fromOpenTime,
        "heldOutValidationWindow.fromOpenTime",
        details,
      );
      const toOpenTime = requireFiniteNumber(
        body.heldOutValidationWindow.toOpenTime,
        "heldOutValidationWindow.toOpenTime",
        details,
      );
      if (fromOpenTime != null && toOpenTime != null) {
        if (fromOpenTime >= toOpenTime) {
          details.push("heldOutValidationWindow must have a non-empty range");
        } else {
          heldOutValidationWindow = { fromOpenTime, toOpenTime };
        }
      }
    }
  }

  if (!isObject(body.passPolicy)) {
    details.push("passPolicy must be an object");
  } else {
    try {
      validatePassPolicy(body.passPolicy as unknown as StrategySearchPassPolicy);
    } catch (err) {
      details.push(err instanceof Error ? err.message : "passPolicy invalid");
    }
  }

  if (!isObject(body.scoreWeights)) {
    details.push("scoreWeights must be an object");
  } else {
    try {
      validateScoreWeights(body.scoreWeights as unknown as StrategySearchScoreWeights);
    } catch (err) {
      details.push(err instanceof Error ? err.message : "scoreWeights invalid");
    }
  }

  if (!Array.isArray(body.costStressScenarios)) {
    details.push("costStressScenarios must be an array");
  } else {
    try {
      validateCostStressScenarios(
        body.costStressScenarios as unknown as StrategySearchCostStressScenario[],
      );
    } catch (err) {
      details.push(
        err instanceof Error ? err.message : "costStressScenarios invalid",
      );
    }
  }

  if (!isObject(body.jitterConfig)) {
    details.push("jitterConfig must be an object");
  } else {
    try {
      validateJitterConfig(body.jitterConfig as unknown as StrategySearchJitterConfig);
    } catch (err) {
      details.push(err instanceof Error ? err.message : "jitterConfig invalid");
    }
  }

  // Stub fields derived for StrategySearchConfig persistence
  if (!isObject(body.passCriteria) && body.passCriteria !== undefined) {
    details.push("passCriteria must be an object when provided");
  }

  if (details.length > 0) {
    throw new StrategySearchApiValidationError(
      "INVALID_REQUEST",
      "invalid strategy-search job configuration",
      details,
    );
  }

  const passPolicy = body.passPolicy as unknown as StrategySearchPassPolicy;
  const scoreWeights = body.scoreWeights as unknown as StrategySearchScoreWeights;
  const costStressScenarios =
    body.costStressScenarios as unknown as StrategySearchCostStressScenario[];
  const jitterConfig = body.jitterConfig as unknown as StrategySearchJitterConfig;
  const parameterRanges =
    body.parameterRanges as unknown as StrategySearchConfig["parameterRanges"];

  const nowMs = Date.now();
  const timeframeId = String(body.timeframe);
  const intervalMs = isSupportedTimeframe(timeframeId)
    ? resolveTimeframe(timeframeId).intervalMs
    : 900_000;
  const evaluationWindows = windows!.map((w) => ({
    ...w,
    toOpenTime: resolveResearchEffectiveEnd({
      requestedEndMs: w.toOpenTime,
      nowMs,
      intervalMs,
    }).effectiveEndMs,
  }));
  const resolvedDataRef = {
    ...dataRef!,
    availableTo: resolveResearchEffectiveEnd({
      requestedEndMs: dataRef!.availableTo,
      nowMs,
      intervalMs,
    }).effectiveEndMs,
  };
  const workload = inspectSearchEvaluationWorkload({
    symbols: body.symbols as string[],
    timeframe: timeframeId,
    windows: evaluationWindows!,
  });
  if (!workload.ok) {
    throw new StrategySearchApiValidationError(
      "INVALID_REQUEST",
      "requested strategy-search workload exceeds safe data limits",
      [searchEvaluationWorkloadErrorKo(workload)],
    );
  }

  const requestedHoldoutWindows = heldOutValidationWindows ??
    (heldOutValidationWindow ? [heldOutValidationWindow] : null);
  if (requestedHoldoutWindows) {
    const holdoutErrors: string[] = [];
    const multiWindowRequest = body.heldOutValidationWindows !== undefined;
    if (!isSupportedTimeframe(timeframeId)) {
      holdoutErrors.push("held-out validation windows require a supported timeframe");
    }
    const effectiveWindows = requestedHoldoutWindows.map((window) => {
      const resolvedEnd = resolveResearchEffectiveEnd({
        requestedEndMs: window.toOpenTime,
        nowMs,
        intervalMs,
      });
      // The shared resolver returns a finalized candle CLOSE boundary. Held-out
      // ranges are persisted as inclusive candle OPEN timestamps, so translate
      // only a current-period close boundary back to the last finalized open.
      // Explicit historical endpoints keep the caller's exact grid value and
      // remain subject to the strict alignment check below.
      return {
        fromOpenTime: window.fromOpenTime,
        toOpenTime: resolvedEnd.currentPeriod
          ? Math.floor(resolvedEnd.effectiveEndMs / intervalMs) * intervalMs
          : resolvedEnd.effectiveEndMs,
      };
    });
    let totalCandles = 0;
    let previousTo = Number.NEGATIVE_INFINITY;
    for (const [index, window] of effectiveWindows.entries()) {
      const holdoutFrom = window.fromOpenTime;
      const holdoutTo = window.toOpenTime;
      if (holdoutFrom % intervalMs !== 0 || holdoutTo % intervalMs !== 0) {
        holdoutErrors.push(`held-out validation window ${index + 1} must align to the timeframe open-time grid`);
      }
      if (
        holdoutFrom < resolvedDataRef.availableFrom ||
        holdoutTo > resolvedDataRef.availableTo ||
        holdoutFrom >= holdoutTo
      ) {
        holdoutErrors.push(`held-out validation window ${index + 1} must be within dataRef and have an effective non-empty range`);
      }
      if (evaluationWindows!.some((searchWindow) => searchWindow.toOpenTime >= holdoutFrom)) {
        holdoutErrors.push(`held-out validation window ${index + 1} must be strictly after every search evaluation window`);
      }
      if (holdoutFrom <= previousTo) {
        holdoutErrors.push("held-out validation windows must be ordered and non-overlapping");
      }
      previousTo = holdoutTo;
      if (isSupportedTimeframe(timeframeId)) {
        totalCandles += expectedBarCount(holdoutFrom, holdoutTo, intervalMs) *
          (Array.isArray(body.symbols) ? body.symbols.length : 0);
      }
    }
    if (totalCandles > MAX_HELD_OUT_VALIDATION_CANDLES) {
      holdoutErrors.push(multiWindowRequest
        ? `held-out validation windows exceed the ${MAX_HELD_OUT_VALIDATION_CANDLES} total-candle safety limit`
        : `heldOutValidationWindow exceeds the ${MAX_HELD_OUT_VALIDATION_CANDLES} total-candle safety limit`);
    }
    if (holdoutErrors.length) {
      throw new StrategySearchApiValidationError(
        "INVALID_REQUEST",
        multiWindowRequest
          ? "held-out validation windows are not independent of search windows"
          : "held-out validation window is not independent of search windows",
        holdoutErrors,
      );
    }
    heldOutValidationWindows = effectiveWindows;
    heldOutValidationWindow = effectiveWindows[0] ?? null;
  }

  const config: StrategySearchConfig = {
    searchVersion: String(body.searchVersion),
    strategyTemplateId: String(body.strategyTemplateId),
    symbols: [...(body.symbols as string[])],
    timeframe: String(body.timeframe),
    dataVersion: String(body.dataVersion),
    seed: seed!,
    generatorType: body.generatorType as StrategySearchConfig["generatorType"],
    maxIterations,
    parameterRanges: parameterRanges.map((r) => ({ ...r })),
    evaluationWindows,
    passCriteria: isObject(body.passCriteria)
      ? { ...(body.passCriteria as StrategySearchConfig["passCriteria"]) }
      : {
          minTradeCount: passPolicy.thresholds.minTradeCount ?? null,
          maxMdd: passPolicy.thresholds.maxMdd ?? null,
          minTotalReturn: passPolicy.thresholds.minTotalReturn ?? null,
          requireAllWindowsPass: true,
        },
    costStress: {
      enabled: costStressScenarios.length > 0,
      multipliers: costStressScenarios.map((s) => s.feeMultiplier),
    },
    jitter: {
      enabled: jitterConfig.enabled,
      samples: jitterConfig.enabled ? jitterConfig.sampleCount : 0,
      relativeAmplitude: jitterConfig.enabled ? jitterConfig.mutationScale : 0,
    },
  };

  const execution: StrategySearchExecutionProfile = {
    version: STRATEGY_SEARCH_EXECUTION_PROFILE_VERSION,
    balance: balance!,
    baseCostConfig: baseCostConfig!,
    passPolicy: { thresholds: { ...passPolicy.thresholds } },
    scoreWeights: { ...scoreWeights },
    costStressScenarios: costStressScenarios.map((s) => ({ ...s })),
    jitterConfig: {
      ...jitterConfig,
      parameterRanges: jitterConfig.parameterRanges.map((r) => ({ ...r })),
    },
    dataRef: resolvedDataRef,
    eventSequenceCostModel: NEW_JOB_EVENT_SEQUENCE_COST_MODEL,
    ...(rankingObjective !== "balanced_composite" ? { rankingObjective } : {}),
  };

  let operatorPlan: ValidatedOperatorPlanInput | null = null;
  if (isObject(body.operatorPlan)) {
    const op = body.operatorPlan;
    if (op.maxCostUsd != null) {
      details.push(
        "operatorPlan.maxCostUsd is unsupported because Search compute cost is not priced and a per-job monetary cap cannot be enforced",
      );
    }
    const depth = op.depthProfile;
    const qual = op.qualificationProfile;
    const depthOk =
      depth === "fast" || depth === "standard" || depth === "deep";
    const qualOk =
      qual === "conservative" ||
      qual === "balanced" ||
      qual === "aggressive" ||
      qual === "custom";
    if (!depthOk) details.push("operatorPlan.depthProfile invalid");
    if (!qualOk) details.push("operatorPlan.qualificationProfile invalid");
    const qt = requireFiniteNumber(
      op.qualifiedTarget,
      "operatorPlan.qualifiedTarget",
      details,
    );
    const budget = requireFiniteNumber(
      op.candidateBudget,
      "operatorPlan.candidateBudget",
      details,
    );
    const stageBatch = requireFiniteNumber(
      op.stageBatchSize,
      "operatorPlan.stageBatchSize",
      details,
    );
    if (qt != null && (!Number.isInteger(qt) || qt < 1 || qt > 50)) {
      details.push("operatorPlan.qualifiedTarget must be 1–50");
    }
    if (budget != null && (!Number.isInteger(budget) || budget < 1)) {
      details.push("operatorPlan.candidateBudget must be a positive integer");
    }
    let maxExperiments = SAFETY_BUDGET_CEILING;
    if (op.maxExperiments != null && op.maxExperiments !== "") {
      const parsedMax = requireFiniteNumber(
        op.maxExperiments,
        "operatorPlan.maxExperiments",
        details,
      );
      if (
        parsedMax != null &&
        (!Number.isInteger(parsedMax) || parsedMax < 1 || parsedMax > SAFETY_BUDGET_CEILING)
      ) {
        details.push(`operatorPlan.maxExperiments must be an integer 1–${SAFETY_BUDGET_CEILING}`);
      } else if (parsedMax != null) {
        maxExperiments = parsedMax;
      }
    }
    if (budget != null && budget > maxExperiments) {
      details.push("operatorPlan.candidateBudget cannot exceed maxExperiments");
    }
    if (stageBatch != null && (!Number.isInteger(stageBatch) || stageBatch < 1)) {
      details.push("operatorPlan.stageBatchSize must be a positive integer");
    }
    // Every newly validated operator Search must have a finite runtime cap.
    // Clients that omit the field (or send null) inherit the selected depth's
    // canonical profile instead of creating an unbounded campaign.
    const runtimeProfile = depth === "fast"
      ? SEARCH_DEPTH_PROFILES.fast
      : depth === "deep"
        ? SEARCH_DEPTH_PROFILES.deep
        : SEARCH_DEPTH_PROFILES.standard;
    let maxRuntimeMs: number | null = runtimeProfile.maxRuntimeMs;
    if (op.maxRuntimeMs != null) {
      maxRuntimeMs = requireFiniteNumber(
        op.maxRuntimeMs,
        "operatorPlan.maxRuntimeMs",
        details,
      );
      if (
        maxRuntimeMs != null &&
        (!Number.isSafeInteger(maxRuntimeMs) ||
          maxRuntimeMs < MIN_RESEARCH_RUNTIME_MS ||
          maxRuntimeMs > MAX_RESEARCH_RUNTIME_MS)
      ) {
        details.push(
          `operatorPlan.maxRuntimeMs must be an integer ${MIN_RESEARCH_RUNTIME_MS}–${MAX_RESEARCH_RUNTIME_MS}`,
        );
      }
    }
    let minScore: number | null = null;
    if (op.minScore != null && op.minScore !== "") {
      minScore = requireFiniteNumber(
        op.minScore,
        "operatorPlan.minScore",
        details,
      );
    }
    const parseRate = (raw: unknown, label: string): number | null => {
      if (raw == null || raw === "") return null;
      const n = Number(raw);
      if (!Number.isFinite(n) || n < 0 || n > 1) {
        details.push(`${label} must be a number between 0 and 1`);
        return null;
      }
      return n;
    };
    const errorWarningRate = parseRate(
      op.errorWarningRate,
      "operatorPlan.errorWarningRate",
    );
    const errorAutoPauseRate = parseRate(
      op.errorAutoPauseRate,
      "operatorPlan.errorAutoPauseRate",
    );
    let repeatedSignatureThreshold: number | null = null;
    if (op.repeatedSignatureThreshold != null && op.repeatedSignatureThreshold !== "") {
      const n = Number(op.repeatedSignatureThreshold);
      if (!Number.isInteger(n) || n < 1 || n > 10_000) {
        details.push(
          "operatorPlan.repeatedSignatureThreshold must be an integer 1–10000",
        );
      } else {
        repeatedSignatureThreshold = n;
      }
    }
    if (details.length === 0 && depthOk && qualOk && qt != null && budget != null && stageBatch != null) {
      const allowedSpaces = new Set(ALL_SEARCH_SPACES.map((s) => s.id));
      let selectedSpaceIds: string[] | null = null;
      if (Array.isArray(op.selectedSpaceIds)) {
        selectedSpaceIds = op.selectedSpaceIds.filter(
          (id): id is string =>
            typeof id === "string" && allowedSpaces.has(id),
        );
        if (selectedSpaceIds.length === 0) selectedSpaceIds = null;
      }
      const levModeRaw = op.leverageMode;
      const leverageMode =
        levModeRaw === "automatic" ||
        levModeRaw === "fixed" ||
        levModeRaw === "range" ||
        levModeRaw === "disabled"
          ? levModeRaw
          : null;
      const patternLevelRaw = op.patternConfigLevel;
      const patternConfigLevel =
        patternLevelRaw === "automatic" ||
        patternLevelRaw === "basic" ||
        patternLevelRaw === "expert"
          ? patternLevelRaw
          : patternLevelRaw == null
            ? "automatic"
            : null;
      if (patternLevelRaw != null && patternConfigLevel == null) {
        details.push("operatorPlan.patternConfigLevel invalid");
      }
      const patternDirectionRaw = op.patternDirection;
      const patternDirection =
        patternDirectionRaw === "both" ||
        patternDirectionRaw === "long" ||
        patternDirectionRaw === "short"
          ? patternDirectionRaw
          : patternDirectionRaw == null
            ? "both"
            : null;
      if (patternDirectionRaw != null && patternDirection == null) {
        details.push("operatorPlan.patternDirection invalid");
      }
      const patternRetestRaw = op.patternRetestMode;
      const patternRetestMode =
        patternRetestRaw === "required" ||
        patternRetestRaw === "optional" ||
        patternRetestRaw === "disabled"
          ? patternRetestRaw
          : patternRetestRaw == null
            ? "required"
            : null;
      if (patternRetestRaw != null && patternRetestMode == null) {
        details.push("operatorPlan.patternRetestMode invalid");
      }
      const patternConfirmRaw = op.patternConfirmStrength;
      const patternConfirmStrength =
        patternConfirmRaw === "standard" || patternConfirmRaw === "strict"
          ? patternConfirmRaw
          : patternConfirmRaw == null
            ? "standard"
            : null;
      if (patternConfirmRaw != null && patternConfirmStrength == null) {
        details.push("operatorPlan.patternConfirmStrength invalid");
      }
      const patternConfirmCloseRaw = op.patternConfirmClose;
      const patternConfirmClose =
        patternConfirmCloseRaw === "required" ||
        patternConfirmCloseRaw === "disabled"
          ? patternConfirmCloseRaw
          : patternConfirmCloseRaw == null
            ? "required"
            : null;
      if (patternConfirmCloseRaw != null && patternConfirmClose == null) {
        details.push("operatorPlan.patternConfirmClose invalid");
      }
      const patternConfirmModeRaw = op.patternConfirmationMode;
      const patternConfirmationMode =
        patternConfirmModeRaw === "none" ||
        patternConfirmModeRaw === "single_close" ||
        patternConfirmModeRaw === "consecutive_closes" ||
        patternConfirmModeRaw === "threshold_count"
          ? patternConfirmModeRaw
          : patternConfirmModeRaw == null
            ? patternConfirmClose === "disabled"
              ? "none"
              : "single_close"
            : null;
      if (patternConfirmModeRaw != null && patternConfirmationMode == null) {
        details.push("operatorPlan.patternConfirmationMode invalid");
      }
      let patternConfirmationCandleCount: number | null = 1;
      if (
        op.patternConfirmationCandleCount != null &&
        op.patternConfirmationCandleCount !== ""
      ) {
        const n = Number(op.patternConfirmationCandleCount);
        if (!Number.isInteger(n) || n < 1 || n > 8) {
          details.push(
            "operatorPlan.patternConfirmationCandleCount must be an integer 1–8",
          );
          patternConfirmationCandleCount = null;
        } else {
          patternConfirmationCandleCount = n;
        }
      }
      let patternConfirmationWindow: number | null =
        patternConfirmationCandleCount ?? 1;
      if (
        op.patternConfirmationWindow != null &&
        op.patternConfirmationWindow !== ""
      ) {
        const n = Number(op.patternConfirmationWindow);
        if (!Number.isInteger(n) || n < 1 || n > 24) {
          details.push(
            "operatorPlan.patternConfirmationWindow must be an integer 1–24",
          );
          patternConfirmationWindow = null;
        } else {
          patternConfirmationWindow = n;
        }
      }
      let patternExpiryBars: number | null = null;
      if (op.patternExpiryBars != null && op.patternExpiryBars !== "") {
        const n = Number(op.patternExpiryBars);
        if (!Number.isInteger(n) || n < 12 || n > 96) {
          details.push("operatorPlan.patternExpiryBars must be an integer 12–96");
        } else {
          patternExpiryBars = n;
        }
      } else {
        patternExpiryBars = 48;
      }
      const patternRiskRaw = op.patternRiskStyle;
      const patternRiskStyle =
        patternRiskRaw === "conservative" ||
        patternRiskRaw === "balanced" ||
        patternRiskRaw === "aggressive"
          ? patternRiskRaw
          : patternRiskRaw == null
            ? "balanced"
            : null;
      if (patternRiskRaw != null && patternRiskStyle == null) {
        details.push("operatorPlan.patternRiskStyle invalid");
      }
      const patternStrengthRaw = op.patternStrength;
      const patternStrength =
        patternStrengthRaw === "loose" ||
        patternStrengthRaw === "standard" ||
        patternStrengthRaw === "strict"
          ? patternStrengthRaw
          : patternStrengthRaw == null
            ? "standard"
            : null;
      if (patternStrengthRaw != null && patternStrength == null) {
        details.push("operatorPlan.patternStrength invalid");
      }
      const patternSrSensRaw = op.patternSrSensitivity;
      const patternSrSensitivity =
        patternSrSensRaw === "tight" ||
        patternSrSensRaw === "standard" ||
        patternSrSensRaw === "loose"
          ? patternSrSensRaw
          : patternSrSensRaw == null
            ? "standard"
            : null;
      if (patternSrSensRaw != null && patternSrSensitivity == null) {
        details.push("operatorPlan.patternSrSensitivity invalid");
      }
      const patternCombinationSpec = normalizePatternCombinationSpec(
        op.patternCombinationSpec,
      );
      if (op.patternCombinationSpec != null && patternCombinationSpec == null) {
        details.push("operatorPlan.patternCombinationSpec invalid");
      }
      const failurePolicyRaw = op.patternCombinationFailurePolicy;
      const patternCombinationFailurePolicy =
        failurePolicyRaw === "any" ||
        failurePolicyRaw === "all" ||
        failurePolicyRaw === "majority"
          ? failurePolicyRaw
          : failurePolicyRaw == null
            ? (patternCombinationSpec?.failurePolicy ?? null)
            : null;
      if (
        failurePolicyRaw != null &&
        patternCombinationFailurePolicy == null
      ) {
        details.push("operatorPlan.patternCombinationFailurePolicy invalid");
      }
      const invalidationModeRaw = op.patternCombinationInvalidationMode;
      const patternCombinationInvalidationMode =
        invalidationModeRaw === "any" ||
        invalidationModeRaw === "all" ||
        invalidationModeRaw === "majority"
          ? invalidationModeRaw
          : invalidationModeRaw == null
            ? (patternCombinationFailurePolicy ??
              patternCombinationSpec?.invalidationMode ??
              null)
            : null;
      if (
        invalidationModeRaw != null &&
        patternCombinationInvalidationMode == null
      ) {
        details.push(
          "operatorPlan.patternCombinationInvalidationMode invalid",
        );
      }
      const weightedThresholdRaw = op.patternCombinationWeightedThreshold;
      let patternCombinationWeightedThreshold: number | null = null;
      if (weightedThresholdRaw != null) {
        if (
          typeof weightedThresholdRaw !== "number" ||
          !Number.isFinite(weightedThresholdRaw) ||
          weightedThresholdRaw <= 0
        ) {
          details.push(
            "operatorPlan.patternCombinationWeightedThreshold invalid",
          );
        } else {
          patternCombinationWeightedThreshold = weightedThresholdRaw;
        }
      } else if (
        typeof patternCombinationSpec?.weightedThreshold === "number"
      ) {
        patternCombinationWeightedThreshold =
          patternCombinationSpec.weightedThreshold;
      }
      const selectionModeRaw = op.patternSelectionMode;
      const patternSelectionMode =
        selectionModeRaw === "automatic" || selectionModeRaw === "manual"
          ? selectionModeRaw
          : selectionModeRaw == null
            ? patternConfigLevel === "automatic" || selectedSpaceIds == null
              ? "automatic"
              : "manual"
            : null;
      if (selectionModeRaw != null && patternSelectionMode == null) {
        details.push("operatorPlan.patternSelectionMode invalid");
      }
      // Manual mode must not silently drop spaces; require at least one space id.
      if (
        patternSelectionMode === "manual" &&
        (selectedSpaceIds == null || selectedSpaceIds.length === 0) &&
        !(
          Array.isArray(op.patternCombinationFamilies) &&
          op.patternCombinationFamilies.length > 0
        ) &&
        !(patternCombinationSpec && patternCombinationSpec.blocks.length > 0)
      ) {
        details.push(
          "operatorPlan.selectedSpaceIds required when patternSelectionMode is manual",
        );
      }
      if (
        op.patternCombinationOperator != null &&
        op.patternCombinationOperator !== "and" &&
        op.patternCombinationOperator !== "or" &&
        op.patternCombinationOperator !== "sequence" &&
        op.patternCombinationOperator !== "weighted_score" &&
        op.patternCombinationOperator !== "priority"
      ) {
        details.push("operatorPlan.patternCombinationOperator invalid");
      }
      operatorPlan = {
        depthProfile: depth,
        qualificationProfile: qual,
        qualifiedTarget: qt,
        stopWhenQualifiedTarget: op.stopWhenQualifiedTarget === true,
        candidateBudget: budget,
        maxExperiments,
        stageBatchSize: stageBatch,
        maxRuntimeMs,
        minScore,
        searchName:
          typeof op.searchName === "string" && op.searchName.trim()
            ? op.searchName.trim().slice(0, 80)
            : String(body.strategyTemplateId).slice(0, 80),
        errorWarningRate,
        errorAutoPauseRate,
        repeatedSignatureThreshold,
        selectedSpaceIds:
          patternSelectionMode === "automatic" ? null : selectedSpaceIds,
        patternSelectionMode,
        leverageMode,
        leverageFixed:
          typeof op.leverageFixed === "number" && Number.isFinite(op.leverageFixed)
            ? Math.max(1, op.leverageFixed)
            : null,
        leverageMin:
          typeof op.leverageMin === "number" && Number.isFinite(op.leverageMin)
            ? Math.max(1, op.leverageMin)
            : null,
        leverageMax:
          typeof op.leverageMax === "number" && Number.isFinite(op.leverageMax)
            ? Math.max(1, op.leverageMax)
            : null,
        adaptiveLeverageEnabled: op.adaptiveLeverageEnabled === true,
        patternConfigLevel: patternConfigLevel ?? "automatic",
        patternDirection: patternDirection ?? "both",
        patternRetestMode: patternRetestMode ?? "required",
        patternConfirmStrength: patternConfirmStrength ?? "standard",
        patternConfirmClose:
          patternConfirmationMode === "none"
            ? "disabled"
            : (patternConfirmClose ?? "required"),
        patternConfirmationMode: patternConfirmationMode ?? "single_close",
        patternConfirmationCandleCount: patternConfirmationCandleCount ?? 1,
        patternConfirmationWindow: patternConfirmationWindow ?? 1,
        patternExpiryBars,
        patternRiskStyle: patternRiskStyle ?? "balanced",
        patternStrength: patternStrength ?? "standard",
        patternSrSensitivity: patternSrSensitivity ?? "standard",
        patternCombinationTemplate:
          typeof op.patternCombinationTemplate === "string"
            ? op.patternCombinationTemplate
            : null,
        patternCombinationOperator:
          op.patternCombinationOperator === "and" ||
          op.patternCombinationOperator === "or" ||
          op.patternCombinationOperator === "sequence" ||
          op.patternCombinationOperator === "weighted_score" ||
          op.patternCombinationOperator === "priority"
            ? op.patternCombinationOperator
            : null,
        patternCombinationInvalidationMode,
        patternCombinationFailurePolicy,
        patternCombinationWeightedThreshold,
        patternCombinationFamilies: Array.isArray(
          op.patternCombinationFamilies,
        )
          ? op.patternCombinationFamilies
              .filter((x): x is string => typeof x === "string")
              .slice(0, 4)
          : null,
        patternCombinationSpec,
      };
    }
  }

  if (details.length > 0) {
    throw new StrategySearchApiValidationError(
      "INVALID_REQUEST",
      "invalid strategy-search job configuration",
      details,
    );
  }

  return {
    config,
    execution,
    operatorPlan,
    heldOutValidationWindow,
    heldOutValidationWindows,
  };
}
