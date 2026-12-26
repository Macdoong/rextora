/**
 * In-process Strategy Search execution registry (single-process only).
 *
 * Does not use Redis/BullMQ/queues. Duplicate starts for the same jobId are
 * rejected while an active runner promise is registered.
 */

import crypto from "node:crypto";
import { registerRuntimeObservationReader } from "../runtimeObservability";
import { admitAndTrackExecution, MaintenanceGateBlockedError } from "../runtimeMaintenanceGate";
import { recordResearchOperation } from "./researchOperationStore";
import type { OhlcvCandle } from "../data/ohlcvTypes";
import { loadHistoricalCandles } from "../data/historicalCandleLoader";
import { assertHistoricalDataCoverage } from "../data/historicalDataCoverage";
import { StrategySearchAdapterError } from "./backtestAdapter";
import {
  createJobDataEvidenceAttempt,
  hashCandleInput,
  listJobDataEvidenceAttempts,
  sameJobDataEvidenceSnapshot,
  saveJobDataEvidenceAttempt,
  type JobDataEvidenceAttempt,
  type JobDataEvidenceSource,
  type JobDataRegimeContextEvidence,
  type JobDataWindowEvidence,
} from "./jobDataEvidence";
import { GENERIC_SEARCH_BASELINE_PARAMS } from "../strategy/safeV44Params";
import {
  classifyEngineError,
  isResearchMarketDataError,
} from "./engineErrorClassification";
import { applyLeverageModeToParams } from "./leverageMode";
import {
  activeElapsedMs,
  getSearchPlan,
  markPlanPaused,
  saveSearchPlan,
  syncPlanTimingFields,
} from "./searchPlan";
import {
  buildEvaluationWindowPlans,
  type BuildEvaluationWindowPlansInput,
} from "./windowPlanner";
import {
  getJobExecutionProfile,
  saveJobExecutionProfile,
  type StrategySearchExecutionProfile,
} from "./jobExecutionProfile";
import {
  getSearchJob,
  listSearchTrials,
  resolveStrategySearchStoreRoot,
  type StrategySearchStoreOptions,
} from "./jobStore";
import {
  type RunSearchJobInput,
  type RunSearchJobResult,
} from "./jobRunner";
import {
  acquireJobExecutionOwnership,
  type AgentSearchStartCorrelation,
  EXECUTION_OWNERSHIP_HEARTBEAT_MS,
  getProcessExecutionOwnerId,
  isJobExecutionOwnedOnDisk,
  JobExecutionOwnershipError,
  releaseJobExecutionOwnership,
  touchJobExecutionOwnershipHeartbeat,
} from "./jobExecutionOwnership";
import { SearchExecutionOwnershipLostError } from "./executionOwnershipFence";
import { runOrchestratedSearchJob } from "./searchOrchestrator";
import { finalizeTerminalResultsProjectionIfNeeded } from "./researchResultsSummary";
import {
  transitionJobToCancelled,
  transitionJobToCompleted,
  transitionJobToFailed,
  transitionJobToPaused,
  transitionJobToRunning,
} from "./jobState";
import type { StrategySearchCompletionReason } from "./searchPlan";
import type {
  StrategySearchEvaluationWindowPlan,
  StrategySearchJob,
} from "./types";
import {
  inspectSearchEvaluationWorkload,
  searchEvaluationWorkloadErrorKo,
} from "./searchEvaluationBudget";

export class StrategySearchExecutionRegistryError extends Error {
  readonly code:
    | "ALREADY_RUNNING"
    | "ALREADY_OWNED"
    | "CAPACITY_REACHED"
    | "NOT_FOUND"
    | "INVALID_STATE"
    | "MISSING_PROFILE"
    | "FATAL";

  constructor(
    code: StrategySearchExecutionRegistryError["code"],
    message: string,
  ) {
    super(message);
    this.name = "StrategySearchExecutionRegistryError";
    this.code = code;
  }
}

/** Fixed operator-safe text; escaped exceptions are never persisted verbatim. */
export const UNEXPECTED_EXECUTION_FAILURE_MESSAGE =
  "전략 탐색 실행 중 오류가 발생했습니다. 안전하게 다시 시도해 주세요.";

const DATA_UNAVAILABLE_FAILURE_MESSAGE =
  "요청한 기간의 시장 데이터를 사용할 수 없습니다. 확인 후 다시 시도해 주세요.";

const INPUT_DATA_CHANGED_FAILURE_MESSAGE =
  "이전 실행과 입력 캔들 데이터가 달라 같은 탐색으로 안전하게 재개하지 않았습니다.";
const INPUT_DATA_UNVERIFIED_FAILURE_MESSAGE =
  "이전 실행의 입력 데이터 확인 자료가 없어 같은 탐색으로 안전하게 재개하지 않았습니다.";

const FAILURE_PERSISTENCE_ERROR_MESSAGE =
  "전략 탐색 오류 상태를 저장하지 못했습니다.";

