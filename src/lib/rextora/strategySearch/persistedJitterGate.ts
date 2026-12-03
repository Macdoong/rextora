import {
  RESEARCH_EVALUATION_IDENTITY_VERSION,
  RESEARCH_EVALUATION_POLICY_VERSION,
  computeResearchEvaluationHash,
  type ResearchEvaluationIdentity,
} from "./researchEvaluationIdentity";
import type { StrategySearchTrial } from "./types";
import {
  isStrategySearchRankingObjective,
  STRATEGY_SEARCH_RANKING_DEFINITIONS,
  type StrategySearchRankingObjective,
} from "./rankingObjective";

type PersistedJitterTrial = Pick<
  StrategySearchTrial,
  | "score"
  | "jitterResults"
  | "paramsHash"
  | "researchEvaluationIdentity"
  | "researchEvaluationHash"
  | "rankingObjective"
>;

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value && typeof value === "object" && !Array.isArray(value));
}

function configuredJitterPolicy(trial: PersistedJitterTrial): Record<string, unknown> | null {
  const identity = trial.researchEvaluationIdentity;
  if (!isRecord(identity)) return null;
  const evaluationPolicy = identity.evaluationPolicy;
  if (!isRecord(evaluationPolicy)) return null;
  if (evaluationPolicy.version !== RESEARCH_EVALUATION_POLICY_VERSION) return null;
  const jitter = evaluationPolicy.jitter;
  return isRecord(jitter) ? jitter : null;
}

function configuredRankingObjective(
  trial: PersistedJitterTrial,
): StrategySearchRankingObjective | null {
  const identity = trial.researchEvaluationIdentity;
  if (!isRecord(identity) || !isRecord(identity.evaluationPolicy)) return null;
  const configured = identity.evaluationPolicy.rankingObjective;
  // Balanced composite is the historical default and is omitted from identity.
  const objective = configured === undefined ? "balanced_composite" : configured;
  if (!isStrategySearchRankingObjective(objective)) return null;
  if (trial.rankingObjective != null && trial.rankingObjective !== objective) return null;
  if (objective !== "balanced_composite" && trial.rankingObjective !== objective) return null;
  return objective;
}

function scoreDropRatio(baseScore: number, sampleScore: number): number {
  if (baseScore === 0) return sampleScore >= 0 ? 0 : 1;
  return Math.max(0, (baseScore - sampleScore) / Math.abs(baseScore));
}

export interface PersistedJitterGateEvidence {
  passed: boolean;
  sampleCount: number;
  passedSampleCount: number;
  minimumPassRate: number;
  observedPassRate: number;
  maximumAllowedDropRatio: number;
  observedMaximumDropRatio: number;
  dropBasisKo: string;
}

/** Reconstruct the evaluator's frozen aggregate jitter gate and its evidence. */
export function getPersistedJitterGateEvidence(
  trial: PersistedJitterTrial,
): PersistedJitterGateEvidence | null {
  const rows = trial.jitterResults ?? [];
  if (rows.length === 0) return null;

  const policy = configuredJitterPolicy(trial);
  const rankingObjective = configuredRankingObjective(trial);
  const identity = trial.researchEvaluationIdentity;
  if (
    !policy ||
    !rankingObjective ||
    !isRecord(identity) ||
    identity.version !== RESEARCH_EVALUATION_IDENTITY_VERSION ||
    identity.paramsHash !== trial.paramsHash ||
    typeof trial.researchEvaluationHash !== "string"
  ) return null;

  try {
    if (
      computeResearchEvaluationHash(identity as unknown as ResearchEvaluationIdentity) !==
      trial.researchEvaluationHash
    ) return null;
  } catch {
    return null;
  }

  if (policy.enabled !== true) return null;
  const sampleCount = policy.sampleCount;
  const minimumPassRate = policy.minimumPassRate;
  const maximumScoreDropRatio = policy.maximumScoreDropRatio;
  const baseScore = trial.score;
  if (
    !Number.isInteger(sampleCount) || sampleCount !== rows.length || sampleCount < 1 ||
    typeof minimumPassRate !== "number" || !Number.isFinite(minimumPassRate) ||
    minimumPassRate < 0 || minimumPassRate > 1 ||
    typeof maximumScoreDropRatio !== "number" ||
    !Number.isFinite(maximumScoreDropRatio) || maximumScoreDropRatio < 0 ||
    typeof baseScore !== "number" || !Number.isFinite(baseScore)
  ) return null;

  const samples = rows.map((row) => row as {
    sampleIndex?: unknown;
    paramsHash?: unknown;
    passed?: unknown;
    score?: unknown;
    objectiveDropRatio?: unknown;
  });
  const sampleIndices = samples.map((sample) => sample.sampleIndex);
  const jitterHashes = samples.map((sample) => sample.paramsHash);
  if (
    sampleIndices.some((index) => !Number.isSafeInteger(index) || (index as number) < 0) ||
    new Set(sampleIndices).size !== sampleCount ||
    Array.from({ length: sampleCount }, (_, index) => index)
      .some((index) => !sampleIndices.includes(index)) ||
    jitterHashes.some((hash) => typeof hash !== "string" || hash.trim().length === 0) ||
    jitterHashes.some((hash) => hash === trial.paramsHash) ||
    new Set(jitterHashes).size !== sampleCount
  ) return null;
  if (samples.some((sample) =>
    typeof sample.passed !== "boolean" ||
    typeof sample.score !== "number" || !Number.isFinite(sample.score),
  )) return null;

  const passedSampleCount = samples.filter((sample) => sample.passed === true).length;
  const passRate = passedSampleCount / sampleCount;
  const dropRatios = rankingObjective === "balanced_composite"
    ? samples.map((sample) => scoreDropRatio(baseScore, sample.score as number))
    : samples.map((sample) => sample.objectiveDropRatio);
  if (dropRatios.some((ratio) => typeof ratio !== "number" || !Number.isFinite(ratio) || ratio < 0)) {
    return null;
  }
  const maximumObservedDrop = Math.max(...dropRatios as number[]);
  return {
    passed: passRate >= minimumPassRate && maximumObservedDrop <= maximumScoreDropRatio,
    sampleCount,
    passedSampleCount,
    minimumPassRate,
    observedPassRate: passRate,
    maximumAllowedDropRatio: maximumScoreDropRatio,
    observedMaximumDropRatio: maximumObservedDrop,
    dropBasisKo: rankingObjective === "balanced_composite"
      ? "균형 종합 평가 점수"
      : `${STRATEGY_SEARCH_RANKING_DEFINITIONS[rankingObjective].labelKo} 평가 기준`,
  };
}

/** Reconstruct the evaluator's frozen aggregate jitter gate from persisted data. */
export function getPersistedJitterPassStatus(
  trial: PersistedJitterTrial,
): boolean | null {
  return getPersistedJitterGateEvidence(trial)?.passed ?? null;
}
