import type { SearchObjectiveSettingProvenance } from "@/src/lib/rextora/strategySearch/searchPlan";

/**
 * Candidate-review v1 is an evidence completeness gate for customer review,
 * not an investment recommendation or execution authorization. It reuses only
 * frozen Search/protocol thresholds and verified persisted evidence.
 */
export const CANDIDATE_REVIEW_POLICY_VERSION = "candidate-review-v1" as const;

export type CandidateReviewBlocker =
  | "objective_missing"
  | "objective_constraints_unverified"
  | "search_incomplete"
  | "search_gate_not_passed"
  | "cost_stress_not_passed"
  | "parameter_jitter_not_passed"
  | "saved_backtest_not_linked"
  | "saved_backtest_cost_mismatch"
  | "heldout_candidate_mismatch"
  | "heldout_not_evaluated"
  | "heldout_chronology_unproven"
  | "heldout_sample_not_sufficient"
  | "heldout_frozen_gate_not_passed"
  | "walk_forward_incomplete"
  | "walk_forward_integrity_unverified"
  | "walk_forward_group_mismatch"
  | "walk_forward_candidate_not_consistent"
  | "walk_forward_fold_not_passed"
  | "market_regime_screen_not_passed"
  | "risk_concentration_screen_not_passed"
  | "lookahead_check_unverified"
  | "input_snapshot_incomplete"
  | "multi_market_policy_unavailable";

export interface CandidateReviewEvidence {
  objectiveRecorded: boolean;
  objectiveConstraintsVerified: boolean;
  searchCompleted: boolean;
  searchGatePassed: boolean;
  costStressPassed: boolean;
  parameterJitterPassed: boolean;
  savedBacktestLinked: boolean;
  savedBacktestCostParity: boolean;
  heldoutCandidateMatched: boolean;
  heldoutEvaluated: boolean;
  heldoutChronologyProven: boolean;
  heldoutSampleSufficient: boolean;
  heldoutFrozenGatePassed: boolean;
  walkForwardCompleted: boolean;
  walkForwardIntegrityVerified: boolean;
  walkForwardGroupMatches: boolean;
  walkForwardCandidateConsistent: boolean;
  walkForwardFoldsPassed: boolean;
  marketRegimeScreenPassed: boolean;
  riskConcentrationScreenPassed: boolean;
  lookaheadCheckPassed: boolean;
  inputSnapshotCaptured: boolean;
}

export interface CandidateReviewAssessment {
  policyVersion: typeof CANDIDATE_REVIEW_POLICY_VERSION;
  eligibleForUserReview: boolean;
  blockers: CandidateReviewBlocker[];
}

/** A recorded objective is insufficient unless every recognized explicit
 * requirement is authoritatively applied and no requirement remains unresolved. */
export function hasVerifiedObjectiveConstraints(input: {
  provenance: SearchObjectiveSettingProvenance | null | undefined;
  provenanceCurrent: boolean;
}): boolean {
  const { provenance } = input;
  return Boolean(
    input.provenanceCurrent && provenance &&
    provenance.unresolvedRequirements.length === 0 &&
    provenance.explicitRequirements.every((requirement) =>
      requirement.status === "applied" && Boolean(requirement.appliedValueKo?.trim()),
    ),
  );
}

const BLOCKER_CHECKS: Array<[keyof CandidateReviewEvidence, CandidateReviewBlocker]> = [
  ["objectiveRecorded", "objective_missing"],
  ["objectiveConstraintsVerified", "objective_constraints_unverified"],
  ["searchCompleted", "search_incomplete"],
  ["searchGatePassed", "search_gate_not_passed"],
  ["costStressPassed", "cost_stress_not_passed"],
  ["parameterJitterPassed", "parameter_jitter_not_passed"],
  ["savedBacktestLinked", "saved_backtest_not_linked"],
  ["savedBacktestCostParity", "saved_backtest_cost_mismatch"],
  ["heldoutCandidateMatched", "heldout_candidate_mismatch"],
  ["heldoutEvaluated", "heldout_not_evaluated"],
  ["heldoutChronologyProven", "heldout_chronology_unproven"],
  ["heldoutSampleSufficient", "heldout_sample_not_sufficient"],
  ["heldoutFrozenGatePassed", "heldout_frozen_gate_not_passed"],
  ["walkForwardCompleted", "walk_forward_incomplete"],
  ["walkForwardIntegrityVerified", "walk_forward_integrity_unverified"],
  ["walkForwardGroupMatches", "walk_forward_group_mismatch"],
  ["walkForwardCandidateConsistent", "walk_forward_candidate_not_consistent"],
  ["walkForwardFoldsPassed", "walk_forward_fold_not_passed"],
  ["marketRegimeScreenPassed", "market_regime_screen_not_passed"],
  ["riskConcentrationScreenPassed", "risk_concentration_screen_not_passed"],
  ["lookaheadCheckPassed", "lookahead_check_unverified"],
  ["inputSnapshotCaptured", "input_snapshot_incomplete"],
];

/** Missing, false, or unverified inputs all fail closed. No numeric threshold is introduced here. */
export function evaluateCandidateReviewPolicy(
  evidence: CandidateReviewEvidence,
): CandidateReviewAssessment {
  const blockers = BLOCKER_CHECKS.flatMap(([key, code]) =>
    evidence[key] === true ? [] : [code],
  );
  return {
    policyVersion: CANDIDATE_REVIEW_POLICY_VERSION,
    eligibleForUserReview: blockers.length === 0,
    blockers,
  };
}