export interface SearchJobExecutionDeps {
  storeOptions?: StrategySearchStoreOptions;
  /** Present only for an explicitly approved Agent search.start operation. */
  agentStartCorrelation?: AgentSearchStartCorrelation;
  evaluate?: RunSearchJobInput["evaluate"];
  /** Inject candles for tests — bypasses Binance fetch. */
  preloadedCandlesByKey?: Record<string, OhlcvCandle[]>;
  /** Optional daily candles used only for regime classification in isolated tests. */
  preloadedRegimeContextCandlesByKey?: Record<string, OhlcvCandle[]>;
  loadCandles?: (
    job: StrategySearchJob,
    profile: StrategySearchExecutionProfile,
    signal?: AbortSignal,
  ) => Promise<Record<string, OhlcvCandle[]>>;
}

type ActiveEntry = {
  jobId: string;
  ownerId: string;
  promise: Promise<RunSearchJobResult | void>;
  startedAt: string;
  heartbeatTimer: ReturnType<typeof setInterval> | null;
};

type SearchRegistryGlobal = typeof globalThis & {
  __rextoraStrategySearchActiveRuns?: Map<string, ActiveEntry>;
};

const searchRegistryGlobal = globalThis as SearchRegistryGlobal;
const activeRuns = (searchRegistryGlobal.__rextoraStrategySearchActiveRuns ??= new Map<string, ActiveEntry>());

registerRuntimeObservationReader(
  "strategy-search",
  () => ({ activeExecutionCount: searchRegistryGlobal.__rextoraStrategySearchActiveRuns?.size ?? 0 }),
  { instanceKey: Symbol.for("rextora.owner.strategy-search.global") },
);

function executionRegistryKey(
  jobId: string,
  storeOptions?: StrategySearchStoreOptions,
): string {
  return `${resolveStrategySearchStoreRoot(storeOptions)}\0${jobId}`;
}

/** Optional defaults for tests / local harness (null in production). */
let defaultExecutionDeps: SearchJobExecutionDeps | null = null;

export function setDefaultSearchJobExecutionDepsForTests(
  deps: SearchJobExecutionDeps | null,
): void {
  defaultExecutionDeps = deps;
}

function mergeDeps(deps: SearchJobExecutionDeps): SearchJobExecutionDeps {
  return {
    ...(defaultExecutionDeps ?? {}),
    ...deps,
    storeOptions: deps.storeOptions ?? defaultExecutionDeps?.storeOptions,
    evaluate: deps.evaluate ?? defaultExecutionDeps?.evaluate,
    preloadedCandlesByKey:
      deps.preloadedCandlesByKey ?? defaultExecutionDeps?.preloadedCandlesByKey,
    preloadedRegimeContextCandlesByKey:
      deps.preloadedRegimeContextCandlesByKey ??
      defaultExecutionDeps?.preloadedRegimeContextCandlesByKey,
    loadCandles: deps.loadCandles ?? defaultExecutionDeps?.loadCandles,
  };
}

export function isSearchJobExecutionActive(
  jobId: string,
  storeOptions?: StrategySearchStoreOptions,
): boolean {
  if (storeOptions) return activeRuns.has(executionRegistryKey(jobId, storeOptions));
  // Compatibility for older callers without store context. New call sites
  // should pass the root so equal IDs in isolated stores remain independent.
  return [...activeRuns.values()].some((entry) => entry.jobId === jobId);
}

/** True when any process holds an active in-memory or on-disk execution lease. */
export function isSearchJobExecutionWorkerActive(
  jobId: string,
  storeOptions?: StrategySearchStoreOptions,
): boolean {
  return (
    isSearchJobExecutionActive(jobId, storeOptions) ||
    isJobExecutionOwnedOnDisk(jobId, storeOptions)
  );
}

export function listActiveSearchJobExecutions(): string[] {
  return [...activeRuns.values()].map((entry) => entry.jobId);
}

/** Reasons that represent a normal, terminal orchestrator outcome. */
export function isNormalSearchCompletionReason(
  reason: StrategySearchCompletionReason,
): boolean {
  switch (reason) {
    case "QUALIFIED_TARGET_REACHED":
    case "MAX_CANDIDATE_BUDGET":
    case "MAX_RUNTIME":
    case "DEADLINE_REACHED":
    case "HARD_SAFETY_LIMIT":
    case "SEARCH_SPACE_EXHAUSTED":
    case "MAX_ITERATIONS":
      return true;
    case "USER_CANCELLED":
    case "FATAL_ERROR":
    case "PAUSED":
    case "CONFIGURATION_INVALID":
    case "DATA_UNAVAILABLE":
    case "INPUT_DATA_CHANGED":
    case "INPUT_DATA_UNVERIFIED":
    case "RECOVERY_FAILED":
    case "USER_STOPPED":
    case "ENGINE_ERROR":
    case "RESOURCE_SAFETY_LIMIT":
    case null:
      return false;
  }
}

/** Canonical plan-level check. Does not invent a second terminal-reason list. */
export function planHasNormalTerminalCompletionReason(
  plan:
    | { completionReason?: StrategySearchCompletionReason | null }
    | null
    | undefined,
): boolean {
  return isNormalSearchCompletionReason(plan?.completionReason ?? null);
}

/**
 * Close the lifecycle gap where the orchestrator stops normally without the
 * inner runner performing its own running → completed transition.
 */
