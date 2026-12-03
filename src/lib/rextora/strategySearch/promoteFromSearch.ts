/**
 * Promote a Final PASS Strategy Search trial into Strategy Management.
 * Always creates a new strategy — never overwrites SAFE or existing ids.
 * SafeV44 trials → safe_params; Order Block trials → condition_builder + eventSequence.
 */

import { mergeSafeParams } from "../strategy/safeV44Params";
import { computeParamsHash } from "../strategy/strategyHash";
import {
  createStrategy,
  listStrategies,
  updateStrategyLastBacktest,
} from "../strategy/strategyStore";
import { type SafeV44Params, type StrategyTimeframe } from "../strategy/strategyTypes";
import { StrategySearchApiError } from "./jobApiService";
import {
  getJobExecutionProfile,
  resolveProfileEventSequenceCostModel,
} from "./jobExecutionProfile";
import { isPatternCandidateParams } from "./patternSearchSpaces";
import { classifyPersistedTrial, formatEvaluationEvidence, stampResearchEvaluation, buildResearchCostProvenance } from "./researchEvaluationIdentity";
import {
  getSearchJob,
  getSearchTrial,
  listSearchTrials,
  type StrategySearchStoreOptions,
} from "./jobStore";
import type {
  StrategySearchJob,
  StrategySearchTrial,
} from "./types";
import { describeLeverageFromParams } from "./leverageMode";
import { buildPatternSearchDefinition } from "./patternEventSequence";
import { resolvePatternFamilyFromParams } from "./patternSearchSpaces";
import { getPersistedJitterPassStatus } from "./persistedJitterGate";
import {
  getSearchPlan,
  saveSearchPlan,
} from "./searchPlan";
import { buildStrategyDisplayAlias } from "../results/researchDisplay";
import {
  buildReadableStrategyIdentity,
  type StrategyFamilyId,
} from "./readableStrategyName";
import { buildStrategyExecutionProvenance } from "../strategy/strategyExecutionProvenance";
import type { StrategyExecutionProvenance } from "../strategy/strategyExecutionProvenance";
import type { ResearchEngineCostModel } from "./researchEvaluationIdentity";
import { withResearchReferenceGraphLock } from "./researchReferenceLock";

export interface PromoteSearchCandidateInput {
  jobId: string;
  iteration: number;
  name?: string;
  clusterId?: string;
  storeOptions?: StrategySearchStoreOptions;
  ownerUserId?: string | null;
}

export type RegistrationState =
  | "not_registered"
  | "registered"
  | "duplicate"
  | "registration_failed";

export interface PromoteSearchCandidateResult {
  strategyId: string;
  strategyName: string;
  paramsHash: string;
  /** Canonical definition identity; distinct from SafeV44-compatible paramsHash. */
  strategyHash: string;
  /** Candidate identity captured by the immutable Search Plan. */
  sourceParamsHash: string | null;
  alreadyExists: boolean;
  existingStrategyId: string | null;
  registrationState: RegistrationState;
  strategyFamily: StrategyFamilyId;
  strategyTypeLabelKo: string;
  market: string | null;
  timeframe: string | null;
  params: Record<string, unknown>;
  lastBacktest: {
    totalReturn: number;
    mdd: number;
    trades: number;
    winRate: number;
    sharpe?: number | null;
    profitFactor?: number | null;
  } | null;
}

function recordPlanPromotion(
  jobId: string,
  result: PromoteSearchCandidateResult,
  iteration: number,
  store?: StrategySearchStoreOptions,
): void {
  const plan = getSearchPlan(jobId, store);
  if (!plan) return;
  const status =
    result.registrationState === "duplicate"
      ? "duplicate"
      : result.registrationState === "registered"
        ? "promoted"
        : "failed";
  const record = {
    paramsHash: result.paramsHash,
    iteration,
    status: status as "promoted" | "duplicate" | "failed",
    strategyId: result.strategyId,
    strategyName: result.strategyName,
    error: null,
    updatedAt: new Date().toISOString(),
  };
  saveSearchPlan(
    jobId,
    {
      ...plan,
      promotions: [
        ...plan.promotions.filter((p) => p.paramsHash !== result.paramsHash),
        record,
      ],
    },
    store,
  );
}

