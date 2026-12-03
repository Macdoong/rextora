import { describe, expect, it } from "vitest";
import {
  getPersistedJitterGateEvidence,
  getPersistedJitterPassStatus,
} from "../src/lib/rextora/strategySearch/persistedJitterGate";
import {
  RESEARCH_EVALUATION_IDENTITY_VERSION,
  RESEARCH_EVALUATION_POLICY_VERSION,
  computeResearchEvaluationHash,
} from "../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import type { StrategySearchRankingObjective } from "../src/lib/rextora/strategySearch/rankingObjective";

function trial(input: {
  minimumPassRate?: number;
  maximumScoreDropRatio?: number;
  samples: Array<{
    passed: boolean;
    score: number;
    sampleIndex?: number;
    paramsHash?: string;
  }>;
  sampleCount?: number;
  score?: number;
  rankingObjective?: Exclude<StrategySearchRankingObjective, "balanced_composite">;
  objectiveDropRatios?: Array<number | null>;
}) {
  const researchEvaluationIdentity = {
    version: RESEARCH_EVALUATION_IDENTITY_VERSION,
    paramsHash: "test-params-hash",
    engineCostModel: "safe_execution_price_v1",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    cost: {},
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    windows: [],
    dataVersion: "test-data",
    evaluationBalance: 10_000,
    evaluationPolicy: {
      version: RESEARCH_EVALUATION_POLICY_VERSION,
      passPolicy: { thresholds: {} },
      scorePolicy: {},
      ...(input.rankingObjective ? { rankingObjective: input.rankingObjective } : {}),
      costStress: { scenarios: [] },
      jitter: {
        enabled: true,
        sampleCount: input.sampleCount ?? input.samples.length,
        minimumPassRate: input.minimumPassRate ?? 0.5,
        maximumScoreDropRatio: input.maximumScoreDropRatio ?? 0.35,
      },
    },
  };
  return {
    paramsHash: "test-params-hash",
    ...(input.rankingObjective ? { rankingObjective: input.rankingObjective } : {}),
    score: input.score ?? 0.8,
    jitterResults: input.samples.map((sample, index) => ({
      passed: sample.passed,
      score: sample.score,
      sampleIndex: sample.sampleIndex ?? index,
      paramsHash: sample.paramsHash ?? `jitter-params-${index}`,
      ...(input.objectiveDropRatios ? { objectiveDropRatio: input.objectiveDropRatios[index] } : {}),
    })),
    researchEvaluationIdentity,
    researchEvaluationHash: computeResearchEvaluationHash(
      researchEvaluationIdentity as never,
    ),
  };
}