export function finalizeNormalSearchCompletion(
  jobId: string,
  reason: StrategySearchCompletionReason,
  store?: StrategySearchStoreOptions,
): StrategySearchJob | null {
  const current = getSearchJob(jobId, store);
  if (!current || !isNormalSearchCompletionReason(reason)) return current;
  let finalized: StrategySearchJob = current;
  if (current.status === "completed") {
    finalizeTerminalResultsProjectionIfNeeded(jobId, store);
    return current;
  }
  if (current.status === "running") {
    finalized = transitionJobToCompleted(jobId, store);
    finalizeTerminalResultsProjectionIfNeeded(jobId, store);
    return finalized;
  }
  // Queued is the orchestrator's transient next-space state. Complete it only
  // when THIS process holds the live runner — never for idle historical rows.
  if (current.status === "queued" && isSearchJobExecutionActive(jobId, store)) {
    transitionJobToRunning(jobId, store);
    finalized = transitionJobToCompleted(jobId, store);
    finalizeTerminalResultsProjectionIfNeeded(jobId, store);
    return finalized;
  }
  return current;
}

/**
 * Own only unexpected registry/bootstrap failures that escape lower layers.
 * A current-state read protects terminal and operator-controlled lifecycle
 * states from a stale execution promise racing their durable transition.
 */
export function persistUnexpectedExecutionFailure(
  jobId: string,
  store?: StrategySearchStoreOptions,
): {
  outcome: "persisted" | "protected" | "unavailable";
  job: StrategySearchJob | null;
} {
  const current = getSearchJob(jobId, store);
  if (!current || current.status === "queued") {
    return { outcome: "unavailable", job: current };
  }
  if (current.status !== "running") {
    return { outcome: "protected", job: current };
  }

  const plan = getSearchPlan(jobId, store);
  if (plan) {
    saveSearchPlan(
      jobId,
      {
        ...plan,
        completionReason: "ENGINE_ERROR",
        expectedCompletionAtMs: null,
      },
      store,
    );
  }
  return {
    outcome: "persisted",
    job: transitionJobToFailed(
      jobId,
      UNEXPECTED_EXECUTION_FAILURE_MESSAGE,
      store,
    ),
  };
}

function persistDataUnavailableFailure(
  jobId: string,
  err: unknown,
  store?: StrategySearchStoreOptions,
): {
  outcome: "persisted" | "protected" | "unavailable";
  job: StrategySearchJob | null;
} {
  const current = getSearchJob(jobId, store);
  if (!current || current.status === "queued") {
    return { outcome: "unavailable", job: current };
  }
  if (current.status !== "running") {
    return { outcome: "protected", job: current };
  }

  const classified = classifyEngineError(err, "data_preflight");
  const sourceCode = classified.code || "DATA_UNAVAILABLE";
  const failureMessage = `${sourceCode}: ${DATA_UNAVAILABLE_FAILURE_MESSAGE}`;

  const plan = getSearchPlan(jobId, store);
  if (plan) {
    saveSearchPlan(
      jobId,
      {
        ...plan,
        completionReason: "DATA_UNAVAILABLE",
        expectedCompletionAtMs: null,
      },
      store,
    );
  }
  return {
    outcome: "persisted",
    job: transitionJobToFailed(jobId, failureMessage, store),
  };
}

function persistInputDataChangedFailure(
  jobId: string,
  store?: StrategySearchStoreOptions,
): void {
  const current = getSearchJob(jobId, store);
  if (!current || current.status !== "running") return;
  const plan = getSearchPlan(jobId, store);
  if (plan) {
    saveSearchPlan(
      jobId,
      {
        ...plan,
        completionReason: "INPUT_DATA_CHANGED",
        expectedCompletionAtMs: null,
      },
      store,
    );
  }
  transitionJobToFailed(
    jobId,
    `INPUT_DATA_CHANGED: ${INPUT_DATA_CHANGED_FAILURE_MESSAGE}`,
    store,
  );
}

function persistInputDataUnverifiedFailure(
  jobId: string,
  store?: StrategySearchStoreOptions,
): void {
  const current = getSearchJob(jobId, store);
  if (!current || current.status !== "running") return;
  const plan = getSearchPlan(jobId, store);
  if (plan) {
    saveSearchPlan(
      jobId,
      {
        ...plan,
        completionReason: "INPUT_DATA_UNVERIFIED",
        expectedCompletionAtMs: null,
      },
      store,
    );
  }
  transitionJobToFailed(
    jobId,
    `INPUT_DATA_UNVERIFIED: ${INPUT_DATA_UNVERIFIED_FAILURE_MESSAGE}`,
    store,
  );
}

function assertResolvedResearchCandleCoverage(input: {
  candlesByKey: Record<string, OhlcvCandle[]>;
  symbols: readonly string[];
  timeframe: string;
  windows: readonly StrategySearchEvaluationWindowPlan[];
  allowMissingKeysForInjectedEvaluator?: boolean;
}): Set<string> {
  const verified = new Set<string>();
  for (const symbol of input.symbols) {
    for (const window of input.windows) {
      const key = `${symbol}|${window.id}`;
      const candles = input.candlesByKey[key];
      if (!Array.isArray(candles)) {
        if (input.allowMissingKeysForInjectedEvaluator) continue;
        throw new StrategySearchAdapterError(
          "PRELOADED_CANDLE_SET_INCOMPLETE",
          "A supplied candle snapshot is missing a requested symbol/window.",
          { symbol, windowId: window.id },
        );
      }
      assertHistoricalDataCoverage({
        timeframe: input.timeframe,
        requestedStartMs: window.requestedFrom,
        requestedEndMs: window.requestedTo,
        candles,
      });
      verified.add(key);
    }
  }
  return verified;
}