function findExistingByCandidateHash(
  candidateParamsHash: string,
  ownerUserId: string | null,
) {
  return listStrategies().find(
    (s) =>
      !s.locked &&
      (s.ownerUserId?.trim() || null) === ownerUserId &&
      (s.paramsHash === candidateParamsHash ||
        (typeof s.description === "string" &&
          s.description.includes(
            `candidateParamsHash=${candidateParamsHash}`,
          ))),
  );
}

function resolvePromotionEvaluationEvidence(input: {
  job: StrategySearchJob;
  trial: StrategySearchTrial;
  store?: StrategySearchStoreOptions;
}): {
  researchEvaluationHash: string;
  engineCostModel: string;
  rankingCompatibilityGroup: string;
  reconstructed: boolean;
} {
  const classified = classifyPersistedTrial(input.trial);
  if (
    !classified.promotionEligible ||
    classified.class === "UNKNOWN_LEGACY" ||
    classified.rankingCompatibilityGroup === "unknown_legacy"
  ) {
    throw new StrategySearchApiError(
      "INVALID_REQUEST",
      "unknown_legacy trials cannot be newly promoted",
      400,
    );
  }

  const hasAnyProvenance = Boolean(
    input.trial.researchEvaluationHash ||
      input.trial.engineCostModel ||
      input.trial.researchEvaluationIdentity ||
      input.trial.rankingCompatibilityGroup,
  );
  const hasCompleteProvenance = Boolean(
    input.trial.researchEvaluationHash &&
      input.trial.engineCostModel &&
      input.trial.researchEvaluationIdentity &&
      input.trial.rankingCompatibilityGroup &&
      input.trial.rankingCompatibilityGroup !== "unknown_legacy",
  );

  if (hasAnyProvenance && !hasCompleteProvenance) {
    throw new StrategySearchApiError(
      "INVALID_REQUEST",
      "promotion requires complete research evaluation evidence",
      400,
    );
  }

  if (hasCompleteProvenance) {
    return {
      researchEvaluationHash: input.trial.researchEvaluationHash as string,
      engineCostModel: input.trial.engineCostModel as string,
      rankingCompatibilityGroup: input.trial.rankingCompatibilityGroup as string,
      reconstructed: false,
    };
  }

  const profile = getJobExecutionProfile(input.job.id, input.store);
  if (
    !profile ||
    !input.job.config.evaluationWindows?.length ||
    !input.job.config.dataVersion
  ) {
    throw new StrategySearchApiError(
      "INVALID_REQUEST",
      "historical promotion blocked: evaluation evidence cannot be reconstructed",
      400,
    );
  }

  const stamped = stampResearchEvaluation({
    params: input.trial.params as Record<string, unknown>,
    paramsHash: input.trial.paramsHash,
    cost: profile.baseCostConfig,
    symbols: input.job.config.symbols,
    timeframe: input.job.config.timeframe,
    windows: input.job.config.evaluationWindows,
    dataVersion: input.job.config.dataVersion,
    evaluationBalance: profile.balance,
    passPolicy: profile.passPolicy,
    scoreWeights: profile.scoreWeights,
    costStressScenarios: profile.costStressScenarios,
    jitterConfig: profile.jitterConfig,
    ...(isPatternCandidateParams(input.trial.params as Record<string, unknown>)
      ? {
          engineCostModel: resolveProfileEventSequenceCostModel(profile),
        }
      : {}),
  });
  if (
    !stamped.researchEvaluationHash ||
    !stamped.classification.engineCostModel ||
    !stamped.classification.promotionEligible
  ) {
    throw new StrategySearchApiError(
      "INVALID_REQUEST",
      "historical promotion blocked: evaluation evidence cannot be reconstructed",
      400,
    );
  }

  return {
    researchEvaluationHash: stamped.researchEvaluationHash,
    engineCostModel: stamped.classification.engineCostModel,
    rankingCompatibilityGroup: stamped.classification.rankingCompatibilityGroup,
    reconstructed: true,
  };
}

