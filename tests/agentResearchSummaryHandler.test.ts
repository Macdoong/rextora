import { beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { overrideRextoraDataDir } from "./helpers/productionResearchBaseline";
import { makePersistedJitterIdentity } from "./helpers/persistedJitterIdentity";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";

const mocks = vi.hoisted(() => ({
  assertAccess: vi.fn(),
  buildSummary: vi.fn(),
  getSearchJob: vi.fn(),
  getSearchTrial: vi.fn(),
  getPlan: vi.fn(),
  listTrials: vi.fn(),
  getProfile: vi.fn(),
  heldOutWindowPreviouslyExposed: vi.fn(),
  listDataEvidenceAttempts: vi.fn(),
  loadHeldOutArtifact: vi.fn(),
  projectHeldOut: vi.fn(),
  projectWalkForwardEvidence: vi.fn(),
  parseSourceResearchJobId: vi.fn(),
  parseSourceTrialIteration: vi.fn(),
  listStrategies: vi.fn(),
  listBacktests: vi.fn(),
  findResearchBacktestArtifacts: vi.fn(),
  listCandidateReviewDispositions: vi.fn(),
  getBacktest: vi.fn(),
  getWalkForwardProtocol: vi.fn(),
  getWalkForwardRunState: vi.fn(),
  buildReport: vi.fn(),
  evidence: vi.fn(),
  gaps: vi.fn(),
  recommend: vi.fn(),
  validate: vi.fn(),
}));

vi.mock("@/src/lib/rextora/strategySearch/jobApiService", () => ({
  resolveStrategySearchApiStoreOptions: (options: unknown) => options,
  getStrategySearchBestApi: vi.fn(),
  getStrategySearchJobApi: vi.fn(),
  listStrategySearchJobsApi: vi.fn(),
}));
vi.mock("@/src/lib/rextora/strategySearch/researchResultsSummary", () => ({
  buildResearchResultsSummary: mocks.buildSummary,
  parseSourceResearchJobId: mocks.parseSourceResearchJobId,
  parseSourceTrialIteration: mocks.parseSourceTrialIteration,
}));
vi.mock("@/src/lib/rextora/strategySearch/jobStore", () => ({
  getSearchJob: mocks.getSearchJob,
  getSearchTrial: mocks.getSearchTrial,
  listSearchTrials: mocks.listTrials,
}));
vi.mock("@/src/lib/rextora/strategySearch/searchPlan", () => ({ getSearchPlan: mocks.getPlan }));
vi.mock("@/src/lib/rextora/strategySearch/jobExecutionProfile", () => ({ getJobExecutionProfile: mocks.getProfile }));
vi.mock("@/src/lib/rextora/strategySearch/jobDataEvidence", () => ({ listJobDataEvidenceAttempts: mocks.listDataEvidenceAttempts }));
vi.mock("@/src/lib/rextora/strategySearch/heldOutValidationService", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/src/lib/rextora/strategySearch/heldOutValidationService")>(),
  isHeldOutValidationWindowPreviouslyExposed: mocks.heldOutWindowPreviouslyExposed,
}));
vi.mock("@/src/lib/rextora/strategySearch/heldOutValidationStore", () => ({
  loadHeldOutValidationArtifact: mocks.loadHeldOutArtifact,
}));
vi.mock("@/src/lib/rextora/strategySearch/walkForwardProtocolStore", () => ({
  getWalkForwardProtocol: mocks.getWalkForwardProtocol,
}));
vi.mock("@/src/lib/rextora/strategySearch/walkForwardRunStore", () => ({
  getWalkForwardRunState: mocks.getWalkForwardRunState,
}));
vi.mock("@/src/lib/rextora/strategySearch/candidateReviewStore", () => ({
  listCandidateReviewDispositions: mocks.listCandidateReviewDispositions,
}));
vi.mock("@/src/lib/rextora/agent/v2/research/researchReport", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/src/lib/rextora/agent/v2/research/researchReport")>(),
  WALK_FORWARD_EVIDENCE_UNAVAILABLE_COPY: "저장된 워크포워드 기록을 무결하게 읽지 못했습니다.",
  buildAgentResearchReport: mocks.buildReport,
  projectAgentHeldOutValidation: mocks.projectHeldOut,
  projectAgentWalkForwardEvidence: mocks.projectWalkForwardEvidence,
  projectAgentWalkForwardReservation: vi.fn(() => null),
}));
vi.mock("@/src/lib/rextora/strategy/strategyStore", () => ({
  getStrategyById: vi.fn(),
  listStrategies: mocks.listStrategies,
}));
vi.mock("@/src/lib/rextora/backtest/backtestStore", () => ({
  getSavedBacktest: mocks.getBacktest,
  listSavedBacktests: mocks.listBacktests,
  listSavedBacktestsForStrategy: vi.fn(),
}));
vi.mock("@/src/lib/rextora/backtest/researchBacktestArtifactLookup", () => ({
  findResearchBacktestArtifacts: mocks.findResearchBacktestArtifacts,
}));
vi.mock("@/src/lib/rextora/agent/v2/tools/searchResourceAccess", () => ({
  assertAgentSearchJobAccess: mocks.assertAccess,
}));
vi.mock("@/src/lib/rextora/auth/searchResourceAccess", async (importOriginal) => ({
  ...await importOriginal<typeof import("@/src/lib/rextora/auth/searchResourceAccess")>(),
  canReadStoredStrategy: vi.fn(() => true),
}));
vi.mock("../src/lib/rextora/agent/v2/research", () => ({
  analyzeResearchGaps: mocks.gaps,
  evidenceFromResearchSummary: mocks.evidence,
  recommendNextResearch: mocks.recommend,
  validateResearchRecommendation: mocks.validate,
}));

import { handleResearchSummary } from "@/src/lib/rextora/agent/v2/tools/readHandlers";
import { walkForwardChildJobId } from "@/src/lib/rextora/strategySearch/walkForwardChildJobFactory";
import {
  walkForwardCandidateEvidenceRef,
  walkForwardHoldoutEvidenceRef,
} from "@/src/lib/rextora/strategySearch/walkForwardEvidenceRefs";
import { approvePlanV2, createPlanV2 } from "@/src/lib/rextora/agent/v2/planner";
import { createTaskFromPlan } from "@/src/lib/rextora/agent/v2/orchestration";
import { mutateTaskLedger, readTaskLedger } from "@/src/lib/rextora/agent/v2/tasks/taskStore";
import { candidateReviewToken } from "@/src/lib/rextora/strategySearch/candidateReviewIdentity";
import { buildStrategyExecutionProvenance } from "@/src/lib/rextora/strategy/strategyExecutionProvenance";

