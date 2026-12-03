import { describe, expect, it } from "vitest";
import { parseIntent } from "../src/lib/rextora/agent/intentParser";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { routeConversationTurn } from "../src/lib/rextora/agent/v2/conversation/conversationRouter";
import {
  buildCandidateBacktestToolPlan,
  resolveCandidateBacktestBinding,
} from "../src/lib/rextora/agent/v2/research/candidateBacktestPlan";
import {
  buildCandidatePaperToolPlan,
  resolveCandidatePaperBinding,
  resolveCandidatePaperPreparation,
} from "../src/lib/rextora/agent/v2/research/candidatePaperPlan";
import type { AgentResearchReport } from "../src/lib/rextora/agent/v2/research/researchReport";
import { DEMO_JOB_ID } from "../src/lib/rextora/firstRun/demoIdentity";
import { reasoningToProposedAction } from "../src/lib/rextora/agent/v2/reasoning/reasoningResponseBuilder";
import type { ReasoningArtifact } from "../src/lib/rextora/agent/v2/reasoning/reasoningTypes";

const candidateCostAssumptions = {
  feeRate: 0.0004,
  slippageRate: 0.0002,
  fundingRate: 0.0001,
  applyFunding: false,
  applySpread: true,
  spreadRate: 0.0001,
};

const report = (status: "search_gate_qualified" | "review_only" = "search_gate_qualified") => ({
  source: { jobId: "search_selected_1" },
  scope: { evaluationWindows: [{ id: "holdout-a", fromOpenTime: 1, toOpenTime: 900001 }] },
  costAssumptions: candidateCostAssumptions,
  candidates: [{
    rank: 2,
    iteration: 42,
    paramsHash: "persisted-params-hash",
    symbol: "BTCUSDT",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    name: "Candidate 2",
    status,
    costGuardK: 3,
    engineCostModel: "safe_execution_price_v1",
  }],
} as AgentResearchReport);

const reportWithCandidateSymbols = (symbols: string[]) => ({
  ...report(),
  candidates: [{ ...report().candidates[0]!, symbols }],
} as AgentResearchReport);

