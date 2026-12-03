import {
  getJobExecutionProfile,
  resolveProfileEventSequenceCostModel,
} from "../strategySearch/jobExecutionProfile";
import {
  listJobDataEvidenceAttempts,
  type JobDataEvidenceAttempt,
} from "../strategySearch/jobDataEvidence";
import { validateCreateSearchJobBody } from "../strategySearch/jobApiValidation";
import {
  getSearchJob,
  listSearchTrials,
  type StrategySearchStoreOptions,
} from "../strategySearch/jobStore";
import { getSearchPlan } from "../strategySearch/searchPlan";

export interface CompletedSearchReplay {
  jobId: string;
  evaluatedCount: number;
  dataSnapshotCount: number;
}

function canonicalize(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(canonicalize);
  if (!value || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.keys(value as Record<string, unknown>)
      .sort()
      .map((key) => [key, canonicalize((value as Record<string, unknown>)[key])]),
  );
}

function sameCanonical(left: unknown, right: unknown): boolean {
  return JSON.stringify(canonicalize(left)) === JSON.stringify(canonicalize(right));
}

function sameObjectiveOrExplicitSameConditionsFollowUp(
  sourceObjective: string,
  proposedObjective: string,
): boolean {
  if (sourceObjective === proposedObjective) return true;
  const prefix = "후속 요청: ";
  const preservedObjective = ` 기존 목표의 조건 유지: ${sourceObjective}`;
  if (!proposedObjective.startsWith(prefix) || !proposedObjective.endsWith(preservedObjective)) return false;
  const followUpRequest = proposedObjective.slice(prefix.length, -preservedObjective.length);
  return /(?:같은|동일한)\s*(?:조건|기준|설정|목표)|이전\s*(?:조건|기준|설정|목표)|same\s+(?:conditions?|criteria|constraints?|settings?)/i.test(followUpRequest);
}

/** Search labels are presentation-only; all execution settings remain identity-bearing. */
function executionBody(value: unknown): unknown {
  if (!value || typeof value !== "object" || Array.isArray(value)) return value;
  const body = { ...(value as Record<string, unknown>) };
  delete body.strategyTemplateId;
  // The objective is compared separately from persisted Search settings; the
  // reconstructed request body does not carry its canonical plan objective.
  delete body.researchObjectiveKo;
  if (body.operatorPlan && typeof body.operatorPlan === "object" && !Array.isArray(body.operatorPlan)) {
    const operatorPlan = { ...(body.operatorPlan as Record<string, unknown>) };
    delete operatorPlan.searchName;
    body.operatorPlan = operatorPlan;
  }
  return canonicalize(body);
}

function hasCompleteCapturedInputs(
  jobId: string,
  dataVersion: string,
  symbols: string[],
  timeframe: string,
  windows: Array<{ id: string; fromOpenTime: number; toOpenTime: number }>,
  attempts: JobDataEvidenceAttempt[],
): boolean {
  const expected = symbols.flatMap((symbol) => windows.map((window) => ({
    symbol: symbol.toUpperCase(),
    timeframe: timeframe.toLowerCase(),
    windowId: window.id,
    from: new Date(window.fromOpenTime).toISOString(),
    to: new Date(window.toOpenTime).toISOString(),
  })));

  return attempts.some((attempt) => {
    if (
      attempt.jobId !== jobId ||
      attempt.dataVersion !== dataVersion ||
      attempt.status !== "captured" ||
      attempt.source !== "binance_historical" ||
      attempt.windows.length !== expected.length
    ) return false;
    const actual = attempt.windows.map((window) => ({
      symbol: window.symbol.toUpperCase(),
      timeframe: window.timeframe.toLowerCase(),
      windowId: window.windowId,
      from: window.requestedFromUtc,
      to: window.requestedToUtc,
      candleCount: window.candleCount,
      candleSha256: window.candleSha256,
    })).sort((a, b) => `${a.symbol}|${a.timeframe}|${a.windowId}`.localeCompare(`${b.symbol}|${b.timeframe}|${b.windowId}`));
    const wanted = [...expected].sort((a, b) => `${a.symbol}|${a.timeframe}|${a.windowId}`.localeCompare(`${b.symbol}|${b.timeframe}|${b.windowId}`));
    return actual.every((window, index) => {
      const candidate = wanted[index];
      return Boolean(candidate) &&
        candidate.symbol === window.symbol &&
        candidate.timeframe === window.timeframe &&
        candidate.windowId === window.windowId &&
        candidate.from === window.from &&
        candidate.to === window.to &&
        Number.isSafeInteger(window.candleCount) && window.candleCount > 0 &&
        /^[a-f0-9]{64}$/i.test(window.candleSha256);
    });
  });
}

