import {
  getSearchJob,
  getSearchTrial,
  type StrategySearchStoreOptions,
} from "./jobStore";
import {
  getJobExecutionProfile,
} from "./jobExecutionProfile";
import {
  getSearchPlan,
} from "./searchPlan";
import {
  isSearchJobExecutionActive,
  isSearchJobExecutionWorkerActive,
  waitForSearchJobExecution,
  type SearchJobExecutionDeps,
} from "./jobExecutionRegistry";
import {
  resumeStrategySearchJobApi,
  startStrategySearchJobApi,
} from "./jobApiService";
import {
  HeldOutValidationServiceError,
  runHeldOutValidation,
  type HeldOutValidationServiceDeps,
} from "./heldOutValidationService";
import { getWalkForwardProtocol } from "./walkForwardProtocolStore";
import {
  beginWalkForwardFold,
  finishWalkForwardFold,
  getWalkForwardRunState,
  initializeWalkForwardRun,
  markWalkForwardFoldEvaluating,
  type WalkForwardRunState,
} from "./walkForwardRunStore";
import {
  prepareWalkForwardChildSearchJob,
  walkForwardChildJobId,
} from "./walkForwardChildJobFactory";
import type { WalkForwardProtocol } from "./walkForwardProtocol";
import type { StrategySearchJob } from "./types";
import {
  walkForwardCandidateEvidenceRef,
  walkForwardHoldoutEvidenceRef,
} from "./walkForwardEvidenceRefs";

const RUNNERS = new Map<string, Promise<WalkForwardRunState>>();

export class WalkForwardRunnerError extends Error {
  constructor(
    readonly code:
      | "PROTOCOL_NOT_FOUND"
      | "RUN_NOT_FOUND"
      | "SEARCH_JOB_NOT_FOUND"
      | "SEARCH_JOB_STOPPED"
      | "SEARCH_JOB_FAILED"
      | "SOURCE_PLAN_MISSING"
      | "CANDIDATE_EVIDENCE_MISMATCH"
      | "HELD_OUT_EVIDENCE_INCOMPLETE"
      | "RISK_METRIC_INVALID"
      | "RUNNER_ALREADY_ACTIVE"
      | "EXECUTION_FAILED",
  ) {
    super(code);
    this.name = "WalkForwardRunnerError";
  }
}