describe("Agent research.summary report integration", () => {
  const job = {
    id: "job-owned-1",
    ownerUserId: "owner-1",
    status: "completed",
    finishedAt: "2026-01-01T00:01:00.000Z",
    checkpoint: { completedIterations: 0 },
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    config: { evaluationWindowIds: [], dataVersion: "data-v1" },
  };
  const summary = {
    jobId: job.id,
    outcome: { isPresentedAsCompleted: true, detailKo: "완료" },
    top10: [],
  };
  const actor = { userId: "owner-1", userRole: "operator" } as never;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.assertAccess.mockReturnValue(job);
    mocks.buildSummary.mockReturnValue(summary);
    mocks.getSearchJob.mockReturnValue(job);
    mocks.getSearchTrial.mockReturnValue(null);
    mocks.getPlan.mockReturnValue(null);
    mocks.listTrials.mockReturnValue([]);
    mocks.getProfile.mockReturnValue(null);
    mocks.heldOutWindowPreviouslyExposed.mockReturnValue(false);
    mocks.listDataEvidenceAttempts.mockReturnValue([]);
    mocks.loadHeldOutArtifact.mockReturnValue(null);
    mocks.projectHeldOut.mockReturnValue({ status: "not_reserved", recommendationEligible: false });
    mocks.projectWalkForwardEvidence.mockReturnValue(null);
    mocks.parseSourceResearchJobId.mockReturnValue(null);
    mocks.parseSourceTrialIteration.mockReturnValue(null);
    mocks.listStrategies.mockReturnValue([]);
    mocks.listBacktests.mockReturnValue([]);
    mocks.findResearchBacktestArtifacts.mockReturnValue({
      usedTargetedLookup: false,
      limitReached: false,
      runs: [],
    });
    mocks.getWalkForwardProtocol.mockReturnValue(null);
    mocks.getWalkForwardRunState.mockReturnValue(null);
    mocks.listCandidateReviewDispositions.mockReturnValue([]);
    mocks.buildReport.mockReturnValue({ reportId: "report-persisted-evidence" });
    mocks.evidence.mockReturnValue([]);
    mocks.gaps.mockReturnValue([]);
    mocks.recommend.mockReturnValue({ status: "insufficient_evidence" });
    mocks.validate.mockReturnValue({ valid: true });
  });

  it("returns a structured report using bulk persisted reads, not per-candidate detail fetches", async () => {
    const result = await handleResearchSummary({ jobId: job.id }, actor) as Record<string, unknown>;

    expect(mocks.assertAccess).toHaveBeenCalledWith(job.id, actor, "read");
    expect(mocks.listTrials).toHaveBeenCalledTimes(1);
    expect(mocks.listStrategies).toHaveBeenCalledTimes(1);
    expect(mocks.listBacktests).toHaveBeenCalledWith(100);
    expect(mocks.getBacktest).not.toHaveBeenCalled();
    expect(mocks.loadHeldOutArtifact).toHaveBeenCalledWith(job.id);
    expect(mocks.projectHeldOut).toHaveBeenCalledWith(expect.objectContaining({
      jobId: job.id,
      jobOwnerUserId: "owner-1",
      searchFinishedAt: job.finishedAt,
      artifact: null,
      trials: [],
    }));
    expect(result.report).toEqual({ reportId: "report-persisted-evidence" });
    expect(mocks.buildReport).toHaveBeenCalledWith(expect.objectContaining({
      job,
      summary,
      trials: [],
      dataEvidenceAttempts: [],
      heldOutValidation: { status: "not_reserved", recommendationEligible: false },
      linkedBacktests: [],
      backtestScanLimit: 100,
      ownerReviewDispositionState: { status: "available", excludedCandidateTokens: [] },
    }));
  });

  it("uses targeted owner-strategy artifacts after the bounded global Backtest index is saturated", async () => {
    const paramsHash = "candidate-hash-2";
    const strategyHash = "canonical-strategy-hash-2";
    const run = {
      id: "bt_linked_after_global_index_cap",
      backtestRunId: "bt_linked_after_global_index_cap",
      createdAt: "2026-01-02T00:00:00.000Z",
      sourceType: "user_backtest_run",
      status: "completed",
      ownerUserId: "owner-1",
      strategyId: "strategy-linked-2",
      strategyHash,
      sourceParamsHash: paramsHash,
      config: {
        strategyId: "strategy-linked-2",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime: 1,
        toOpenTime: 2,
        feeRate: 0.001,
        slippageRate: 0.002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
      },
      report: {
        strategyId: "strategy-linked-2",
        strategyHash,
        sourceParamsHash: paramsHash,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        dataSource: "binance",
        totalReturn: 0.12,
        mdd: -0.04,
        tradeCount: 20,
      },
    };
    mocks.buildSummary.mockReturnValue({
      ...summary,
      jobId: job.id,
      top10: [{ sourceResearchJobId: job.id, iteration: 2, paramsHash }],
    });
    mocks.parseSourceResearchJobId.mockReturnValue(job.id);
    mocks.parseSourceTrialIteration.mockReturnValue(2);
    mocks.listStrategies.mockReturnValue([{
      id: "strategy-linked-2",
      ownerUserId: "owner-1",
      locked: false,
      description: `source-job:${job.id};source-iteration:2`,
      sourceParamsHash: paramsHash,
      strategyHash,
    }]);
    mocks.listBacktests.mockReturnValue(Array.from({ length: 100 }, (_, index) => ({
      id: `unrelated-${index}`,
    })));
    mocks.findResearchBacktestArtifacts.mockReturnValue({
      usedTargetedLookup: true,
      limitReached: false,
      runs: [run],
    });

    await handleResearchSummary({ jobId: job.id }, actor);

    expect(mocks.findResearchBacktestArtifacts).toHaveBeenCalledWith({
      strategyIds: ["strategy-linked-2"],
      ownerUserId: "owner-1",
      fallbackThreshold: 100,
      limit: 100,
    });
    expect(mocks.buildReport).toHaveBeenCalledWith(expect.objectContaining({
      linkedBacktests: [expect.objectContaining({
        runId: run.id,
        strategyId: "strategy-linked-2",
        iteration: 2,
        paramsHash,
        status: "completed",
      })],
      backtestScanLimit: 100,
      backtestScanLimitReached: false,
    }));
  });

  it("projects a previously exposed reserved interval into the AI report as unavailable", async () => {
    const reservation = {
      reservationId: "reservation-1",
      sourceJobId: job.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      window: { id: "holdout-1", fromOpenTime: 1_000, toOpenTime: 2_000 },
    };
    mocks.getProfile.mockReturnValue({ heldOutValidationReservation: reservation });
    mocks.heldOutWindowPreviouslyExposed.mockReturnValue(true);
    mocks.projectHeldOut.mockReturnValue({
      status: "unavailable",
      recommendationEligible: false,
      unavailableReasonKo: "예약 구간은 이전 검증에서 이미 사용되었습니다.",
    });

    await handleResearchSummary({ jobId: job.id }, actor);

    expect(mocks.heldOutWindowPreviouslyExposed).toHaveBeenCalledWith({
      ownerUserId: "owner-1",
      jobId: job.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [reservation.window],
    });
    expect(mocks.projectHeldOut).toHaveBeenCalledWith(expect.objectContaining({
      previouslyExposed: true,
      reuseAvailabilityUnavailable: false,
    }));
  });

  it("fails closed for owner shortlist/Paper preparation when review preferences cannot be loaded", async () => {
    mocks.listCandidateReviewDispositions.mockImplementation(() => { throw new Error("store unavailable"); });
    await handleResearchSummary({ jobId: job.id }, actor);
    expect(mocks.buildReport).toHaveBeenCalledWith(expect.objectContaining({
      ownerReviewDispositionState: { status: "unavailable", excludedCandidateTokens: [] },
    }));
  });

  it("passes persisted owner exclusions into the report using stable candidate identity", async () => {
    const disposition = {
      candidateId: "candidate-owned-1",
      iteration: 7,
      paramsHash: "params-owned-1",
      disposition: "excluded_from_review",
      updatedAt: "2026-01-01T00:02:00.000Z",
    };
    mocks.listCandidateReviewDispositions.mockReturnValue([disposition]);
    await handleResearchSummary({ jobId: job.id }, actor);
    expect(mocks.buildReport).toHaveBeenCalledWith(expect.objectContaining({
      ownerReviewDispositionState: {
        status: "available",
        excludedCandidateTokens: [candidateReviewToken(job.id, disposition)],
      },
    }));
  });

  it("closes the exact analyzing task only after its owner's completed report is built", async () => {
    const previousTasksRoot = process.env.REXTORA_AGENT_TASKS_DIR;
    const tasksRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-summary-task-finalize-"));
    process.env.REXTORA_AGENT_TASKS_DIR = tasksRoot;
    const sessionId = "agent_research_report_owner";
    try {
      const plan = approvePlanV2(createPlanV2({
        sessionId,
        goal: "완료된 탐색 보고서",
        steps: [{
          stepId: "search",
          toolId: "search.start",
          arguments: { jobId: job.id },
          dependsOn: [],
          requiresApproval: true,
        }],
      }));
      const task = createTaskFromPlan(plan, "report-finalization").task;
      mutateTaskLedger(sessionId, (ledger) => ({
        ...ledger,
        tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
          ? {
              ...candidate,
              state: "analyzing" as const,
              engineRefs: { ...candidate.engineRefs, searchJobId: job.id },
              steps: candidate.steps.map((step) => ({
                ...step,
                status: "completed" as const,
                resultRef: job.id,
              })),
            }
          : candidate),
      }));

      await handleResearchSummary({ jobId: job.id }, {
        ...actor,
        sessionId,
      } as never);

      expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("completed");
    } finally {
      if (previousTasksRoot === undefined) delete process.env.REXTORA_AGENT_TASKS_DIR;
      else process.env.REXTORA_AGENT_TASKS_DIR = previousTasksRoot;
      fs.rmSync(tasksRoot, { recursive: true, force: true });
    }
  });

  it("does no report, trial, strategy, or Backtest reads after owner access is denied", async () => {
    mocks.assertAccess.mockImplementation(() => { throw new Error("SEARCH_JOB_ACCESS_DENIED"); });

    await expect(handleResearchSummary({ jobId: job.id }, actor)).rejects.toThrow("SEARCH_JOB_ACCESS_DENIED");
    expect(mocks.buildSummary).not.toHaveBeenCalled();
    expect(mocks.listTrials).not.toHaveBeenCalled();
    expect(mocks.listDataEvidenceAttempts).not.toHaveBeenCalled();
    expect(mocks.loadHeldOutArtifact).not.toHaveBeenCalled();
    expect(mocks.projectHeldOut).not.toHaveBeenCalled();
    expect(mocks.listStrategies).not.toHaveBeenCalled();
    expect(mocks.listBacktests).not.toHaveBeenCalled();
    expect(mocks.buildReport).not.toHaveBeenCalled();
  });

  it("uses structured execution provenance after a promoted strategy description is edited", async () => {
    const paramsHash = "structured-candidate-hash";
    const strategyHash = "structured-canonical-hash";
    const strategyId = "strategy-renamed-description";
    const runId = "backtest-renamed-description";
    const executionProvenance = buildStrategyExecutionProvenance({
      engineCostModel: "safe_execution_price_v1",
      rankingCompatibilityGroup: "safe_execution_price_v1",
      researchEvaluationHash: "research-evaluation-hash",
      sourceResearchJobId: job.id,
      sourceIteration: 2,
      candidateParamsHash: paramsHash,
      reconstructed: false,
    });
    expect(executionProvenance).toBeTruthy();
    mocks.buildSummary.mockReturnValue({
      ...summary,
      jobId: job.id,
      top10: [{ sourceResearchJobId: job.id, iteration: 2, paramsHash }],
    });
    mocks.parseSourceResearchJobId.mockImplementation((description: string) =>
      description.includes(job.id) ? job.id : null,
    );
    mocks.parseSourceTrialIteration.mockImplementation((description: string) =>
      description.includes("source-iteration:2") ? 2 : null,
    );
    mocks.listStrategies.mockReturnValue([{
      id: strategyId,
      ownerUserId: job.ownerUserId,
      locked: false,
      description: "Customer-edited display copy with no machine provenance tokens",
      executionProvenance,
      sourceParamsHash: paramsHash,
      strategyHash,
    }, {
      id: "strategy-invalid-structured-provenance",
      ownerUserId: job.ownerUserId,
      locked: false,
      description: `source-job:${job.id};source-iteration:2`,
      executionProvenance: { version: "future-unsupported-version" },
      sourceParamsHash: paramsHash,
      strategyHash,
    }]);
    mocks.findResearchBacktestArtifacts.mockReturnValue({
      usedTargetedLookup: true,
      limitReached: false,
      runs: [{
        id: runId,
        backtestRunId: runId,
        createdAt: "2026-01-02T00:00:00.000Z",
        sourceType: "user_backtest_run",
        status: "completed",
        ownerUserId: job.ownerUserId,
        strategyId,
        strategyHash,
        sourceParamsHash: paramsHash,
        config: {
          strategyId,
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          fromOpenTime: 1,
          toOpenTime: 2,
        },
        report: {
          strategyId,
          strategyHash,
          sourceParamsHash: paramsHash,
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          dataSource: "binance",
          totalReturn: 0.03,
          mdd: 0.02,
          tradeCount: 3,
        },
      }],
    });

    await handleResearchSummary({ jobId: job.id }, actor);

    expect(mocks.findResearchBacktestArtifacts).toHaveBeenCalledWith(expect.objectContaining({
      strategyIds: [strategyId],
      ownerUserId: job.ownerUserId,
    }));
    expect(mocks.buildReport).toHaveBeenCalledWith(expect.objectContaining({
      linkedBacktests: [expect.objectContaining({
        runId,
        strategyId,
        iteration: 2,
        paramsHash,
        status: "completed",
      })],
    }));
  });

  it("links only completed Backtests with matching owner, source strategy, trial iteration, and parameter hash", async () => {
    const paramsHash = "candidate-hash-2";
    mocks.buildSummary.mockReturnValue({
      ...summary,
      top10: [{ iteration: 2, paramsHash, sourceResearchJobId: job.id }],
    });
    mocks.parseSourceResearchJobId.mockImplementation((description: string) =>
      description.includes(job.id) ? job.id : null,
    );
    mocks.parseSourceTrialIteration.mockImplementation((description: string) =>
      description.includes("iteration=2") ? 2 : null,
    );
    mocks.listStrategies.mockReturnValue([{
      id: "strategy-linked-2",
      ownerUserId: "owner-1",
      locked: false,
      description: `source job ${job.id} iteration=2`,
      sourceParamsHash: paramsHash,
      strategyHash: "canonical-strategy-hash",
    }, {
      id: "strategy-other-owner",
      ownerUserId: "another-owner",
      locked: false,
      description: `source job ${job.id} iteration=2`,
      sourceParamsHash: paramsHash,
      strategyHash: "canonical-strategy-hash",
    }]);
    const run = {
      id: "backtest-valid",
      strategyId: "strategy-linked-2",
      ownerUserId: "owner-1",
      status: "completed",
      sourceType: "user_backtest_run",
      sourceParamsHash: paramsHash,
      strategyHash: "canonical-strategy-hash",
      createdAt: "2026-01-02T00:00:00.000Z",
      config: {
        strategyId: "strategy-linked-2",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        feeRate: 0.001,
        slippageRate: 0.002,
        fundingRate: 0.0003,
        applyFunding: true,
        applySpread: false,
        spreadRate: 0.0004,
        costGuardK: 4.5,
      },
      report: {
        strategyId: "strategy-linked-2",
        strategyHash: "canonical-strategy-hash",
        sourceParamsHash: paramsHash,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        actualFirstCandleTime: "2025-01-01T00:00:00.000Z",
        actualLastCandleTime: "2025-01-31T23:45:00.000Z",
        totalReturn: 0.12,
        mdd: 0.04,
        tradeCount: 20,
        profitFactor: 1.5,
        dataSource: "binance",
        costs: { totalCostUsdt: 3.25 },
      },
    };
    const backtestWithDifferentMarketConfig = {
      ...run,
      id: "backtest-different-market-config",
      config: { ...run.config, symbols: ["ETHUSDT"], timeframe: "1h" },
      report: {
        ...run.report,
        symbols: ["ETHUSDT"],
        timeframe: "1h",
        actualFirstCandleTime: "2025-02-01T00:00:00.000Z",
        actualLastCandleTime: "2025-02-28T23:00:00.000Z",
      },
    };
    mocks.listBacktests.mockReturnValue([
      run,
      backtestWithDifferentMarketConfig,
      {
        ...run,
        id: "backtest-config-report-dimensions-conflict",
        report: { ...run.report, symbols: ["ETHUSDT"], timeframe: "1h" },
      },
      {
        ...run,
        id: "backtest-missing-market-context",
        config: { ...run.config, symbols: undefined as unknown as string[] },
      },
      {
        ...run,
        id: "backtest-strategy-owned-by-another-user",
        strategyId: "strategy-other-owner",
        config: { ...run.config, strategyId: "strategy-other-owner" },
        report: { ...run.report, strategyId: "strategy-other-owner" },
      },
      { ...run, id: "backtest-wrong-owner", ownerUserId: "another-owner" },
      { ...run, id: "backtest-wrong-hash", sourceParamsHash: "different-hash" },
      { ...run, id: "backtest-wrong-strategy-hash", strategyHash: "another-canonical-hash" },
      { ...run, id: "backtest-report-wrong-strategy-id", report: { ...run.report, strategyId: "another-strategy" } },
      { ...run, id: "backtest-report-wrong-strategy-hash", report: { ...run.report, strategyHash: "another-canonical-hash" } },
      { ...run, id: "backtest-report-wrong-source-params-hash", report: { ...run.report, sourceParamsHash: "another-params-hash" } },
      { ...run, id: "backtest-top-level-report-source-hash-mismatch", sourceParamsHash: "another-params-hash" },
      { ...run, id: "backtest-config-wrong-strategy", config: { ...run.config, strategyId: "another-strategy" } },
      { ...run, id: "backtest-run-id-alias-mismatch", backtestRunId: "another-run-id" },
      { ...run, id: "backtest-synthetic-data", report: { ...run.report, dataSource: "synthetic-test" } },
      { ...run, id: "backtest-incomplete", status: "running" },
      { ...run, id: "backtest-other-source", sourceType: "internal_validation" },
    ]);
    mocks.evidence.mockReturnValue([{
      evidenceId: "candidate-evidence-2",
      kind: "top_result",
      sourceId: `${job.id}#2`,
      verified: true,
      configuration: {
        symbol: "BTCUSDT",
        timeframe: "15m",
        patternIds: ["pattern-a"],
        parametersHash: paramsHash,
      },
      metrics: {
        totalReturn: 0.1,
        mdd: 0.05,
        tradeCount: 20,
        profitFactor: 1.2,
        totalCost: 0.01,
      },
      status: "recommendable",
      rejectionReasons: [],
      recordedAt: "2026-01-01T00:00:00.000Z",
    }]);

    await handleResearchSummary({ jobId: job.id }, actor);

    expect(mocks.buildReport).toHaveBeenCalledWith(expect.objectContaining({
      linkedBacktests: [{
        runId: "backtest-valid",
        strategyId: "strategy-linked-2",
        iteration: 2,
        paramsHash: "candidate-hash-2",
        createdAt: "2026-01-02T00:00:00.000Z",
        status: "completed",
        totalReturn: 0.12,
        mdd: 0.04,
        tradeCount: 20,
        profitFactor: 1.5,
        totalCostUsdt: 3.25,
        dataSource: "binance",
        feeRate: 0.001,
        slippageRate: 0.002,
        fundingRate: 0.0003,
        applyFunding: true,
        applySpread: false,
        spreadRate: 0.0004,
        costGuardK: 4.5,
        dataVersion: null,
        engineVersion: null,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        actualFirstCandleTime: "2025-01-01T00:00:00.000Z",
        actualLastCandleTime: "2025-01-31T23:45:00.000Z",
      }, {
        runId: "backtest-different-market-config",
        strategyId: "strategy-linked-2",
        iteration: 2,
        paramsHash: "candidate-hash-2",
        createdAt: "2026-01-02T00:00:00.000Z",
        status: "completed",
        totalReturn: 0.12,
        mdd: 0.04,
        tradeCount: 20,
        profitFactor: 1.5,
        totalCostUsdt: 3.25,
        dataSource: "binance",
        feeRate: 0.001,
        slippageRate: 0.002,
        fundingRate: 0.0003,
        applyFunding: true,
        applySpread: false,
        spreadRate: 0.0004,
        costGuardK: 4.5,
        dataVersion: null,
        engineVersion: null,
        symbols: ["ETHUSDT"],
        timeframe: "1h",
        actualFirstCandleTime: "2025-02-01T00:00:00.000Z",
        actualLastCandleTime: "2025-02-28T23:00:00.000Z",
      }],
    }));
    const evidenceArg = mocks.recommend.mock.calls[0]?.[0] as Array<{ kind: string; sourceId: string }>;
    expect(evidenceArg.filter((item) => item.kind === "backtest").map((item) => item.sourceId))
      .toEqual(["backtest-valid"]);
    expect(mocks.recommend).toHaveBeenCalledWith(expect.anything(), {
      searchFinalized: true,
      stateExplanationKo: "완료",
    });
  });

  it("reads executed cost settings from an isolated persisted Backtest JSON", async () => {
    const dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-summary-persisted-cost-"));
    const restoreDataRoot = overrideRextoraDataDir(dataRoot);
    try {
      const paramsHash = computeParamsHash({ cost_guard_k: 4.5 });
      const actualStore = await vi.importActual<typeof import("@/src/lib/rextora/backtest/backtestStore")>(
        "@/src/lib/rextora/backtest/backtestStore",
      );
      const actualResearch = await vi.importActual<typeof import("@/src/lib/rextora/agent/v2/research/researchReport")>(
        "@/src/lib/rextora/agent/v2/research/researchReport",
      );
      mocks.buildReport.mockImplementation(actualResearch.buildAgentResearchReport);
      mocks.projectHeldOut.mockImplementation(actualResearch.projectAgentHeldOutValidation);
      const config = {
        strategyId: "strategy-linked-2",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0.0001,
        applyFunding: true,
        applySpread: false,
        spreadRate: 0.0003,
        costStressMultipliers: [1],
        costGuardK: 4.5,
      };
      const savedRun = {
        report: {
          strategyId: "strategy-linked-2",
          strategyHash: "canonical-strategy-hash",
          sourceParamsHash: paramsHash,
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          dataSource: "binance",
          totalReturn: 0.12,
          mdd: 0.04,
          tradeCount: 20,
          profitFactor: 1.5,
          costs: { totalCostUsdt: 3.25 },
        } as never,
        trades: [],
        sourceType: "user_backtest_run" as const,
        strategyId: "strategy-linked-2",
        strategyHash: "canonical-strategy-hash",
        sourceParamsHash: paramsHash,
        ownerUserId: "owner-1",
        status: "completed" as const,
      };
      actualStore.saveBacktestResult({
        config: config as never,
        ...savedRun,
      });
      const legacyCostConfig = {
        strategyId: "strategy-linked-2",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0.0001,
        costStressMultipliers: [1],
        costGuardK: 4.5,
      };
      actualStore.saveBacktestResult({
        config: legacyCostConfig as never,
        ...savedRun,
      });
      mocks.listBacktests.mockImplementation(actualStore.listSavedBacktests);
      mocks.buildSummary.mockReturnValue({
        ...summary,
        status: "completed",
        outcome: { id: "completed", titleKo: "완료", detailKo: "탐색 완료", usable: true, isPresentedAsCompleted: true },
        counts: { evaluatedStrategies: 1, stageFinalRecommendable: 1 },
        top10: [{
          iteration: 2,
          candidateId: "candidate-2",
          paramsHash,
          sourceResearchJobId: job.id,
          displayAlias: "비용 검토 후보",
          symbol: "BTCUSDT",
          timeframe: "15m",
          finalRecommendable: true,
          netReturn: 0.12,
          maxDrawdown: 0.04,
          tradeCount: 20,
          profitFactor: 1.5,
          winRate: 0.6,
          totalCost: 3.25,
          stressPassed: true,
          jitterPassed: true,
        }],
      });
      mocks.listTrials.mockReturnValue([{
        jobId: job.id,
        iteration: 2,
        candidateId: "candidate-2",
        params: { cost_guard_k: 4.5 },
        paramsHash,
        searchSpaceId: "order_block",
        generatorType: "random",
        parentCandidateIds: [],
        score: 1,
        passed: true,
        failureReasons: [],
        windowResults: [{
          windowId: "train-a",
          symbol: "BTCUSDT",
          totalReturn: 0.12,
          mdd: 0.04,
          trades: 20,
          winRate: 0.6,
          profitFactor: 1.5,
          totalCost: 3.25,
        }],
        costStressResults: [{ passed: true }],
        jitterResults: [{ sampleIndex: 0, paramsHash: "jitter-candidate-hash-1", passed: true, score: 1 }],
        ...makePersistedJitterIdentity({
          paramsHash,
          sampleCount: 1,
          minimumPassRate: 1,
          maximumScoreDropRatio: 0.35,
        }),
        durationMs: 1,
        createdAt: job.finishedAt,
        engineCostModel: "safe_execution_price_v1",
      }]);
      mocks.getProfile.mockReturnValue({
        baseCostConfig: {
          feeRate: 0.0004,
          slippageRate: 0.0002,
          fundingRate: 0.0001,
          applyFunding: true,
          applySpread: true,
          spreadRate: 0.0003,
        },
        passPolicy: { thresholds: { minTradeCount: 1 } },
        scoreWeights: {},
        costStressScenarios: [],
        jitterConfig: { enabled: false },
      } as never);
      mocks.parseSourceResearchJobId.mockReturnValue(job.id);
      mocks.parseSourceTrialIteration.mockReturnValue(2);
      mocks.listStrategies.mockReturnValue([{
        id: "strategy-linked-2",
        ownerUserId: "owner-1",
        locked: false,
        description: `source job ${job.id} iteration=2`,
        sourceParamsHash: paramsHash,
        strategyHash: "canonical-strategy-hash",
      }]);

      const result = await handleResearchSummary({ jobId: job.id }, actor) as {
        report: Parameters<typeof actualResearch.projectCustomerResearchReport>[0];
      };

      expect(mocks.buildReport).toHaveBeenCalledWith(expect.objectContaining({
        linkedBacktests: expect.arrayContaining([expect.objectContaining({
          feeRate: 0.0004,
          slippageRate: 0.0002,
          fundingRate: 0.0001,
          applyFunding: true,
          applySpread: false,
          spreadRate: 0.0003,
          costGuardK: 4.5,
          symbols: ["BTCUSDT"],
          timeframe: "15m",
        }), expect.objectContaining({
          feeRate: 0.0004,
          slippageRate: 0.0002,
          fundingRate: 0.0001,
          applyFunding: null,
          applySpread: null,
          spreadRate: null,
          costGuardK: 4.5,
        })]),
      }));
      expect(mocks.getBacktest).not.toHaveBeenCalled();
      expect(result.report.candidateReviewPolicy.assessments[0]?.blockers)
        .toContain("saved_backtest_cost_mismatch");
      expect(actualResearch.projectCustomerResearchReport(result.report).candidates[0]?.reviewBlockersKo)
        .toContain("저장 백테스트의 거래 비용 가정이 탐색 실행과 일치함을 확인하지 못했습니다.");
    } finally {
      restoreDataRoot();
      fs.rmSync(dataRoot, { recursive: true, force: true });
    }
  });

  it.each([
    ["summary job", { jobId: "another-search-job", top10: [{ iteration: 2, paramsHash: "candidate-hash-2", sourceResearchJobId: job.id }] }],
    ["candidate source job", { jobId: job.id, top10: [{ iteration: 2, paramsHash: "candidate-hash-2", sourceResearchJobId: "another-search-job" }] }],
  ])("does not link a saved Backtest when the %s identity is mismatched", async (_label, summaryOverride) => {
    mocks.buildSummary.mockReturnValue({ ...summary, ...summaryOverride });
    mocks.parseSourceResearchJobId.mockImplementation((description: string) =>
      description.includes(job.id) ? job.id : null,
    );
    mocks.parseSourceTrialIteration.mockImplementation((description: string) =>
      description.includes("iteration=2") ? 2 : null,
    );
    mocks.listStrategies.mockReturnValue([{
      id: "strategy-linked-2",
      locked: false,
      description: `source job ${job.id} iteration=2`,
      sourceParamsHash: "candidate-hash-2",
    }]);
    mocks.listBacktests.mockReturnValue([{
      id: "backtest-valid",
      strategyId: "strategy-linked-2",
      ownerUserId: "owner-1",
      status: "completed",
      sourceType: "user_backtest_run",
      sourceParamsHash: "candidate-hash-2",
      createdAt: "2026-01-02T00:00:00.000Z",
      config: {},
      report: {},
    }]);

    await handleResearchSummary({ jobId: job.id }, actor);

    expect(mocks.buildReport).toHaveBeenCalledWith(expect.objectContaining({ linkedBacktests: [] }));
  });

  it("verifies persisted per-fold holdout records before projecting captured Walk-Forward evidence", async () => {
    const foldId = "wf-fold-1";
    const paramsHash = "walk-forward-params-hash";
    const reservationId = "walk-forward-reservation-1";
    const fromOpenTime = Date.UTC(2025, 0, 2, 0, 0);
    const toOpenTime = Date.UTC(2025, 0, 2, 0, 45);
    const trainingFromOpenTime = fromOpenTime - 60 * 60 * 1000;
    const trainingToOpenTime = fromOpenTime - 15 * 60 * 1000;
    const windowId = `${foldId}-test`;
    const trial = {
      jobId: job.id,
      candidateId: "walk-forward-candidate-1",
      iteration: 2,
      paramsHash,
      params: { fastPeriod: 12, slowPeriod: 26 },
      engineCostModel: "safe_execution_price_v1",
      rankingCompatibilityGroup: "safe_execution_price_v1",
      passed: true,
    };
    const evidenceRows = [{
      windowId,
      symbol: "BTCUSDT",
      timeframe: "15m",
      requestedFromUtc: new Date(fromOpenTime).toISOString(),
      requestedToUtc: new Date(toOpenTime).toISOString(),
      actualFirstCandleUtc: new Date(fromOpenTime).toISOString(),
      actualLastCandleUtc: new Date(toOpenTime).toISOString(),
      candleCount: 4,
      candleSha256: "a".repeat(64),
      candleSpacingVerified: true,
    }];
    const artifact = {
      jobId: job.id,
      ownerUserId: "owner-1",
      reservationId,
      searchCompletedAt: job.finishedAt,
      status: "evaluated",
      recommendationEligible: false,
      candidate: {
        candidateId: trial.candidateId,
        iteration: trial.iteration,
        paramsHash,
      },
      holdoutEvidence: evidenceRows,
      evaluation: {
        candidateId: trial.candidateId,
        paramsHash,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        windows: [{
          window: { id: windowId },
          symbol: "BTCUSDT",
          timeframe: "15m",
          candidateId: trial.candidateId,
          paramsHash,
          metrics: { trades: 20, mdd: -0.1, totalReturn: 0.2, winRate: 0.55, profitFactor: 1.5 },
        }],
      },
    };
    const protocol = {
      protocolId: "walk-forward-protocol-1",
      sourceJobId: job.id,
      ownerUserId: "owner-1",
      recommendationEligible: false,
      rankingCompatibilityGroup: "safe_execution_price_v1",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.25 },
      folds: [{
        id: foldId,
        training: { fromOpenTime: trainingFromOpenTime, toOpenTime: trainingToOpenTime },
        test: { fromOpenTime, toOpenTime },
      }],
    };
    const holdoutEvidenceRef = walkForwardHoldoutEvidenceRef({
      jobId: job.id,
      paramsHash,
      evidenceRows,
    });
    const run = {
      sourceJobId: job.id,
      protocolId: protocol.protocolId,
      ownerUserId: "owner-1",
      status: "completed",
      recommendationEligible: false,
      folds: [{
        status: "evaluated",
        searchJobId: job.id,
        candidateEvidenceRef: walkForwardCandidateEvidenceRef({
          searchJobId: job.id,
          candidateId: trial.candidateId,
          iteration: trial.iteration,
          paramsHash,
          rankingCompatibilityGroup: protocol.rankingCompatibilityGroup,
        }),
        paramsHash,
        holdoutEvidenceRef,
        sampleSufficient: true,
        riskCriteriaPassed: true,
      }],
    };
    const sourceJob = {
      ...job,
      config: {
        evaluationWindows: [{
          fromOpenTime: trainingFromOpenTime,
          toOpenTime: trainingToOpenTime,
        }],
      },
    };
    mocks.getSearchJob.mockImplementation((searchJobId: string) =>
      searchJobId === job.id ? sourceJob : null,
    );
    mocks.getWalkForwardProtocol.mockReturnValue(protocol);
    mocks.getWalkForwardRunState.mockReturnValue(run);
    const rootProfile = {
      heldOutValidationReservation: {
        reservationId,
        sourceJobId: job.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        window: { id: windowId, fromOpenTime, toOpenTime },
      },
    };
    mocks.getProfile.mockReturnValue(rootProfile);
    mocks.loadHeldOutArtifact.mockReturnValue(artifact);
    mocks.getSearchTrial.mockReturnValue(trial);
    mocks.projectHeldOut.mockReturnValue({
      status: "evaluated",
      recommendationEligible: false,
      candidate: { iteration: trial.iteration },
      holdoutEvidence: evidenceRows,
    });

    await handleResearchSummary({ jobId: job.id }, actor);

    expect(mocks.getSearchTrial).toHaveBeenCalledWith(job.id, trial.iteration, { readOnly: true });
    expect(mocks.projectWalkForwardEvidence).toHaveBeenCalledWith(expect.objectContaining({
      verifiedHoldoutEvidenceRefs: new Set([holdoutEvidenceRef]),
    }));

    const childSearchJobId = walkForwardChildJobId(protocol.protocolId, 1);
    const secondFoldId = "wf-fold-2";
    const secondReservationId = "walk-forward-reservation-2";
    const secondWindowId = `${secondFoldId}-test`;
    const secondFromOpenTime = fromOpenTime + 60 * 60 * 1000;
    const secondToOpenTime = toOpenTime + 60 * 60 * 1000;
    const secondEvidenceRows = evidenceRows.map((row) => ({
      ...row,
      windowId: secondWindowId,
      requestedFromUtc: new Date(secondFromOpenTime).toISOString(),
      requestedToUtc: new Date(secondToOpenTime).toISOString(),
      actualFirstCandleUtc: new Date(secondFromOpenTime).toISOString(),
      actualLastCandleUtc: new Date(secondToOpenTime).toISOString(),
    }));
    const childTrainingToOpenTime = fromOpenTime;
    const childJob = {
      ...sourceJob,
      id: childSearchJobId,
      checkpoint: { completedIterations: 0 },
      config: {
        evaluationWindows: [{
          fromOpenTime: trainingFromOpenTime,
          toOpenTime: childTrainingToOpenTime,
        }],
      },
    };
    const childArtifact = {
      ...artifact,
      jobId: childSearchJobId,
      reservationId: secondReservationId,
      holdoutEvidence: secondEvidenceRows,
      evaluation: {
        ...artifact.evaluation,
        windows: artifact.evaluation.windows.map((row) => ({
          ...row,
          window: { id: secondWindowId },
        })),
      },
    };
    const secondHoldoutEvidenceRef = walkForwardHoldoutEvidenceRef({
      jobId: childSearchJobId,
      paramsHash,
      evidenceRows: secondEvidenceRows,
    });
    protocol.folds.push({
      id: secondFoldId,
      training: { fromOpenTime: trainingFromOpenTime, toOpenTime: childTrainingToOpenTime },
      test: { fromOpenTime: secondFromOpenTime, toOpenTime: secondToOpenTime },
    });
    run.folds.push({
      status: "evaluated",
      searchJobId: childSearchJobId,
      candidateEvidenceRef: walkForwardCandidateEvidenceRef({
        searchJobId: childSearchJobId,
        candidateId: trial.candidateId,
        iteration: trial.iteration,
        paramsHash,
        rankingCompatibilityGroup: protocol.rankingCompatibilityGroup,
      }),
      paramsHash,
      holdoutEvidenceRef: secondHoldoutEvidenceRef,
      sampleSufficient: true,
      riskCriteriaPassed: true,
    });
    mocks.getSearchJob.mockImplementation((searchJobId: string) =>
      searchJobId === childSearchJobId ? childJob : sourceJob,
    );
    mocks.getProfile.mockImplementation((searchJobId: string) => searchJobId === childSearchJobId
      ? {
          heldOutValidationReservation: {
            reservationId: secondReservationId,
            sourceJobId: childSearchJobId,
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            window: { id: secondWindowId, fromOpenTime: secondFromOpenTime, toOpenTime: secondToOpenTime },
          },
        }
      : rootProfile,
    );
    mocks.loadHeldOutArtifact.mockImplementation((searchJobId: string) =>
      searchJobId === job.id ? artifact : childArtifact,
    );
    mocks.projectHeldOut.mockReturnValue({
      status: "evaluated",
      recommendationEligible: false,
      candidate: { iteration: trial.iteration },
      holdoutEvidence: secondEvidenceRows,
    });
    mocks.getSearchTrial.mockImplementation((searchJobId: string) =>
      searchJobId === childSearchJobId ? { ...trial, jobId: childSearchJobId } : trial,
    );
    await handleResearchSummary({ jobId: job.id }, actor);
    expect(mocks.projectWalkForwardEvidence).toHaveBeenLastCalledWith(expect.objectContaining({
      verifiedHoldoutEvidenceRefs: new Set([holdoutEvidenceRef, secondHoldoutEvidenceRef]),
    }));

    for (const mismatchField of ["engineCostModel", "rankingCompatibilityGroup"] as const) {
      mocks.getSearchTrial.mockImplementation((searchJobId: string) => {
        if (searchJobId !== childSearchJobId) return trial;
        const mismatched = mismatchField === "engineCostModel"
          ? { ...trial, engineCostModel: "event_sequence_execution_price_v1" as const }
          : { ...trial, rankingCompatibilityGroup: "event_sequence_execution_price_v1" as const };
        return { ...mismatched, jobId: childSearchJobId };
      });
      await handleResearchSummary({ jobId: job.id }, actor);
      expect(mocks.projectWalkForwardEvidence).toHaveBeenLastCalledWith(expect.objectContaining({
        verifiedHoldoutEvidenceRefs: new Set([holdoutEvidenceRef]),
      }));
    }

    vi.clearAllMocks();
    mocks.assertAccess.mockReturnValue(job);
    mocks.buildSummary.mockReturnValue(summary);
    mocks.getPlan.mockReturnValue(null);
    mocks.listTrials.mockReturnValue([]);
    mocks.getProfile.mockImplementation((searchJobId: string) => searchJobId === childSearchJobId
      ? {
          heldOutValidationReservation: {
            reservationId: secondReservationId,
            sourceJobId: childSearchJobId,
            symbols: ["BTCUSDT"],
            timeframe: "15m",
            window: { id: secondWindowId, fromOpenTime: secondFromOpenTime, toOpenTime: secondToOpenTime },
          },
        }
      : rootProfile,
    );
    mocks.listDataEvidenceAttempts.mockReturnValue([]);
    mocks.loadHeldOutArtifact.mockImplementation((searchJobId: string) => searchJobId === job.id ? artifact : null);
    mocks.projectHeldOut.mockReturnValue({
      status: "evaluated",
      recommendationEligible: false,
      candidate: { iteration: trial.iteration },
      holdoutEvidence: evidenceRows,
    });
    mocks.parseSourceResearchJobId.mockReturnValue(null);
    mocks.parseSourceTrialIteration.mockReturnValue(null);
    mocks.listStrategies.mockReturnValue([]);
    mocks.listBacktests.mockReturnValue([]);
    mocks.getWalkForwardProtocol.mockReturnValue(protocol);
    mocks.getWalkForwardRunState.mockReturnValue(run);
    mocks.buildReport.mockReturnValue({ reportId: "report-persisted-evidence" });
    mocks.evidence.mockReturnValue([]);
    mocks.gaps.mockReturnValue([]);
    mocks.recommend.mockReturnValue({ status: "insufficient_evidence" });
    mocks.validate.mockReturnValue({ valid: true });

    await handleResearchSummary({ jobId: job.id }, actor);

    expect(mocks.projectWalkForwardEvidence).toHaveBeenCalledWith(expect.objectContaining({
      verifiedHoldoutEvidenceRefs: new Set([holdoutEvidenceRef]),
    }));
  });

  it.each([
    ["corrupted protocol", "protocol", "getWalkForwardProtocol"],
    ["corrupted run", "run", "getWalkForwardRunState"],
  ] as const)("keeps the fail-closed report available after a %s", async (_label, corruption, getter) => {
    const protocol = {
      protocolId: "wf-protocol-1",
      sourceJobId: job.id,
      ownerUserId: "owner-1",
      recommendationEligible: false,
      folds: [],
    };
    if (corruption === "protocol") {
      mocks.getWalkForwardProtocol.mockImplementation(() => {
        throw new Error("PROTOCOL_CORRUPTED");
      });
    } else {
      mocks.getWalkForwardProtocol.mockReturnValue(protocol);
      mocks.getWalkForwardRunState.mockImplementation(() => {
        throw new Error("RUN_CORRUPTED");
      });
    }

    const result = await handleResearchSummary({ jobId: job.id }, actor) as Record<string, unknown>;

    expect(result.report).toEqual({ reportId: "report-persisted-evidence" });
    expect(mocks.buildReport).toHaveBeenCalledWith(expect.objectContaining({
      walkForward: null,
      walkForwardReservation: null,
      walkForwardUnavailableReasonKo: "저장된 워크포워드 기록을 무결하게 읽지 못했습니다.",
    }));
    expect(mocks[getter]).toHaveBeenCalled();
  });
});
