/**
 * Strategy Search API service — thin orchestration over Phase 1–5 modules.
 * Route handlers must call this; they must not run the search loop themselves.
 */

import fs from "node:fs";
import { readResearchOperations } from "./researchOperations";
import path from "node:path";
import { createHash, randomUUID } from "node:crypto";
import { RETIRED_SAFE_FILE_NAME } from "../strategy/retiredSafeBaseline";
import { canReadStrategySearchResource, legacyOwnershipMarker } from "../auth/searchResourceAccess";
import {
  sanitizeRecentActivityEvents,
  type StrategySearchActivityEvent,
} from "./activityTelemetry";
import {
  readRunnerPayloadFromCheckpoint,
} from "./jobCheckpoint";
import {
  StrategySearchApiValidationError,
  validateCreateSearchJobBody,
} from "./jobApiValidation";
import {
  getJobExecutionProfile,
  saveJobExecutionProfile,
} from "./jobExecutionProfile";
import {
  StrategySearchExecutionRegistryError,
  isSearchJobExecutionActive,
  planHasNormalTerminalCompletionReason,
  startSearchJobExecution,
  type SearchJobExecutionDeps,
} from "./jobExecutionRegistry";
import {
  MAX_SEARCH_FAILURE_RETRIES,
  StrategySearchPersistenceError,
  createSearchJob,
  ensureSearchJob,
  getSearchJob,
  getSearchTrial,
  listSearchJobIndexReadOnlyPage,
  listSearchJobs,
  listSearchTrials,
  type StrategySearchStoreOptions,
} from "./jobStore";
import { isValidStrategySearchJobId } from "./searchId";
import { withResearchReferenceGraphLock } from "./researchReferenceLock";
import { buildCompletedAnalysisContextApi } from "./completedAnalysisContext";
import {
  activeElapsedMs,
  computeExpectedCompletionAtMs,
  createEmptySearchPlan,
  normalizeResearchObjectiveKo,
  normalizeSearchResearchHypotheses,
  getSearchPlan,
  markPlanPaused,
  markPlanResumed,
  saveSearchPlan,
  type StrategySearchPlan,
  type SearchSettingSourceSnapshot,
} from "./searchPlan";
import type { PaperResearchBasisSnapshot } from "./paperResearchBasis";
import type { BacktestResearchBasisSnapshot } from "./backtestResearchBasis";
import type { StrategyResearchBasisSnapshot } from "./strategyResearchBasis";
import { resolveTerminationReason } from "./terminationReason";
import {
  SEARCH_FAMILY_LABELS_KO,
  matchesSearchFamilyGatePassHypothesis,
} from "../agent/v2/research/hypothesisOutcomeEvaluation";
import {
  deriveCanonicalCounters,
  deriveErrorRateWarning,
} from "./jobStatistics";
import { SAFETY_BUDGET_CEILING } from "./searchPlan";
import {
  buildSymbolSelectionEvidence,
  isSymbolSelectionConsistentWithActualSymbols,
} from "./symbolSelection";
import { classifyEngineError } from "./engineErrorClassification";
import { recoverMissingJobRecord } from "./jobRecordRecovery";
import { resolveSpacesForDepth } from "./operatorProfiles";
import {
  buildSearchObjectiveSettingProvenance,
  isSearchObjectiveProvenanceCurrent,
} from "./searchObjectiveProvenance";
import {
  getSearchSpaceById,
  rangesForSpace,
  resolveSelectedSearchSpaces,
} from "./searchSpaces";
import { listStrategies } from "../strategy/strategyStore";
import { buildReadableStrategyIdentity } from "./readableStrategyName";
import { getPersistedJitterPassStatus } from "./persistedJitterGate";
import { getPersistedCostStressPassStatus } from "./persistedCostStressGate";
import {
  STRATEGY_SEARCH_HISTORY_VISIBLE_DEFAULT,
  compareJobsNewestFirst,
  manualDeleteBlockMessageKo,
  type ManualDeleteBlockReason,
} from "./historyRetention";
import {
  executeResearchJobDeletion,
  ResearchJobDeletionError,
  ResearchJobDeletionRequestError,
} from "./deletionSafety";
import { strategySearchRoot } from "../storage/runtimePaths";
import {
  getJobArchiveRecord,
  getJobArchiveRecordReadOnly,
  isJobArchived,
  listArchivedResearchJobs,
  listVisibleResearchJobs,
  restoreArchivedResearchJob,
} from "./jobArchive";
import {
  StrategySearchJobRunnerError,
  requestSearchJobPause,
  resumeSearchJobForRun,
} from "./jobRunner";
import {
  StrategySearchJobStateError,
  transitionJobToQueued,
} from "./jobState";
import { requestCancelWithFinalization } from "./cancellationLifecycle";
import {
  completeInterruptedJobAtDeadline,
  inspectInterruptedRecovery,
  normalizeQueuedContinuationRuntimeIfNeeded,
  prepareInterruptedJobForRecovery,
  restoreQueuedContinuationPlan,
  rollbackPreparedInterruptedRecovery,
} from "./processInterruption";
import {
  getResearchTop10,
  rankChangeLabelShort,
} from "./researchTop10";
import { buildPersistedSearchSummary } from "./persistedSearchSummary";
import { combinationLabelKo } from "./patternCombination";
import {
  classifyPersistedTrial,
  isVerifiedFinalPassTrial,
  reconstructGroupBestFromTrials,
  sortTrialsByChampA,
} from "./researchEvaluationIdentity";
import {
  hasAuthoritativeRankingGroups,
  resolveEvaluationProvenance,
} from "../researchRankingReadModel";
import type {
  StrategySearchBestCandidateReference,
  StrategySearchJob,
  StrategySearchTrial,
} from "./types";

export type StrategySearchApiErrorCode =
  | "INVALID_REQUEST"
  | "JOB_NOT_FOUND"
  | "INVALID_STATE"
  | "JOB_ALREADY_RUNNING"
  | "EXECUTION_CAPACITY_REACHED"
  | "PENDING_JOB_LIMIT_REACHED"
  | "CORRUPT_CHECKPOINT"
  | "UNSUPPORTED_CHECKPOINT_VERSION"
  | "PROTECTED_STRATEGY_VIOLATION"
  | "INTERNAL_EXECUTION_FAILURE"
  | "MISSING_EXECUTION_PROFILE";

export class StrategySearchApiError extends Error {
  readonly code: StrategySearchApiErrorCode;
  readonly httpStatus: number;
  readonly details: string[];

  constructor(
    code: StrategySearchApiErrorCode,
    message: string,
    httpStatus: number,
    details: string[] = [],
  ) {
    super(message);
    this.name = "StrategySearchApiError";
    this.code = code;
    this.httpStatus = httpStatus;
    this.details = details;
  }
}

/** User-facing outcome bucket. Not a lifecycle transition. */
export type StrategySearchOutcomePresentation =
  | "queued"
  | "running"
  | "interrupted"
  | "completed"
  | "user_stopped"
  | "cancelled"
  | "partial_completed"
  | "failed"
  | null;

export function presentStrategySearchOutcome(input: {
  status: StrategySearchJob["status"];
  preservedCandidateCount?: number | null;
}): StrategySearchOutcomePresentation {
  if (input.status === "running" || input.status === "pause_requested") {
    return "running";
  }
  if (input.status === "queued") return "queued";
  if (input.status === "interrupted") return "interrupted";
  if (input.status === "paused") return "user_stopped";
  if (input.status === "cancelled" || input.status === "cancel_requested") {
    return "cancelled";
  }
  if (input.status === "completed") return "completed";
  if (input.status === "failed") {
    return (input.preservedCandidateCount ?? 0) > 0
      ? "partial_completed"
      : "failed";
  }
  return null;
}

export interface StrategySearchJobSummary {
  id: string;
  status: StrategySearchJob["status"];
  createdAt: string;
  updatedAt: string;
  startedAt: string | null;
  finishedAt: string | null;
  /** Authoritative evaluation-window bounds from completed analysis context (UTC ISO). */
  analysisStartUtc: string | null;
  analysisEndUtc: string | null;
  /** Flat active elapsed for Dashboard/Research (null for legacy). */
  elapsedMs?: number | null;
  /** Remaining active duration vs maxRuntimeMs (null for legacy). */
  remainingMs?: number | null;
  maxRuntimeMs?: number | null;
  campaignStartedAtMs?: number | null;
  pausedAtMs?: number | null;
  accumulatedPauseMs?: number | null;
  interruptedAtMs?: number | null;
  accumulatedInterruptionMs?: number | null;
  recoveryBlocker?: string | null;
  resumedAtMs?: number | null;
  ownerUserId?: string | null;
  legacyUnspecifiedOwner?: boolean;
  ownershipLabelKo?: string | null;
  expectedCompletionAtMs?: number | null;
  maxIterations: number | null;
  completedIterations: number;
  nextIteration: number;
  progressRatio: number | null;
  statistics: {
    generated: number;
    evaluated: number;
    passed: number;
    failed: number;
    stressPassed: number;
    jitterPassed: number;
    duplicates: number;
    errors: number;
    bestScore: number | null;
    averageScore: number | null;
    elapsedMs: number;
    remainingEstimateMs: number | null;
  } | null;
  bestScore: number | null;
  bestCandidateHash: string | null;
  bestPassedCandidateHash: string | null;
  bestFinalRecommendableCandidateHash?: string | null;
  /** Authoritative group ranking. Scalars above are compatibility-only. */
  rankingGroups?: Array<{
    rankingCompatibilityGroup:
      | "safe_execution_price_v1"
      | "event_sequence_execution_price_v1"
      | "event_sequence_ledger_v0";
    engineCostModel:
      | "safe_execution_price_v1"
      | "event_sequence_execution_price_v1"
      | "event_sequence_ledger_v0";
    rankingEligible: true;
    bestCandidate: StrategySearchBestCandidateReference | null;
    bestPassedCandidate: StrategySearchBestCandidateReference | null;
    bestFinalRecommendableCandidate?: StrategySearchBestCandidateReference | null;
    topCandidates: Array<{
      iteration: number;
      paramsHash: string;
      score: number | null;
      passed: boolean;
      researchEvaluationHash?: string | null;
      engineCostModel?: string | null;
      rankingCompatibilityGroup?: string | null;
      rankingEligible?: boolean;
      promotionEligible?: boolean;
      provenanceStatus?:
        | "stamped"
        | "reconstructed"
        | "legacy_unclassified"
        | null;
    }>;
  }>;
  unknownLegacy?: {
    rankingCompatibilityGroup: "unknown_legacy";
    rankingEligible: false;
    promotionEligible: false;
    provenanceStatus: "legacy_unclassified";
    count: number;
  };
  failureMessage: string | null;
  /** Explicit recoverable-failure retries already consumed by this job. */
  failureRetryCount: number;
  /** Canonical termination reason — never blank when status=failed. */
  terminationReason?: string | null;
  executionActive: boolean;
  searchVersion: string;
  symbols: string[];
  timeframe: string;
  seed: number;
  /** True when job completed because the parameter space was exhausted. */
  searchSpaceExhausted: boolean;
  /** Operator-facing search name (from strategyTemplateId). */
  searchName: string;
  /** Additive operator/plan fields (null/omitted for legacy jobs). */
  depthProfile?: string | null;
  qualificationProfile?: string | null;
  qualifiedTarget?: number | null;
  /**
   * Campaign/final qualified count from plan.qualifiedHashes.
   * Distinct from statistics.passed (gate-pass count).
   */
  qualifiedCount?: number | null;
  /** Live checkpoint statistics.evaluated. */
  evaluatedCount?: number | null;
  /** Live checkpoint statistics.passed (complete evaluation gates). */
  gatePassedCount?: number | null;
  /** Live checkpoint statistics.failed. */
  rejectedCount?: number | null;
  /** Live checkpoint statistics.errors. */
  errorCount?: number | null;
  /** Bounded customer-safe live activity. Never includes params/hashes. */
  recentActivityEvents?: StrategySearchActivityEvent[];
  uniqueEvaluatedCount?: number | null;
  duplicateSkippedCount?: number | null;
  exhaustedSpaceCount?: number | null;
  completionReason?: string | null;
  candidateBudget?: number | null;
  /** Configured hard total evaluation cap (not the replenishable allocation). */
  maxExperiments?: number | null;
  promotionWarnings?: number | null;
  /**
   * Derived live error-rate warning (not persisted).
   * Same metric as errorAutoPauseRate: errors / evaluated.
   */
  errorRate?: number;
  errorWarningActive?: boolean;
  errorWarningRate?: number;
  /** Current search family label (operator-facing). */
  currentSearchFamily?: string | null;
  /** Full combination label when multi-pattern plan is active. */
  currentCombinationLabel?: string | null;
  /** Selected combination families for running header honesty. */
  patternCombinationFamilies?: string[] | null;
  /** Combination operator when multi-pattern. */
  patternCombinationOperator?: string | null;
  /** 1-based stage index / total for progression UI. */
  searchStageIndex?: number | null;
  searchStageTotal?: number | null;
  /** Ordered family progression for the campaign. */
  searchProgression?: Array<{
    id: string;
    labelKo: string;
    status: string;
    budgetAllocated?: number | null;
    budgetSpent?: number | null;
    uniqueEvaluated?: number | null;
  }> | null;
  /** Best verified return from best-passed trial, when available. */
  bestReturn?: number | null;
  currentBestSummary?: string | null;
  /** Global candidates remaining. */
  remainingBudget?: number | null;
  /** Global candidates used. */
  candidateBudgetUsed?: number | null;
  /** Overall research progress 0–100. */
  overallProgressPct?: number | null;
  /** Current family improvement label (same as active space). */
  currentImprovementStage?: string | null;
  /** Active family remaining budget. */
  familyBudgetRemaining?: number | null;
  /**
   * Applied search-space mutation summary from plan.lastMutation (null if none/advisory-only).
   * Only present when mutations were actually applied to ranges.
   */
  lastMutation?: {
    appliedAt: string;
    weaknessCategories: string[];
    mutationCount: number;
    firstChange: {
      key: string;
      field: "min" | "max" | "step" | "defaultValue";
      from: number;
      to: number;
      reason: string;
    } | null;
  } | null;
  /** Canonical counter breakdown (errors ⊆ failed). */
  counters?: {
    evaluated: number;
    qualified: number;
    rejected: number;
    evaluationErrors: number;
    invariantOk: boolean;
    equation: string;
  } | null;
  /** Soft operator budget at create time (before deadline replenish). */
  initialCandidateBudget?: number | null;
  /** Hard safety ceiling — never a normal completion target. */
  resourceSafetyCeiling?: number | null;
  /** Presentation outcome; persisted status may remain failed. */
  outcomePresentation?: StrategySearchOutcomePresentation;
  candidatesPreserved?: boolean;
  preservedCandidateCount?: number | null;
  retryable?: boolean;
  failedStage?: string | null;
  lastSuccessfulStage?: string | null;
  terminationDetail?: string | null;
  symbolSelection?: {
    mode: "recommended" | "manual";
    selectedSymbol: string;
    reasonKo: string;
    liquidityStatus: string;
    volatilityStatus: string;
    dataAvailability: string;
    excludedAlternatives: Array<{ symbol: string; reasonKo: string }>;
  } | null;
  currentBestRisk?: {
    netReturn: number | null;
    maxDrawdown: number | null;
    tradeCount: number | null;
    totalCost: number | null;
    profitFactor: number | null;
    robustnessStatus: string;
    overfittingRisk: string;
    eligibilityStatus: string;
    recommendable: boolean;
  } | null;
  /** True when job has an active archive sidecar (hidden from default history). */
  isArchived?: boolean;
  /** Live Research Top-10 shortlist (persisted; updated during run). */
  liveTop10?: {
    updatedAt: string;
    finalizedAt: string | null;
    phase: "live" | "final";
    entries: Array<{
      rank: number;
      previousRank: number | null;
      candidateId?: string;
      sourceTrialIteration?: number;
      sourceResearchJobId?: string;
      displayAlias: string;
      readableName: string;
      strategyFamily?: string;
      strategyHash: string;
      netReturn: number | null;
      maxDrawdown: number | null;
      tradeCount: number | null;
      profitFactor: number | null;
      winRate: number | null;
      sharpe: number | null;
      patternStack: string;
      confidence: string;
      risk: string;
      miniSeries: number[] | null;
      costStatus: string;
      robustnessStatus: string;
      sampleConfidence: string;
      leverageLabel: string;
      rankReason: string;
      rankChange: string;
      rankChangeShort: string;
      movementReasonKo: string;
      roleBadges: string[];
      eligibilityStatus?: string;
      recommendable?: boolean;
      registrationState?: string;
      overfittingRisk?: string;
      score?: number | null;
      previousNetReturn?: number | null;
      previousMaxDrawdown?: number | null;
      previousTradeCount?: number | null;
      previousScore?: number | null;
    }>;
  } | null;
}