function stampPromotionExecutionProvenance(input: {
  job: StrategySearchJob;
  trial: StrategySearchTrial;
  evaluation: {
    researchEvaluationHash: string;
    engineCostModel: string;
    rankingCompatibilityGroup: string;
    reconstructed: boolean;
  };
  store?: StrategySearchStoreOptions;
}): StrategyExecutionProvenance | undefined {
  const profile = getJobExecutionProfile(input.job.id, input.store);
  const engine = input.evaluation.engineCostModel as ResearchEngineCostModel;
  const costAssumptions =
    profile &&
    (engine === "safe_execution_price_v1" ||
      engine === "event_sequence_ledger_v0" ||
      engine === "event_sequence_execution_price_v1")
      ? buildResearchCostProvenance({
          engineCostModel: engine,
          cost: profile.baseCostConfig,
          costGuardK:
            typeof (input.trial.params as { cost_guard_k?: unknown }).cost_guard_k ===
            "number"
              ? ((input.trial.params as { cost_guard_k: number }).cost_guard_k)
              : null,
        })
      : undefined;
  return (
    buildStrategyExecutionProvenance({
      engineCostModel: input.evaluation.engineCostModel,
      rankingCompatibilityGroup: input.evaluation.rankingCompatibilityGroup,
      researchEvaluationHash: input.evaluation.researchEvaluationHash,
      sourceResearchJobId: input.job.id,
      sourceIteration: input.trial.iteration,
      candidateParamsHash: input.trial.paramsHash,
      reconstructed: input.evaluation.reconstructed,
      costAssumptions,
    }) ?? undefined
  );
}

function buildProvenanceDescription(input: {
  jobId: string;
  iteration: number;
  candidateId: string;
  candidateParamsHash: string;
  clusterId?: string;
  searchFamily: string;
  pattern: string | null;
  leverageLabel: string;
  identityLabel: string;
  symbols: string[];
  timeframe: string;
  evaluationEvidence?: string;
}): string {
  const clusterPart = input.clusterId
    ? ` · sourceClusterId=${input.clusterId}`
    : "";
  const patternPart = input.pattern
    ? ` · pattern=${input.pattern}`
    : "";
  return (
    `전략 탐색 · sourceResearchJobId=${input.jobId}` +
    ` · sourceTrialIteration=${input.iteration}${clusterPart}` +
    ` · candidateId=${input.candidateId}` +
    ` · candidateParamsHash=${input.candidateParamsHash}` +
    ` · structureFingerprint=${input.candidateParamsHash}` +
    ` · searchFamily=${input.searchFamily}${patternPart}` +
    ` · leverage=${input.leverageLabel}` +
    ` · ${input.identityLabel}` +
    ` · ${input.symbols.join(",")}` +
    ` · ${input.timeframe}` +
    (input.evaluationEvidence ?? "")
  );
}