/** Test helper — clear registry between tests. */
export function resetSearchJobExecutionRegistryForTests(): void {
  activeRuns.clear();
}

export async function waitForSearchJobExecution(
  jobId: string,
  storeOptions?: StrategySearchStoreOptions,
): Promise<RunSearchJobResult | void> {
  const entries = storeOptions
    ? [activeRuns.get(executionRegistryKey(jobId, storeOptions))].filter(
      (entry): entry is ActiveEntry => entry != null,
    )
    : [...activeRuns.values()].filter((entry) => entry.jobId === jobId);
  if (entries.length === 0) return;
  if (entries.length === 1) return entries[0].promise;
  await Promise.all(entries.map((entry) => entry.promise));
}

async function resolveCandles(
  job: StrategySearchJob,
  profile: StrategySearchExecutionProfile,
  deps: SearchJobExecutionDeps,
  windows: readonly StrategySearchEvaluationWindowPlan[],
  recordWindow: (window: JobDataWindowEvidence) => void,
  signal?: AbortSignal,
): Promise<{
  candlesByKey: Record<string, OhlcvCandle[]>;
  regimeContextCandlesByKey: Record<string, OhlcvCandle[]>;
  regimeContextEvidenceByKey: Record<string, JobDataRegimeContextEvidence>;
}> {
  const source: JobDataEvidenceSource = deps.preloadedCandlesByKey || profile.dataRef.source === "preloaded"
    ? "preloaded_fixture"
    : deps.loadCandles
      ? "custom_loader"
      : "binance_historical";
  let candlesByKey: Record<string, OhlcvCandle[]>;
  const paginationByWindowKey: Record<string, {
    pagesFetched: number;
    expectedBars: number;
    terminatedBy: string;
  }> = {};
  if (deps.preloadedCandlesByKey) {
    candlesByKey = { ...deps.preloadedCandlesByKey };
  } else if (deps.loadCandles) {
    candlesByKey = await deps.loadCandles(job, profile, signal);
  } else if (profile.dataRef.source === "preloaded") {
    throw new StrategySearchExecutionRegistryError(
      "FATAL",
      "preloaded dataRef requires injected candles",
    );
  } else {
    const out: Record<string, OhlcvCandle[]> = {};
    for (const symbol of job.config.symbols) {
      for (const plan of windows) {
        const key = `${symbol}|${plan.id}`;
        const loaded = await loadHistoricalCandles({
          symbol,
          timeframe: job.config.timeframe,
          fromOpenTime: plan.requestedFrom,
          toOpenTime: plan.requestedTo,
          signal,
        });
        out[key] = loaded.candles;
        paginationByWindowKey[key] = {
          pagesFetched: loaded.pagination.pagesFetched,
          expectedBars: loaded.pagination.expectedBars,
          terminatedBy: loaded.pagination.terminatedBy,
        };
      }
    }
    candlesByKey = out;
  }

  const regimeContextCandlesByKey: Record<string, OhlcvCandle[]> = {};
  const regimeContextEvidenceByKey: Record<string, JobDataRegimeContextEvidence> = {};
  const suppliedContext = deps.preloadedRegimeContextCandlesByKey;
  const canLoadHistoricalContext = !deps.preloadedCandlesByKey &&
    !deps.loadCandles && profile.dataRef.source !== "preloaded";
  const dayMs = 86_400_000;
  const utcDayStart = (ms: number) => {
    const date = new Date(ms);
    return Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate());
  };

  for (const symbol of job.config.symbols) {
    for (const plan of windows) {
      const key = `${symbol}|${plan.id}`;
      const candles = candlesByKey[key];
      if (!Array.isArray(candles)) continue;
      const ordered = [...candles].sort((a, b) => a.openTime - b.openTime);
      const first = ordered[0];
      const last = ordered.at(-1);
      const firstEvaluationDay = utcDayStart(plan.requestedFrom);
      const contextTo = firstEvaluationDay - 1;
      // `dataRef.availableFrom` bounds the requested evaluation windows, not
      // the provider's historical availability. Regime warmup is a separate,
      // strictly-prior context request and must not be clamped to that window.
      const requestedContextFrom = firstEvaluationDay - (31 * dayMs);
      let context: OhlcvCandle[] | undefined;
      let contextSource: JobDataEvidenceSource | null = null;
      let unavailableReason: JobDataRegimeContextEvidence["unavailableReason"];

      try {
        if (suppliedContext && Array.isArray(suppliedContext[key])) {
          context = [...suppliedContext[key]!].sort((a, b) => a.openTime - b.openTime);
          contextSource = "preloaded_fixture";
        } else if (canLoadHistoricalContext) {
          const loaded = await loadHistoricalCandles({
            symbol,
            timeframe: "1h",
            fromOpenTime: requestedContextFrom,
            toOpenTime: contextTo,
            signal,
          });
          context = [...loaded.candles].sort((a, b) => a.openTime - b.openTime);
          contextSource = "binance_historical";
        } else {
          unavailableReason = suppliedContext ? "empty" : "not_provided";
        }
      } catch (error) {
        if (signal?.aborted) throw error;
        unavailableReason = "load_failed";
      }

      if (context?.length) regimeContextCandlesByKey[key] = context;
      const contextFirst = context?.[0];
      const contextLast = context?.at(-1);
      const contextEvidence: JobDataRegimeContextEvidence = context?.length
        ? {
            status: "captured",
            source: contextSource,
            timeframe: "1h",
            requestedFromUtc: new Date(requestedContextFrom).toISOString(),
            requestedToUtc: new Date(contextTo).toISOString(),
            actualFirstCandleUtc: contextFirst ? new Date(contextFirst.openTime).toISOString() : null,
            actualLastCandleUtc: contextLast ? new Date(contextLast.openTime).toISOString() : null,
            candleCount: context.length,
            candleSha256: hashCandleInput(context),
          }
        : {
            status: "unavailable",
            source: null,
            timeframe: "1h",
            requestedFromUtc: new Date(requestedContextFrom).toISOString(),
            requestedToUtc: new Date(contextTo).toISOString(),
            actualFirstCandleUtc: null,
            actualLastCandleUtc: null,
            candleCount: 0,
            candleSha256: null,
            unavailableReason: unavailableReason ?? "empty",
          };
      regimeContextEvidenceByKey[key] = contextEvidence;
      const pagination = paginationByWindowKey[key];
      recordWindow({
        symbol,
        timeframe: job.config.timeframe,
        windowId: plan.id,
        requestedFromUtc: new Date(plan.requestedFrom).toISOString(),
        requestedToUtc: new Date(plan.requestedTo).toISOString(),
        actualFirstCandleUtc: first ? new Date(first.openTime).toISOString() : null,
        actualLastCandleUtc: last ? new Date(last.openTime).toISOString() : null,
        candleCount: ordered.length,
        candleSha256: hashCandleInput(ordered),
        pagesFetched: pagination?.pagesFetched ?? null,
        expectedBars: pagination?.expectedBars ?? null,
        paginationTerminatedBy:
          pagination?.terminatedBy ?? (source === "preloaded_fixture" ? "fixture" : null),
        coverageVerified: false,
        regimeContextEvidence: contextEvidence,
      });
    }
  }
  return {
    candlesByKey,
    regimeContextCandlesByKey,
    regimeContextEvidenceByKey,
  };
}

