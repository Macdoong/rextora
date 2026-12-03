import { describe, expect, it } from "vitest";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import {
  projectAgentHeldOutCandidateSetValidation,
} from "../src/lib/rextora/agent/v2/research/researchReport";
import type { HeldOutCandidateSetArtifact } from "../src/lib/rextora/strategySearch/heldOutCandidateSetStore";
import type { StrategySearchTrial } from "../src/lib/rextora/strategySearch/types";

const params = { fast: 8, slow: 21 };
const paramsHash = computeParamsHash(params);

function fixture() {
  const job = {
    id: "search_report_candidate_set",
    status: "completed",
    finishedAt: "2026-10-27T00:00:00.000Z",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
  } as const;
  const candidate = {
    candidateId: `${job.id}_candidate_00000001`,
    iteration: 1,
    paramsHash,
    params,
    generatorType: "random" as const,
    parentCandidateIds: [],
    createdAt: "2026-10-26T23:00:00.000Z",
  };
  const window = {
    window: { id: "holdout-1", label: "예약 독립 구간", requestedFrom: 10, requestedTo: 20, requiredForPass: true },
    symbol: "BTCUSDT",
    timeframe: "15m",
    candidateId: candidate.candidateId,
    paramsHash,
    metrics: {
      startingBalance: 1000,
      endingBalance: 1000,
      totalReturn: 0,
      mdd: 0,
      trades: 0,
      winRate: 0,
      profitFactor: 0,
      monthlyReturns: [],
      negativeMonths: 0,
      feeTotal: 0,
      slippageTotal: 0,
    },
    tradeCount: 0,
    processedCandleCount: 96,
    firstProcessedOpenTime: 10,
    lastProcessedOpenTime: 20,
    durationMs: 1,
  };
  const trial = {
    jobId: job.id,
    iteration: 1,
    candidateId: candidate.candidateId,
    params,
    paramsHash,
    generatorType: "random",
    parentCandidateIds: [],
    score: 1,
    passed: true,
    failureReasons: [],
    windowResults: [],
    costStressResults: [],
    jitterResults: [],
    durationMs: 1,
    createdAt: candidate.createdAt,
  } as unknown as StrategySearchTrial;
  const member = {
    candidateRank: 1,
    rankingCompatibilityGroup: "safe_execution_price_v1" as const,
    candidate,
    candidateSnapshotSha256: "server-only-candidate-digest",
    status: "insufficient_evidence" as const,
    sampleSufficient: false,
    evaluation: {
      candidateId: candidate.candidateId,
      paramsHash,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [window],
      costConfig: {} as any,
      startedAt: "2026-10-27T00:01:00.000Z",
      completedAt: "2026-10-27T00:01:00.001Z",
      durationMs: 1,
    },
  };
  const artifact = {
    schemaVersion: 1,
    jobId: job.id,
    ownerUserId: "owner-a",
    reservationId: "reservation-a",
    status: "completed",
    recommendationEligible: false,
    searchStartedAt: "2026-10-26T22:00:00.000Z",
    searchCompletedAt: job.finishedAt,
    candidateSetFrozenAt: "2026-10-27T00:00:01.000Z",
    candidateSetSnapshotSha256: "server-only-set-digest",
    candidates: [member, { ...member, candidateRank: 2, candidate: { ...candidate, candidateId: `${job.id}_candidate_00000002`, iteration: 2 }, evaluation: undefined, status: "pending", sampleSufficient: undefined }],
    trainingEvidence: [{}],
    holdoutEvidence: [{ windowId: "holdout-1", symbol: "BTCUSDT" }],
  } as unknown as HeldOutCandidateSetArtifact;
  const secondTrial = { ...trial, candidateId: `${job.id}_candidate_00000002`, iteration: 2 } as StrategySearchTrial;
  const summary = {
    jobId: job.id,
    status: job.status,
    top10: [
      { candidateId: candidate.candidateId, iteration: 1, paramsHash, displayAlias: "후보 A", finalRecommendable: true, rankingCompatibilityGroup: "safe_execution_price_v1" },
      { candidateId: secondTrial.candidateId, iteration: 2, paramsHash, displayAlias: "후보 B", finalRecommendable: true, rankingCompatibilityGroup: "safe_execution_price_v1" },
    ],
  } as any;
  return { artifact, job, trial, secondTrial, summary };
}

describe("AI report projection for held-out candidate-set evidence", () => {
  it("projects persisted candidate-by-candidate metrics without IDs, hashes, or winner claims", () => {
    const { artifact, job, trial, secondTrial, summary } = fixture();
    const result = projectAgentHeldOutCandidateSetValidation({
      artifact,
      job,
      jobOwnerUserId: "owner-a",
      reservationId: "reservation-a",
      summary,
      trials: [trial, secondTrial],
    });
    expect(result).toMatchObject({
      status: "completed",
      recommendationEligible: false,
      winnerSelected: false,
      candidates: [
        { rank: 1, name: "후보 A", status: "insufficient_evidence", sampleSufficient: false, evaluatedWindows: [{ tradeCount: 0, totalReturn: 0, mdd: 0 }] },
        { rank: 2, name: "후보 B", status: "pending", evaluatedWindows: [] },
      ],
      explanationKo: expect.stringContaining("승자를 선택하거나 추천"),
    });
    expect(JSON.stringify(result)).not.toContain("candidateId");
    expect(JSON.stringify(result)).not.toContain("paramsHash");
    expect(JSON.stringify(result)).not.toContain("candidateSnapshotSha256");
  });

  it("fails closed when owner or exact persisted candidate identity differs", () => {
    const { artifact, job, trial, secondTrial, summary } = fixture();
    expect(projectAgentHeldOutCandidateSetValidation({
      artifact,
      job,
      jobOwnerUserId: "owner-b",
      reservationId: "reservation-a",
      summary,
      trials: [trial, secondTrial],
    })).toMatchObject({ status: "unavailable", recommendationEligible: false, winnerSelected: false, candidates: [] });

    const changedSummary = structuredClone(summary);
    changedSummary.top10[0]!.candidateId = "changed-candidate";
    expect(projectAgentHeldOutCandidateSetValidation({
      artifact,
      job,
      jobOwnerUserId: "owner-a",
      reservationId: "reservation-a",
      summary: changedSummary,
      trials: [trial, secondTrial],
    })).toMatchObject({ status: "unavailable", candidates: [] });
  });
});