describe("AI Desk saved-candidate Backtest handoff", () => {
  it("parses a numbered candidate Backtest request without losing its identity", () => {
    expect(parseIntent("백테스트 후보 2번 실행 계획 준비해줘")).toMatchObject({
      type: "prepare_backtest_plan",
      params: { candidateRank: "2" },
    });
    expect(parseIntent("후보 2 백테스트 계획 준비해줘")).toMatchObject({
      type: "prepare_backtest_plan",
      params: { candidateRank: "2" },
    });
  });

  it("requires the selected persisted Search job for a candidate Backtest", () => {
    const route = routeConversationTurn({
      query: "백테스트 후보 2번 실행 계획 준비해줘",
      history: [],
      entities: emptyEntityMemory(),
      lifecycleStage: null,
      pendingApprovals: [],
    });
    expect(route.mode).toBe("CLARIFY_REFERENCE");
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.requiresApproval).toBe(false);
  });

  it("marks a selected candidate Backtest as an approval-gated registration and run", () => {
    const route = routeConversationTurn({
      query: "백테스트 후보 2번 실행 계획 준비해줘",
      history: [],
      entities: { ...emptyEntityMemory(), jobId: "search_selected_1", strategyId: "stale_strategy" },
      lifecycleStage: "results_review",
      pendingApprovals: [],
    });
    expect(route).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["results.promote", "backtest.run"],
      requiresApproval: true,
    });
  });

  it("binds only the exact qualified candidate in the selected persisted report", () => {
    expect(resolveCandidateBacktestBinding({
      report: report(),
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toEqual({
      candidateRank: 2,
      iteration: 42,
      paramsHash: "persisted-params-hash",
      symbol: "BTCUSDT",
      timeframe: "15m",
      name: "Candidate 2",
      costAssumptions: candidateCostAssumptions,
      costGuardK: 3,
      evaluationWindows: [{ id: "holdout-a", fromOpenTime: 1, toOpenTime: 900001 }],
    });
    expect(resolveCandidateBacktestBinding({
      report: report(), expectedJobId: "another_job", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidateBacktestBinding({
      report: report("review_only"), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidateBacktestBinding({
      report: reportWithCandidateSymbols(["BTCUSDT", "ETHUSDT"]),
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidateBacktestBinding({
      report: { ...report(), costAssumptions: null } as AgentResearchReport,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidateBacktestBinding({
      report: { ...report(), candidates: [{ ...report().candidates[0]!, costGuardK: null }] } as AgentResearchReport,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toBeNull();
  });

  it("uses registration output for Backtest and aborts rather than using a stale selected strategy", () => {
    const plan = buildCandidateBacktestToolPlan({
      jobId: "search_selected_1",
      binding: {
        candidateRank: 2,
        iteration: 42,
        paramsHash: "persisted-params-hash",
        symbol: "BTCUSDT",
        timeframe: "15m",
        name: "Candidate 2",
        costAssumptions: candidateCostAssumptions,
        costGuardK: 3,
        evaluationWindows: [{ id: "holdout-a", fromOpenTime: 1, toOpenTime: 900001 }],
      },
      backtestArguments: {
        strategyId: "stale_strategy",
        fromOpenTime: 1,
        toOpenTime: 900001,
      },
    });
    expect(plan).toHaveLength(2);
    expect(plan[0]).toMatchObject({
      toolId: "results.promote",
      arguments: {
        jobId: "search_selected_1",
        candidateRank: 2,
        expectedIteration: 42,
        expectedParamsHash: "persisted-params-hash",
        requireQualified: true,
      },
      requiresApproval: true,
      onFailure: "abort",
    });
    expect(plan[1]).toMatchObject({
      toolId: "backtest.run",
      arguments: {
        strategyId: "$register_selected_candidate.strategyId",
        symbol: "BTCUSDT",
        timeframe: "15m",
        fromOpenTime: 1,
        toOpenTime: 900001,
      },
      dependsOn: ["register_selected_candidate"],
      requiresApproval: true,
      onFailure: "abort",
    });
    expect(JSON.stringify(plan)).not.toContain("stale_strategy");
    expect(plan.some((step) => /live|order/i.test(step.toolId))).toBe(false);
  });

  it("binds and runs the candidate Backtest with the persisted Search cost assumptions", () => {
    const persistedCosts = {
      feeRate: 0.0005,
      slippageRate: 0.0003,
      fundingRate: 0.0002,
      applyFunding: false,
      applySpread: true,
      spreadRate: 0.0004,
    };
    const sourceReport = {
      ...report(),
      costAssumptions: persistedCosts,
      candidates: [{ ...report().candidates[0]!, costGuardK: 4 }],
    } as AgentResearchReport;
    const binding = resolveCandidateBacktestBinding({
      report: sourceReport,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    });
    expect(binding).toMatchObject({ costAssumptions: persistedCosts, costGuardK: 4 });
    if (!binding) throw new Error("persisted cost assumptions should produce a binding");

    const plan = buildCandidateBacktestToolPlan({
      jobId: "search_selected_1",
      binding,
      backtestArguments: {
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0.0001,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0.0001,
        costGuardK: 3,
      },
    });
    expect(plan[1]?.arguments).toMatchObject({
      feeRate: 0.0005,
      slippageRate: 0.0003,
      fundingRate: 0.0002,
      applyFunding: false,
      applySpread: true,
      spreadRate: 0.0004,
      costGuardK: 4,
    });
  });

  it("presents the two-step candidate plan as a Backtest review action", () => {
    const plan = buildCandidateBacktestToolPlan({
      jobId: "search_selected_1",
      binding: {
        candidateRank: 2,
        iteration: 42,
        paramsHash: "persisted-params-hash",
        symbol: "BTCUSDT",
        timeframe: "15m",
        name: "Candidate 2",
        costAssumptions: candidateCostAssumptions,
        costGuardK: 3,
        evaluationWindows: [{ id: "holdout-a", fromOpenTime: 1, toOpenTime: 900001 }],
      },
      backtestArguments: { fromOpenTime: 1, toOpenTime: 900001 },
    });
    const action = reasoningToProposedAction({
      toolPlan: plan,
      riskLevel: "medium",
      requiresApproval: true,
      approvalId: "approval_fixture",
      decisionReason: "Persisted evidence is bound to this approval.",
      recommendedAction: "Review the candidate Backtest.",
    } as ReasoningArtifact);
    expect(action).toMatchObject({
      actionType: "open_backtest",
      targetRoute: "/backtest",
      summary: "저장된 후보 2 등록 후 백테스트",
      requiresApproval: true,
    });
  });

  it("requires bounded, distinct persisted Search evaluation windows", () => {
    const noWindows = { ...report(), scope: { evaluationWindows: [] } } as AgentResearchReport;
    const duplicate = {
      ...report(),
      scope: { evaluationWindows: [
        { id: "same", fromOpenTime: 1, toOpenTime: 900001 },
        { id: "same", fromOpenTime: 900001, toOpenTime: 1800001 },
      ] },
    } as AgentResearchReport;
    const tooMany = {
      ...report(),
      scope: { evaluationWindows: [1, 2, 3, 4].map((n) => ({
        id: `window-${n}`, fromOpenTime: n * 1000000, toOpenTime: (n + 1) * 1000000,
      })) },
    } as AgentResearchReport;
    expect(resolveCandidateBacktestBinding({ report: noWindows, expectedJobId: "search_selected_1", candidateRank: 2 })).toBeNull();
    expect(resolveCandidateBacktestBinding({ report: duplicate, expectedJobId: "search_selected_1", candidateRank: 2 })).toBeNull();
    expect(resolveCandidateBacktestBinding({ report: tooMany, expectedJobId: "search_selected_1", candidateRank: 2 })).toBeNull();
  });

  it("builds one approval-gated canonical Backtest for each exact Search window", () => {
    const binding = resolveCandidateBacktestBinding({ report: {
      ...report(),
      scope: { evaluationWindows: [
        { id: "window-a", fromOpenTime: 1, toOpenTime: 900001 },
        { id: "window-b", fromOpenTime: 1800001, toOpenTime: 2700001 },
      ] },
    } as AgentResearchReport, expectedJobId: "search_selected_1", candidateRank: 2 })!;
    const plan = buildCandidateBacktestToolPlan({
      jobId: "search_selected_1",
      binding,
      backtestArguments: { fromOpenTime: 11, toOpenTime: 22 },
    });
    expect(plan).toHaveLength(3);
    expect(plan.slice(1)).toMatchObject([
      { toolId: "backtest.run", arguments: { fromOpenTime: 1, toOpenTime: 900001 }, requiresApproval: true, executionOrder: 2 },
      { toolId: "backtest.run", arguments: { fromOpenTime: 1800001, toOpenTime: 2700001 }, requiresApproval: true, executionOrder: 3 },
    ]);
    expect(plan.map((step) => step.toolId)).toEqual(["results.promote", "backtest.run", "backtest.run"]);
    expect(plan.every((step) => step.onFailure === "abort")).toBe(true);
  });
});

describe("event-sequence Search candidate Backtest handoff", () => {
  it("does not require the safe-engine cost guard when binding a pattern candidate", () => {
    const source = report();
    const candidate = source.candidates[0]!;
    const eventSequenceReport = {
      ...source,
      candidates: [{
        ...candidate,
        engineCostModel: "event_sequence_execution_price_v1",
        costGuardK: null,
      }],
    } as AgentResearchReport;

    const binding = resolveCandidateBacktestBinding({
      report: eventSequenceReport,
      expectedJobId: "search_selected_1",
      candidateRank: candidate.rank,
    });

    expect(binding).toMatchObject({
      iteration: candidate.iteration,
      paramsHash: candidate.paramsHash,
      costGuardK: null,
    });
    if (!binding) throw new Error("event-sequence candidate should bind without a safe-engine guard");

    const plan = buildCandidateBacktestToolPlan({
      jobId: "search_selected_1",
      binding,
      // This is the existing canonical Backtest draft default. The event
      // sequence runner does not consume it, and the binding must not replace it
      // with a fabricated candidate-specific guard value.
      backtestArguments: { costGuardK: 3 },
    });
    expect(plan).toHaveLength(2);
    expect(plan[1]?.arguments).toMatchObject({
      strategyId: "$register_selected_candidate.strategyId",
      costGuardK: 3,
    });
    expect(plan.every((step) => step.requiresApproval)).toBe(true);
  });
});

const paperEligibleReport = (overrides: Record<string, unknown> = {}) => ({
  source: { jobId: "search_selected_1" },
  scope: { evaluationWindows: [{ id: "window-a", fromOpenTime: 100, toOpenTime: 200 }] },
  costAssumptions: candidateCostAssumptions,
  recommendation: {
    status: "CANDIDATE_SHORTLIST",
    candidateEvidenceRefs: ["trial:42:params-hash"],
  },
  candidateReviewPolicy: {
    eligibleCandidateEvidenceRefs: ["trial:42:params-hash"],
  },
  candidates: [{
    evidenceRef: "trial:42:params-hash",
    rank: 2,
    iteration: 42,
    paramsHash: "persisted-params-hash",
    symbol: "BTCUSDT",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    name: "Candidate 2",
    status: "search_gate_qualified",
    reviewEligibility: true,
    costGuardK: 3,
    engineCostModel: "safe_execution_price_v1",
  }],
  linkedBacktests: [{
    runId: "backtest_owned_42",
    strategyId: "strategy_owned_42",
    iteration: 42,
    paramsHash: "persisted-params-hash",
    status: "completed",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    fromOpenTime: 100,
    toOpenTime: 200,
    feeRate: candidateCostAssumptions.feeRate,
    slippageRate: candidateCostAssumptions.slippageRate,
    fundingRate: candidateCostAssumptions.fundingRate,
    applyFunding: candidateCostAssumptions.applyFunding,
    applySpread: candidateCostAssumptions.applySpread,
    spreadRate: candidateCostAssumptions.spreadRate,
    costGuardK: 3,
  }],
  ...overrides,
} as unknown as AgentResearchReport);

describe("AI Desk reviewed-candidate Paper preparation", () => {
  it("parses a candidate-specific Paper preparation request, not a start request", () => {
    expect(parseIntent("후보 2 모의매매 계획 준비해줘")).toMatchObject({
      type: "prepare_paper_plan",
      params: { candidateRank: "2" },
    });
    expect(parseIntent("후보 2 모의매매 계획 준비해줘 (선택된 실행: bt_window_b)")).toMatchObject({
      type: "prepare_paper_plan",
      params: { candidateRank: "2", backtestRunId: "bt_window_b" },
    });
  });

  it("requires the selected Search report and keeps the action separately approval-gated", () => {
    const missingJobRoute = routeConversationTurn({
      query: "후보 2 모의매매 계획 준비해줘",
      history: [],
      entities: emptyEntityMemory(),
      lifecycleStage: null,
      pendingApprovals: [],
    });
    expect(missingJobRoute.mode).toBe("CLARIFY_REFERENCE");
    expect(missingJobRoute.requestedWriteTools).toEqual([]);
    expect(missingJobRoute.requiresApproval).toBe(false);

    const route = routeConversationTurn({
      query: "후보 2 모의매매 계획 준비해줘",
      history: [],
      entities: { ...emptyEntityMemory(), jobId: "search_selected_1", strategyId: "stale_strategy" },
      lifecycleStage: "results_review",
      pendingApprovals: [],
    });
    expect(route).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      requestedReadTools: ["research.summary"],
      requestedWriteTools: ["paper.prepare"],
      requiresApproval: true,
    });
  });

  it("binds only the reviewed report candidate and its unique completed linked Backtest", () => {
    expect(resolveCandidatePaperPreparation({
      report: paperEligibleReport(), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toMatchObject({ available: true, block: null, binding: { backtestRunId: "backtest_owned_42" } });
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport(), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toMatchObject({
      candidateRank: 2,
      iteration: 42,
      paramsHash: "persisted-params-hash",
      strategyId: "strategy_owned_42",
      backtestRunId: "backtest_owned_42",
      sourceResearchJobId: "search_selected_1",
      symbol: "BTCUSDT",
      timeframe: "15m",
    });
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport({
        candidates: [{ ...paperEligibleReport().candidates[0], symbols: ["BTCUSDT", "ETHUSDT"] }],
      }),
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidatePaperPreparation({
      report: paperEligibleReport({
        linkedBacktests: [{
          ...paperEligibleReport().linkedBacktests[0],
          symbols: ["BTCUSDT", "ETHUSDT"],
        }],
      }),
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toMatchObject({
      available: false,
      binding: null,
      block: "backtest_missing",
    });
  });

  it("never allows a demo fixture report to resolve as Paper preparation", () => {
    const demoReport = paperEligibleReport({ source: { jobId: DEMO_JOB_ID } });
    expect(resolveCandidatePaperPreparation({
      report: demoReport,
      expectedJobId: DEMO_JOB_ID,
      candidateRank: 2,
    })).toMatchObject({ available: false, binding: null, block: "demo_fixture" });
  });

  it("requires an explicit exact-window Backtest choice when a candidate has several qualifying windows", () => {
    const base = paperEligibleReport();
    const multiWindowReport = paperEligibleReport({
      scope: { evaluationWindows: [
        { id: "window-a", fromOpenTime: 100, toOpenTime: 200 },
        { id: "window-b", fromOpenTime: 300, toOpenTime: 400 },
      ] },
      linkedBacktests: [
        { ...base.linkedBacktests[0], runId: "bt_window_a", fromOpenTime: 100, toOpenTime: 200 },
        { ...base.linkedBacktests[0], runId: "bt_window_b", fromOpenTime: 300, toOpenTime: 400 },
        { ...base.linkedBacktests[0], runId: "bt_unrelated_period", fromOpenTime: 500, toOpenTime: 600 },
      ],
    });

    expect(resolveCandidatePaperPreparation({
      report: multiWindowReport, expectedJobId: "search_selected_1", candidateRank: 2,
    })).toMatchObject({ available: false, block: "backtest_ambiguous" });
    expect(resolveCandidatePaperPreparation({
      report: multiWindowReport,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
      backtestRunId: "bt_window_b",
    })).toMatchObject({
      available: true,
      binding: { backtestRunId: "bt_window_b", sourceResearchJobId: "search_selected_1" },
    });
    expect(resolveCandidatePaperPreparation({
      report: multiWindowReport,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
      backtestRunId: "bt_unrelated_period",
    })).toMatchObject({ available: false, block: "backtest_selection_invalid" });
    expect(resolveCandidatePaperPreparation({
      report: multiWindowReport,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
      backtestRunId: "bt_not_in_report",
    })).toMatchObject({ available: false, block: "backtest_selection_invalid" });
    expect(resolveCandidatePaperPreparation({
      report: paperEligibleReport({
        scope: { evaluationWindows: [] },
        linkedBacktests: [{ ...base.linkedBacktests[0], fromOpenTime: 100, toOpenTime: 200 }],
      }),
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toMatchObject({ available: false, block: "backtest_window_unverified" });
  });

  it("blocks Paper preparation when the explicitly selected Backtest cost snapshot differs from Search", () => {
    const base = paperEligibleReport();
    const matchingBacktest = base.linkedBacktests[0]!;
    const mismatchedBacktest = {
      ...matchingBacktest,
      runId: "backtest_wrong_cost_42",
      feeRate: matchingBacktest.feeRate! * 2,
    };
    const reportWithBothRuns = paperEligibleReport({
      linkedBacktests: [matchingBacktest, mismatchedBacktest],
    });

    expect(resolveCandidatePaperPreparation({
      report: reportWithBothRuns,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
      backtestRunId: matchingBacktest.runId,
    })).toMatchObject({ available: true, binding: { backtestRunId: matchingBacktest.runId } });
    expect(resolveCandidatePaperPreparation({
      report: reportWithBothRuns,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
      backtestRunId: mismatchedBacktest.runId,
    })).toMatchObject({
      available: false,
      binding: null,
      block: "backtest_cost_mismatch",
    });
    expect(resolveCandidatePaperPreparation({
      report: reportWithBothRuns,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toMatchObject({
      available: true,
      binding: { backtestRunId: matchingBacktest.runId },
    });
  });

  it("requires exact cost rates for Event-Sequence Paper while omitting the Safe-only cost guard", () => {
    const base = paperEligibleReport();
    const eventSequenceReport = paperEligibleReport({
      candidates: [{
        ...base.candidates[0],
        engineCostModel: "event_sequence_execution_price_v1",
        costGuardK: null,
      }],
      linkedBacktests: [{
        ...base.linkedBacktests[0],
        costGuardK: null,
      }],
    });

    expect(resolveCandidatePaperPreparation({
      report: eventSequenceReport,
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toMatchObject({ available: true, binding: { backtestRunId: "backtest_owned_42" } });
    expect(resolveCandidatePaperPreparation({
      report: paperEligibleReport({ costAssumptions: null }),
      expectedJobId: "search_selected_1",
      candidateRank: 2,
    })).toMatchObject({ available: false, block: "backtest_cost_mismatch" });
  });

  it("blocks stale, non-shortlisted, unreviewable, mismatched, incomplete, and ambiguous evidence", () => {
    const base = paperEligibleReport();
    expect(resolveCandidatePaperBinding({ report: base, expectedJobId: "other", candidateRank: 2 })).toBeNull();
    expect(resolveCandidatePaperBinding({
      report: base, expectedJobId: "search_selected_1", candidateRank: 1,
    })).toBeNull();
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport({ recommendation: { status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] } }),
      expectedJobId: "search_selected_1", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidatePaperPreparation({
      report: paperEligibleReport({ recommendation: { status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] } }),
      expectedJobId: "search_selected_1", candidateRank: 2,
    })).toMatchObject({ available: false, binding: null, block: "not_shortlisted" });
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport({ candidateReviewPolicy: { eligibleCandidateEvidenceRefs: [] } }),
      expectedJobId: "search_selected_1", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport({
        candidates: [{ ...paperEligibleReport().candidates[0], reviewEligibility: false }],
      }), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport({
        candidates: [{ ...paperEligibleReport().candidates[0], ownerReviewDisposition: "excluded_from_review" }],
      }), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport({
        candidates: [{ ...paperEligibleReport().candidates[0], ownerReviewDisposition: "unavailable" }],
      }), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport({
        linkedBacktests: [{ ...((base.linkedBacktests as Array<Record<string, unknown>>)[0]!), paramsHash: "other" }],
      }), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport({
        linkedBacktests: [{ ...((base.linkedBacktests as Array<Record<string, unknown>>)[0]!), status: "running" }],
      }), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidatePaperBinding({
      report: paperEligibleReport({ linkedBacktests: [
        ...base.linkedBacktests,
        { ...base.linkedBacktests[0], runId: "backtest_ambiguous_42" },
      ] }), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toBeNull();
    expect(resolveCandidatePaperPreparation({
      report: paperEligibleReport({ linkedBacktests: [] }),
      expectedJobId: "search_selected_1", candidateRank: 2,
    })).toMatchObject({ available: false, block: "backtest_missing" });
    expect(resolveCandidatePaperPreparation({
      report: paperEligibleReport({ linkedBacktests: [
        ...base.linkedBacktests,
        { ...base.linkedBacktests[0], runId: "backtest_ambiguous_42" },
      ] }), expectedJobId: "search_selected_1", candidateRank: 2,
    })).toMatchObject({ available: false, block: "backtest_ambiguous" });
  });

  it("creates only a pending Paper preparation tool plan with exact source identity", () => {
    const binding = resolveCandidatePaperBinding({
      report: paperEligibleReport(), expectedJobId: "search_selected_1", candidateRank: 2,
    })!;
    const plan = buildCandidatePaperToolPlan({ binding, strategyHash: "canonical-strategy-hash" });
    expect(plan).toHaveLength(1);
    expect(plan[0]).toMatchObject({
      toolId: "paper.prepare",
      arguments: {
        strategyId: "strategy_owned_42",
        strategyHash: "canonical-strategy-hash",
        backtestRunId: "backtest_owned_42",
        sourceResearchJobId: "search_selected_1",
        sourceTrialIteration: 42,
      },
      requiresApproval: true,
      status: "pending",
      onFailure: "abort",
    });
    expect(plan.some((step) => /live|order|approve_start/i.test(step.toolId))).toBe(false);
    expect(JSON.stringify(plan)).not.toContain("stale_strategy");
  });
});