function promoteSearchCandidateToStrategyLocked(
  input: PromoteSearchCandidateInput,
): PromoteSearchCandidateResult {
  const store = input.storeOptions;
  const job = getSearchJob(input.jobId, store);
  if (!job) {
    throw new StrategySearchApiError(
      "JOB_NOT_FOUND",
      `strategy-search job not found: ${input.jobId}`,
      404,
    );
  }
  const jobOwnerUserId = job.ownerUserId?.trim() || null;
  if (
    input.ownerUserId != null &&
    (input.ownerUserId.trim() || null) !== jobOwnerUserId
  ) {
    throw new StrategySearchApiError(
      "JOB_NOT_FOUND",
      "strategy-search job not found",
      404,
    );
  }
  if (job.config.symbols.length !== 1) {
    throw new StrategySearchApiError(
      "INVALID_REQUEST",
      "여러 시장 탐색 후보는 단일 시장을 선택해 다시 검증하기 전까지 전략 등록을 지원하지 않습니다.",
      409,
    );
  }
  const trial = getSearchTrial(input.jobId, input.iteration, store);
  if (!trial) {
    throw new StrategySearchApiError(
      "INVALID_REQUEST",
      `trial not found: iteration ${input.iteration}`,
      400,
    );
  }
  if (!trial.passed) {
    throw new StrategySearchApiError(
      "INVALID_REQUEST",
      "only Final PASS candidates can be promoted",
      400,
    );
  }
  if (
    job.config.jitter?.enabled !== false &&
    getPersistedJitterPassStatus(trial) !== true
  ) {
    throw new StrategySearchApiError(
      "INVALID_REQUEST",
      "promotion requires verified parameter-jitter evidence for this candidate",
      400,
    );
  }
  if (
    !trial.paramsHash ||
    trial.paramsHash.startsWith("duplicate_exhausted_")
  ) {
    throw new StrategySearchApiError(
      "PROTECTED_STRATEGY_VIOLATION",
      "protected or invalid candidate cannot be promoted",
      403,
    );
  }

  const patternFamily = resolvePatternFamilyFromParams(
    trial.params as Record<string, unknown>,
  );
  const isPattern = patternFamily != null;
  const market = job.config.symbols[0] ?? null;
  const identity = buildReadableStrategyIdentity(
    trial.params as Record<string, unknown>,
    trial.paramsHash,
    {
      comboAware: true,
      symbol: market ?? "BTCUSDT",
      timeframe: job.config.timeframe,
    },
  );
  const primary = trial.windowResults[0] ?? null;
  const lastBacktest =
    primary &&
    typeof primary.totalReturn === "number" &&
    typeof primary.mdd === "number" &&
    typeof primary.trades === "number"
      ? {
          totalReturn: primary.totalReturn as number,
          mdd: primary.mdd as number,
          trades: primary.trades as number,
          winRate:
            typeof primary.winRate === "number" ? (primary.winRate as number) : 0,
          sharpe:
            typeof primary.sharpe === "number" ? (primary.sharpe as number) : null,
          profitFactor:
            typeof primary.profitFactor === "number"
              ? (primary.profitFactor as number)
              : null,
        }
      : null;

  const tf = job.config.timeframe;
  const supportedStrategyTimeframes: readonly string[] = ["1m", "3m", "5m", "15m", "1h"];
  if (!supportedStrategyTimeframes.includes(tf)) {
    throw new StrategySearchApiError(
      "INVALID_REQUEST",
      "탐색 시간봉을 전략에 그대로 등록할 수 없어 등록을 중단했습니다.",
      409,
    );
  }
  const timeframe = tf as StrategyTimeframe;

  if (isPattern && patternFamily) {
    if (timeframe !== "5m" && timeframe !== "15m" && timeframe !== "1h") {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        "패턴 전략 등록은 현재 5분·15분·1시간 시간봉만 지원합니다. 탐색 시간봉을 바꾸지 않고 등록을 중단했습니다.",
        409,
      );
    }
    const existing = findExistingByCandidateHash(
      trial.paramsHash,
      jobOwnerUserId,
    );
    if (existing) {
      const dup: PromoteSearchCandidateResult = {
        strategyId: existing.id,
        strategyName: existing.name,
        paramsHash: existing.paramsHash,
        strategyHash: existing.strategyHash ?? existing.paramsHash,
        sourceParamsHash: existing.sourceParamsHash ?? trial.paramsHash,
        alreadyExists: true,
        existingStrategyId: existing.id,
        registrationState: "duplicate",
        strategyFamily: identity.strategyFamily,
        strategyTypeLabelKo: identity.strategyTypeLabelKo,
        market,
        timeframe: job.config.timeframe,
        params: { ...trial.params },
        lastBacktest,
      };
      recordPlanPromotion(input.jobId, dup, input.iteration, store);
      return dup;
    }

    const stop =
      typeof trial.params.stopAtrMult === "number"
        ? (trial.params.stopAtrMult as number)
        : 1.2;
    const tp =
      typeof trial.params.tpAtrMult === "number"
        ? (trial.params.tpAtrMult as number)
        : 2;
    const hold =
      typeof trial.params.maxHoldBars === "number"
        ? Math.trunc(trial.params.maxHoldBars as number)
        : 48;
    const shellParams = mergeSafeParams({
      sl_atr_mult: stop,
      tp_atr_mult: tp,
      max_hold_bars: hold,
    });
    const name =
      (input.name && input.name.trim()) || identity.readableName;
    const displayAlias = buildStrategyDisplayAlias({
      readableName: identity.readableName,
      paramsHash: trial.paramsHash,
    });
    const definition = buildPatternSearchDefinition({
      candidateId: "pending",
      strategyName: name,
      timeframe,
      symbols: [...job.config.symbols],
      params: trial.params as Record<string, unknown>,
      family: patternFamily,
    });
    if (!definition) {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        "pattern trial could not build eventSequence definition",
        400,
      );
    }

    const evaluation = resolvePromotionEvaluationEvidence({
      job,
      trial,
      store,
    });
    const created = createStrategy({
      ownerUserId: jobOwnerUserId,
      name,
      displayAlias,
      displayName: name,
      description: buildProvenanceDescription({
        jobId: job.id,
        iteration: input.iteration,
        candidateId: trial.candidateId,
        candidateParamsHash: trial.paramsHash,
        clusterId: input.clusterId,
        searchFamily: patternFamily,
        pattern: patternFamily,
        leverageLabel: describeLeverageFromParams(
          trial.params as Record<string, unknown>,
        ),
        identityLabel: identity.strategyTypeLabelKo,
        symbols: job.config.symbols,
        timeframe: job.config.timeframe,
        evaluationEvidence: formatEvaluationEvidence(evaluation),
      }),
      params: shellParams,
      timeframe,
      strategyType: "condition_builder",
      definition,
      sourceParamsHash: trial.paramsHash,
      executionProvenance: stampPromotionExecutionProvenance({
        job,
        trial,
        evaluation,
        store,
      }),
    });

    if (lastBacktest) {
      try {
        updateStrategyLastBacktest(created.id, {
          totalReturn: lastBacktest.totalReturn,
          mdd: lastBacktest.mdd,
          trades: lastBacktest.trades,
          winRate: lastBacktest.winRate,
        });
      } catch {
        /* non-fatal enrichment */
      }
    }

    const createdResult: PromoteSearchCandidateResult = {
      strategyId: created.id,
      strategyName: created.name,
      paramsHash: created.paramsHash,
      strategyHash: created.strategyHash ?? created.paramsHash,
      sourceParamsHash: created.sourceParamsHash ?? trial.paramsHash,
      alreadyExists: false,
      existingStrategyId: null,
      registrationState: "registered",
      strategyFamily: identity.strategyFamily,
      strategyTypeLabelKo: identity.strategyTypeLabelKo,
      market,
      timeframe: job.config.timeframe,
      params: { ...trial.params },
      lastBacktest,
    };
    recordPlanPromotion(input.jobId, createdResult, input.iteration, store);
    return createdResult;
  }

  const params = mergeSafeParams(trial.params as Partial<SafeV44Params>);
  const paramsHash = computeParamsHash(params);
  const leverageLabel = describeLeverageFromParams(
    params as unknown as Record<string, unknown>,
  );

  const existing = listStrategies().find(
    (s) =>
      !s.locked &&
      (s.ownerUserId?.trim() || null) === jobOwnerUserId &&
      (s.paramsHash === paramsHash || s.paramsHash === trial.paramsHash),
  );
  if (existing) {
    const dup: PromoteSearchCandidateResult = {
      strategyId: existing.id,
      strategyName: existing.name,
      paramsHash: existing.paramsHash,
      strategyHash: existing.strategyHash ?? existing.paramsHash,
      sourceParamsHash: existing.sourceParamsHash ?? trial.paramsHash,
      alreadyExists: true,
      existingStrategyId: existing.id,
      registrationState: "duplicate",
      strategyFamily: identity.strategyFamily,
      strategyTypeLabelKo: identity.strategyTypeLabelKo,
      market,
      timeframe: job.config.timeframe,
      params: { ...params },
      lastBacktest,
    };
    recordPlanPromotion(input.jobId, dup, input.iteration, store);
    return dup;
  }

  const name =
    (input.name && input.name.trim()) || identity.readableName;
  const displayAlias = buildStrategyDisplayAlias({
    readableName: identity.readableName,
    paramsHash: trial.paramsHash,
  });

  const evaluation = resolvePromotionEvaluationEvidence({
    job,
    trial,
    store,
  });
  const created = createStrategy({
    ownerUserId: jobOwnerUserId,
    name,
    displayAlias,
    displayName: name,
    description: buildProvenanceDescription({
      jobId: job.id,
      iteration: input.iteration,
      candidateId: trial.candidateId,
      candidateParamsHash: trial.paramsHash,
      clusterId: input.clusterId,
      searchFamily: "safe_v44",
      pattern: null,
      leverageLabel,
      identityLabel: identity.strategyTypeLabelKo,
      symbols: job.config.symbols,
      timeframe: job.config.timeframe,
      evaluationEvidence: formatEvaluationEvidence(evaluation),
    }),
    params,
    timeframe,
    strategyType: "safe_params",
    sourceParamsHash: trial.paramsHash,
    executionProvenance: stampPromotionExecutionProvenance({
      job,
      trial,
      evaluation,
      store,
    }),
  });

  if (lastBacktest) {
    try {
      updateStrategyLastBacktest(created.id, {
        totalReturn: lastBacktest.totalReturn,
        mdd: lastBacktest.mdd,
        trades: lastBacktest.trades,
        winRate: lastBacktest.winRate,
      });
    } catch {
      /* non-fatal enrichment */
    }
  }

  const createdResult: PromoteSearchCandidateResult = {
    strategyId: created.id,
    strategyName: created.name,
    paramsHash: created.paramsHash,
    strategyHash: created.strategyHash ?? created.paramsHash,
    sourceParamsHash: created.sourceParamsHash ?? trial.paramsHash,
    alreadyExists: false,
    existingStrategyId: null,
    registrationState: "registered",
    strategyFamily: identity.strategyFamily,
    strategyTypeLabelKo: identity.strategyTypeLabelKo,
    market,
    timeframe: job.config.timeframe,
    params: { ...params },
    lastBacktest,
  };
  recordPlanPromotion(input.jobId, createdResult, input.iteration, store);
  return createdResult;
}

