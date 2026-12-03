import { describe, expect, it } from "vitest";
import {
  evaluateCandidateReviewPolicy,
  type CandidateReviewEvidence,
} from "../src/lib/rextora/agent/v2/research/candidateReviewPolicy";

const completeEvidence: CandidateReviewEvidence = {
  objectiveRecorded: true,
  objectiveConstraintsVerified: true,
  searchCompleted: true,
  searchGatePassed: true,
  costStressPassed: true,
  parameterJitterPassed: true,
  savedBacktestLinked: true,
  savedBacktestCostParity: true,
  heldoutCandidateMatched: true,
  heldoutEvaluated: true,
  heldoutChronologyProven: true,
  heldoutSampleSufficient: true,
  heldoutFrozenGatePassed: true,
  walkForwardCompleted: true,
  walkForwardIntegrityVerified: true,
  walkForwardGroupMatches: true,
  walkForwardCandidateConsistent: true,
  walkForwardFoldsPassed: true,
  marketRegimeScreenPassed: true,
  riskConcentrationScreenPassed: true,
  lookaheadCheckPassed: true,
  inputSnapshotCaptured: true,
};

describe("candidate review execution-group guard", () => {
  it("blocks review when the candidate and Walk-Forward execution groups differ", () => {
    const assessment = evaluateCandidateReviewPolicy({
      ...completeEvidence,
      walkForwardGroupMatches: false,
    });

    expect(assessment.eligibleForUserReview).toBe(false);
    expect(assessment.blockers).toEqual(["walk_forward_group_mismatch"]);
  });
});
