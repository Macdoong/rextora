import { describe, expect, it } from "vitest";
import {
  CANDIDATE_REVIEW_POLICY_VERSION,
  evaluateCandidateReviewPolicy,
  hasVerifiedObjectiveConstraints,
  type CandidateReviewEvidence,
} from "@/src/lib/rextora/agent/v2/research/candidateReviewPolicy";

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

describe("candidate-review-v1", () => {
  it("requires current provenance and applied, resolved objective requirements", () => {
    const provenance = {
      version: 2,
      objectiveHash: "objective-hash",
      effectiveSettingsHash: "settings-hash",
      status: "partial",
      explicitRequirements: [{ key: "maxMdd", labelKo: "최대 낙폭", requestedValueKo: "12%", appliedValueKo: "12%", status: "applied" }],
      knownDefaults: [],
      unresolvedRequirements: [],
      otherSettingsSource: "not_recorded",
    } as const;
    expect(hasVerifiedObjectiveConstraints({ provenance, provenanceCurrent: true })).toBe(true);
    expect(hasVerifiedObjectiveConstraints({ provenance, provenanceCurrent: false })).toBe(false);
    expect(hasVerifiedObjectiveConstraints({
      provenance: { ...provenance, explicitRequirements: [{ ...provenance.explicitRequirements[0], status: "not_applied", appliedValueKo: null }] },
      provenanceCurrent: true,
    })).toBe(false);
    expect(hasVerifiedObjectiveConstraints({
      provenance: { ...provenance, unresolvedRequirements: ["샤프 비율 조건"] },
      provenanceCurrent: true,
    })).toBe(false);
  });

  it("marks only a fully linked candidate as eligible for customer review", () => {
    expect(evaluateCandidateReviewPolicy(completeEvidence)).toEqual({
      policyVersion: CANDIDATE_REVIEW_POLICY_VERSION,
      eligibleForUserReview: true,
      blockers: [],
    });
  });

  it.each(Object.keys(completeEvidence) as Array<keyof CandidateReviewEvidence>)(
    "fails closed when %s is missing",
    (key) => {
      const result = evaluateCandidateReviewPolicy({ ...completeEvidence, [key]: false });
      expect(result.policyVersion).toBe(CANDIDATE_REVIEW_POLICY_VERSION);
      expect(result.eligibleForUserReview).toBe(false);
      expect(result.blockers).toHaveLength(1);
    },
  );

  it("does not add financial thresholds or promote review eligibility to execution approval", () => {
    const result = evaluateCandidateReviewPolicy(completeEvidence);
    expect(result).not.toHaveProperty("recommendationEligible");
    expect(result).not.toHaveProperty("paperAuthorized");
    expect(result).not.toHaveProperty("liveAuthorized");
    expect(JSON.stringify(result)).not.toMatch(/return|mdd|win.?rate|threshold/i);
  });
});