export function promoteSearchCandidateToStrategy(
  input: PromoteSearchCandidateInput,
): PromoteSearchCandidateResult {
  return withResearchReferenceGraphLock(input.storeOptions, () =>
    promoteSearchCandidateToStrategyLocked(input),
  );
}

/** Explicit multi-select registration — only the given iterations. */
export function promoteSelectedTrialsFromJob(
  jobId: string,
  iterations: number[],
  storeOptions?: StrategySearchStoreOptions,
  ownerUserId?: string | null,
): PromoteSearchCandidateResult[] {
  const unique = [...new Set(iterations.filter((n) => Number.isInteger(n)))];
  const out: PromoteSearchCandidateResult[] = [];
  const seen = new Set<string>();
  for (const iteration of unique) {
    const identityTrial = getSearchTrial(jobId, iteration, storeOptions);
    if (!identityTrial) {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        `trial not found: iteration ${iteration}`,
        400,
      );
    }
    if (seen.has(identityTrial.paramsHash)) continue;
    seen.add(identityTrial.paramsHash);
    out.push(
      promoteSearchCandidateToStrategy({
        jobId,
        iteration,
        storeOptions,
        ownerUserId,
      }),
    );
  }
  return out;
}

/**
 * @deprecated Prefer promoteSelectedTrialsFromJob. Kept for explicit bulk API
 * when caller intentionally registers every Final PASS (not used by UI).
 */
export function promoteAllPassedTrialsFromJob(
  jobId: string,
  storeOptions?: StrategySearchStoreOptions,
): PromoteSearchCandidateResult[] {
  const trials = listSearchTrials(jobId, storeOptions)
    .filter((t) => t.passed)
    .sort((a, b) => a.iteration - b.iteration);
  return promoteSelectedTrialsFromJob(
    jobId,
    trials.map((t) => t.iteration),
    storeOptions,
  );
}