/**
 * Identifies only a fully completed, owner-matched Search whose persisted
 * configuration and candle evidence exactly match the proposed same-settings
 * follow-up. Missing, partial, legacy, or malformed evidence returns null so
 * ordinary planning continues instead of being blocked on an inference.
 */
export function findCompletedSearchReplay(input: {
  sourceJobId: string | null | undefined;
  ownerUserId: string;
  sourceBody: unknown;
  proposedBody: unknown;
  sourceObjectiveKo: string | null | undefined;
  proposedObjectiveKo: string | null | undefined;
  store?: StrategySearchStoreOptions;
}): CompletedSearchReplay | null {
  const sourceJobId = input.sourceJobId?.trim();
  const ownerUserId = input.ownerUserId.trim();
  const sourceObjective = input.sourceObjectiveKo?.trim();
  const proposedObjective = input.proposedObjectiveKo?.trim();
  if (
    !sourceJobId || !ownerUserId || !sourceObjective || !proposedObjective ||
    !sameObjectiveOrExplicitSameConditionsFollowUp(sourceObjective, proposedObjective)
  ) return null;
  if (!sameCanonical(executionBody(input.sourceBody), executionBody(input.proposedBody))) return null;

  let validated: ReturnType<typeof validateCreateSearchJobBody>;
  try {
    validated = validateCreateSearchJobBody(input.sourceBody);
  } catch {
    return null;
  }

  const job = getSearchJob(sourceJobId, input.store);
  const plan = getSearchPlan(sourceJobId, input.store);
  const profile = getJobExecutionProfile(sourceJobId, input.store);
  if (
    !job || job.ownerUserId !== ownerUserId || job.status !== "completed" ||
    !plan || !profile || plan.researchObjectiveKo?.trim() !== sourceObjective ||
    profile.dataRef.source !== "binance_historical"
  ) return null;

  // Require the reconstructed prior request to resolve to the persisted job
  // and execution settings. This deliberately prefers a missed dedup over a
  // false positive when API defaults or legacy profiles differ.
  if (
    !sameCanonical(validated.config, job.config) ||
    !sameCanonical(validated.execution.dataRef, profile.dataRef) ||
    !sameCanonical(validated.execution.baseCostConfig, profile.baseCostConfig) ||
    !sameCanonical(validated.execution.passPolicy, profile.passPolicy) ||
    !sameCanonical(validated.execution.scoreWeights, profile.scoreWeights) ||
    !sameCanonical(validated.execution.costStressScenarios, profile.costStressScenarios) ||
    !sameCanonical(
      validated.execution.eventSequenceCostModel,
      resolveProfileEventSequenceCostModel(profile),
    ) ||
    !sameCanonical(
      { ...validated.execution.jitterConfig, parameterRanges: job.config.parameterRanges },
      { ...profile.jitterConfig, parameterRanges: job.config.parameterRanges },
    ) ||
    (validated.operatorPlan?.maxExperiments ?? null) !== (plan.maxExperiments ?? null)
  ) return null;

  const requestedHoldoutWindows = validated.heldOutValidationWindows ??
    (validated.heldOutValidationWindow ? [validated.heldOutValidationWindow] : []);
  const persistedHoldout = profile.heldOutValidationReservation;
  const persistedHoldoutWindows = persistedHoldout?.windows?.length
    ? persistedHoldout.windows
    : persistedHoldout
      ? [persistedHoldout.window]
      : [];
  if (!sameCanonical(requestedHoldoutWindows, persistedHoldoutWindows)) return null;

  const trials = listSearchTrials(sourceJobId, input.store).sort((a, b) => a.iteration - b.iteration);
  const expectedIterations = plan.uniqueEvaluatedCount;
  if (
    !trials.length ||
    !Number.isSafeInteger(expectedIterations) ||
    expectedIterations !== trials.length ||
    trials.some((trial, index) =>
      trial.jobId !== sourceJobId || trial.iteration !== index ||
      !/^[a-f0-9]{12,64}$/i.test(trial.paramsHash),
    ) ||
    !hasCompleteCapturedInputs(
      sourceJobId,
      job.config.dataVersion,
      job.config.symbols,
      job.config.timeframe,
      job.config.evaluationWindows,
      listJobDataEvidenceAttempts(sourceJobId, input.store),
    )
  ) return null;

  return {
    jobId: sourceJobId,
    evaluatedCount: trials.length,
    dataSnapshotCount: job.config.symbols.length * job.config.evaluationWindows.length,
  };
}

export function isExplicitResearchRetestRequest(query: string): boolean {
  return /재검증|재실험|재탐색|재실행|리테스트|다시\s*실험|다시\s*탐색|retest|rerun/i.test(query);
}