export type CompletedAnalysisContextApi =
  import("./completedAnalysisContext").CompletedAnalysisContextApi;

export interface StrategySearchJobDetail extends StrategySearchJobSummary {
  researchOperations?: import("./researchOperations").ResearchOperationEvent[];
  heldOutValidationReserved?: boolean;
  /** Customer-safe completed analysis context (completed jobs only). */
  completedAnalysisContext?: CompletedAnalysisContextApi | null;
  config: {
    searchVersion: string;
    strategyTemplateId: string;
    symbols: string[];
    timeframe: string;
    dataVersion: string;
    seed: number;
    generatorType: StrategySearchJob["config"]["generatorType"];
    maxIterations: number | null;
    parameterRangeKeys: string[];
    evaluationWindowIds: string[];
    /** Exact configured UTC evaluation ranges; IDs alone are not period identity. */
    evaluationWindows: Array<{
      id: string;
      label: string;
      fromOpenTime: number;
      toOpenTime: number;
      requiredForPass: boolean;
    }>;
  };
  checkpoint: {
    completedIterations: number;
    nextIteration: number;
    bestCandidate: StrategySearchBestCandidateReference | null;
    bestPassedCandidate: StrategySearchBestCandidateReference | null;
    bestFinalRecommendableCandidate: StrategySearchBestCandidateReference | null;
    updatedAt: string;
    hasRunnerPayload: boolean;
  };
  appliedSearchSummary?: ReturnType<typeof buildPersistedSearchSummary>;
}

export interface StrategySearchBestResultResponse {
  bestCandidate: StrategySearchBestCandidateReference | null;
  bestPassedCandidate: StrategySearchBestCandidateReference | null;
  bestFinalRecommendableCandidate?: StrategySearchBestCandidateReference | null;
  rankingGroups?: StrategySearchJobSummary["rankingGroups"];
  unknownLegacy?: StrategySearchJobSummary["unknownLegacy"];
  rankingAuthority?: "rankingGroups" | "legacy_scalar";
  bestTrial: StrategySearchTrial | null;
  bestPassedTrial: StrategySearchTrial | null;
  gateNotes: {
    bestCandidatePassedFinal: boolean | null;
    bestPassedCandidatePassedFinal: boolean | null;
    /** Trial.passed is final PASS (base ∧ stress ∧ jitter). */
    finalPassMeaning: string;
  };
}

function trialRankingEvidence(trial: StrategySearchTrial) {
  const classified = classifyPersistedTrial(trial);
  const provenanceStatus = resolveEvaluationProvenance({
    rankingCompatibilityGroup: classified.rankingCompatibilityGroup,
    researchEvaluationHash: trial.researchEvaluationHash ?? null,
  });
  return {
    researchEvaluationHash: trial.researchEvaluationHash ?? null,
    engineCostModel: classified.engineCostModel,
    rankingCompatibilityGroup: classified.rankingCompatibilityGroup,
    rankingEligible: classified.rankingEligible,
    promotionEligible: classified.promotionEligible,
    provenanceStatus,
  };
}

function buildRankingReadModel(
  job: StrategySearchJob,
  options?: StrategySearchStoreOptions,
  rankingTrialScan = true,
): Pick<StrategySearchJobSummary, "rankingGroups" | "unknownLegacy"> {
  const expectedStressScenarios = getJobExecutionProfile(job.id, options)?.costStressScenarios;
  const verifiedSearchPassRef = (
    ref: StrategySearchBestCandidateReference | null | undefined,
  ): StrategySearchBestCandidateReference | null => {
    if (!ref || ref.passed !== true) return null;
    const trial = getSearchTrial(job.id, ref.iteration, options);
    if (!trial || trial.passed !== true || trial.paramsHash !== ref.paramsHash) return null;
    return { ...ref, passed: true };
  };
  const verifiedFinalPassRef = (
    ref: StrategySearchBestCandidateReference | null | undefined,
  ): StrategySearchBestCandidateReference | null => {
    if (!ref || ref.passed !== true) return null;
    const trial = getSearchTrial(job.id, ref.iteration, options);
    if (!trial || trial.passed !== true || trial.paramsHash !== ref.paramsHash) return null;
    if (getPersistedCostStressPassStatus({
      rows: trial.costStressResults,
      expectedScenarios: expectedStressScenarios,
    }) !== true) {
      return null;
    }
    if (
      job.config.jitter?.enabled !== false &&
      getPersistedJitterPassStatus(trial) !== true
    ) return null;
    return { ...ref, passed: true };
  };
  const checkpointGroups = job.checkpoint.bestByCompatibilityGroup;
  if (checkpointGroups?.length) {
    const reconstructedGroups = rankingTrialScan
      ? reconstructGroupBestFromTrials(
          listSearchTrials(job.id, options),
          getJobExecutionProfile(job.id, options)?.rankingObjective ?? "balanced_composite",
          {
            jitterRequired: job.config.jitter?.enabled !== false,
            expectedCostStressScenarios: expectedStressScenarios,
          },
        )
      : [];
    return {
      rankingGroups: checkpointGroups.map((row) => ({
        rankingCompatibilityGroup: row.rankingCompatibilityGroup,
        engineCostModel: row.rankingCompatibilityGroup,
        rankingEligible: true as const,
        bestCandidate: row.bestCandidate ? { ...row.bestCandidate } : null,
        bestPassedCandidate: verifiedSearchPassRef(row.bestPassedCandidate),
        bestFinalRecommendableCandidate:
          verifiedFinalPassRef(row.bestFinalRecommendableCandidate) ??
          reconstructedGroups.find(
            (candidate) => candidate.rankingCompatibilityGroup === row.rankingCompatibilityGroup,
          )?.bestFinalRecommendableCandidate ?? null,
        topCandidates: [],
      })),
      unknownLegacy: {
        rankingCompatibilityGroup: "unknown_legacy" as const,
        rankingEligible: false as const,
        promotionEligible: false as const,
        provenanceStatus: "legacy_unclassified" as const,
        count: 0,
      },
    };
  }
  if (!rankingTrialScan) {
    return {
      rankingGroups: [],
      unknownLegacy: {
        rankingCompatibilityGroup: "unknown_legacy" as const,
        rankingEligible: false as const,
        promotionEligible: false as const,
        provenanceStatus: "legacy_unclassified" as const,
        count: 0,
      },
    };
  }
  const trials = listSearchTrials(job.id, options);
  const groups = reconstructGroupBestFromTrials(
    trials,
    getJobExecutionProfile(job.id, options)?.rankingObjective ?? "balanced_composite",
    {
      jitterRequired: job.config.jitter?.enabled !== false,
      expectedCostStressScenarios: expectedStressScenarios,
    },
  );
  return {
    rankingGroups: groups.map((row) => ({
      rankingCompatibilityGroup: row.rankingCompatibilityGroup,
      engineCostModel: row.rankingCompatibilityGroup,
      rankingEligible: true as const,
      bestCandidate: row.bestCandidate ? { ...row.bestCandidate } : null,
      bestPassedCandidate: verifiedSearchPassRef(row.bestPassedCandidate),
      bestFinalRecommendableCandidate: verifiedFinalPassRef(row.bestFinalRecommendableCandidate),
      topCandidates: sortTrialsByChampA(
        trials.filter((trial) => {
          const classified = classifyPersistedTrial(trial);
          return (
            classified.rankingEligible &&
            classified.rankingCompatibilityGroup ===
              row.rankingCompatibilityGroup
          );
        }),
      )
        .slice(0, 10)
        .map((trial) => ({
          iteration: trial.iteration,
          paramsHash: trial.paramsHash,
          score: trial.score,
          passed: trial.passed,
          ...trialRankingEvidence(trial),
        })),
    })),
    unknownLegacy: {
      rankingCompatibilityGroup: "unknown_legacy" as const,
      rankingEligible: false as const,
      promotionEligible: false as const,
      provenanceStatus: "legacy_unclassified" as const,
      count: trials.filter(
        (trial) => classifyPersistedTrial(trial).class === "UNKNOWN_LEGACY",
      ).length,
    },
  };
}

const DEFAULT_TRIAL_LIMIT = 50;
const MAX_TRIAL_LIMIT = 200;