describe("persisted parameter-jitter gate reconstruction", () => {
  it("matches the frozen pass-rate and score-drop thresholds rather than requiring every sample", () => {
    expect(getPersistedJitterPassStatus(trial({
      samples: [
        { passed: false, score: 0.6 },
        { passed: true, score: 0.8 },
      ],
    }))).toBe(true);
  });

  it("fails when the frozen minimum pass rate is not met", () => {
    expect(getPersistedJitterPassStatus(trial({
      minimumPassRate: 0.75,
      samples: [
        { passed: false, score: 0.8 },
        { passed: true, score: 0.8 },
      ],
    }))).toBe(false);
  });

  it("fails when the maximum observed score drop exceeds the frozen limit", () => {
    const record = trial({
      maximumScoreDropRatio: 0.2,
      samples: [
        { passed: true, score: 0.6 },
        { passed: true, score: 0.8 },
      ],
    });
    expect(getPersistedJitterPassStatus(record)).toBe(false);
    const evidence = getPersistedJitterGateEvidence(record);
    expect(evidence).toMatchObject({
      passed: false,
      sampleCount: 2,
      passedSampleCount: 2,
      observedPassRate: 1,
      minimumPassRate: 0.5,
      maximumAllowedDropRatio: 0.2,
      dropBasisKo: "균형 종합 평가 점수",
    });
    expect(evidence?.observedMaximumDropRatio).toBeCloseTo(0.25);
  });

  it("uses persisted objective-drop evidence for an explicit ranking objective", () => {
    expect(getPersistedJitterPassStatus(trial({
      rankingObjective: "minimize_max_drawdown",
      maximumScoreDropRatio: 0.35,
      score: 0.8,
      samples: [
        { passed: true, score: 0.4 },
        { passed: true, score: 0.5 },
      ],
      objectiveDropRatios: [0.1, 0.2],
    }) as never)).toBe(true);
  });

  it("fails closed when explicit-objective jitter drop evidence was not persisted", () => {
    expect(getPersistedJitterPassStatus(trial({
      rankingObjective: "minimize_max_drawdown",
      samples: [
        { passed: true, score: 0.8 },
        { passed: true, score: 0.8 },
      ],
    }) as never)).toBeNull();
  });

  it("uses the engine's explicit zero-base score-drop rule", () => {
    expect(getPersistedJitterPassStatus(trial({
      score: 0,
      minimumPassRate: 0,
      maximumScoreDropRatio: 0,
      samples: [{ passed: true, score: -0.01 }],
    }))).toBe(false);
  });

  it("returns unavailable for incomplete or malformed configured evidence", () => {
    expect(getPersistedJitterPassStatus(trial({
      sampleCount: 3,
      samples: [{ passed: true, score: 0.8 }],
    }))).toBeNull();
    expect(getPersistedJitterPassStatus({
      score: 0.8,
      jitterResults: [{ passed: true }],
      paramsHash: "test-params-hash",
      researchEvaluationIdentity: {
        evaluationPolicy: {
          jitter: { enabled: true, sampleCount: 1, minimumPassRate: 0.5 },
        },
      },
    })).toBeNull();
  });

  it("fails closed when persisted jitter samples reuse the parent or another sample identity", () => {
    expect(getPersistedJitterPassStatus(trial({
      minimumPassRate: 1,
      samples: [
        { passed: true, score: 0.8, paramsHash: "test-params-hash" },
        { passed: true, score: 0.8, paramsHash: "distinct-jitter-hash" },
      ],
    }))).toBeNull();
    expect(getPersistedJitterPassStatus(trial({
      minimumPassRate: 1,
      samples: [
        { passed: true, score: 0.8, paramsHash: "duplicate-jitter-hash" },
        { passed: true, score: 0.8, paramsHash: "duplicate-jitter-hash" },
      ],
    }))).toBeNull();
  });

  it("fails closed when sample indices are duplicated or incomplete", () => {
    const duplicateIndex = trial({
      samples: [
        { passed: true, score: 0.8, sampleIndex: 0 },
        { passed: true, score: 0.8, sampleIndex: 0 },
      ],
    });
    expect(getPersistedJitterPassStatus(duplicateIndex)).toBeNull();

    const missingIndex = trial({
      samples: [
        { passed: true, score: 0.8, sampleIndex: 0 },
        { passed: true, score: 0.8, sampleIndex: 2 },
      ],
    });
    expect(getPersistedJitterPassStatus(missingIndex)).toBeNull();
  });

  it("keeps historical records fail-closed when the frozen jitter policy is absent", () => {
    expect(getPersistedJitterPassStatus({
      score: 0.8,
      jitterResults: [{ passed: true }, { passed: true }],
      paramsHash: "legacy",
      researchEvaluationIdentity: null,
      researchEvaluationHash: null,
    })).toBeNull();
    expect(getPersistedJitterPassStatus({
      score: 0.8,
      jitterResults: [{ passed: false }, { passed: true }],
      paramsHash: "legacy",
      researchEvaluationIdentity: null,
      researchEvaluationHash: null,
    })).toBeNull();
  });

  it("returns unavailable when the frozen policy is changed without updating its evidence hash", () => {
    const row = trial({
      samples: [{ passed: true, score: 0.8 }],
    });
    const identity = row.researchEvaluationIdentity as {
      evaluationPolicy: { jitter: { maximumScoreDropRatio: number } };
    };
    identity.evaluationPolicy.jitter.maximumScoreDropRatio = 0.9;
    expect(getPersistedJitterPassStatus(row as never)).toBeNull();
  });
});
