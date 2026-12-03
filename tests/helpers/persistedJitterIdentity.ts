import {
  RESEARCH_EVALUATION_IDENTITY_VERSION,
  RESEARCH_EVALUATION_POLICY_VERSION,
  computeResearchEvaluationHash,
  type ResearchEvaluationIdentity,
} from "../../src/lib/rextora/strategySearch/researchEvaluationIdentity";

export function makePersistedJitterIdentity(input: {
  paramsHash: string;
  sampleCount: number;
  minimumPassRate: number;
  maximumScoreDropRatio: number;
  enabled?: boolean;
}) {
  const identity = {
    version: RESEARCH_EVALUATION_IDENTITY_VERSION,
    paramsHash: input.paramsHash,
    engineCostModel: "safe_execution_price_v1",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    cost: {},
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    windows: [],
    dataVersion: "test-data-v1",
    evaluationBalance: 10_000,
    evaluationPolicy: {
      version: RESEARCH_EVALUATION_POLICY_VERSION,
      passPolicy: { thresholds: {} },
      scorePolicy: {},
      costStress: { scenarios: [] },
      jitter: {
        enabled: input.enabled ?? true,
        sampleCount: input.sampleCount,
        mutationScale: 0.2,
        seed: 7,
        minimumPassRate: input.minimumPassRate,
        maximumScoreDropRatio: input.maximumScoreDropRatio,
        parameterRanges: [],
      },
    },
  } as unknown as ResearchEvaluationIdentity;
  return {
    researchEvaluationIdentity: identity,
    researchEvaluationHash: computeResearchEvaluationHash(identity),
  };
}
