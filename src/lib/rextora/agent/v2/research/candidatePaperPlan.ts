import type { AgentResearchReport } from "./researchReport";
import type { ToolPlanItem } from "../reasoning/reasoningTypes";
import { isDemoJobId } from "@/src/lib/rextora/firstRun/demoIdentity";
import {
  ENGINE_COST_MODEL_EVENT_SEQUENCE,
  ENGINE_COST_MODEL_EVENT_SEQUENCE_V1,
  ENGINE_COST_MODEL_SAFE,
} from "@/src/lib/rextora/strategySearch/researchEvaluationIdentity";

export interface CandidatePaperBinding {
  candidateRank: number;
  iteration: number;
  paramsHash: string;
  strategyId: string;
  backtestRunId: string;
  sourceResearchJobId: string;
  symbol: string;
  timeframe: string;
  name: string;
}

export type CandidatePaperPreparationBlock =
  | "report_unavailable"
  | "demo_fixture"
  | "not_shortlisted"
  | "review_unavailable"
  | "review_excluded"
  | "review_ineligible"
  | "candidate_identity_incomplete"
  | "backtest_missing"
  | "backtest_ambiguous"
  | "backtest_selection_invalid"
  | "backtest_cost_mismatch"
  | "backtest_window_unverified";

export type CandidatePaperPreparationResolution =
  | { available: true; binding: CandidatePaperBinding; block: null }
  | { available: false; binding: null; block: CandidatePaperPreparationBlock };

function hasSearchCostParity(
  report: AgentResearchReport,
  candidate: AgentResearchReport["candidates"][number],
  backtest: AgentResearchReport["linkedBacktests"][number],
): boolean {
  const cost = report.costAssumptions;
  if (
    !cost ||
    backtest.feeRate !== cost.feeRate ||
    backtest.slippageRate !== cost.slippageRate ||
    backtest.fundingRate !== cost.fundingRate ||
    backtest.applyFunding !== cost.applyFunding ||
    backtest.applySpread !== cost.applySpread ||
    backtest.spreadRate !== cost.spreadRate
  ) return false;

  if (candidate.engineCostModel === ENGINE_COST_MODEL_SAFE) {
    return typeof candidate.costGuardK === "number" &&
      Number.isFinite(candidate.costGuardK) &&
      backtest.costGuardK === candidate.costGuardK;
  }
  return candidate.engineCostModel === ENGINE_COST_MODEL_EVENT_SEQUENCE ||
    candidate.engineCostModel === ENGINE_COST_MODEL_EVENT_SEQUENCE_V1;
}

