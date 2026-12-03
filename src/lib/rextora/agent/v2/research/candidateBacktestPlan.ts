import type { AgentResearchReport } from "./researchReport";
import type { ToolPlanItem } from "../reasoning/reasoningTypes";
import {
  ENGINE_COST_MODEL_EVENT_SEQUENCE,
  ENGINE_COST_MODEL_EVENT_SEQUENCE_V1,
  ENGINE_COST_MODEL_SAFE,
} from "@/src/lib/rextora/strategySearch/researchEvaluationIdentity";

export interface CandidateBacktestBinding {
  candidateRank: number;
  iteration: number;
  paramsHash: string;
  symbol: string;
  timeframe: string;
  name: string;
  costAssumptions: NonNullable<AgentResearchReport["costAssumptions"]>;
  /** Null for event-sequence engines, where the Safe-engine guard is not applied. */
  costGuardK: number | null;
  evaluationWindows: Array<{
    id: string;
    fromOpenTime: number;
    toOpenTime: number;
  }>;
}

/** Bound one approved candidate handoff to a small, explicit set of Search windows. */
export const MAX_CANDIDATE_BACKTEST_WINDOWS = 3;

/** Resolve a candidate only from the matching persisted report and its Search-gate result. */
export function resolveCandidateBacktestBinding(input: {
  report: AgentResearchReport;
  expectedJobId: string | null;
  candidateRank: number;
}): CandidateBacktestBinding | null {
  const { report, expectedJobId, candidateRank } = input;
  if (
    !expectedJobId || report.source.jobId !== expectedJobId ||
    !Number.isSafeInteger(candidateRank) || candidateRank < 1
  ) return null;
  const candidate = report.candidates.find((item) =>
    item.rank === candidateRank && item.status === "search_gate_qualified",
  );
  const costAssumptions = report.costAssumptions;
  const windows = report.scope?.evaluationWindows;
  const safeEngine = candidate?.engineCostModel === ENGINE_COST_MODEL_SAFE;
  const eventSequenceEngine = candidate?.engineCostModel === ENGINE_COST_MODEL_EVENT_SEQUENCE ||
    candidate?.engineCostModel === ENGINE_COST_MODEL_EVENT_SEQUENCE_V1;
  if (
    !candidate || !Number.isSafeInteger(candidate.iteration) || candidate.iteration < 0 ||
    (!safeEngine && !eventSequenceEngine) ||
    !candidate.paramsHash.trim() || !candidate.symbol.trim() ||
    !Array.isArray(candidate.symbols) || candidate.symbols.length !== 1 ||
    candidate.symbols[0]?.trim().toUpperCase() !== candidate.symbol.trim().toUpperCase() ||
    !candidate.timeframe.trim() || !candidate.name.trim() ||
    !costAssumptions ||
    !Number.isFinite(costAssumptions.feeRate) || costAssumptions.feeRate < 0 ||
    !Number.isFinite(costAssumptions.slippageRate) || costAssumptions.slippageRate < 0 ||
    !Number.isFinite(costAssumptions.fundingRate) || costAssumptions.fundingRate < 0 ||
    typeof costAssumptions.applyFunding !== "boolean" ||
    typeof costAssumptions.applySpread !== "boolean" ||
    !Number.isFinite(costAssumptions.spreadRate) || costAssumptions.spreadRate < 0 ||
    (safeEngine && (
      typeof candidate.costGuardK !== "number" ||
      !Number.isFinite(candidate.costGuardK) || candidate.costGuardK <= 0
    )) ||
    !Array.isArray(windows) || windows.length === 0 ||
    windows.length > MAX_CANDIDATE_BACKTEST_WINDOWS ||
    windows.some((window) =>
      !window || typeof window.id !== "string" || !window.id.trim() ||
      !Number.isSafeInteger(window.fromOpenTime) ||
      !Number.isSafeInteger(window.toOpenTime) ||
      window.fromOpenTime >= window.toOpenTime,
    ) || new Set(windows.map((window) => window.id)).size !== windows.length
  ) return null;
  return {
    candidateRank: candidate.rank,
    iteration: candidate.iteration,
    paramsHash: candidate.paramsHash,
    symbol: candidate.symbol,
    timeframe: candidate.timeframe,
    name: candidate.name,
    costAssumptions: { ...costAssumptions },
    costGuardK: safeEngine ? candidate.costGuardK! : null,
    evaluationWindows: windows.map((window) => ({
      id: window.id,
      fromOpenTime: window.fromOpenTime,
      toOpenTime: window.toOpenTime,
    })),
  };
}

/** Approval-bound Search registration followed by the canonical Backtest tool. */
export function buildCandidateBacktestToolPlan(input: {
  jobId: string;
  binding: CandidateBacktestBinding;
  backtestArguments: Record<string, unknown>;
}): ToolPlanItem[] {
  const { jobId, binding } = input;
  const registration: ToolPlanItem = {
      stepId: "register_selected_candidate",
      toolId: "results.promote",
      arguments: {
        jobId,
        mode: "single",
        candidateRank: binding.candidateRank,
        expectedIteration: binding.iteration,
        expectedParamsHash: binding.paramsHash,
        requireQualified: true,
        idempotencyKey: `candidate-backtest:${jobId}:${binding.iteration}:${binding.paramsHash}`,
      },
      dependsOn: [],
      purpose: `저장된 조건 통과 후보 ${binding.candidateRank} 등록`,
      expectedResult: "동일한 반복·정의 해시의 소유자 전략 ID",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    };
  const backtests: ToolPlanItem[] = binding.evaluationWindows.map((window, index) => ({
      stepId: `backtest_selected_candidate_window_${index + 1}`,
      toolId: "backtest.run",
      arguments: {
        ...input.backtestArguments,
      ...binding.costAssumptions,
      ...(binding.costGuardK === null ? {} : { costGuardK: binding.costGuardK }),
        strategyId: "$register_selected_candidate.strategyId",
        symbol: binding.symbol,
        timeframe: binding.timeframe,
        fromOpenTime: window.fromOpenTime,
        toOpenTime: window.toOpenTime,
      },
      dependsOn: ["register_selected_candidate"],
      purpose: `${binding.name} · ${window.id} 구간 · ${binding.symbol} · ${binding.timeframe} 백테스트`,
      expectedResult: "기존 canonical Backtest 엔진으로 실행·저장된 결과",
      requiresApproval: true,
      executionOrder: index + 2,
      onFailure: "abort",
      status: "pending",
  }));
  return [registration, ...backtests];
}