export interface WalkForwardRunnerDeps {
  storeOptions?: StrategySearchStoreOptions;
  searchExecution?: SearchJobExecutionDeps;
  heldOutValidation?: HeldOutValidationServiceDeps;
  /** Test seam for deterministic, isolated lifecycle coverage. */
  startAndWaitForSearch?: (jobId: string) => Promise<void>;
  validateHeldOut?: typeof runHeldOutValidation;
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function startAndWaitForSearchJob(
  jobId: string,
  protocol: WalkForwardProtocol,
  deps: WalkForwardRunnerDeps,
): Promise<void> {
  const store = deps.storeOptions;
  const executionDeps = { ...deps.searchExecution, storeOptions: store };
  for (;;) {
    const job = getSearchJob(jobId, store);
    if (!job) throw new WalkForwardRunnerError("SEARCH_JOB_NOT_FOUND");
    if (job.status === "completed") return;
    if (job.status === "failed") throw new WalkForwardRunnerError("SEARCH_JOB_FAILED");
    if (job.status === "cancelled" || job.status === "paused") {
      throw new WalkForwardRunnerError("SEARCH_JOB_STOPPED");
    }
    if (job.status === "interrupted") {
      try {
        resumeStrategySearchJobApi(jobId, executionDeps);
      } catch {
        if (!isSearchJobExecutionWorkerActive(jobId, store)) {
          throw new WalkForwardRunnerError("EXECUTION_FAILED");
        }
      }
      await waitForSearchJobExecution(jobId, store);
      continue;
    }
    if (isSearchJobExecutionActive(jobId, store)) {
      await waitForSearchJobExecution(jobId, store);
      continue;
    }
    if (isSearchJobExecutionWorkerActive(jobId, store)) {
      // Another process owns this durable job. Poll persisted state; if that
      // process dies, its lease expires and this coordinator safely recovers it.
      await sleep(1_000);
      continue;
    }
    try {
      startStrategySearchJobApi(jobId, executionDeps);
    } catch {
      if (!isSearchJobExecutionWorkerActive(jobId, store)) {
        throw new WalkForwardRunnerError("EXECUTION_FAILED");
      }
    }
    await waitForSearchJobExecution(jobId, store);
    // The worker promise can disappear on process loss; persisted state and the
    // cross-process ownership lease remain authoritative on the next iteration.
    void protocol;
  }
}

function candidateForProtocolGroup(
  job: StrategySearchJob,
  protocol: WalkForwardProtocol,
) {
  return job.checkpoint.bestByCompatibilityGroup?.find(
    (group) => group.rankingCompatibilityGroup === protocol.rankingCompatibilityGroup,
  )?.bestPassedCandidate ?? null;
}

function verifyWindowEvidence(
  result: Awaited<ReturnType<typeof runHeldOutValidation>>,
  expectedWindowIds: string[],
  symbols: string[],
): { sampleSufficient: boolean; riskCriteriaPassed: boolean } {
  const windows = result.evaluation?.windows;
  if (!Array.isArray(windows) || windows.length !== expectedWindowIds.length * symbols.length) {
    throw new WalkForwardRunnerError("HELD_OUT_EVIDENCE_INCOMPLETE");
  }
  const expectedKeys = new Set(expectedWindowIds.flatMap((windowId) => symbols.map((symbol) => `${windowId}|${symbol}`)));
  const seen = new Set<string>();
  let sampleSufficient = true;
  let riskCriteriaPassed = true;
  for (const item of windows) {
    const key = `${item.window.id}|${item.symbol}`;
    if (!expectedKeys.has(key) || seen.has(key) ||
      !Number.isSafeInteger(item.metrics.trades) || item.metrics.trades < 0) {
      throw new WalkForwardRunnerError("HELD_OUT_EVIDENCE_INCOMPLETE");
    }
    if (!Number.isFinite(item.metrics.mdd) || item.metrics.mdd > 0) {
      throw new WalkForwardRunnerError("RISK_METRIC_INVALID");
    }
    seen.add(key);
  }
  if (seen.size !== expectedKeys.size) {
    throw new WalkForwardRunnerError("HELD_OUT_EVIDENCE_INCOMPLETE");
  }
  return { sampleSufficient, riskCriteriaPassed };
}

function evaluateProtocolCriteria(
  result: Awaited<ReturnType<typeof runHeldOutValidation>>,
  protocol: WalkForwardProtocol,
  expectedWindowIds: string[],
): { sampleSufficient: boolean; riskCriteriaPassed: boolean; evidenceRef: string } {
  const checked = verifyWindowEvidence(result, expectedWindowIds, protocol.symbols);
  const windows = result.evaluation!.windows;
  for (const item of windows) {
    if (item.metrics.trades < protocol.acceptance.minimumTradesPerSymbolPerFold) {
      checked.sampleSufficient = false;
    }
    if (item.metrics.mdd < protocol.acceptance.maximumDrawdown) {
      checked.riskCriteriaPassed = false;
    }
  }
  const evidenceRows = result.holdoutEvidence;
  const evidenceKeys = new Set(evidenceRows.map((row) => `${row.windowId}|${row.symbol}`));
  const expectedKeys = new Set(expectedWindowIds.flatMap((windowId) => protocol.symbols.map((symbol) => `${windowId}|${symbol}`)));
  if (
    evidenceRows.length !== expectedKeys.size ||
    [...expectedKeys].some((key) => !evidenceKeys.has(key)) ||
    evidenceRows.some((row) => !/^[a-f0-9]{64}$/i.test(row.candleSha256))
  ) {
    throw new WalkForwardRunnerError("HELD_OUT_EVIDENCE_INCOMPLETE");
  }
  const evidenceRef = walkForwardHoldoutEvidenceRef({
    jobId: result.jobId,
    paramsHash: result.candidate.paramsHash,
    evidenceRows,
  });
  return { ...checked, evidenceRef };
}

async function executeCurrentFold(
  sourceJobId: string,
  ownerUserId: string,
  protocol: WalkForwardProtocol,
  foldIndex: number,
  deps: WalkForwardRunnerDeps,
): Promise<void> {
  const store = deps.storeOptions;
  const fold = protocol.folds[foldIndex]!;
  const searchJobId = foldIndex === 0
    ? sourceJobId
    : walkForwardChildJobId(protocol.protocolId, foldIndex);
  let run = getWalkForwardRunState(sourceJobId, ownerUserId, store);
  if (!run) throw new WalkForwardRunnerError("RUN_NOT_FOUND");
  if (run.folds[foldIndex]?.status === "pending") {
    beginWalkForwardFold(sourceJobId, ownerUserId, foldIndex, searchJobId, store);
  }

  if (foldIndex > 0) {
    prepareWalkForwardChildSearchJob({
      sourceJobId,
      ownerUserId,
      foldIndex,
      options: store,
    });
  }

  try {
    if (deps.startAndWaitForSearch) {
      await deps.startAndWaitForSearch(searchJobId);
    } else {
      await startAndWaitForSearchJob(searchJobId, protocol, deps);
    }
  } catch (error) {
    const freshJob = getSearchJob(searchJobId, store);
    if (freshJob?.status === "paused" || freshJob?.status === "interrupted") return;
    finishWalkForwardFold(sourceJobId, ownerUserId, foldIndex, {
      status: "failed",
      failureCode: error instanceof WalkForwardRunnerError ? error.code : "SEARCH_EXECUTION_FAILED",
    }, store);
    return;
  }

  const job = getSearchJob(searchJobId, store);
  if (!job) throw new WalkForwardRunnerError("SEARCH_JOB_NOT_FOUND");
  if (job.status !== "completed") return;
  const candidate = candidateForProtocolGroup(job, protocol);
  if (!candidate) {
    finishWalkForwardFold(sourceJobId, ownerUserId, foldIndex, {
      status: "no_candidate",
      failureCode: "NO_PASSED_CANDIDATE_IN_PROTOCOL_GROUP",
    }, store);
    return;
  }
  const trial = getSearchTrial(searchJobId, candidate.iteration, store);
  if (
    !trial ||
    !trial.passed ||
    trial.candidateId !== candidate.candidateId ||
    trial.paramsHash !== candidate.paramsHash
  ) {
    finishWalkForwardFold(sourceJobId, ownerUserId, foldIndex, {
      status: "failed",
      failureCode: "CANDIDATE_EVIDENCE_MISMATCH",
    }, store);
    return;
  }
  const candidateRef = walkForwardCandidateEvidenceRef({
    searchJobId,
    candidateId: candidate.candidateId,
    iteration: candidate.iteration,
    paramsHash: candidate.paramsHash,
    rankingCompatibilityGroup: protocol.rankingCompatibilityGroup,
  });
  markWalkForwardFoldEvaluating(
    sourceJobId,
    ownerUserId,
    foldIndex,
    candidateRef,
    candidate.paramsHash,
    store,
  );

  const profile = getJobExecutionProfile(searchJobId, store);
  const reservation = profile?.heldOutValidationReservation;
  if (!reservation) {
    finishWalkForwardFold(sourceJobId, ownerUserId, foldIndex, {
      status: "failed",
      failureCode: "HELD_OUT_RESERVATION_MISSING",
    }, store);
    return;
  }
  const expectedWindowIds = reservation.windows?.length
    ? reservation.windows.map((window) => window.id)
    : [reservation.window.id];
  const currentFold = getWalkForwardRunState(sourceJobId, ownerUserId, store)?.folds[foldIndex];
  const foldStartedAtMs = currentFold?.startedAt ? Date.parse(currentFold.startedAt) : Number.NaN;
  if (!Number.isFinite(foldStartedAtMs)) {
    finishWalkForwardFold(sourceJobId, ownerUserId, foldIndex, {
      status: "failed",
      failureCode: "FOLD_RUNTIME_START_MISSING",
    }, store);
    return;
  }
  const deadlineAtMs = foldStartedAtMs + protocol.executionBudget.maxRuntimeMsPerFold;
  try {
    const result = await (deps.validateHeldOut ?? runHeldOutValidation)(
      searchJobId,
      { candidateId: candidate.candidateId, iteration: candidate.iteration },
      store,
      {
        ...deps.heldOutValidation,
        deadlineAtMs: deps.heldOutValidation?.deadlineAtMs == null
          ? deadlineAtMs
          : Math.min(deadlineAtMs, deps.heldOutValidation.deadlineAtMs),
      },
    );
    if (
      result.candidate.paramsHash !== candidate.paramsHash ||
      result.status === "candidate_frozen" ||
      result.status === "data_captured"
    ) {
      throw new WalkForwardRunnerError("CANDIDATE_EVIDENCE_MISMATCH");
    }
    const criteria = evaluateProtocolCriteria(result, protocol, expectedWindowIds);
    finishWalkForwardFold(sourceJobId, ownerUserId, foldIndex, {
      status: criteria.sampleSufficient ? "evaluated" : "insufficient_evidence",
      holdoutEvidenceRef: criteria.evidenceRef,
      sampleSufficient: criteria.sampleSufficient,
      riskCriteriaPassed: criteria.riskCriteriaPassed,
    }, store);
  } catch (error) {
    if (error instanceof WalkForwardRunnerError && error.code === "RISK_METRIC_INVALID") {
      finishWalkForwardFold(sourceJobId, ownerUserId, foldIndex, {
        status: "failed",
        failureCode: error.code,
      }, store);
      return;
    }
    if (error instanceof HeldOutValidationServiceError &&
      (error.code === "HELD_OUT_DATA_INVALID" ||
        error.code === "HELD_OUT_WINDOW_ALREADY_EXPOSED" ||
        error.code === "RUNTIME_BUDGET_EXCEEDED")) {
      finishWalkForwardFold(sourceJobId, ownerUserId, foldIndex, {
        status: "failed",
        failureCode: error.code,
      }, store);
      return;
    }
    throw error;
  }
}

/** Run every pre-reserved fold in order; all outcomes remain recommendation-ineligible. */
export async function runWalkForwardResearch(
  sourceJobId: string,
  ownerUserId: string,
  deps: WalkForwardRunnerDeps = {},
): Promise<WalkForwardRunState> {
  const store = deps.storeOptions;
  const protocol = getWalkForwardProtocol(sourceJobId, ownerUserId, store);
  if (!protocol) throw new WalkForwardRunnerError("PROTOCOL_NOT_FOUND");
  let run = getWalkForwardRunState(sourceJobId, ownerUserId, store) ??
    initializeWalkForwardRun(sourceJobId, ownerUserId, store);
  while (run.currentFoldIndex < protocol.folds.length &&
    (run.status === "queued" || run.status === "running")) {
    const before = run.revision;
    await executeCurrentFold(sourceJobId, ownerUserId, protocol, run.currentFoldIndex, deps);
    const next = getWalkForwardRunState(sourceJobId, ownerUserId, store);
    if (!next) throw new WalkForwardRunnerError("RUN_NOT_FOUND");
    run = next;
    if (run.revision === before || run.status === "failed" || run.status === "insufficient_evidence" || run.status === "no_recommendation") {
      break;
    }
  }
  return run;
}

export function startWalkForwardResearchInBackground(
  sourceJobId: string,
  ownerUserId: string,
  deps: WalkForwardRunnerDeps = {},
): { state: WalkForwardRunState; alreadyRunning: boolean } {
  const store = deps.storeOptions;
  const key = `${store?.rootDir ?? "default"}:${sourceJobId}`;
  const existing = RUNNERS.get(key);
  if (existing) {
    const state = getWalkForwardRunState(sourceJobId, ownerUserId, store);
    if (!state) throw new WalkForwardRunnerError("RUN_NOT_FOUND");
    return { state, alreadyRunning: true };
  }
  const state = getWalkForwardRunState(sourceJobId, ownerUserId, store) ??
    initializeWalkForwardRun(sourceJobId, ownerUserId, store);
  const runner = runWalkForwardResearch(sourceJobId, ownerUserId, deps);
  RUNNERS.set(key, runner);
  void runner.finally(() => {
    if (RUNNERS.get(key) === runner) RUNNERS.delete(key);
  }).catch((error: unknown) => {
    // A rejected background promise must not leave a durable fold claiming to
    // run forever. Store only a safe, allowlisted error code; never persist the
    // raw exception text or stack, which may contain provider/request details.
    const current = getWalkForwardRunState(sourceJobId, ownerUserId, store);
    const fold = current?.folds[current.currentFoldIndex];
    if (!current || (fold?.status !== "searching" && fold?.status !== "evaluating")) return;
    const failureCode = error instanceof WalkForwardRunnerError
      ? error.code
      : error instanceof HeldOutValidationServiceError
        ? `HELD_OUT_${error.code}`
        : "WALK_FORWARD_RUNNER_FAILED";
    try {
      finishWalkForwardFold(sourceJobId, ownerUserId, current.currentFoldIndex, {
        status: "failed",
        failureCode,
      }, store);
    } catch {
      // If durable failure persistence itself fails, the caller's recovery
      // path can still inspect the unchanged persisted state and retry safely.
    }
  });
  return { state, alreadyRunning: false };
}

export function waitForWalkForwardResearch(
  sourceJobId: string,
  store?: StrategySearchStoreOptions,
): Promise<WalkForwardRunState> | null {
  return RUNNERS.get(`${store?.rootDir ?? "default"}:${sourceJobId}`) ?? null;
}