/** Customer-safe, fail-closed diagnostic for the existing Paper binding gate. */
export function resolveCandidatePaperPreparation(input: {
  report: AgentResearchReport;
  expectedJobId: string | null;
  candidateRank: number;
  /** Explicit customer selection when a candidate has multiple exact-window Backtests. */
  backtestRunId?: string | null;
}): CandidatePaperPreparationResolution {
  const { report, expectedJobId, candidateRank } = input;
  if (
    !expectedJobId || report.source.jobId !== expectedJobId ||
    !Number.isSafeInteger(candidateRank) || candidateRank < 1
  ) return { available: false, binding: null, block: "report_unavailable" };
  if (isDemoJobId(report.source.jobId)) {
    return { available: false, binding: null, block: "demo_fixture" };
  }
  const candidate = report.candidates.find((item) => item.rank === candidateRank);
  if (!candidate) return { available: false, binding: null, block: "review_unavailable" };
  if (candidate.ownerReviewDisposition === "unavailable") {
    return { available: false, binding: null, block: "review_unavailable" };
  }
  if (candidate.ownerReviewDisposition === "excluded_from_review") {
    return { available: false, binding: null, block: "review_excluded" };
  }
  if (report.recommendation.status !== "CANDIDATE_SHORTLIST") {
    return { available: false, binding: null, block: "not_shortlisted" };
  }
  if (
    candidate.status !== "search_gate_qualified" || !candidate.reviewEligibility ||
    !report.recommendation.candidateEvidenceRefs.includes(candidate.evidenceRef) ||
    !report.candidateReviewPolicy.eligibleCandidateEvidenceRefs.includes(candidate.evidenceRef)
  ) return { available: false, binding: null, block: "review_ineligible" };
  if (
    !Number.isSafeInteger(candidate.iteration) || candidate.iteration < 0 ||
    !candidate.paramsHash.trim() || !candidate.symbol.trim() ||
    !Array.isArray(candidate.symbols) || candidate.symbols.length !== 1 ||
    candidate.symbols[0]?.trim().toUpperCase() !== candidate.symbol.trim().toUpperCase() ||
    !candidate.timeframe.trim() || !candidate.name.trim()
  ) return { available: false, binding: null, block: "candidate_identity_incomplete" };

  const matches = report.linkedBacktests.filter((backtest) =>
    backtest.iteration === candidate.iteration &&
    backtest.paramsHash === candidate.paramsHash &&
    backtest.status === "completed" &&
    typeof backtest.strategyId === "string" && backtest.strategyId.trim().length > 0 &&
    typeof backtest.runId === "string" && backtest.runId.trim().length > 0 &&
    backtest.timeframe === candidate.timeframe &&
    Array.isArray(backtest.symbols) && backtest.symbols.length === 1 &&
    typeof backtest.symbols[0] === "string" &&
    backtest.symbols[0].trim().toUpperCase() === candidate.symbol.trim().toUpperCase(),
  );
  const windows = report.scope?.evaluationWindows;
  if (
    !Array.isArray(windows) || windows.length === 0 ||
    windows.some((window) =>
      !window || typeof window.id !== "string" || !window.id.trim() ||
      !Number.isSafeInteger(window.fromOpenTime) ||
      !Number.isSafeInteger(window.toOpenTime) ||
      window.fromOpenTime > window.toOpenTime,
    ) || new Set(windows.map((window) => window.id)).size !== windows.length
  ) return { available: false, binding: null, block: "backtest_window_unverified" };

  const exactWindowMatches = matches.filter((backtest) =>
    windows.some((window) =>
      backtest.fromOpenTime === window.fromOpenTime &&
      backtest.toOpenTime === window.toOpenTime,
    ),
  );
  if (exactWindowMatches.length === 0) {
    return { available: false, binding: null, block: "backtest_missing" };
  }
  const selectedRunId = input.backtestRunId?.trim() || null;
  if (selectedRunId && !exactWindowMatches.some((backtest) => backtest.runId === selectedRunId)) {
    return { available: false, binding: null, block: "backtest_selection_invalid" };
  }
  const costConsistentMatches = exactWindowMatches.filter((backtest) =>
    hasSearchCostParity(report, candidate, backtest),
  );
  if (selectedRunId) {
    const selected = exactWindowMatches.find((backtest) => backtest.runId === selectedRunId)!;
    if (!hasSearchCostParity(report, candidate, selected)) {
      return { available: false, binding: null, block: "backtest_cost_mismatch" };
    }
  }
  if (!selectedRunId && costConsistentMatches.length === 0) {
    return { available: false, binding: null, block: "backtest_cost_mismatch" };
  }
  const selectedMatches = selectedRunId
    ? exactWindowMatches.filter((backtest) => backtest.runId === selectedRunId)
    : costConsistentMatches;
  if (!selectedRunId && selectedMatches.length > 1) {
    return { available: false, binding: null, block: "backtest_ambiguous" };
  }
  const backtest = selectedMatches[0]!;
  return {
    available: true,
    block: null,
    binding: {
      candidateRank: candidate.rank,
      iteration: candidate.iteration,
      paramsHash: candidate.paramsHash,
      strategyId: backtest.strategyId,
      backtestRunId: backtest.runId,
      sourceResearchJobId: report.source.jobId,
      symbol: candidate.symbol,
      timeframe: candidate.timeframe,
      name: candidate.name,
    },
  };
}

/**
 * Resolve a Paper preparation target only when the saved report ties the exact
 * reviewed candidate to one completed, same-market Backtest and registered
 * strategy. This is preparation eligibility only, never a recommendation or
 * Paper-start authorization.
 */
export function resolveCandidatePaperBinding(input: {
  report: AgentResearchReport;
  expectedJobId: string | null;
  candidateRank: number;
  backtestRunId?: string | null;
}): CandidatePaperBinding | null {
  const resolution = resolveCandidatePaperPreparation(input);
  return resolution.available ? resolution.binding : null;
}

/** Exact, approval-gated Paper preparation. The canonical service still
 * rechecks strategy ownership, provenance, hashes, Backtest, and empty slot. */
export function buildCandidatePaperToolPlan(input: {
  binding: CandidatePaperBinding;
  strategyHash: string;
}): ToolPlanItem[] {
  const { binding, strategyHash } = input;
  if (!strategyHash.trim()) return [];
  return [{
    stepId: "prepare_reviewed_candidate_paper",
    toolId: "paper.prepare",
    arguments: {
      strategyId: binding.strategyId,
      strategyHash,
      backtestRunId: binding.backtestRunId,
      symbol: binding.symbol,
      timeframe: binding.timeframe,
      sourceResearchJobId: binding.sourceResearchJobId,
      sourceTrialIteration: binding.iteration,
    },
    dependsOn: [],
    purpose: `사용자 검토 후보 ${binding.candidateRank} · 저장 백테스트 연결 · Paper 준비`,
    expectedResult: "승인 대기 Paper 세션만 준비 · 실행은 별도 승인 필요",
    requiresApproval: true,
    executionOrder: 1,
    onFailure: "abort",
    status: "pending",
  }];
}
