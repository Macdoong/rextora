/**
 * Build a CSCV result only from a completed, fixed-budget, single-symbol
 * random Search job whose exact, contiguous partitions and candle coverage
 * were persisted and whose every candidate has a return for every partition.
 * This intentionally rejects local/adaptive, multi-space, early-stopped, and
 * legacy/incompletely evidenced jobs.
 */
import { expectedBarCount, resolveTimeframe } from "../data/timeframes";
import type { JobDataEvidenceAttempt } from "./jobDataEvidence";
import { sameJobDataEvidenceSnapshot } from "./jobDataEvidence";
import type { StrategySearchPlan } from "./searchPlan";
import { evaluateCscv, type CscvEvaluation } from "./cscv";
import type {
  StrategySearchJob,
  StrategySearchTrial,
} from "./types";

function unavailable(
  reason: Extract<CscvEvaluation, { available: false }>["reason"],
): CscvEvaluation {
  return { available: false, reason };
}

/** Derive compounded-net-return CSCV from persisted Search artifacts only. */
export function evaluatePersistedSearchCscv(input: {
  job: StrategySearchJob;
  plan: StrategySearchPlan | null;
  trials: readonly StrategySearchTrial[];
  dataEvidenceAttempts: readonly JobDataEvidenceAttempt[];
}): CscvEvaluation {
  const { job, plan, trials, dataEvidenceAttempts } = input;
  if (job.status !== "completed") return unavailable("job_not_completed");
  if (
    job.config.generatorType !== "random" ||
    !plan ||
    plan.stopWhenQualifiedTarget ||
    !["MAX_CANDIDATE_BUDGET", "MAX_ITERATIONS", "SEARCH_SPACE_EXHAUSTED"].includes(
      plan.completionReason ?? "",
    ) ||
    plan.spaces.length !== 1 ||
    plan.mutatedParameterRanges != null ||
    plan.lastMutation != null ||
    (plan.completionReason !== "SEARCH_SPACE_EXHAUSTED" &&
      plan.candidateBudgetUsed !== plan.candidateBudget) ||
    plan.candidateBudgetUsed !== trials.length ||
    plan.uniqueEvaluatedCount !== trials.length ||
    job.checkpoint.completedIterations !== trials.length
  ) {
    return unavailable("unsupported_search_protocol");
  }
  if (job.config.symbols.length !== 1) return unavailable("multi_symbol_job");
  let timeframe: ReturnType<typeof resolveTimeframe>;
  try {
    timeframe = resolveTimeframe(job.config.timeframe);
  } catch {
    return unavailable("invalid_partitions");
  }

  const windows = [...job.config.evaluationWindows].sort(
    (left, right) => left.fromOpenTime - right.fromOpenTime,
  );
  const expectedPartitionBars = windows.map((window) =>
    expectedBarCount(window.fromOpenTime, window.toOpenTime, timeframe.intervalMs),
  );
  if (
    windows.length < 4 ||
    windows.length > 18 ||
    windows.length % 2 !== 0 ||
    expectedPartitionBars.some((count) => count !== expectedPartitionBars[0]) ||
    windows.some((window, index) =>
      window.requiredForPass === false ||
      !Number.isSafeInteger(window.fromOpenTime) ||
      !Number.isSafeInteger(window.toOpenTime) ||
      window.fromOpenTime % timeframe.intervalMs !== 0 ||
      window.toOpenTime % timeframe.intervalMs !== 0 ||
      window.fromOpenTime >= window.toOpenTime ||
      (index > 0 &&
        windows[index - 1]!.toOpenTime + timeframe.intervalMs !== window.fromOpenTime),
    )
  ) {
    return unavailable("invalid_partitions");
  }

  const captured = dataEvidenceAttempts
    .filter(
      (attempt) =>
        attempt.jobId === job.id &&
        attempt.dataVersion === job.config.dataVersion &&
        attempt.status === "captured",
    )
    .sort((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  const latestEvidence = captured[0];
  if (!latestEvidence) return unavailable("missing_data_evidence");
  if (captured.some((attempt) => !sameJobDataEvidenceSnapshot(latestEvidence, attempt))) {
    return unavailable("missing_data_evidence");
  }

  const symbol = job.config.symbols[0]!;
  const matchingEvidenceRows = latestEvidence.windows.filter(
    (row) => row.symbol === symbol && row.timeframe === job.config.timeframe,
  );
  // Duplicate identities make the persisted candle provenance ambiguous; do
  // not let Map overwrite one capture with another while retaining full size.
  if (matchingEvidenceRows.length !== windows.length) {
    return unavailable("missing_data_evidence");
  }
  const evidenceByWindow = new Map(matchingEvidenceRows.map((row) => [row.windowId, row]));
  if (evidenceByWindow.size !== windows.length) return unavailable("missing_data_evidence");
  for (const window of windows) {
    const evidence = evidenceByWindow.get(window.id);
    const requestedFromUtc = new Date(window.fromOpenTime).toISOString();
    const requestedToUtc = new Date(window.toOpenTime).toISOString();
    const expectedBars = expectedBarCount(
      window.fromOpenTime,
      window.toOpenTime,
      timeframe.intervalMs,
    );
    const expectedLastOpen = window.fromOpenTime + (expectedBars - 1) * timeframe.intervalMs;
    if (
      !evidence ||
      evidence.coverageVerified !== true ||
      evidence.requestedFromUtc !== requestedFromUtc ||
      evidence.requestedToUtc !== requestedToUtc ||
      evidence.actualFirstCandleUtc !== requestedFromUtc ||
      evidence.actualLastCandleUtc !== new Date(expectedLastOpen).toISOString() ||
      evidence.candleCount !== expectedBars ||
      !/^[a-f0-9]{64}$/i.test(evidence.candleSha256)
    ) {
      return unavailable("unverified_data_coverage");
    }
  }

  if (trials.length < 2) return unavailable("insufficient_candidates");
  const candidateIds = new Set<string>();
  const paramsHashes = new Set<string>();
  const costModels = new Set<string>();
  const netReturns: number[][] = [];
  for (const trial of trials) {
    if (
      trial.jobId !== job.id ||
      trial.generatorType !== "random" ||
      !trial.candidateId ||
      candidateIds.has(trial.candidateId) ||
      !trial.paramsHash ||
      paramsHashes.has(trial.paramsHash) ||
      !trial.engineCostModel
    ) {
      return unavailable("incomplete_trial_evidence");
    }
    candidateIds.add(trial.candidateId);
    paramsHashes.add(trial.paramsHash);
    costModels.add(trial.engineCostModel);
    const resultsByWindow = new Map<string, number>();
    for (const row of trial.windowResults) {
      if (row.symbol !== symbol || typeof row.windowId !== "string") {
        return unavailable("incomplete_trial_evidence");
      }
      const window = windows.find((candidate) => candidate.id === row.windowId);
      const totalReturn = row.totalReturn;
      if (
        !window ||
        resultsByWindow.has(window.id) ||
        row.requestedFrom !== window.fromOpenTime ||
        row.requestedTo !== window.toOpenTime ||
        typeof totalReturn !== "number" ||
        !Number.isFinite(totalReturn)
      ) {
        return unavailable("incomplete_trial_evidence");
      }
      resultsByWindow.set(window.id, totalReturn);
    }
    if (resultsByWindow.size !== windows.length) {
      return unavailable("incomplete_trial_evidence");
    }
    netReturns.push(windows.map((window) => resultsByWindow.get(window.id)!));
  }
  if (costModels.size !== 1) return unavailable("incomplete_trial_evidence");

  return evaluateCscv({
    candidateIds: trials.map((trial) => trial.candidateId),
    partitions: windows.map((window) => ({
      id: window.id,
      fromOpenTime: window.fromOpenTime,
      toOpenTime: window.toOpenTime,
    })),
    netReturns,
  });
}