interface SearchCreationIdempotencyRecord {
  schemaVersion: 1;
  keyHash: string;
  requestHash: string;
  jobId: string;
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) {
    return `[${value.map(stableSerialize).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function digest(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function deterministicJobIdFromDigest(hex: string): string {
  const uuid = hex.slice(0, 32);
  return `search_${uuid.slice(0, 8)}-${uuid.slice(8, 12)}-${uuid.slice(12, 16)}-${uuid.slice(16, 20)}-${uuid.slice(20, 32)}`;
}

/**
 * Reserve one stable Search identity for an owner-scoped tool approval.
 * The small sidecar is written before the job record so a retry after process
 * loss can recreate/reconcile the same job, while a changed request using the
 * same key fails closed.
 */
function reserveSearchCreationIdentity(input: {
  rootDir: string;
  ownerUserId: string | null;
  idempotencyKey: string;
  request: unknown;
}): string {
  const owner = input.ownerUserId?.trim() || null;
  const keyHash = digest(stableSerialize([owner, input.idempotencyKey]));
  const requestHash = digest(stableSerialize({ owner, request: input.request }));
  const jobId = deterministicJobIdFromDigest(keyHash);
  const directory = path.join(input.rootDir, "agent-search-idempotency");
  const file = path.join(directory, `${keyHash}.json`);
  fs.mkdirSync(directory, { recursive: true });

  const verifyExisting = (): string => {
    let record: SearchCreationIdempotencyRecord;
    try {
      record = JSON.parse(fs.readFileSync(file, "utf8")) as SearchCreationIdempotencyRecord;
    } catch {
      throw new StrategySearchApiError(
        "INTERNAL_EXECUTION_FAILURE",
        "Search 요청의 멱등성 기록을 확인할 수 없습니다. 중복 실행을 막기 위해 요청을 중단했습니다.",
        500,
      );
    }
    if (
      record.schemaVersion !== 1 ||
      record.keyHash !== keyHash ||
      record.jobId !== jobId ||
      record.requestHash !== requestHash
    ) {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        "같은 Search 승인 키에 다른 요청이 연결되어 실행을 중단했습니다.",
        409,
      );
    }
    return record.jobId;
  };

  if (fs.existsSync(file)) return verifyExisting();
  const record: SearchCreationIdempotencyRecord = {
    schemaVersion: 1,
    keyHash,
    requestHash,
    jobId,
  };
  let fd: number | null = null;
  try {
    fd = fs.openSync(file, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(record), "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    return jobId;
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    if ((error as NodeJS.ErrnoException).code === "EEXIST") {
      return verifyExisting();
    }
    throw error;
  }
}

function removeUncreatedSearchReservation(input: {
  rootDir: string;
  ownerUserId: string | null;
  idempotencyKey: string;
}): void {
  const owner = input.ownerUserId?.trim() || null;
  const keyHash = digest(stableSerialize([owner, input.idempotencyKey]));
  const jobId = deterministicJobIdFromDigest(keyHash);
  try {
    if (getSearchJob(jobId, { rootDir: input.rootDir })) return;
  } catch {
    // Preserve the reservation if the corresponding job record is ambiguous.
    return;
  }
  const file = path.join(input.rootDir, "agent-search-idempotency", `${keyHash}.json`);
  if (!fs.existsSync(file)) return;
  try {
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as SearchCreationIdempotencyRecord;
    if (
      record.schemaVersion === 1 &&
      record.keyHash === keyHash &&
      record.jobId === jobId &&
      typeof record.requestHash === "string" &&
      /^[a-f0-9]{64}$/i.test(record.requestHash)
    ) {
      fs.unlinkSync(file);
    }
  } catch {
    // Preserve ambiguous reservation evidence; only verified records are removed.
  }
}

/** Test-only default store root so route handlers can use temp dirs. */
let defaultStoreOptionsForTests: StrategySearchStoreOptions | null = null;

export function setStrategySearchApiStoreOptionsForTests(
  options: StrategySearchStoreOptions | null,
): void {
  defaultStoreOptionsForTests = options;
}

function resolveStore(
  options?: StrategySearchStoreOptions,
): StrategySearchStoreOptions | undefined {
  if (!defaultStoreOptionsForTests) return options;
  return { ...defaultStoreOptionsForTests, ...options };
}

/** Resolve the server's current Search store without granting write behavior. */
export function resolveStrategySearchApiStoreOptions(
  options?: StrategySearchStoreOptions,
): StrategySearchStoreOptions | undefined {
  return resolveStore(options);
}

export function getSearchJobForApi(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob | null {
  try {
    return getSearchJob(jobId, resolveStore(options));
  } catch (err) {
    if (err instanceof StrategySearchPersistenceError && err.code === "CORRUPTED") {
      throw new StrategySearchApiError(
        "JOB_NOT_FOUND",
        "strategy-search job not found",
        404,
      );
    }
    mapCaught(err);
  }
}

/**
 * Read-only reconciliation for an approved Search-create tool whose durable
 * tool receipt is still in flight. It resolves the owner/key-bound sidecar
 * identity and returns only an already-persisted job; it never creates or
 * resumes a Search job.
 */
export function findSearchJobByCreationIdempotencyKey(input: {
  ownerUserId: string;
  idempotencyKey: string;
}, options?: StrategySearchStoreOptions): StrategySearchJobDetail | null {
  const ownerUserId = input.ownerUserId.trim();
  const idempotencyKey = input.idempotencyKey.trim();
  if (!ownerUserId || !idempotencyKey) return null;

  const store = resolveStore(options);
  const keyHash = digest(stableSerialize([ownerUserId, idempotencyKey]));
  const rootDir = path.resolve(store?.rootDir ?? strategySearchRoot());
  const file = path.join(rootDir, "agent-search-idempotency", `${keyHash}.json`);
  if (!fs.existsSync(file)) return null;

  let record: SearchCreationIdempotencyRecord;
  try {
    record = JSON.parse(fs.readFileSync(file, "utf8")) as SearchCreationIdempotencyRecord;
  } catch {
    throw new StrategySearchApiError(
      "INTERNAL_EXECUTION_FAILURE",
      "Search 요청의 멱등성 기록을 확인할 수 없습니다. 중복 실행을 막기 위해 복구를 중단했습니다.",
      500,
    );
  }
  const expectedJobId = deterministicJobIdFromDigest(keyHash);
  if (
    !record ||
    typeof record !== "object" ||
    record.schemaVersion !== 1 ||
    record.keyHash !== keyHash ||
    record.jobId !== expectedJobId ||
    typeof record.requestHash !== "string" ||
    !/^[a-f0-9]{64}$/i.test(record.requestHash)
  ) {
    throw new StrategySearchApiError(
      "INTERNAL_EXECUTION_FAILURE",
      "Search 요청의 멱등성 기록이 유효하지 않습니다. 중복 실행을 막기 위해 복구를 중단했습니다.",
      500,
    );
  }

  const job = getSearchJob(expectedJobId, store);
  if (!job || job.ownerUserId?.trim() !== ownerUserId) return null;
  return getStrategySearchJobApi(expectedJobId, store);
}

/**
 * Check whether the exact owner/key reservation exists before allowing the
 * approved create tool's in-flight recovery callback to replay its request.
 * A missing reservation is not enough evidence to distinguish an active
 * handler from a lost process, so callers must remain fail-closed in that case.
 */
export function hasSearchCreationReservation(input: {
  ownerUserId: string;
  idempotencyKey: string;
}, options?: StrategySearchStoreOptions): boolean {
  const ownerUserId = input.ownerUserId.trim();
  const idempotencyKey = input.idempotencyKey.trim();
  if (!ownerUserId || !idempotencyKey) return false;
  const store = resolveStore(options);
  const keyHash = digest(stableSerialize([ownerUserId, idempotencyKey]));
  const expectedJobId = deterministicJobIdFromDigest(keyHash);
  const rootDir = path.resolve(store?.rootDir ?? strategySearchRoot());
  const file = path.join(rootDir, "agent-search-idempotency", `${keyHash}.json`);
  if (!fs.existsSync(file)) return false;
  let record: SearchCreationIdempotencyRecord;
  try {
    record = JSON.parse(fs.readFileSync(file, "utf8")) as SearchCreationIdempotencyRecord;
  } catch {
    throw new StrategySearchApiError(
      "INTERNAL_EXECUTION_FAILURE",
      "Search 요청의 멱등성 기록을 확인할 수 없습니다. 중복 실행을 막기 위해 복구를 중단했습니다.",
      500,
    );
  }
  if (
    !record || typeof record !== "object" || record.schemaVersion !== 1 ||
    record.keyHash !== keyHash || record.jobId !== expectedJobId ||
    typeof record.requestHash !== "string" || !/^[a-f0-9]{64}$/i.test(record.requestHash)
  ) {
    throw new StrategySearchApiError(
      "INTERNAL_EXECUTION_FAILURE",
      "Search 요청의 멱등성 기록이 유효하지 않습니다. 중복 실행을 막기 위해 복구를 중단했습니다.",
      500,
    );
  }
  return true;
}

function mapCaught(err: unknown): never {
  if (err instanceof StrategySearchApiError) throw err;
  if (err instanceof StrategySearchApiValidationError) {
    throw new StrategySearchApiError(
      err.code === "INVALID_REQUEST" ? "INVALID_REQUEST" : "INVALID_REQUEST",
      err.message,
      400,
      err.details,
    );
  }
  if (err instanceof StrategySearchExecutionRegistryError) {
    if (err.code === "CAPACITY_REACHED") {
      throw new StrategySearchApiError(
        "EXECUTION_CAPACITY_REACHED",
        "현재 탐색 실행이 최대 동시 실행 수에 도달했습니다. 이 작업은 시작되지 않았습니다. 현재 상태를 확인한 뒤 잠시 후 다시 시도해 주세요.",
        429,
      );
    }
    if (err.code === "ALREADY_RUNNING" || err.code === "ALREADY_OWNED") {
      throw new StrategySearchApiError(
        "JOB_ALREADY_RUNNING",
        err.message,
        409,
      );
    }
    if (err.code === "NOT_FOUND") {
      throw new StrategySearchApiError("JOB_NOT_FOUND", err.message, 404);
    }
    if (err.code === "MISSING_PROFILE") {
      throw new StrategySearchApiError(
        "MISSING_EXECUTION_PROFILE",
        err.message,
        500,
      );
    }
    throw new StrategySearchApiError("INVALID_STATE", err.message, 409);
  }
  if (err instanceof StrategySearchJobStateError) {
    throw new StrategySearchApiError("INVALID_STATE", err.message, 409);
  }
  if (err instanceof StrategySearchJobRunnerError) {
    if (err.code === "CORRUPT_CHECKPOINT") {
      throw new StrategySearchApiError("CORRUPT_CHECKPOINT", err.message, 409);
    }
    if (err.code === "NOT_FOUND") {
      throw new StrategySearchApiError("JOB_NOT_FOUND", err.message, 404);
    }
    if (err.code === "INVALID_STATE") {
      throw new StrategySearchApiError("INVALID_STATE", err.message, 409);
    }
    throw new StrategySearchApiError(
      "INTERNAL_EXECUTION_FAILURE",
      err.message,
      500,
    );
  }
  if (err instanceof StrategySearchPersistenceError) {
    if (err.code === "NOT_FOUND") {
      throw new StrategySearchApiError("JOB_NOT_FOUND", err.message, 404);
    }
    if (err.code === "INVALID_TRANSITION") {
      throw new StrategySearchApiError("INVALID_STATE", err.message, 409);
    }
    if (err.code === "CORRUPTED") {
      throw new StrategySearchApiError("CORRUPT_CHECKPOINT", err.message, 409);
    }
    if (err.code === "OWNER_PENDING_LIMIT") {
      throw new StrategySearchApiError(
        "PENDING_JOB_LIMIT_REACHED",
        "대기 중인 탐색 작업이 계정 한도에 도달했습니다. 기존 작업을 마치거나 취소한 뒤 다시 시도해 주세요.",
        429,
      );
    }
  }
  throw new StrategySearchApiError(
    "INTERNAL_EXECUTION_FAILURE",
    err instanceof Error ? err.message : "strategy-search API failure",
    500,
  );
}

function requireJob(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJob {
  try {
    let job = getSearchJob(jobId, options);
    if (!job) {
      // Recover missing job.json only when durable artifacts prove lifecycle.
      // Never deletes trials. Never invents paused. No silent auto-resume.
      try {
        const recovery = recoverMissingJobRecord(jobId, options);
        if (recovery.recovered) {
          job = getSearchJob(jobId, options);
        }
      } catch {
        /* recovery best-effort; fall through to NOT_FOUND */
      }
    }
    if (!job) {
      throw new StrategySearchApiError(
        "JOB_NOT_FOUND",
        `strategy-search job not found: ${jobId}`,
        404,
      );
    }
    return job;
  } catch (err) {
    if (err instanceof StrategySearchApiError) throw err;
    if (
      err instanceof StrategySearchPersistenceError &&
      err.code === "INVALID_IDENTIFIER"
    ) {
      throw new StrategySearchApiError("JOB_NOT_FOUND", err.message, 404);
    }
    throw err;
  }
}

/**
 * Primary research progress is deadline/time based:
 * activeElapsedMs / requestedActiveDurationMs (paused time excluded).
 * Candidate budget must never drive this ratio.
 */
function progressRatio(
  job: StrategySearchJob,
  options?: StrategySearchStoreOptions,
): number | null {
  const plan = getSearchPlan(job.id, options);
  if (plan?.maxRuntimeMs != null && plan.maxRuntimeMs > 0) {
    const terminal =
      job.status === "completed" ||
      job.status === "cancelled" ||
      job.status === "failed";
    const elapsed = terminal
      ? plan.elapsedMs
      : plan.campaignStartedAtMs != null
        ? activeElapsedMs(plan)
        : plan.elapsedMs;
    if (typeof elapsed !== "number" || !Number.isFinite(elapsed) || elapsed < 0) {
      return null;
    }
    return Math.min(1, Math.max(0, elapsed / plan.maxRuntimeMs));
  }
  return null;
}

function summarizeJob(
  job: StrategySearchJob,
  options?: StrategySearchStoreOptions,
  rankingTrialScan = true,
): StrategySearchJobSummary {
  let statistics: StrategySearchJobSummary["statistics"] = null;
  let searchSpaceExhausted = false;
  try {
    const payload = readRunnerPayloadFromCheckpoint(job.checkpoint);
    if (payload) {
      statistics = {
        generated: payload.statistics.generated,
        evaluated: payload.statistics.evaluated,
        passed: payload.statistics.passed,
        failed: payload.statistics.failed,
        stressPassed: payload.statistics.stressPassed,
        jitterPassed: payload.statistics.jitterPassed,
        duplicates: payload.statistics.duplicates,
        errors: payload.statistics.errors,
        bestScore: payload.statistics.bestScore,
        averageScore: payload.statistics.averageScore,
        elapsedMs: payload.statistics.elapsedMs,
        remainingEstimateMs: payload.statistics.remainingEstimateMs,
      };
      searchSpaceExhausted =
        job.status === "completed" &&
        payload.stopReason === "search_space_exhausted";
    }
  } catch {
    statistics = null;
  }

  const plan = getSearchPlan(job.id, options);
  const multiMarket = job.config.symbols.length > 1;
  const persistedSymbolSelection = plan?.symbolSelection ?? null;
  const symbolSelection = isSymbolSelectionConsistentWithActualSymbols(
    persistedSymbolSelection,
    job.config.symbols,
  )
    ? persistedSymbolSelection
    : null;
  const completedAnalysisContext = buildCompletedAnalysisContextApi(
    job,
    plan,
    options,
  );
  const errorWarning = deriveErrorRateWarning(
    statistics,
    plan?.errorWarningRate,
  );
  if (plan?.completionReason === "SEARCH_SPACE_EXHAUSTED") {
    searchSpaceExhausted = job.status === "completed";
  }

  const activeSpace = plan?.spaces[plan.currentSpaceIndex] ?? null;
  const rankingReadModel = buildRankingReadModel(job, options, rankingTrialScan);
  const verifiedBestPassedRef =
    rankingReadModel.rankingGroups
      ?.map((group) => group.bestPassedCandidate)
      .find((ref) => ref != null) ?? null;
  const verifiedBestFinalRecommendableRef =
    rankingReadModel.rankingGroups
      ?.map((group) => group.bestFinalRecommendableCandidate)
      .find((ref) => ref != null) ?? null;
  let bestReturn: number | null = null;
  let currentBestSummary: string | null = null;
  const bestRef = verifiedBestPassedRef ?? job.checkpoint.bestCandidate;
  if (bestRef && !multiMarket) {
    try {
      const trial = getSearchTrial(job.id, bestRef.iteration, options);
      const primary = trial?.windowResults?.[0];
      if (primary && typeof primary.totalReturn === "number") {
        bestReturn = primary.totalReturn as number;
      }
      if (trial?.params && Object.keys(trial.params).length > 0) {
        currentBestSummary = buildReadableStrategyIdentity(
          trial.params,
          trial.paramsHash,
          {
            includeSuffix: false,
            comboAware: true,
            symbol: job.config.symbols[0] ?? "BTCUSDT",
            timeframe: job.config.timeframe,
          },
        ).readableName;
      }
    } catch {
      /* legacy / missing trial */
    }
  }

  const terminal =
    job.status === "completed" ||
    job.status === "cancelled" ||
    job.status === "failed";
  const planActiveElapsed =
    plan?.campaignStartedAtMs != null ? activeElapsedMs(plan) : null;
  // Terminal jobs freeze on persisted plan.elapsedMs (same clock as progressRatio).
  const elapsedMs = terminal
    ? (plan?.elapsedMs ?? statistics?.elapsedMs ?? null)
    : plan?.campaignStartedAtMs != null
      ? planActiveElapsed
      : (plan?.elapsedMs ?? statistics?.elapsedMs ?? null);
  const remainingMs = terminal
    ? 0
    : plan?.maxRuntimeMs != null && elapsedMs != null
      ? Math.max(0, plan.maxRuntimeMs - elapsedMs)
      : (statistics?.remainingEstimateMs ?? null);
  const expectedCompletionAtMs = terminal
    ? null
    : (plan?.expectedCompletionAtMs ??
      (plan != null ? computeExpectedCompletionAtMs(plan) : null));

  return {
    id: job.id,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    analysisStartUtc: completedAnalysisContext?.evaluationStartUtc ?? null,
    analysisEndUtc: completedAnalysisContext?.evaluationEndUtc ?? null,
    /** Flat timing for Dashboard / Research (canonical deadline fields). */
    elapsedMs,
    remainingMs,
    maxRuntimeMs: plan?.maxRuntimeMs ?? null,
    campaignStartedAtMs: plan?.campaignStartedAtMs ?? null,
    pausedAtMs: plan?.pausedAtMs ?? null,
    accumulatedPauseMs: plan?.accumulatedPauseMs ?? null,
    interruptedAtMs: plan?.interruptedAtMs ?? null,
    accumulatedInterruptionMs: plan?.accumulatedInterruptionMs ?? null,
    recoveryBlocker:
      job.status === "interrupted"
        ? (() => {
            const inspection = inspectInterruptedRecovery(job.id, options);
            return inspection.eligible ? null : inspection.blocker;
          })()
        : null,
    resumedAtMs: plan?.resumedAtMs ?? null,
    ownerUserId: job.ownerUserId ?? null,
    ...legacyOwnershipMarker(job),
    expectedCompletionAtMs: expectedCompletionAtMs ?? null,
    maxIterations: job.config.maxIterations,
    completedIterations: job.checkpoint.completedIterations,
    nextIteration: job.checkpoint.nextIteration,
    progressRatio: progressRatio(job, options),
    statistics,
    bestScore: job.checkpoint.bestCandidate?.score ?? null,
    bestCandidateHash: job.checkpoint.bestCandidate?.paramsHash ?? null,
    bestPassedCandidateHash: verifiedBestPassedRef?.paramsHash ?? null,
    bestFinalRecommendableCandidateHash:
      verifiedBestFinalRecommendableRef?.paramsHash ?? null,
    ...rankingReadModel,
    failureMessage: job.failureMessage,
    failureRetryCount: job.failureRetryCount ?? 0,
    terminationReason: resolveTerminationReason({
      status: job.status,
      completionReason: plan?.completionReason ?? null,
      failureMessage: job.failureMessage,
    }),
    executionActive: isSearchJobExecutionActive(job.id, options),
    searchVersion: job.config.searchVersion,
    symbols: [...job.config.symbols],
    timeframe: job.config.timeframe,
    seed: job.config.seed,
    searchSpaceExhausted,
    searchName: plan?.searchName ?? job.config.strategyTemplateId,
    depthProfile: plan?.depthProfile ?? null,
    qualificationProfile: plan?.qualificationProfile ?? null,
    qualifiedTarget: plan?.qualifiedTarget ?? null,
    // Never fall back to statistics.passed — that is total PASS trials, not target-qualified.
    qualifiedCount: plan?.qualifiedHashes.length ?? 0,
    evaluatedCount: statistics?.evaluated ?? null,
    gatePassedCount: statistics?.passed ?? null,
    rejectedCount: statistics?.failed ?? null,
    errorCount: statistics?.errors ?? null,
    recentActivityEvents: sanitizeRecentActivityEvents(
      job.checkpoint.recentActivityEvents,
    ),
    uniqueEvaluatedCount:
      plan?.uniqueEvaluatedCount ?? statistics?.evaluated ?? null,
    duplicateSkippedCount:
      plan?.duplicateSkippedCount ?? statistics?.duplicates ?? null,
    exhaustedSpaceCount: plan?.exhaustedSpaceCount ?? null,
    completionReason: plan?.completionReason ?? null,
    candidateBudget: plan?.candidateBudget ?? job.config.maxIterations,
    maxExperiments: plan?.maxExperiments ?? SAFETY_BUDGET_CEILING,
    promotionWarnings:
      plan?.promotions.filter((p) => p.status === "failed").length ?? null,
    currentSearchFamily: (() => {
      const comboFamilies =
        plan?.patternCombinationSpec?.blocks.map((b) => b.family) ??
        plan?.patternCombinationFamilies ??
        null;
      if (comboFamilies && comboFamilies.length > 1) {
        const spec =
          plan?.patternCombinationSpec ??
          (plan
            ? {
                version: 1 as const,
                templateId: "confluence" as const,
                operator: (plan.patternCombinationOperator ?? "and") as
                  | "and"
                  | "or"
                  | "sequence"
                  | "weighted_score"
                  | "priority",
                failurePolicy: "any" as const,
                invalidationMode: "any" as const,
                blocks: comboFamilies.map((family, order) => ({
                  id: `${family}_${order}`,
                  family: family as
                    | "order_block"
                    | "fvg"
                    | "trendline"
                    | "support_resistance"
                    | "supply_demand",
                  role: (order === 0 ? "entry_zone" : "trend_filter") as
                    | "entry_zone"
                    | "trend_filter",
                  order,
                  required: true,
                  weight: 1,
                  priority: order,
                  params: {},
                })),
              }
            : null);
        if (spec) {
          try {
            return combinationLabelKo(spec);
          } catch {
            return comboFamilies.join(" + ");
          }
        }
        return comboFamilies.join(" + ");
      }
      return activeSpace?.labelKo ?? null;
    })(),
    currentCombinationLabel: (() => {
      const comboFamilies =
        plan?.patternCombinationSpec?.blocks.map((b) => b.family) ??
        plan?.patternCombinationFamilies ??
        null;
      if (!comboFamilies || comboFamilies.length < 2) return null;
      if (plan?.patternCombinationSpec) {
        try {
          return combinationLabelKo(plan.patternCombinationSpec);
        } catch {
          return comboFamilies.join(" + ");
        }
      }
      return comboFamilies.join(" + ");
    })(),
    patternCombinationFamilies:
      plan?.patternCombinationSpec?.blocks.map((b) => b.family) ??
      plan?.patternCombinationFamilies ??
      null,
    patternCombinationOperator: plan?.patternCombinationOperator ?? null,
    searchStageIndex: plan ? plan.currentSpaceIndex + 1 : null,
    searchStageTotal: plan?.spaces.length ?? null,
    searchProgression: plan
      ? plan.spaces.map((s) => ({
          id: s.id,
          labelKo: s.labelKo,
          status: s.status,
          budgetAllocated: s.budgetAllocated ?? null,
          budgetSpent: s.budgetSpent ?? s.uniqueEvaluated ?? null,
          uniqueEvaluated: s.uniqueEvaluated ?? null,
        }))
      : null,
    bestReturn,
    currentBestSummary,
    remainingBudget: plan
      ? Math.max(0, plan.candidateBudget - plan.candidateBudgetUsed)
      : null,
    candidateBudgetUsed: plan?.candidateBudgetUsed ?? null,
    // Time-based progress for deadline jobs; never present budget as completion %.
    overallProgressPct: (() => {
      if (plan?.maxRuntimeMs != null && plan.maxRuntimeMs > 0) {
        if (typeof elapsedMs !== "number" || !Number.isFinite(elapsedMs) || elapsedMs < 0) {
          return null;
        }
        const elapsed = elapsedMs;
        return Math.min(
          100,
          Math.round((elapsed / plan.maxRuntimeMs) * 100),
        );
      }
      return null;
    })(),
    currentImprovementStage: activeSpace?.labelKo ?? null,
    familyBudgetRemaining: plan
      ? Math.max(
          0,
          (activeSpace?.budgetAllocated ?? 0) -
            (activeSpace?.budgetSpent ?? activeSpace?.uniqueEvaluated ?? 0),
        )
      : null,
    lastMutation: (() => {
      const mut = plan?.lastMutation;
      if (!mut || !Array.isArray(mut.mutations) || mut.mutations.length === 0) {
        return null;
      }
      const first = mut.mutations[0]!;
      return {
        appliedAt: mut.appliedAt,
        weaknessCategories: [...(mut.weaknessCategories ?? [])],
        mutationCount: mut.mutations.length,
        firstChange: {
          key: first.key,
          field: first.field,
          from: first.from,
          to: first.to,
          reason: first.reason,
        },
      };
    })(),
    counters: statistics
      ? deriveCanonicalCounters(statistics)
      : null,
    errorRate: errorWarning.errorRate,
    errorWarningActive: errorWarning.errorWarningActive,
    errorWarningRate: errorWarning.warningRate,
    initialCandidateBudget: plan?.initialCandidateBudget ?? null,
    resourceSafetyCeiling: SAFETY_BUDGET_CEILING,
    outcomePresentation: presentStrategySearchOutcome({
      status: job.status,
      preservedCandidateCount:
        plan?.qualifiedHashes.length ?? statistics?.passed ?? 0,
    }),
    candidatesPreserved:
      job.status === "failed" &&
      (plan?.qualifiedHashes.length ?? statistics?.passed ?? 0) > 0,
    preservedCandidateCount:
      plan?.qualifiedHashes.length ?? statistics?.passed ?? 0,
    retryable: (() => {
      if (job.status === "paused" || job.status === "interrupted") return true;
      if (job.status !== "failed") return false;
      if ((job.failureRetryCount ?? 0) >= MAX_SEARCH_FAILURE_RETRIES) return false;
      const msg = (job.failureMessage ?? "").toLowerCase();
      // Proven recoverable generation failures (OUT_OF_RANGE after mutation).
      if (
        msg.includes("candidate validation failed") ||
        msg.includes("out_of_range") ||
        msg.includes("validation_failed")
      ) {
        return true;
      }
      const classified = classifyEngineError(
        new Error(job.failureMessage ?? "engine error"),
        "candidate_generation",
      );
      return classified.retryable && classified.class !== "fatal_engine_error";
    })(),
    failedStage: (() => {
      if (job.status !== "failed" || !plan) return null;
      const active = plan.spaces[plan.currentSpaceIndex];
      return active?.labelKo ?? active?.id ?? null;
    })(),
    lastSuccessfulStage: (() => {
      if (!plan) return null;
      const done = [...plan.spaces]
        .reverse()
        .find((s) => s.status === "completed" || s.status === "exhausted");
      return done?.labelKo ?? done?.id ?? null;
    })(),
    terminationDetail: job.failureMessage,
    symbolSelection,
    currentBestRisk: (() => {
      if (multiMarket) {
        return {
          netReturn: null,
          maxDrawdown: null,
          tradeCount: null,
          totalCost: null,
          profitFactor: null,
          robustnessStatus: "시장별 결과 검토 필요",
          overfittingRisk: "시장별 검토 필요",
          eligibilityStatus: "시장별 결과 검토 필요",
          recommendable: false,
        };
      }
      if (!bestRef) {
        return {
          netReturn: null,
          maxDrawdown: null,
          tradeCount: null,
          totalCost: null,
          profitFactor: null,
          robustnessStatus: "검증 대기",
          overfittingRisk: "검증 대기",
          eligibilityStatus: "추천 불가",
          recommendable: false,
        };
      }
      try {
        const trial = getSearchTrial(job.id, bestRef.iteration, options);
        const primary = trial?.windowResults?.[0] as
          | {
              totalReturn?: number;
              mdd?: number;
              trades?: number;
              profitFactor?: number;
              totalCost?: number;
            }
          | undefined;
        const stressStatus = getPersistedCostStressPassStatus({
          rows: trial?.costStressResults,
          expectedScenarios: getJobExecutionProfile(job.id, options)?.costStressScenarios,
        });
        const stressOk = stressStatus === true;
        const jitterOk = trial ? getPersistedJitterPassStatus(trial) : null;
        const jitterEvidenceSatisfied =
          job.config.jitter?.enabled === true
            ? jitterOk === true
            : jitterOk !== false;
        const validMdd =
          typeof primary?.mdd === "number" &&
          Number.isFinite(primary.mdd) &&
          primary.mdd <= 0;
        const validTradeCount =
          typeof primary?.trades === "number" &&
          Number.isSafeInteger(primary.trades) &&
          primary.trades >= 0;
        const hasRisk = validMdd && validTradeCount;
        const recommendable =
          bestRef.passed === true && hasRisk && stressOk && jitterEvidenceSatisfied;
        return {
          netReturn:
            typeof primary?.totalReturn === "number" ? primary.totalReturn : null,
          maxDrawdown: validMdd ? primary!.mdd! : null,
          tradeCount: validTradeCount ? primary!.trades! : null,
          totalCost:
            typeof primary?.totalCost === "number" ? primary.totalCost : null,
          profitFactor:
            typeof primary?.profitFactor === "number"
              ? primary.profitFactor
              : null,
          robustnessStatus: !hasRisk
            ? "검증 대기"
            : stressStatus === false
              ? "비용 스트레스 미통과"
              : stressStatus === null
                ? "비용 스트레스 검증 대기"
              : jitterOk === false
                ? "파라미터 민감도 미통과"
                : job.config.jitter?.enabled === true && jitterOk !== true
                  ? "파라미터 민감도 검증 대기"
                  : jitterOk === true
                    ? "비용·파라미터 민감도 통과"
                    : "비용 스트레스 통과",
          overfittingRisk:
            jitterOk == null
              ? "검증 대기"
              : jitterOk
                ? "낮음"
                : "높음",
          eligibilityStatus: recommendable ? "검토 가능" : "추천 불가",
          recommendable,
        };
      } catch {
        return {
          netReturn: bestReturn,
          maxDrawdown: null,
          tradeCount: null,
          totalCost: null,
          profitFactor: null,
          robustnessStatus: "검증 대기",
          overfittingRisk: "검증 대기",
          eligibilityStatus: "추천 불가",
          recommendable: false,
        };
      }
    })(),
    liveTop10: (() => {
      if (multiMarket) return null;
      const snap = getResearchTop10(job.id, options);
      if (!snap) return null;
      // Hard jobId boundary: never surface another Research Job's shortlist.
      if (snap.jobId && snap.jobId !== job.id) return null;
      const mapEntry = (e: (typeof snap.entries)[number]) => {
        if (
          e.sourceResearchJobId &&
          e.sourceResearchJobId !== job.id
        ) {
          return null;
        }
        const changeRow = snap.rankChanges.find(
          (c) => c.strategyHash === e.strategyHash,
        );
        const change = changeRow?.change ?? "순위 유지";
        const prev =
          snap.previousEntries?.find((p) => p.strategyHash === e.strategyHash) ??
          null;
        return {
          rank: e.rank,
          previousRank: changeRow?.previousRank ?? prev?.rank ?? null,
          candidateId: e.candidateId,
          sourceTrialIteration: e.sourceTrialIteration,
          sourceResearchJobId: e.sourceResearchJobId,
          displayAlias: e.displayAlias,
          readableName: e.readableName,
          strategyFamily: e.strategyFamily,
          strategyHash: e.strategyHash,
          netReturn: e.netReturn,
          maxDrawdown: e.maxDrawdown,
          tradeCount: e.tradeCount,
          profitFactor: e.profitFactor,
          winRate: e.winRate ?? null,
          sharpe: e.sharpe ?? null,
          patternStack: e.patternStack ?? e.strategyFamily ?? "—",
          confidence: e.confidence ?? e.sampleConfidence,
          risk: e.risk ?? e.overfittingRisk,
          miniSeries: Array.isArray(e.miniSeries)
            ? e.miniSeries.slice(0, 30)
            : null,
          score: e.score ?? null,
          previousNetReturn: prev?.netReturn ?? null,
          previousMaxDrawdown: prev?.maxDrawdown ?? null,
          previousTradeCount: prev?.tradeCount ?? null,
          previousScore: prev?.score ?? null,
          costStatus: e.costStatus,
          robustnessStatus: e.robustnessStatus,
          sampleConfidence: e.sampleConfidence,
          leverageLabel: e.leverageLabel ?? "—",
          rankReason: e.rankReason,
          rankChange: change,
          rankChangeShort: rankChangeLabelShort(change),
          movementReasonKo:
            e.movementReasonKo ||
            changeRow?.movementReasonKo ||
            "",
          roleBadges: [...e.roleBadges],
          eligibilityStatus: e.eligibilityStatus,
          recommendable: e.recommendable,
          registrationState: e.registrationState,
          overfittingRisk: e.overfittingRisk,
        };
      };
      const entries = snap.entries
        .map(mapEntry)
        .filter((e): e is NonNullable<typeof e> => e != null);
      const finalEntries = (snap.finalEntries ?? [])
        .map(mapEntry)
        .filter((e): e is NonNullable<typeof e> => e != null);
      return {
        updatedAt: snap.updatedAt,
        finalizedAt: snap.finalizedAt ?? null,
        phase: snap.phase ?? (snap.finalizedAt ? "final" : "live"),
        entries,
        finalEntries,
        finalVsLive: (snap.finalVsLive ?? []).map((d) => ({
          strategyHash: d.strategyHash,
          liveRank: d.liveRank,
          finalRank: d.finalRank,
          exclusionReasonKo: d.exclusionReasonKo,
        })),
      };
    })(),
  };
}

function detailJob(
  job: StrategySearchJob,
  options?: StrategySearchStoreOptions,
): StrategySearchJobDetail {
  const summary = summarizeJob(job, options);
  const verifiedBestPassedCandidate =
    summary.rankingGroups
      ?.map((group) => group.bestPassedCandidate)
      .find((ref) => ref != null) ?? null;
  const verifiedBestFinalRecommendableCandidate =
    summary.rankingGroups
      ?.map((group) => group.bestFinalRecommendableCandidate)
      .find((ref) => ref != null) ?? null;
  const plan = getSearchPlan(job.id, options);
  let hasRunnerPayload = false;
  try {
    hasRunnerPayload = readRunnerPayloadFromCheckpoint(job.checkpoint) != null;
  } catch {
    hasRunnerPayload = false;
  }
  return {
    ...summary,
    researchOperations: readResearchOperations(job.checkpoint.researchOperations),
    heldOutValidationReserved:
      getJobExecutionProfile(job.id, options)?.heldOutValidationReservation != null,
    completedAnalysisContext: buildCompletedAnalysisContextApi(job, plan, options),
    config: {
      ...(job.config.parentSearchJobId ? { parentSearchJobId: job.config.parentSearchJobId } : {}),
      searchVersion: job.config.searchVersion,
      strategyTemplateId: job.config.strategyTemplateId,
      symbols: [...job.config.symbols],
      timeframe: job.config.timeframe,
      dataVersion: job.config.dataVersion,
      seed: job.config.seed,
      generatorType: job.config.generatorType,
      maxIterations: job.config.maxIterations,
      parameterRangeKeys: job.config.parameterRanges.map((r) => r.key),
      evaluationWindowIds: job.config.evaluationWindows.map((w) => w.id),
      evaluationWindows: job.config.evaluationWindows.map((window) => ({
        id: window.id,
        label: window.label,
        fromOpenTime: window.fromOpenTime,
        toOpenTime: window.toOpenTime,
        requiredForPass: window.requiredForPass !== false,
      })),
    },
    checkpoint: {
      completedIterations: job.checkpoint.completedIterations,
      nextIteration: job.checkpoint.nextIteration,
      bestCandidate: job.checkpoint.bestCandidate
        ? { ...job.checkpoint.bestCandidate }
        : null,
      bestPassedCandidate: verifiedBestPassedCandidate,
      bestFinalRecommendableCandidate: verifiedBestFinalRecommendableCandidate,
      updatedAt: job.checkpoint.updatedAt,
      hasRunnerPayload,
    },
    appliedSearchSummary: buildPersistedSearchSummary(job.id, options),
  };
}

export function createStrategySearchJobApi(
  body: unknown,
  options?: Parameters<typeof createStrategySearchJobApiInternal>[1],
): StrategySearchJobDetail {
  const linked = body && typeof body === "object" && !Array.isArray(body) &&
    (body as Record<string, unknown>).parentSearchJobId != null;
  return linked
    ? withResearchReferenceGraphLock(options, () => createStrategySearchJobApiInternal(body, options))
    : createStrategySearchJobApiInternal(body, options);
}

function createStrategySearchJobApiInternal(
  body: unknown,
  options?: StrategySearchStoreOptions & {
    ownerUserId?: string | null;
    researchObjectiveKo?: string | null;
    settingSourceSnapshot?: SearchSettingSourceSnapshot[];
    researchHypotheses?: unknown;
    paperResearchBasis?: PaperResearchBasisSnapshot | null;
    backtestResearchBasis?: BacktestResearchBasisSnapshot | null;
    strategyResearchBasis?: StrategyResearchBasisSnapshot | null;
    idempotencyKey?: string | null;
  },
): StrategySearchJobDetail {
  const store = resolveStore(options);
  const ownerUserId = options?.ownerUserId ?? null;
  let idempotencyKey: string | null = null;
  let reservedJobId: string | null = null;
  try {
    const validated = validateCreateSearchJobBody(body);
    let config = validated.config;
    const parentId = body && typeof body === "object" && !Array.isArray(body)
      ? (body as Record<string, unknown>).parentSearchJobId : undefined;
    if (parentId != null) {
      if (typeof parentId !== "string" || !isValidStrategySearchJobId(parentId) || !ownerUserId) {
        throw new StrategySearchApiError("INVALID_REQUEST", "후속 탐색 원본을 확인할 수 없습니다.", 400);
      }
      const parent = getSearchJob(parentId, store);
      if (!parent || parent.ownerUserId !== ownerUserId || parent.status !== "completed") {
        throw new StrategySearchApiError("INVALID_REQUEST", "완료된 본인 탐색만 후속 원본으로 지정할 수 있습니다.", 403);
      }
      config = { ...config, parentSearchJobId: parentId };
    }
    let effectivePlanSpaceIds: string[] = [];
    if (validated.operatorPlan) {
      const depthSpaces = resolveSpacesForDepth(validated.operatorPlan.depthProfile);
      let effectiveSpaces = resolveSelectedSearchSpaces(
        validated.operatorPlan.selectedSpaceIds,
        depthSpaces.map((s) => s.id),
      );
      // Combined-pattern jobs search the entry-zone family once; combination
      // identity is injected into every candidate via the plan.
      const comboFamilies =
        (validated.operatorPlan.patternCombinationSpec?.blocks.map(
          (block) => block.family,
        ) ??
          validated.operatorPlan.patternCombinationFamilies)?.filter(
          (f): f is string => typeof f === "string" && f.length > 0,
        ) ?? [];
      if (comboFamilies.length > 1) {
        const entryId = comboFamilies[0]!;
        const entrySpace = getSearchSpaceById(entryId);
        if (entrySpace) {
          effectiveSpaces = [entrySpace];
        }
      }
      effectivePlanSpaceIds = effectiveSpaces.map((space) => space.id);
      const first = effectiveSpaces[0];
      if (first) {
        const spaceDef = getSearchSpaceById(first.id);
        if (spaceDef) {
          config = {
            ...config,
            parameterRanges: rangesForSpace(spaceDef),
            maxIterations: Math.min(
              validated.operatorPlan.stageBatchSize,
              validated.operatorPlan.candidateBudget,
            ),
          };
        }
      }
    }
    const normalizedResearchHypotheses = normalizeSearchResearchHypotheses(
      options?.researchHypotheses,
      effectivePlanSpaceIds,
    );
    const suppliedResearchHypotheses = options?.researchHypotheses != null &&
      (!Array.isArray(options.researchHypotheses) || options.researchHypotheses.length > 0);
    if (suppliedResearchHypotheses && !normalizedResearchHypotheses) {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        "AI 연구 가설이 현재 탐색 패밀리에 안전하게 연결되지 않았습니다.",
        400,
      );
    }
    if (normalizedResearchHypotheses?.some((hypothesis) => {
      const patternSpaceId = hypothesis.patternSpaceId;
      // Unmapped proposals remain explicitly untested and receive no outcome
      // attribution. Once mapped to an executable Search family, however, the
      // claim and prediction must match the exact persisted gate-count rule.
      if (!patternSpaceId) return false;
      const patternSpaceLabelKo = patternSpaceId
        ? SEARCH_FAMILY_LABELS_KO[patternSpaceId]
        : null;
      return !patternSpaceLabelKo ||
        !matchesSearchFamilyGatePassHypothesis({
          patternSpaceLabelKo,
          hypothesisKo: hypothesis.hypothesisKo,
          testablePredictionKo: hypothesis.testablePredictionKo,
          falsificationCriteriaKo: hypothesis.falsificationCriteriaKo,
        });
    })) {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        "AI 연구 가설은 저장된 탐색 결과로 판정할 수 있는 정확한 내부 게이트 가설이어야 합니다.",
        400,
      );
    }
    idempotencyKey = options?.idempotencyKey?.trim() || null;
    if (idempotencyKey && idempotencyKey.length > 256) {
      throw new StrategySearchApiError(
        "INVALID_REQUEST",
        "Search 멱등성 키가 허용 길이를 초과했습니다.",
        400,
      );
    }
    reservedJobId = idempotencyKey
      ? reserveSearchCreationIdentity({
          rootDir: path.resolve(store?.rootDir ?? strategySearchRoot()),
          ownerUserId,
          idempotencyKey,
          request: {
            body,
            researchObjectiveKo: normalizeResearchObjectiveKo(
              options?.researchObjectiveKo,
            ),
            settingSourceSnapshot: options?.settingSourceSnapshot ?? null,
            researchHypotheses: normalizedResearchHypotheses ?? null,
            paperResearchBasis: options?.paperResearchBasis ?? null,
            backtestResearchBasis: options?.backtestResearchBasis ?? null,
            strategyResearchBasis: options?.strategyResearchBasis ?? null,
          },
        })
      : null;
    const existingJob = reservedJobId
      ? getSearchJob(reservedJobId, store)
      : null;
    let job: StrategySearchJob;
    if (existingJob) {
      if ((existingJob.ownerUserId?.trim() || null) !== (ownerUserId?.trim() || null)) {
        throw new StrategySearchApiError(
          "INVALID_REQUEST",
          "Search 멱등성 키가 다른 소유자의 작업과 충돌했습니다.",
          409,
        );
      }
      // A retry after start must preserve the running/terminal job exactly.
      // Before execution, retain ensureSearchJob's strict config check.
      job = existingJob.status === "queued" && existingJob.checkpoint.completedIterations === 0
        ? ensureSearchJob(reservedJobId!, config, { ...store, ownerUserId })
        : existingJob;
    } else if (reservedJobId) {
      job = ensureSearchJob(reservedJobId, config, {
        ...store,
        ownerUserId,
      });
    } else {
      job = createSearchJob(config, {
        ...store,
        ownerUserId,
      });
    }
    // Jitter ranges must match the search space. The UI/API create body uses a
    // SafeV44 placeholder (ema_fast); leaving it causes every pattern candidate
    // to fail jitter with UNKNOWN_PARAMETER and zero qualification.
    const execution = {
      ...validated.execution,
      jitterConfig: {
        ...validated.execution.jitterConfig,
        parameterRanges: config.parameterRanges.map((r) => ({ ...r })),
      },
    };
    if (validated.heldOutValidationWindows?.length) {
      const isMultiWindow = validated.heldOutValidationWindows.length > 1;
      const reservedWindows = validated.heldOutValidationWindows.map((window, index) => ({
        id: isMultiWindow ? `heldout-validation-${index + 1}` : "heldout-validation",
        label: isMultiWindow ? `독립 검증 구간 ${index + 1}` : "Reserved held-out validation window",
        fromOpenTime: window.fromOpenTime,
        toOpenTime: window.toOpenTime,
        requiredForPass: false as const,
      }));
      const reservation: NonNullable<
        typeof execution.heldOutValidationReservation
      > = {
        schemaVersion: 1,
        reservationId: randomUUID(),
        sourceJobId: job.id,
        // The reservation is written as part of job creation, before the
        // separate start request. Reuse the job timestamp so same-millisecond
        // create/start requests cannot make an eligible reservation look late.
        createdAt: job.createdAt,
        status: "reserved",
        symbols: [...config.symbols],
        timeframe: config.timeframe,
        dataVersion: config.dataVersion,
        window: reservedWindows[0]!,
        ...(isMultiWindow ? { windows: reservedWindows } : {}),
        candidateFrozenAt: null,
      };
      execution.heldOutValidationReservation = reservation;
    }
    if (!getJobExecutionProfile(job.id, store)) {
      saveJobExecutionProfile(job.id, execution, store);
    }
    if (validated.operatorPlan && !getSearchPlan(job.id, store)) {
      const depthSpaces = resolveSpacesForDepth(validated.operatorPlan.depthProfile);
      let effectiveSpaces = resolveSelectedSearchSpaces(
        validated.operatorPlan.selectedSpaceIds,
        depthSpaces.map((s) => s.id),
      );
      const comboFamilies =
        (validated.operatorPlan.patternCombinationSpec?.blocks.map(
          (block) => block.family,
        ) ??
          validated.operatorPlan.patternCombinationFamilies)?.filter(
          (f): f is string => typeof f === "string" && f.length > 0,
        ) ?? [];
      if (comboFamilies.length > 1) {
        const entryId = comboFamilies[0]!;
        const entrySpace = getSearchSpaceById(entryId);
        if (entrySpace) {
          effectiveSpaces = [entrySpace];
        }
      }
      const selectedSymbol = config.symbols[0] ?? "BTCUSDT";
      const marketMode =
        (body as { marketMode?: string } | null)?.marketMode === "manual"
          ? "manual"
          : "recommended";
      const createdPlan = createEmptySearchPlan({
          searchName: validated.operatorPlan.searchName,
          researchObjectiveKo: normalizeResearchObjectiveKo(options?.researchObjectiveKo),
          settingSourceSnapshot: options?.settingSourceSnapshot,
          researchHypotheses: normalizedResearchHypotheses,
          paperResearchBasis: options?.paperResearchBasis ?? null,
          backtestResearchBasis: options?.backtestResearchBasis ?? null,
          strategyResearchBasis: options?.strategyResearchBasis ?? null,
          depthProfile: validated.operatorPlan.depthProfile,
          qualificationProfile: validated.operatorPlan.qualificationProfile,
          qualifiedTarget: validated.operatorPlan.qualifiedTarget,
          stopWhenQualifiedTarget:
            validated.operatorPlan.stopWhenQualifiedTarget === true,
          candidateBudget: validated.operatorPlan.candidateBudget,
          maxExperiments: validated.operatorPlan.maxExperiments,
          stageBatchSize: validated.operatorPlan.stageBatchSize,
          maxRuntimeMs: validated.operatorPlan.maxRuntimeMs,
          spaces: effectiveSpaces.map((s) => ({ id: s.id, labelKo: s.labelKo })),
          minScore: validated.operatorPlan.minScore,
          symbolSelection: buildSymbolSelectionEvidence({
            mode: marketMode,
            selectedSymbol,
          }),
          errorWarningRate: validated.operatorPlan.errorWarningRate,
          errorAutoPauseRate: validated.operatorPlan.errorAutoPauseRate,
          repeatedSignatureThreshold:
            validated.operatorPlan.repeatedSignatureThreshold,
          leverageMode: validated.operatorPlan.leverageMode,
          leverageFixed: validated.operatorPlan.leverageFixed,
          leverageMin: validated.operatorPlan.leverageMin,
          leverageMax: validated.operatorPlan.leverageMax,
          adaptiveLeverageEnabled:
            validated.operatorPlan.adaptiveLeverageEnabled,
          patternSelectionMode: validated.operatorPlan.patternSelectionMode,
          patternConfigLevel: validated.operatorPlan.patternConfigLevel,
          patternDirection: validated.operatorPlan.patternDirection,
          patternRetestMode: validated.operatorPlan.patternRetestMode,
          patternConfirmStrength: validated.operatorPlan.patternConfirmStrength,
          patternConfirmClose: validated.operatorPlan.patternConfirmClose,
          patternConfirmationMode:
            validated.operatorPlan.patternConfirmationMode,
          patternConfirmationCandleCount:
            validated.operatorPlan.patternConfirmationCandleCount,
          patternConfirmationWindow:
            validated.operatorPlan.patternConfirmationWindow,
          patternExpiryBars: validated.operatorPlan.patternExpiryBars,
          patternRiskStyle: validated.operatorPlan.patternRiskStyle,
          patternStrength: validated.operatorPlan.patternStrength,
          patternSrSensitivity: validated.operatorPlan.patternSrSensitivity,
          patternCombinationTemplate:
            validated.operatorPlan.patternCombinationTemplate,
          patternCombinationOperator:
            validated.operatorPlan.patternCombinationOperator,
          patternCombinationInvalidationMode:
            validated.operatorPlan.patternCombinationInvalidationMode,
          patternCombinationFailurePolicy:
            validated.operatorPlan.patternCombinationFailurePolicy,
          patternCombinationWeightedThreshold:
            validated.operatorPlan.patternCombinationWeightedThreshold,
          patternCombinationFamilies:
            validated.operatorPlan.patternCombinationFamilies,
          patternCombinationSpec:
            validated.operatorPlan.patternCombinationSpec,
        });
      const settingProvenance = buildSearchObjectiveSettingProvenance({
        objective: options?.researchObjectiveKo,
        job: {
          symbols: job.config.symbols,
          timeframe: job.config.timeframe,
          evaluationWindows: job.config.evaluationWindows,
        },
        plan: createdPlan,
        executionProfile: execution,
        settingSourceSnapshot: options?.settingSourceSnapshot,
      });
      saveSearchPlan(
        job.id,
        settingProvenance
          ? { ...createdPlan, settingProvenance }
          : createdPlan,
        store,
      );
    }
    // Canonical create contract: return only after job + plan read-back succeed.
    // Do not physically prune older completed research from the create path.
    // Visible history is limited at list time; explicit delete remains manual.
    const readBack = getSearchJob(job.id, store);
    if (!readBack) {
      throw new StrategySearchApiError(
        "INTERNAL_EXECUTION_FAILURE",
        `strategy-search create read-back failed for job ${job.id}`,
        500,
      );
    }
    if (validated.operatorPlan) {
      const planReadBack = getSearchPlan(job.id, store);
      if (!planReadBack) {
        throw new StrategySearchApiError(
          "INTERNAL_EXECUTION_FAILURE",
          `strategy-search plan read-back failed for job ${job.id}`,
          500,
        );
      }
    }
    return detailJob(readBack, store);
  } catch (err) {
    if (
      err instanceof StrategySearchPersistenceError &&
      err.code === "OWNER_PENDING_LIMIT" &&
      reservedJobId &&
      idempotencyKey
    ) {
      removeUncreatedSearchReservation({
        rootDir: path.resolve(store?.rootDir ?? strategySearchRoot()),
        ownerUserId,
        idempotencyKey,
      });
    }
    mapCaught(err);
  }
}

export function listStrategySearchJobsApi(
  options?: StrategySearchStoreOptions & {
    /** Default: newest 20. Pass a larger value only for pagination. */
    limit?: number | null;
    offset?: number | null;
    /** Stable exclusive cursor. When supplied, offset is ignored. */
    beforeCreatedAt?: string | null;
    beforeJobId?: string | null;
    /** When false (default), archived jobs are hidden from history lists. */
    includeArchived?: boolean;
    /** When true, only archived (non-restored) jobs are returned. */
    archivedOnly?: boolean;
    viewerUserId?: string | null;
    viewerRole?: import("../auth/authTypes").RextoraRole | null;
  },
): StrategySearchJobSummary[] {
  const offsetRaw = options?.offset;
  const limitRaw = options?.limit;
  // Strip pagination keys so resolveStore can fall back to test rootDir.
  const store = resolveStore(
    options?.rootDir != null ? { rootDir: options.rootDir } : undefined,
  );
  const offset = Math.max(
    0,
    offsetRaw == null || !Number.isFinite(offsetRaw)
      ? 0
      : Math.trunc(offsetRaw),
  );
  const limit = Math.max(
    1,
    Math.min(
      100,
      limitRaw == null || !Number.isFinite(limitRaw)
        ? STRATEGY_SEARCH_HISTORY_VISIBLE_DEFAULT
        : Math.trunc(limitRaw),
    ),
  );

  let sourceJobs: StrategySearchJob[];
  if (options?.archivedOnly) {
    const archivedIds = new Set(
      listArchivedResearchJobs(store).map((r) => r.jobId),
    );
    sourceJobs = listSearchJobs(store).filter((j) => archivedIds.has(j.id));
  } else if (options?.includeArchived) {
    sourceJobs = listSearchJobs(store);
  } else {
    sourceJobs = listVisibleResearchJobs(store);
  }

  const viewerUserId = options?.viewerUserId?.trim() || null;
  const visibleJobs = viewerUserId
    ? sourceJobs.filter((job) =>
        canReadStrategySearchResource(
          { userId: viewerUserId, role: options?.viewerRole ?? undefined },
          job,
        ),
      )
    : sourceJobs;

  const beforeCreatedAt = options?.beforeCreatedAt?.trim() || null;
  const beforeJobId = options?.beforeJobId?.trim() || null;
  const hasCursor = Boolean(beforeCreatedAt && beforeJobId);
  const cursorJobs = hasCursor
    ? visibleJobs.filter((job) => compareJobsNewestFirst(
        job,
        { id: beforeJobId!, createdAt: beforeCreatedAt! } as StrategySearchJob,
      ) > 0)
    : visibleJobs;

  return cursorJobs
    .slice()
    .sort(compareJobsNewestFirst)
    .slice(hasCursor ? 0 : offset, (hasCursor ? 0 : offset) + limit)
    .map((job) => ({
      ...summarizeJob(job, store, false),
      isArchived: isJobArchived(job.id, store),
    }));
}

/**
 * A deliberately small summary for the authenticated verification route.
 * It reads at most `limit` index entries and the matching job files. It does
 * not recover jobs, scan trial directories, inspect execution ownership, or
 * compute ranking/aggregate summaries.
 */
export function listStrategySearchJobsReadOnlyPageApi(options: {
  limit: number;
  cursor?: string | null;
  archivedOnly?: boolean;
  viewerUserId: string;
  viewerRole?: import("../auth/authTypes").RextoraRole | null;
  rootDir?: string;
}): {
  jobs: Array<{
    id: string;
    status: StrategySearchJob["status"];
    createdAt: string;
    updatedAt: string;
    startedAt: string | null;
    finishedAt: string | null;
    searchName: string;
    symbols: string[];
    timeframe: string;
    uniqueEvaluatedCount: number | null;
    qualifiedCount: number | null;
    ownerUserId: string | null;
    isArchived: boolean;
  }>;
  nextCursor: string | null;
  scanned: number;
  bytesRead: number;
} {
  const store = resolveStore(options.rootDir ? { rootDir: options.rootDir } : undefined);
  const page = listSearchJobIndexReadOnlyPage({
    rootDir: store?.rootDir,
    limit: options.limit,
    cursor: options.cursor,
  });
  const viewer = { userId: options.viewerUserId, role: options.viewerRole ?? undefined };
  const jobs = [];
  for (const { row } of page.entries) {
    if (!row || typeof row.id !== "string") continue;
    let job: StrategySearchJob | null;
    try {
      job = getSearchJob(row.id, { ...store, readOnly: true });
    } catch {
      // A corrupt or mismatched record remains untouched and is not surfaced.
      continue;
    }
    if (!job || !canReadStrategySearchResource(viewer, job)) continue;
    let archived = false;
    try {
      const archive = getJobArchiveRecordReadOnly(job.id, { ...store, readOnly: true });
      archived = Boolean(archive && !archive.restoredAt);
    } catch {
      // Corrupt archive metadata is not repaired or interpreted as archived.
      continue;
    }
    if (options.archivedOnly && !archived) continue;
    if (!options.archivedOnly && archived) continue;
    jobs.push({
      id: job.id,
      status: job.status,
      createdAt: job.createdAt,
      updatedAt: job.updatedAt,
      startedAt: job.startedAt,
      finishedAt: job.finishedAt,
      searchName: job.config.strategyTemplateId,
      symbols: [...job.config.symbols],
      timeframe: job.config.timeframe,
      // Full counts live in job plans and are intentionally omitted from this
      // bounded list path; the UI labels them as unavailable.
      uniqueEvaluatedCount: null,
      qualifiedCount: null,
      ownerUserId: job.ownerUserId ?? null,
      isArchived: archived,
    });
  }
  return {
    jobs,
    nextCursor: page.nextCursor,
    scanned: page.entries.length,
    bytesRead: page.bytesRead,
  };
}

/** Read a single, already selected job record without repairing missing state. */
export function getStrategySearchJobReadOnlyApi(input: {
  jobId: string;
  viewerUserId: string;
  viewerRole?: import("../auth/authTypes").RextoraRole | null;
  rootDir?: string;
}): ReturnType<typeof listStrategySearchJobsReadOnlyPageApi>["jobs"][number] | null {
  const store = resolveStore(input.rootDir ? { rootDir: input.rootDir } : undefined);
  let job: StrategySearchJob | null;
  try {
    job = getSearchJob(input.jobId, { ...store, readOnly: true });
  } catch {
    return null;
  }
  if (!job || !canReadStrategySearchResource(
    { userId: input.viewerUserId, role: input.viewerRole ?? undefined },
    job,
  )) return null;
  let archived = false;
  try {
    const archive = getJobArchiveRecordReadOnly(job.id, { ...store, readOnly: true });
    archived = Boolean(archive && !archive.restoredAt);
  } catch {
    return null;
  }
  return {
    id: job.id,
    status: job.status,
    createdAt: job.createdAt,
    updatedAt: job.updatedAt,
    startedAt: job.startedAt,
    finishedAt: job.finishedAt,
    searchName: job.config.strategyTemplateId,
    symbols: [...job.config.symbols],
    timeframe: job.config.timeframe,
    uniqueEvaluatedCount: null,
    qualifiedCount: null,
    ownerUserId: job.ownerUserId ?? null,
    isArchived: archived,
  };
}

export function deleteStrategySearchJobApi(
  jobId: string,
  options?: StrategySearchStoreOptions,
  request?: { ownerUserId: string; idempotencyKey: string },
): {
  deleted: true;
  jobId: string;
  auditStatus?: "completion_pending";
  auditWarningKo?: string;
} {
  try {
    const store = resolveStore(options);
    if (!request) {
      throw new ResearchJobDeletionRequestError("not_found", "삭제 요청을 확인할 수 없습니다.");
    }
    return executeResearchJobDeletion(jobId, store, request);
  } catch (err) {
    if (err instanceof ResearchJobDeletionRequestError) {
      throw new StrategySearchApiError(
        err.code === "not_found" ? "JOB_NOT_FOUND" :
          err.code === "conflict" ? "INVALID_STATE" : "INTERNAL_EXECUTION_FAILURE",
        err.message,
        err.code === "not_found" ? 404 : err.code === "conflict" ? 409 : 500,
      );
    }
    if (err instanceof ResearchJobDeletionError) {
      throw new StrategySearchApiError(
        err.code === "protected" ? "INVALID_STATE" : "INVALID_STATE",
        err.message,
        409,
        err.preview.reasonsKo,
      );
    }
    const code = (err as { code?: ManualDeleteBlockReason }).code;
    if (code) {
      throw new StrategySearchApiError(
        code === "not_found" ? "JOB_NOT_FOUND" : "INVALID_STATE",
        manualDeleteBlockMessageKo(code),
        code === "not_found" ? 404 : 409,
      );
    }
    mapCaught(err);
  }
}

export function restoreStrategySearchJobApi(
  jobId: string,
  options?: StrategySearchStoreOptions,
): { restored: true; jobId: string } {
  try {
    const store = resolveStore(options);
    const archiveRecord = getJobArchiveRecord(jobId, store);
    if (!isJobArchived(jobId, store) && !archiveRecord?.restoredAt) {
      throw new StrategySearchApiError(
        "INVALID_STATE",
        "보관된 작업이 아닙니다.",
        409,
      );
    }
    restoreArchivedResearchJob(jobId, store);
    return { restored: true, jobId };
  } catch (err) {
    if (err instanceof StrategySearchApiError) throw err;
    if (err instanceof Error && err.message.includes("not found")) {
      throw new StrategySearchApiError("JOB_NOT_FOUND", err.message, 404);
    }
    mapCaught(err);
  }
}

export function getStrategySearchJobApi(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJobDetail {
  try {
    const store = resolveStore(options);
    return detailJob(requireJob(jobId, store), store);
  } catch (err) {
    mapCaught(err);
  }
}

function assertSearchObjectiveRequirementsExecutable(
  job: StrategySearchJob,
  store?: StrategySearchStoreOptions,
): void {
  const objectivePlan = getSearchPlan(job.id, store);
  const researchObjectiveKo = normalizeResearchObjectiveKo(objectivePlan?.researchObjectiveKo);
  if (!researchObjectiveKo) return;

  const executionProfile = getJobExecutionProfile(job.id, store);
  const provenance = objectivePlan?.settingProvenance;
  const provenanceCurrent = isSearchObjectiveProvenanceCurrent({
    provenance,
    objective: researchObjectiveKo,
    job: {
      symbols: job.config.symbols,
      timeframe: job.config.timeframe,
      evaluationWindows: job.config.evaluationWindows,
    },
    plan: objectivePlan,
    executionProfile,
  });
  const unresolved = provenance?.unresolvedRequirements ?? [];
  const unapplied = provenance?.explicitRequirements
    .filter((requirement) => requirement.status !== "applied")
    .map((requirement) => `${requirement.labelKo}: ${requirement.requestedValueKo}`) ?? [];
  if (!provenanceCurrent || unresolved.length > 0 || unapplied.length > 0) {
    throw new StrategySearchApiError(
      "INVALID_STATE",
      "사용자 연구 목표의 필수 조건이 저장된 탐색 설정에서 확인되지 않아 실행을 차단했습니다.",
      409,
      [
        ...(!provenanceCurrent ? ["연구 목표와 저장된 설정의 증거 연결이 없거나 최신이 아닙니다."] : []),
        ...unresolved.map((requirement) => `미해결 요구: ${requirement}`),
        ...unapplied.map((requirement) => `미적용 요구: ${requirement}`),
      ],
    );
  }
}

export function startStrategySearchJobApi(
  jobId: string,
  deps: SearchJobExecutionDeps = {},
): StrategySearchJobDetail {
  try {
    const store = resolveStore(deps.storeOptions);
    const merged: SearchJobExecutionDeps = { ...deps, storeOptions: store };
    const job = requireJob(jobId, store);
    if (isSearchJobExecutionActive(jobId, store)) {
      throw new StrategySearchApiError(
        "JOB_ALREADY_RUNNING",
        `strategy-search job already running: ${jobId}`,
        409,
      );
    }
    if (job.status !== "queued" && job.status !== "running") {
      throw new StrategySearchApiError(
        "INVALID_STATE",
        `cannot start strategy-search job in status: ${job.status}`,
        409,
      );
    }
    assertSearchObjectiveRequirementsExecutable(job, store);
    if (job.status === "queued") {
      const plan = getSearchPlan(jobId, store);
      if (planHasNormalTerminalCompletionReason(plan)) {
        throw new StrategySearchApiError(
          "INVALID_STATE",
          "이 탐색은 이미 정상 종료 사유가 기록되어 있어 시작할 수 없습니다. 수명주기 정합이 필요합니다.",
          409,
          [
            `completionReason=${plan?.completionReason ?? "null"}`,
            "Research job is already terminal by its recorded completion reason and requires lifecycle reconciliation.",
          ],
        );
      }
    }
    if (!getJobExecutionProfile(jobId, store)) {
      throw new StrategySearchApiError(
        "MISSING_EXECUTION_PROFILE",
        `execution profile missing for job: ${jobId}`,
        500,
      );
    }
    let queuedContinuationSnapshot: StrategySearchPlan | null = null;
    if (job.status === "queued") {
      const normalized = normalizeQueuedContinuationRuntimeIfNeeded(
        jobId,
        Date.now(),
        store,
      );
      if (normalized.normalized) {
        queuedContinuationSnapshot = normalized.planBefore;
      }
    }
    try {
      startSearchJobExecution(jobId, merged);
    } catch (error) {
      if (queuedContinuationSnapshot) {
        restoreQueuedContinuationPlan(
          jobId,
          queuedContinuationSnapshot,
          store,
        );
      }
      throw error;
    }
    const latest = requireJob(jobId, store);
    return detailJob(latest, store);
  } catch (err) {
    mapCaught(err);
  }
}

export function pauseStrategySearchJobApi(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJobDetail {
  try {
    const store = resolveStore(options);
    const job = requireJob(jobId, store);
    if (job.status !== "running" && job.status !== "pause_requested") {
      throw new StrategySearchApiError(
        "INVALID_STATE",
        `cannot pause strategy-search job in status: ${job.status}`,
        409,
      );
    }
    requestSearchJobPause(jobId, store);
    const plan = getSearchPlan(jobId, store);
    if (plan) {
      saveSearchPlan(jobId, markPlanPaused(plan), store);
    }
    return detailJob(requireJob(jobId, store), store);
  } catch (err) {
    mapCaught(err);
  }
}

export function resumeStrategySearchJobApi(
  jobId: string,
  deps: SearchJobExecutionDeps = {},
): StrategySearchJobDetail {
  try {
    const store = resolveStore(deps.storeOptions);
    const merged: SearchJobExecutionDeps = { ...deps, storeOptions: store };
    const job = requireJob(jobId, store);
    if (isSearchJobExecutionActive(jobId, store)) {
      throw new StrategySearchApiError(
        "JOB_ALREADY_RUNNING",
        `strategy-search job already running: ${jobId}`,
        409,
      );
    }
    if (
      job.status !== "paused" &&
      job.status !== "failed" &&
      job.status !== "interrupted"
    ) {
      throw new StrategySearchApiError(
        "INVALID_STATE",
        `cannot resume strategy-search job in status: ${job.status}`,
        409,
      );
    }
    assertSearchObjectiveRequirementsExecutable(job, store);
    if (job.status === "interrupted") {
      const inspection = inspectInterruptedRecovery(jobId, store);
      if (!inspection.eligible) {
        throw new StrategySearchApiError(
          "INVALID_STATE",
          "중단된 탐색의 체크포인트 또는 실행 시간을 안전하게 복구할 수 없습니다.",
          409,
          [inspection.blocker],
        );
      }
      const interruptedPlan = getSearchPlan(jobId, store);
      if (
        interruptedPlan?.maxRuntimeMs != null &&
        inspection.activeElapsedMs >= interruptedPlan.maxRuntimeMs
      ) {
        completeInterruptedJobAtDeadline(jobId, Date.now(), store);
        return detailJob(requireJob(jobId, store), store);
      }
      prepareInterruptedJobForRecovery(jobId, Date.now(), store);
      try {
        startSearchJobExecution(jobId, merged);
      } catch (error) {
        rollbackPreparedInterruptedRecovery(jobId, Date.now(), store);
        throw error;
      }
      return detailJob(requireJob(jobId, store), store);
    }
    if (job.status === "failed") {
      const detail = detailJob(job, store);
      if (!detail.retryable) {
        const retryLimitReached =
          (job.failureRetryCount ?? 0) >= MAX_SEARCH_FAILURE_RETRIES;
        throw new StrategySearchApiError(
          "INVALID_STATE",
          retryLimitReached
            ? `최대 ${MAX_SEARCH_FAILURE_RETRIES}회 재시도 한도에 도달했습니다. 새 탐색을 시작하거나 실패 원인을 먼저 해결해 주세요.`
            : "이 실패는 안전하게 재시도할 수 없습니다.",
          409,
        );
      }
      // Clear failure and reopen as queued; preserve trials/checkpoint.
      transitionJobToQueued(jobId, store);
      const planFailed = getSearchPlan(jobId, store);
      if (planFailed) {
        saveSearchPlan(
          jobId,
          {
            ...markPlanResumed({ ...planFailed, completionReason: null }),
            // Drop collapsed mutated ranges so retry uses a healthy domain.
            mutatedParameterRanges: null,
            lastMutation: null,
          },
          store,
        );
      }
      startSearchJobExecution(jobId, merged);
      return detailJob(requireJob(jobId, store), store);
    }
    const plan = getSearchPlan(jobId, store);
    if (plan) {
      saveSearchPlan(jobId, markPlanResumed(plan), store);
    }
    resumeSearchJobForRun(jobId, store);
    startSearchJobExecution(jobId, merged);
    return detailJob(requireJob(jobId, store), store);
  } catch (err) {
    mapCaught(err);
  }
}

export function cancelStrategySearchJobApi(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchJobDetail {
  try {
    const store = resolveStore(options);
    const job = requireJob(jobId, store);
    if (
      job.status === "completed" ||
      job.status === "cancelled" ||
      job.status === "failed"
    ) {
      throw new StrategySearchApiError(
        "INVALID_STATE",
        `cannot cancel strategy-search job in terminal status: ${job.status}`,
        409,
      );
    }
    // Cooperative cancel + immediate finalize when no active worker owns the job.
    // Prevents paused/orphaned jobs from sticking in cancel_requested forever.
    requestCancelWithFinalization(jobId, store);
    return detailJob(requireJob(jobId, store), store);
  } catch (err) {
    mapCaught(err);
  }
}

export function listStrategySearchTrialsApi(
  jobId: string,
  query: { limit?: number; offset?: number; passedOnly?: boolean },
  options?: StrategySearchStoreOptions,
): {
  jobId: string;
  total: number;
  limit: number;
  offset: number;
  trials: Array<{
    iteration: number;
    candidateId: string;
    paramsHash: string;
    score: number | null;
    passed: boolean;
    generatorType: StrategySearchTrial["generatorType"];
    durationMs: number;
    failureReasonCodes: string[];
    /** Additive operator fields — never fabricated client-side. */
    readableName?: string | null;
    strategyFamily?: string | null;
    strategyFamilyLabelKo?: string | null;
    marketResults?: Array<{
      symbol: string | null;
      windowId: string | null;
      windowLabel: string | null;
      requestedFrom: number | null;
      requestedTo: number | null;
      requiredForPass: boolean | null;
      totalReturn: number | null;
      mdd: number | null;
      trades: number | null;
      winRate: number | null;
      profitFactor: number | null;
    }>;
    totalReturn?: number | null;
    mdd?: number | null;
    trades?: number | null;
    winRate?: number | null;
    sharpe?: number | null;
    profitFactor?: number | null;
    stressPassed?: boolean | null;
    jitterPassed?: boolean | null;
    jitterEnabled?: boolean | null;
    params?: Record<string, unknown> | null;
    researchEvaluationHash?: string | null;
    engineCostModel?: string | null;
    rankingCompatibilityGroup?: string | null;
    rankingEligible?: boolean;
    promotionEligible?: boolean;
    provenanceStatus?:
      | "stamped"
      | "reconstructed"
      | "legacy_unclassified"
      | null;
    registeredStrategyId?: string | null;
    registrationState?:
      | "not_registered"
      | "registered"
      | "duplicate"
      | null;
  }>;
} {
  try {
    const store = resolveStore(options);
    const job = requireJob(jobId, store);
    const multiMarket = job.config.symbols.length > 1;
    const limitRaw = query.limit ?? DEFAULT_TRIAL_LIMIT;
    const offsetRaw = query.offset ?? 0;
    const limit = Math.min(
      MAX_TRIAL_LIMIT,
      Math.max(
        1,
        Number.isFinite(limitRaw) ? Math.floor(limitRaw) : DEFAULT_TRIAL_LIMIT,
      ),
    );
    const offset = Math.max(
      0,
      Number.isFinite(offsetRaw) ? Math.floor(offsetRaw) : 0,
    );

    let trials = listSearchTrials(jobId, store).sort(
      (a, b) => a.iteration - b.iteration,
    );
    if (query.passedOnly) {
      trials = trials.filter((t) => t.passed);
    }
    const total = trials.length;
    const ownerUserId = job.ownerUserId?.trim() || null;
    const strategies = listStrategies().filter(
      (strategy) => (strategy.ownerUserId?.trim() || null) === ownerUserId,
    );
    const byHash = new Map(
      strategies.filter((s) => !s.locked).map((s) => [s.paramsHash, s.id]),
    );
    const jitterEnabled = job.config.jitter?.enabled ?? null;
    const expectedStressScenarios = getJobExecutionProfile(job.id, store)?.costStressScenarios;
    const page = trials.slice(offset, offset + limit).map((t) => {
      const primary = t.windowResults?.[0] as Record<string, unknown> | undefined;
      const identity =
        t.params && Object.keys(t.params).length > 0
          ? buildReadableStrategyIdentity(t.params, t.paramsHash, {
              includeSuffix: false,
            })
          : null;
      const registeredId = byHash.get(t.paramsHash) ?? null;
      const stressPassed = getPersistedCostStressPassStatus({
        rows: t.costStressResults,
        expectedScenarios: expectedStressScenarios,
      });
      const jitterPassed =
        jitterEnabled === false ? null : getPersistedJitterPassStatus(t);
      return {
        iteration: t.iteration,
        candidateId: t.candidateId,
        paramsHash: t.paramsHash,
        score: multiMarket ? null : t.score,
        passed: t.passed,
        generatorType: t.generatorType,
        durationMs: t.durationMs,
        failureReasonCodes: t.failureReasons.map((f) => f.code),
        readableName: identity?.readableName ?? null,
        strategyFamily: identity?.strategyFamily ?? null,
        strategyFamilyLabelKo: identity
          ? identity.readableName.split(" · ")[0] ?? identity.strategyTypeLabelKo
          : null,
        marketResults: multiMarket
          ? (t.windowResults ?? []).map((row) => ({
              symbol: typeof row.symbol === "string" ? row.symbol : null,
              windowId: typeof row.windowId === "string" ? row.windowId : null,
              windowLabel: typeof row.windowLabel === "string" ? row.windowLabel : null,
              requestedFrom:
                typeof row.requestedFrom === "number" && Number.isFinite(row.requestedFrom)
                  ? row.requestedFrom
                  : null,
              requestedTo:
                typeof row.requestedTo === "number" && Number.isFinite(row.requestedTo)
                  ? row.requestedTo
                  : null,
              requiredForPass:
                typeof row.requiredForPass === "boolean" ? row.requiredForPass : null,
              totalReturn:
                typeof row.totalReturn === "number" && Number.isFinite(row.totalReturn)
                  ? row.totalReturn
                  : null,
              mdd:
                typeof row.mdd === "number" && Number.isFinite(row.mdd)
                  ? row.mdd
                  : null,
              trades:
                typeof row.trades === "number" && Number.isFinite(row.trades)
                  ? row.trades
                  : null,
              winRate:
                typeof row.winRate === "number" && Number.isFinite(row.winRate)
                  ? row.winRate
                  : null,
              profitFactor:
                typeof row.profitFactor === "number" && Number.isFinite(row.profitFactor)
                  ? row.profitFactor
                  : null,
            }))
          : undefined,
        totalReturn: multiMarket ? null :
          typeof primary?.totalReturn === "number"
            ? (primary.totalReturn as number)
            : null,
        mdd: multiMarket ? null : typeof primary?.mdd === "number" ? (primary.mdd as number) : null,
        trades: multiMarket ? null :
          typeof primary?.trades === "number"
            ? (primary.trades as number)
            : null,
        winRate: multiMarket ? null :
          typeof primary?.winRate === "number"
            ? (primary.winRate as number)
            : null,
        sharpe: multiMarket ? null :
          typeof primary?.sharpe === "number"
            ? (primary.sharpe as number)
            : null,
        profitFactor: multiMarket ? null :
          typeof primary?.profitFactor === "number"
            ? (primary.profitFactor as number)
            : null,
        stressPassed,
        jitterPassed,
        jitterEnabled,
        params: t.params ? { ...t.params } : null,
        ...trialRankingEvidence(t),
        ...(multiMarket ? { promotionEligible: false } : {}),
        registeredStrategyId: registeredId,
        registrationState: registeredId
          ? ("registered" as const)
          : ("not_registered" as const),
      };
    });
    return { jobId, total, limit, offset, trials: page };
  } catch (err) {
    mapCaught(err);
  }
}

export function getStrategySearchBestApi(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchBestResultResponse {
  try {
    const store = resolveStore(options);
    const job = requireJob(jobId, store);
    const best = job.checkpoint.bestCandidate
      ? { ...job.checkpoint.bestCandidate }
      : null;
    const ranking = buildRankingReadModel(job, store);
    const bestPassed =
      ranking.rankingGroups
        ?.map((group) => group.bestPassedCandidate)
        .find((ref) => ref != null) ?? null;
    const bestFinalRecommendable =
      ranking.rankingGroups
        ?.map((group) => group.bestFinalRecommendableCandidate)
        .find((ref) => ref != null) ?? null;

    const bestTrial =
      best != null ? getSearchTrial(jobId, best.iteration, store) : null;
    const bestPassedTrial =
      bestPassed != null
        ? getSearchTrial(jobId, bestPassed.iteration, store)
        : null;
    const finalPassForReference = (
      ref: StrategySearchBestCandidateReference | null,
      trial: StrategySearchTrial | null,
    ): boolean | null => {
      if (!ref) return null;
      if (
        !trial ||
        trial.iteration !== ref.iteration ||
        trial.paramsHash !== ref.paramsHash
      ) return false;
      return isVerifiedFinalPassTrial(
        trial,
        job.config.jitter?.enabled !== false,
        getJobExecutionProfile(job.id, store)?.costStressScenarios ?? [],
      );
    };

    return {
      bestCandidate: best,
      bestPassedCandidate: bestPassed,
      bestFinalRecommendableCandidate: bestFinalRecommendable,
      ...ranking,
      rankingAuthority: hasAuthoritativeRankingGroups(ranking)
        ? "rankingGroups"
        : "legacy_scalar",
      bestTrial: bestTrial
        ? {
            ...bestTrial,
            params: { ...bestTrial.params },
            failureReasons: bestTrial.failureReasons.map((f) => ({ ...f })),
            windowResults: bestTrial.windowResults.map((w) => ({ ...w })),
            costStressResults: bestTrial.costStressResults.map((r) => ({
              ...r,
            })),
            jitterResults: bestTrial.jitterResults.map((r) => ({ ...r })),
            parentCandidateIds: [...bestTrial.parentCandidateIds],
          }
        : null,
      bestPassedTrial: bestPassedTrial
        ? {
            ...bestPassedTrial,
            params: { ...bestPassedTrial.params },
            failureReasons: bestPassedTrial.failureReasons.map((f) => ({
              ...f,
            })),
            windowResults: bestPassedTrial.windowResults.map((w) => ({
              ...w,
            })),
            costStressResults: bestPassedTrial.costStressResults.map((r) => ({
              ...r,
            })),
            jitterResults: bestPassedTrial.jitterResults.map((r) => ({
              ...r,
            })),
            parentCandidateIds: [...bestPassedTrial.parentCandidateIds],
          }
        : null,
      gateNotes: {
        bestCandidatePassedFinal: finalPassForReference(best, bestTrial),
        bestPassedCandidatePassedFinal: finalPassForReference(
          bestPassed,
          bestPassedTrial,
        ),
        finalPassMeaning:
          "trial.passed / bestPassedCandidate means the configured Search gate. Final PASS additionally requires persisted passing cost-stress evidence and, when enabled, verified persisted jitter evidence; use bestFinalRecommendableCandidate for the final candidate.",
      },
    };
  } catch (err) {
    mapCaught(err);
  }
}

/** Retired identity probe. Never loads or privileges the historical SAFE file. */
export function readProtectedSafeSnapshot(): {
  path: string;
  bytes: Buffer;
  name: string;
  paramsHash: string;
} {
  const safePath = path.join(
    /* turbopackIgnore: true */ process.cwd(),
    "data",
    "strategies",
    RETIRED_SAFE_FILE_NAME,
  );
  return { path: safePath, bytes: Buffer.alloc(0), name: "", paramsHash: "" };
}