/**
 * Start runSearchJob in the background for a queued (or orphaned running) job.
 * Returns immediately after registering the active run.
 */
export function startSearchJobExecution(
  jobId: string,
  deps: SearchJobExecutionDeps = {},
): { jobId: string; accepted: true; ownerId: string } {
  const admitted = admitAndTrackExecution("strategy-search", jobId);
  if (!admitted.allowed) {
    throw new MaintenanceGateBlockedError(admitted.code, admitted.message);
  }
  let handedOffToAsync = false;
  try {
  const resolved = mergeDeps(deps);
  const store = resolved.storeOptions;
  const registryKey = executionRegistryKey(jobId, store);
  if (activeRuns.has(registryKey)) {
    throw new StrategySearchExecutionRegistryError(
      "ALREADY_RUNNING",
      `strategy-search job already running in-process: ${jobId}`,
    );
  }

  const existing = getSearchJob(jobId, store);
  if (
    existing?.status === "queued" &&
    planHasNormalTerminalCompletionReason(getSearchPlan(jobId, store))
  ) {
    throw new StrategySearchExecutionRegistryError(
      "INVALID_STATE",
      "Research job is already terminal by its recorded completion reason and requires lifecycle reconciliation.",
    );
  }
  const ownerId = getProcessExecutionOwnerId();
  try {
    acquireJobExecutionOwnership(jobId, ownerId, store, resolved.agentStartCorrelation);
  } catch (err) {
    if (err instanceof JobExecutionOwnershipError && err.code === "ALREADY_OWNED") {
      throw new StrategySearchExecutionRegistryError(
        "ALREADY_OWNED",
        err.message,
      );
    }
    if (err instanceof JobExecutionOwnershipError && err.code === "CAPACITY_REACHED") {
      throw new StrategySearchExecutionRegistryError(
        "CAPACITY_REACHED",
        "Search execution capacity is currently full; the job remains queued for a later start.",
      );
    }
    throw err;
  }

  const job = getSearchJob(jobId, store);
  if (!job) {
    releaseJobExecutionOwnership(jobId, ownerId, "start_rejected_not_found", store);
    throw new StrategySearchExecutionRegistryError(
      "NOT_FOUND",
      `strategy-search job not found: ${jobId}`,
    );
  }

  if (job.status === "queued" || job.status === "running") {
    // ok — queued starts fresh; running without registry is orphan recovery
  } else {
    releaseJobExecutionOwnership(jobId, ownerId, "start_rejected_invalid_state", store);
    throw new StrategySearchExecutionRegistryError(
      "INVALID_STATE",
      `cannot start strategy-search job in status: ${job.status}`,
    );
  }

  const profile = getJobExecutionProfile(jobId, store);
  if (!profile) {
    releaseJobExecutionOwnership(jobId, ownerId, "start_rejected_missing_profile", store);
    throw new StrategySearchExecutionRegistryError(
      "MISSING_PROFILE",
      `strategy-search execution profile missing for job: ${jobId}`,
    );
  }

  // Repair placeholder jitter ranges (ema_fast) left by older create paths so
  // pattern candidates are not rejected as UNKNOWN_PARAMETER during jitter.
  const jitterKeys = profile.jitterConfig.parameterRanges.map((r) => r.key);
  const looksLikePlaceholder =
    profile.jitterConfig.enabled &&
    (jitterKeys.length === 0 ||
      (jitterKeys.length === 1 && jitterKeys[0] === "ema_fast") ||
      !jitterKeys.some((k) =>
        job.config.parameterRanges.some((r) => r.key === k),
      ));
  let effectiveProfile: StrategySearchExecutionProfile;
  try {
    effectiveProfile = looksLikePlaceholder
      ? saveJobExecutionProfile(
          jobId,
          {
            ...profile,
            jitterConfig: {
              ...profile.jitterConfig,
              parameterRanges: job.config.parameterRanges.map((r) => ({ ...r })),
            },
          },
          store,
        )
      : profile;

    // An accepted attempt is durably running before any asynchronous bootstrap
    // work. This preserves running → failed without inventing queued → failed.
    if (job.status === "queued") transitionJobToRunning(jobId, store);
  } catch {
    releaseJobExecutionOwnership(
      jobId,
      ownerId,
      "start_rejected_setup_failed",
      store,
    );
    throw new StrategySearchExecutionRegistryError(
      "FATAL",
      "strategy-search execution setup failed",
    );
  }
  handedOffToAsync = true;

  const startedAt = new Date().toISOString();
  const heartbeatTimer = setInterval(() => {
    try {
      touchJobExecutionOwnershipHeartbeat(jobId, ownerId, store);
    } catch {
      /* runner will exit and release ownership */
    }
  }, EXECUTION_OWNERSHIP_HEARTBEAT_MS);

  let releaseReason = "runner_finished";
  const promise = (async (): Promise<RunSearchJobResult | void> => {
    const observe = (event: Parameters<typeof recordResearchOperation>[1]) =>
      recordResearchOperation(jobId, event, { ...store, executionOwnerId: ownerId });
    observe({ operation: "initializing" });
    const initialPlan = getSearchPlan(jobId, store);
    if (initialPlan && initialPlan.campaignStartedAtMs == null) {
      const now = Date.now();
      saveSearchPlan(
        jobId,
        syncPlanTimingFields({ ...initialPlan, campaignStartedAtMs: now }, now),
        store,
      );
    }
    const workload = inspectSearchEvaluationWorkload({
      symbols: job.config.symbols,
      timeframe: job.config.timeframe,
      windows: job.config.evaluationWindows,
    });
    if (!workload.ok) {
      throw new StrategySearchExecutionRegistryError(
        "FATAL",
        searchEvaluationWorkloadErrorKo(workload),
      );
    }
    const plans = buildEvaluationWindowPlans({
      availableFrom: effectiveProfile.dataRef.availableFrom,
      availableTo: effectiveProfile.dataRef.availableTo,
      windows: job.config.evaluationWindows,
    });
    let evidenceAttempt = createJobDataEvidenceAttempt({
      jobId,
      attemptId: crypto.randomUUID(),
      source: resolved.preloadedCandlesByKey || effectiveProfile.dataRef.source === "preloaded"
        ? "preloaded_fixture"
        : resolved.loadCandles
          ? "custom_loader"
          : "binance_historical",
      dataVersion: job.config.dataVersion,
    });
    saveJobDataEvidenceAttempt(evidenceAttempt, store);
    let preloadedCandlesByKey: Record<string, OhlcvCandle[]> | undefined;
    let preloadedRegimeContextCandlesByKey: Record<string, OhlcvCandle[]> | undefined;
    let regimeContextEvidenceByKey: Record<string, JobDataRegimeContextEvidence> | undefined;
    const dataLoadAbortController = new AbortController();
    const dataLoadStatusPoll = setInterval(() => {
      const latest = getSearchJob(jobId, store);
      if (
        latest?.status === "cancel_requested" ||
        latest?.status === "cancelling" ||
        latest?.status === "pause_requested"
      ) {
        dataLoadAbortController.abort();
        return;
      }
      const plan = getSearchPlan(jobId, store);
      if (
        plan?.maxRuntimeMs != null &&
        plan.campaignStartedAtMs != null &&
        activeElapsedMs(plan) >= plan.maxRuntimeMs
      ) {
        dataLoadAbortController.abort();
      }
    }, 100);
    try {
      observe({ operation: "loading_history" });
      const resolvedCandles = await resolveCandles(
        job,
        effectiveProfile,
        resolved,
        plans,
        (window) => {
          evidenceAttempt = {
            ...evidenceAttempt,
            updatedAt: new Date().toISOString(),
            windows: [...evidenceAttempt.windows, window],
          };
          saveJobDataEvidenceAttempt(evidenceAttempt, store);
          observe({ operation: "history_loaded", symbol: window.symbol,
            candleCount: window.candleCount, from: window.actualFirstCandleUtc ?? undefined,
            to: window.actualLastCandleUtc ?? undefined });
        },
        dataLoadAbortController.signal,
      );
      preloadedCandlesByKey = resolvedCandles.candlesByKey;
      preloadedRegimeContextCandlesByKey = resolvedCandles.regimeContextCandlesByKey;
      regimeContextEvidenceByKey = resolvedCandles.regimeContextEvidenceByKey;
      evidenceAttempt = {
        ...evidenceAttempt,
        updatedAt: new Date().toISOString(),
        status: plans.length > 0 && job.config.symbols.length > 0 &&
          evidenceAttempt.windows.length === job.config.symbols.length * plans.length
          ? "captured"
          : "partial",
      };
      saveJobDataEvidenceAttempt(evidenceAttempt, store);
    } catch (err) {
      clearInterval(dataLoadStatusPoll);
      const latest = getSearchJob(jobId, store);
      const plan = getSearchPlan(jobId, store);
      if (dataLoadAbortController.signal.aborted && latest) {
        evidenceAttempt = {
          ...evidenceAttempt,
          updatedAt: new Date().toISOString(),
          status: "partial",
        };
        saveJobDataEvidenceAttempt(evidenceAttempt, store);
        if (
          latest.status === "cancel_requested" ||
          latest.status === "cancelling"
        ) {
          if (plan) {
            saveSearchPlan(
              jobId,
              { ...plan, completionReason: "USER_CANCELLED", expectedCompletionAtMs: null },
              store,
            );
          }
          transitionJobToCancelled(jobId, store);
          return;
        }
        if (latest.status === "pause_requested") {
          if (plan) {
            saveSearchPlan(
              jobId,
              {
                ...markPlanPaused(plan),
                completionReason: "PAUSED",
              },
              store,
            );
          }
          transitionJobToPaused(jobId, store);
          return;
        }
        if (
          plan?.maxRuntimeMs != null &&
          plan.campaignStartedAtMs != null &&
          activeElapsedMs(plan) >= plan.maxRuntimeMs
        ) {
          saveSearchPlan(
            jobId,
            {
              ...plan,
              completionReason: "DEADLINE_REACHED",
              expectedCompletionAtMs: null,
            },
            store,
          );
          finalizeNormalSearchCompletion(jobId, "DEADLINE_REACHED", store);
          return;
        }
      }
      evidenceAttempt = {
        ...evidenceAttempt,
        updatedAt: new Date().toISOString(),
        status: "failed",
      };
      saveJobDataEvidenceAttempt(evidenceAttempt, store);
      if (isResearchMarketDataError(err)) {
        persistDataUnavailableFailure(jobId, err, store);
        return;
      }
      throw err;
    } finally {
      clearInterval(dataLoadStatusPoll);
    }

    // Cancel may arrive while candles load (running → cancel_requested).
    // Settle to cancelled before runSearchJob, which would otherwise reject and
    // leave the job stuck in cancel_requested with executionActive cleared.
    const afterLoad = getSearchJob(jobId, store);
    if (!afterLoad) {
      throw new StrategySearchExecutionRegistryError(
        "NOT_FOUND",
        `strategy-search job disappeared after candle load: ${jobId}`,
      );
    }
    if (
      afterLoad.status === "cancel_requested" ||
      afterLoad.status === "cancelling"
    ) {
      transitionJobToCancelled(jobId, store);
      return;
    }
    if (afterLoad.status === "pause_requested") {
      transitionJobToPaused(jobId, store);
      const pausedPlan = getSearchPlan(jobId, store);
      if (pausedPlan) {
        saveSearchPlan(
          jobId,
          { ...pausedPlan, completionReason: "PAUSED" },
          store,
        );
      }
      return;
    }
    if (
      afterLoad.status === "cancelled" ||
      afterLoad.status === "completed" ||
      afterLoad.status === "failed"
    ) {
      return;
    }

    const planAfterLoad = getSearchPlan(jobId, store);
    if (
      planAfterLoad?.maxRuntimeMs != null &&
      planAfterLoad.campaignStartedAtMs != null &&
      activeElapsedMs(planAfterLoad) >= planAfterLoad.maxRuntimeMs
    ) {
      saveSearchPlan(
        jobId,
        {
          ...planAfterLoad,
          completionReason: "DEADLINE_REACHED",
          expectedCompletionAtMs: null,
        },
        store,
      );
      finalizeNormalSearchCompletion(jobId, "DEADLINE_REACHED", store);
      return;
    }

    const firstCapturedInputAttempt = listJobDataEvidenceAttempts(jobId, store)
      .filter((attempt) =>
        attempt.attemptId !== evidenceAttempt.attemptId &&
        attempt.status === "captured" &&
        attempt.dataVersion === job.config.dataVersion,
      )
      .sort((left, right) =>
        left.startedAt.localeCompare(right.startedAt) ||
        left.attemptId.localeCompare(right.attemptId),
      )[0];
    const hasPersistedTrials = listSearchTrials(jobId, store).length > 0;
    if (!firstCapturedInputAttempt && hasPersistedTrials) {
      evidenceAttempt = {
        ...evidenceAttempt,
        updatedAt: new Date().toISOString(),
        status: "failed",
      };
      saveJobDataEvidenceAttempt(evidenceAttempt, store);
      persistInputDataUnverifiedFailure(jobId, store);
      return;
    }
    if (
      firstCapturedInputAttempt &&
      !sameJobDataEvidenceSnapshot(firstCapturedInputAttempt, evidenceAttempt)
    ) {
      evidenceAttempt = {
        ...evidenceAttempt,
        updatedAt: new Date().toISOString(),
        status: "failed",
      };
      saveJobDataEvidenceAttempt(evidenceAttempt, store);
      persistInputDataChangedFailure(jobId, store);
      return;
    }

    if (preloadedCandlesByKey) {
      try {
        observe({ operation: "validating_coverage" });
        const verifiedCoverageKeys = assertResolvedResearchCandleCoverage({
          candlesByKey: preloadedCandlesByKey,
          symbols: job.config.symbols,
          timeframe: job.config.timeframe,
          windows: plans,
          allowMissingKeysForInjectedEvaluator: Boolean(resolved.evaluate),
        });
        evidenceAttempt = {
          ...evidenceAttempt,
          updatedAt: new Date().toISOString(),
          windows: evidenceAttempt.windows.map((window) => ({
            ...window,
            coverageVerified: verifiedCoverageKeys.has(
              `${window.symbol}|${window.windowId}`,
            ),
          })),
        };
        saveJobDataEvidenceAttempt(evidenceAttempt, store);
        if (evidenceAttempt.windows.length > 0 && evidenceAttempt.windows.every(w => w.coverageVerified))
          observe({ operation: "coverage_verified" });
      } catch (err) {
        evidenceAttempt = {
          ...evidenceAttempt,
          updatedAt: new Date().toISOString(),
          status: "failed",
        };
        saveJobDataEvidenceAttempt(evidenceAttempt, store);
        if (isResearchMarketDataError(err)) {
          persistDataUnavailableFailure(jobId, err, store);
          return;
        }
        throw err;
      }
    }

    const planForLev = getSearchPlan(jobId, store);
    const baseParams = applyLeverageModeToParams(
      GENERIC_SEARCH_BASELINE_PARAMS,
      planForLev,
    );
    const orch = await runOrchestratedSearchJob({
      jobId,
      storeOptions: { ...store, executionOwnerId: ownerId },
      windows: plans,
      balance: effectiveProfile.balance,
      baseCostConfig: effectiveProfile.baseCostConfig,
      passPolicy: effectiveProfile.passPolicy,
      scoreWeights: effectiveProfile.scoreWeights,
      rankingObjective: effectiveProfile.rankingObjective,
      costStressScenarios: effectiveProfile.costStressScenarios,
      jitterConfig: effectiveProfile.jitterConfig,
      baseParams,
      preloadedCandlesByKey,
      preloadedRegimeContextCandlesByKey,
      regimeContextEvidenceByKey,
      evaluate: resolved.evaluate,
    });
    finalizeNormalSearchCompletion(jobId, orch.finalStopReason, store);
    const after = getSearchJob(jobId, store);
    const afterPlan = getSearchPlan(jobId, store);
    if (
      after?.status === "queued" &&
      planHasNormalTerminalCompletionReason(afterPlan)
    ) {
      transitionJobToRunning(jobId, store);
      finalizeNormalSearchCompletion(jobId, orch.finalStopReason, store);
    }
    return orch.lastRun ?? undefined;
  })()
    .catch((err: unknown) => {
      if (err instanceof SearchExecutionOwnershipLostError) {
        releaseReason = "ownership_lost";
        return undefined;
      }
      let failure: ReturnType<typeof persistUnexpectedExecutionFailure>;
      try {
        failure = persistUnexpectedExecutionFailure(jobId, store);
      } catch {
        releaseReason = "runner_failed";
        throw new StrategySearchExecutionRegistryError(
          "FATAL",
          FAILURE_PERSISTENCE_ERROR_MESSAGE,
        );
      }
      // A terminal/operator transition that won the race remains authoritative.
      if (failure.outcome === "protected") return undefined;
      releaseReason = "runner_failed";
      if (failure.outcome === "unavailable") {
        throw new StrategySearchExecutionRegistryError(
          "FATAL",
          FAILURE_PERSISTENCE_ERROR_MESSAGE,
        );
      }
      throw new StrategySearchExecutionRegistryError(
        "FATAL",
        UNEXPECTED_EXECUTION_FAILURE_MESSAGE,
      );
    })
    .finally(() => {
      try {
        const current = activeRuns.get(registryKey);
        if (current?.startedAt === startedAt) {
          if (current.heartbeatTimer) clearInterval(current.heartbeatTimer);
          activeRuns.delete(registryKey);
          releaseJobExecutionOwnership(jobId, ownerId, releaseReason, store);
        }
      } finally {
        admitted.finish();
      }
    });

  activeRuns.set(registryKey, {
    jobId,
    ownerId,
    promise,
    startedAt,
    heartbeatTimer,
  });
  void promise;
  return { jobId, accepted: true, ownerId };
  } finally {
    if (!handedOffToAsync) {
      admitted.finish();
    }
  }
}
