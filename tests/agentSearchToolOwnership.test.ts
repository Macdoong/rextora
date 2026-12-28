import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildNewSearchPlan } from "../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { fetchFactsForIntent } from "../src/lib/rextora/agent/agentDataFetcher";
import { buildResearchWorkspaceSummary } from "../src/lib/rextora/agent/researchWorkspace";
import { handleResultsPromote, handleSearchCreate, handleSearchPause, handleSearchStart } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { handleResearchCompareJobs, handleSearchList, handleSearchStatus } from "../src/lib/rextora/agent/v2/tools/readHandlers";
import type { ToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { assertAgentSearchJobAccess } from "../src/lib/rextora/agent/v2/tools/searchResourceAccess";
import * as searchApi from "../src/lib/rextora/strategySearch/jobApiService";
import {
  getStrategySearchJobApi,
  setStrategySearchApiStoreOptionsForTests,
} from "../src/lib/rextora/strategySearch/jobApiService";
import {
  markSearchJobCompleted,
  markSearchJobRunning,
} from "../src/lib/rextora/strategySearch/jobStore";
import { transitionJobCooperativelyPaused } from "../src/lib/rextora/strategySearch/jobState";
import * as resultsSummary from "../src/lib/rextora/strategySearch/researchResultsSummary";
import * as searchJobStore from "../src/lib/rextora/strategySearch/jobStore";
import { appendPersistedSearchActivityEvents } from "../src/lib/rextora/strategySearch/activityTelemetryStore";
import { getJobExecutionOwnership } from "../src/lib/rextora/strategySearch/jobExecutionOwnership";
import {
  resetSearchJobExecutionRegistryForTests,
  setDefaultSearchJobExecutionDepsForTests,
} from "../src/lib/rextora/strategySearch/jobExecutionRegistry";

describe("Agent Strategy Search tools enforce resource ownership", () => {
  let rootDir: string;
  const ownerA: ToolContext = {
    sessionId: "agent-search-owner-a",
    userId: "owner-a",
    userRole: "operator",
    approved: true,
    approvalId: "approval-a",
    lifecycleContext: null,
    entityMemory: null,
  };
  const ownerB: ToolContext = {
    ...ownerA,
    sessionId: "agent-search-owner-b",
    userId: "owner-b",
    approvalId: "approval-b",
  };

  beforeEach(() => {
    rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-search-owner-"));
    setStrategySearchApiStoreOptionsForTests({ rootDir });
    setDefaultSearchJobExecutionDepsForTests({
      loadCandles: async () => {
        throw new Error("test fixture blocks external market-data loading");
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetSearchJobExecutionRegistryForTests();
    setDefaultSearchJobExecutionDepsForTests(null);
    setStrategySearchApiStoreOptionsForTests(null);
    fs.rmSync(rootDir, { recursive: true, force: true });
  });

  async function createOwnedJob(context: ToolContext, label: string) {
    const { draft } = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });
    const result = await handleSearchCreate({ createBody: draft.createBody }, context);
    return { ...result, label } as { jobId: string; status: string; label: string };
  }

  it("uses read-only storage access for an owner-scoped research read", async () => {
    const job = await createOwnedJob(ownerA, "A");
    const read = vi.spyOn(searchApi, "getStrategySearchJobApi");
    expect(assertAgentSearchJobAccess(job.jobId, ownerA, "read").id).toBe(job.jobId);
    expect(read).toHaveBeenCalledWith(job.jobId, { readOnly: true });
    expect(() => assertAgentSearchJobAccess(job.jobId, ownerB, "read")).toThrow("SEARCH_JOB_ACCESS_DENIED");
  });

  it("stores the authenticated creator as owner and filters list results by actor", async () => {
    const a = await createOwnedJob(ownerA, "A");
    const b = await createOwnedJob(ownerB, "B");

    const listA = await handleSearchList({}, ownerA);
    const listB = await handleSearchList({}, ownerB);

    expect(getStrategySearchJobApi(a.jobId).ownerUserId).toBe(ownerA.userId);
    expect(getStrategySearchJobApi(b.jobId).ownerUserId).toBe(ownerB.userId);
    expect((listA.jobs as Array<{ id: string }>).map((job) => job.id)).toEqual([a.jobId]);
    expect((listB.jobs as Array<{ id: string }>).map((job) => job.id)).toEqual([b.jobId]);
  });

  it("denies cross-owner status and pause attempts without mutating the job", async () => {
    const job = await createOwnedJob(ownerA, "A");
    appendPersistedSearchActivityEvents(job.jobId, [{
      type: "candidate_evaluated",
      at: "2026-10-14T00:00:00.000Z",
      evaluatedCount: 2,
    }], { rootDir });

    await expect(handleSearchStatus({ jobId: job.jobId }, ownerB)).rejects.toThrow(
      "SEARCH_JOB_ACCESS_DENIED",
    );
    await expect(handleSearchPause({ jobId: job.jobId }, ownerB)).rejects.toThrow(
      "SEARCH_JOB_ACCESS_DENIED",
    );
    expect(getStrategySearchJobApi(job.jobId).status).toBe("queued");
    await expect(handleSearchStatus({ jobId: job.jobId }, ownerA)).resolves.toMatchObject({
      jobId: job.jobId,
      status: "queued",
      recentActivityEvents: [{
        at: "2026-10-14T00:00:00.000Z",
        summaryKo: "후보 전략 2번째 평가 완료",
      }],
      progress: {
        evaluatedCount: null,
        gatePassedCount: null,
        qualifiedCount: 0,
      },
    });
  });

  it("denies cross-owner AI Desk Search start before acquiring a worker lease", async () => {
    const job = await createOwnedJob(ownerA, "A");

    await expect(handleSearchStart({ jobId: job.jobId }, ownerB)).rejects.toThrow(
      "SEARCH_JOB_ACCESS_DENIED",
    );

    expect(getStrategySearchJobApi(job.jobId)).toMatchObject({
      id: job.jobId,
      ownerUserId: ownerA.userId,
      status: "queued",
    });
    expect(getJobExecutionOwnership(job.jobId, { rootDir })).toBeNull();
  });

  it.each(["queued", "paused"] as const)(
    "denies an approved viewer from starting or resuming an owned %s Search before dispatch",
    async (status) => {
      const job = await createOwnedJob(ownerA, `viewer-${status}`);
      if (status === "paused") {
        markSearchJobRunning(job.jobId, { rootDir });
        transitionJobCooperativelyPaused(job.jobId, { rootDir });
      }
      const viewer: ToolContext = { ...ownerA, userRole: "viewer" };
      await expect(handleSearchStart({ jobId: job.jobId }, viewer)).rejects.toThrow(
        "SEARCH_PERMISSION_DENIED",
      );

      expect(getStrategySearchJobApi(job.jobId)).toMatchObject({
        id: job.jobId,
        ownerUserId: ownerA.userId,
        status,
      });
      expect(getJobExecutionOwnership(job.jobId, { rootDir })).toBeNull();
    },
  );

  it("denies a Research comparison when either selected job is not owned by the actor", async () => {
    const left = await createOwnedJob(ownerA, "A");
    const right = await createOwnedJob(ownerB, "B");
    markSearchJobRunning(left.jobId, { rootDir });
    markSearchJobCompleted(left.jobId, { rootDir });
    markSearchJobRunning(right.jobId, { rootDir });
    markSearchJobCompleted(right.jobId, { rootDir });

    await expect(handleResearchCompareJobs({
      leftJobId: left.jobId,
      rightJobId: right.jobId,
    }, ownerA)).rejects.toThrow("SEARCH_JOB_ACCESS_DENIED");
    await expect(handleResearchCompareJobs({
      leftJobId: left.jobId,
      rightJobId: left.jobId,
    }, ownerA)).rejects.toThrow("RESEARCH_COMPARE_PAIR_MUST_DIFFER");
  });

  it("fails closed when an internal tool call has no authenticated actor", async () => {
    await expect(handleSearchList({}, { ...ownerA, userId: null })).rejects.toThrow(
      "AGENT_ACTOR_REQUIRED",
    );
  });

  it("keeps Agent status facts scoped to the authenticated owner", async () => {
    await createOwnedJob(ownerA, "A");
    await createOwnedJob(ownerB, "B");

    const factsA = await fetchFactsForIntent(
      "search_status",
      {},
      null,
      { userId: ownerA.userId!, role: ownerA.userRole! },
    );
    const factsB = await fetchFactsForIntent(
      "search_status",
      {},
      null,
      { userId: ownerB.userId!, role: ownerB.userRole! },
    );

    expect(factsA.find((fact) => fact.labelKo === "전체 탐색 작업")?.value).toBe("1개");
    expect(factsB.find((fact) => fact.labelKo === "전체 탐색 작업")?.value).toBe("1개");
    expect(factsA.find((fact) => fact.labelKo === "최근 작업 ID")?.value).not.toBe(
      factsB.find((fact) => fact.labelKo === "최근 작업 ID")?.value,
    );
  });

  it("provides the selected owner-visible Search lifecycle state to follow-up planning", async () => {
    const job = await createOwnedJob(ownerA, "A");
    const viewer = { userId: ownerA.userId!, role: ownerA.userRole! };

    const queuedFacts = await fetchFactsForIntent(
      "research_analysis",
      {},
      { jobId: job.jobId },
      viewer,
    );
    expect(queuedFacts.find((fact) => fact.labelKo === "선택 탐색 실행 상태")?.value)
      .toBe("대기 중");

    markSearchJobRunning(job.jobId, { rootDir });
    markSearchJobCompleted(job.jobId, { rootDir });
    const completedFacts = await fetchFactsForIntent(
      "research_analysis",
      {},
      { jobId: job.jobId },
      viewer,
    );
    expect(completedFacts.find((fact) => fact.labelKo === "선택 탐색 실행 상태")?.value)
      .toBe("완료");

    const mismatchedFacts = await fetchFactsForIntent(
      "research_analysis",
      {},
      { jobId: "search_not_owned_by_actor" },
      viewer,
    );
    expect(mismatchedFacts.find((fact) => fact.labelKo === "선택 탐색 실행 상태")?.value)
      .toBe("확인 불가");
  });

  it("uses only an owner-visible requested job for the AI workspace activity identity", async () => {
    const owned = await createOwnedJob(ownerA, "A");
    const other = await createOwnedJob(ownerB, "B");

    const workspace = await buildResearchWorkspaceSummary({
      context: { jobId: other.jobId },
      viewer: { userId: ownerA.userId!, role: ownerA.userRole! },
    });

    expect(workspace.searchJobId).toBe(owned.jobId);
    expect(workspace.searchJobId).not.toBe(other.jobId);
  });

  it("records the authenticated owner on both top and single result promotion", async () => {
    const job = await createOwnedJob(ownerA, "A");
    const topSpy = vi.spyOn(resultsSummary, "promoteTopResearchResults").mockReturnValue({
      summary: {} as ReturnType<typeof resultsSummary.buildResearchResultsSummary>,
      promoted: [],
    });
    const singleSpy = vi.spyOn(resultsSummary, "registerTrialForBacktest").mockReturnValue({
      result: {
        strategyId: "demo_strategy_promoted_fixture",
        strategyName: "promoted fixture",
        paramsHash: "params",
        strategyHash: "strategy",
        sourceParamsHash: "params",
        alreadyExists: false,
      } as never,
      clusterId: null,
      backtestHref: "/backtest",
      summary: {} as ReturnType<typeof resultsSummary.buildResearchResultsSummary>,
    });

    await handleResultsPromote({ jobId: job.jobId, mode: "top" }, ownerA);
    await handleResultsPromote({ jobId: job.jobId, iteration: 1 }, ownerA);

    expect(topSpy).toHaveBeenCalledWith(job.jobId, { limit: 10, ownerUserId: ownerA.userId });
    expect(singleSpy).toHaveBeenCalledWith(job.jobId, 1, undefined, ownerA.userId);
  });

  it("resolves a numbered candidate against the fresh owner-scoped Top-10 before registration", async () => {
    const job = await createOwnedJob(ownerA, "A");
    vi.spyOn(searchJobStore, "getSearchTrial").mockReturnValue({
      jobId: job.jobId,
      iteration: 42,
      paramsHash: "selected-params-hash",
    } as never);
    vi.spyOn(resultsSummary, "buildResearchResultsSummary").mockReturnValue({
      top10: [
        {} as ReturnType<typeof resultsSummary.buildResearchResultsSummary>["top10"][number],
        {
          sourceResearchJobId: job.jobId,
          iteration: 42,
          paramsHash: "selected-params-hash",
        } as ReturnType<typeof resultsSummary.buildResearchResultsSummary>["top10"][number],
      ],
    } as ReturnType<typeof resultsSummary.buildResearchResultsSummary>);
    const singleSpy = vi.spyOn(resultsSummary, "registerTrialForBacktest").mockReturnValue({
      result: {
        strategyId: "demo_strategy_selected_fixture",
        strategyName: "selected fixture",
        paramsHash: "selected-params-hash",
        strategyHash: "strategy-hash",
        sourceParamsHash: "selected-params-hash",
        alreadyExists: false,
      } as never,
      clusterId: null,
      backtestHref: "/backtest",
      summary: {} as ReturnType<typeof resultsSummary.buildResearchResultsSummary>,
    });

    const result = await handleResultsPromote({
      jobId: job.jobId,
      mode: "single",
      candidateRank: 2,
      expectedIteration: 42,
      expectedParamsHash: "selected-params-hash",
    }, ownerA);

    expect(singleSpy).toHaveBeenCalledWith(job.jobId, 42, undefined, ownerA.userId);
    expect(result).toMatchObject({ mode: "single", candidateRank: 2, iteration: 42 });
  });

  it("rejects a numbered promotion if the report candidate identity changed after approval", async () => {
    const job = await createOwnedJob(ownerA, "A");
    vi.spyOn(searchJobStore, "getSearchTrial").mockReturnValue({
      jobId: job.jobId,
      iteration: 42,
      paramsHash: "approved-candidate-params-hash",
    } as never);
    vi.spyOn(resultsSummary, "buildResearchResultsSummary").mockReturnValue({
      top10: [
        {} as ReturnType<typeof resultsSummary.buildResearchResultsSummary>["top10"][number],
        {
          sourceResearchJobId: job.jobId,
          iteration: 99,
          paramsHash: "new-candidate-params-hash",
        } as ReturnType<typeof resultsSummary.buildResearchResultsSummary>["top10"][number],
      ],
    } as ReturnType<typeof resultsSummary.buildResearchResultsSummary>);
    const registerSpy = vi.spyOn(resultsSummary, "registerTrialForBacktest").mockReturnValue({
      result: {
        strategyId: "demo_strategy_changed_candidate_fixture",
        strategyName: "changed candidate fixture",
        paramsHash: "new-candidate-params-hash",
        strategyHash: "new-strategy-hash",
        sourceParamsHash: "new-candidate-params-hash",
        alreadyExists: false,
      } as never,
      clusterId: null,
      backtestHref: "/backtest",
      summary: {} as ReturnType<typeof resultsSummary.buildResearchResultsSummary>,
    });

    await expect(handleResultsPromote({
      jobId: job.jobId,
      mode: "single",
      candidateRank: 2,
      expectedIteration: 42,
      expectedParamsHash: "approved-candidate-params-hash",
    }, ownerA)).rejects.toThrow("PROMOTION_CANDIDATE_CHANGED_SINCE_APPROVAL");

    expect(registerSpy).not.toHaveBeenCalled();
  });

  it("fails closed when an approved Backtest handoff candidate no longer passes Search gates", async () => {
    const job = await createOwnedJob(ownerA, "A");
    vi.spyOn(searchJobStore, "getSearchTrial").mockReturnValue({
      jobId: job.jobId,
      iteration: 42,
      paramsHash: "selected-params-hash",
      passed: false,
    } as never);
    vi.spyOn(resultsSummary, "buildResearchResultsSummary").mockReturnValue({
      top10: [{
        sourceResearchJobId: job.jobId,
        iteration: 42,
        paramsHash: "selected-params-hash",
        finalRecommendable: false,
      } as ReturnType<typeof resultsSummary.buildResearchResultsSummary>["top10"][number]],
    } as ReturnType<typeof resultsSummary.buildResearchResultsSummary>);
    const registerSpy = vi.spyOn(resultsSummary, "registerTrialForBacktest");

    await expect(handleResultsPromote({
      jobId: job.jobId,
      mode: "single",
      candidateRank: 1,
      expectedIteration: 42,
      expectedParamsHash: "selected-params-hash",
      requireQualified: true,
    }, ownerA)).rejects.toThrow("PROMOTION_CANDIDATE_NOT_QUALIFIED");

    expect(registerSpy).not.toHaveBeenCalled();
  });

  it("allows a Search-gate-passed candidate to register for canonical Backtest before final recommendation eligibility", async () => {
    const job = await createOwnedJob(ownerA, "A");
    vi.spyOn(searchJobStore, "getSearchTrial").mockReturnValue({
      jobId: job.jobId,
      iteration: 42,
      paramsHash: "selected-params-hash",
      passed: true,
    } as never);
    vi.spyOn(resultsSummary, "buildResearchResultsSummary").mockReturnValue({
      top10: [{
        sourceResearchJobId: job.jobId,
        iteration: 42,
        paramsHash: "selected-params-hash",
        finalRecommendable: false,
      } as ReturnType<typeof resultsSummary.buildResearchResultsSummary>["top10"][number]],
    } as ReturnType<typeof resultsSummary.buildResearchResultsSummary>);
    const registerSpy = vi.spyOn(resultsSummary, "registerTrialForBacktest").mockReturnValue({
      result: {
        strategyId: "demo_strategy_search_gate_fixture",
        strategyName: "search gate fixture",
        paramsHash: "selected-params-hash",
        strategyHash: "strategy-hash",
        sourceParamsHash: "selected-params-hash",
        alreadyExists: false,
      } as never,
      clusterId: null,
      backtestHref: "/backtest",
      summary: {} as ReturnType<typeof resultsSummary.buildResearchResultsSummary>,
    });

    const result = await handleResultsPromote({
      jobId: job.jobId,
      mode: "single",
      candidateRank: 1,
      expectedIteration: 42,
      expectedParamsHash: "selected-params-hash",
      requireQualified: true,
    }, ownerA);

    expect(registerSpy).toHaveBeenCalledWith(job.jobId, 42, undefined, ownerA.userId);
    expect(result).toMatchObject({
      mode: "single",
      candidateRank: 1,
      iteration: 42,
      strategyId: "demo_strategy_search_gate_fixture",
    });
  });

  it("fails closed for an unavailable or ambiguous numbered candidate selector", async () => {
    const job = await createOwnedJob(ownerA, "A");
    vi.spyOn(resultsSummary, "buildResearchResultsSummary").mockReturnValue({
      top10: [],
    } as unknown as ReturnType<typeof resultsSummary.buildResearchResultsSummary>);
    const singleSpy = vi.spyOn(resultsSummary, "registerTrialForBacktest");
    const topSpy = vi.spyOn(resultsSummary, "promoteTopResearchResults");

    await expect(handleResultsPromote({
      jobId: job.jobId,
      mode: "single",
      candidateRank: 2,
    }, ownerA)).rejects.toThrow("PROMOTION_CANDIDATE_RANK_NOT_FOUND");
    await expect(handleResultsPromote({
      jobId: job.jobId,
      mode: "top",
      candidateRank: 2,
    }, ownerA)).rejects.toThrow("PROMOTION_CANDIDATE_SELECTOR_AMBIGUOUS");

    expect(singleSpy).not.toHaveBeenCalled();
    expect(topSpy).not.toHaveBeenCalled();
  });
});
