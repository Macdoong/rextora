import { beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  search: vi.fn(),
  strategies: vi.fn(),
  backtests: vi.fn(),
  paper: vi.fn(),
  firstRun: vi.fn(),
}));

vi.mock("../src/lib/rextora/agent/agentDataFetcher", async () => {
  const actual = await vi.importActual<typeof import("../src/lib/rextora/agent/agentDataFetcher")>(
    "../src/lib/rextora/agent/agentDataFetcher",
  );
  return {
    ...actual,
    fetchSearchStatusFacts: reads.search,
    fetchStrategyFacts: reads.strategies,
    fetchBacktestFacts: reads.backtests,
    fetchPaperStartFacts: reads.paper,
    fetchFirstRunFacts: reads.firstRun,
  };
});

import { buildResearchWorkspaceSummary } from "../src/lib/rextora/agent/researchWorkspace";

describe("research workspace partial evidence availability", () => {
  beforeEach(() => {
    reads.search.mockResolvedValue([{
      labelKo: "최근 작업 ID",
      value: "owned-search-job",
      source: "strategy_search_jobs",
      fetchedAt: "2026-10-16T00:00:00.000Z",
    }]);
    reads.strategies.mockResolvedValue([]);
    reads.backtests.mockResolvedValue([]);
    reads.paper.mockResolvedValue([]);
    reads.firstRun.mockResolvedValue([]);
  });

  it("retains successful owner-visible evidence when an unrelated source read fails", async () => {
    reads.backtests.mockRejectedValue(new Error("isolated backtest-store failure"));

    const summary = await buildResearchWorkspaceSummary();

    expect(summary.searchJobId).toBe("owned-search-job");
    expect(summary.evidenceAvailable).toBe(true);
    expect(summary.evidenceReadStatus).toBe("partial");
    expect(summary.evidenceNoteKo).toContain("일부 저장 근거");
  });

  it("distinguishes unreadable evidence stores from an empty verified-evidence result", async () => {
    reads.search.mockRejectedValue(new Error("isolated search-store failure"));
    reads.strategies.mockRejectedValue(new Error("isolated strategy-store failure"));
    reads.backtests.mockRejectedValue(new Error("isolated backtest-store failure"));
    reads.paper.mockRejectedValue(new Error("isolated paper-store failure"));

    const summary = await buildResearchWorkspaceSummary();

    expect(summary.evidenceAvailable).toBe(false);
    expect(summary.evidenceReadStatus).toBe("unavailable");
    expect(summary.evidenceNoteKo).toContain("저장 근거를 읽지 못했습니다");
    expect(summary.evidenceNoteKo).not.toBe("검증된 증거가 없습니다.");
  });

  it("does not turn the first-run UNAVAILABLE status into a Search recommendation", async () => {
    reads.search.mockResolvedValue([
      { labelKo: "전체 탐색 작업", value: "0개", source: "strategy_search_jobs", fetchedAt: "2026-10-21T00:00:00.000Z" },
      { labelKo: "실행 중", value: "0개", source: "strategy_search_jobs", fetchedAt: "2026-10-21T00:00:00.000Z" },
      { labelKo: "완료됨", value: "0개", source: "strategy_search_jobs", fetchedAt: "2026-10-21T00:00:00.000Z" },
    ]);
    reads.firstRun.mockResolvedValue([
      { labelKo: "최초 실행 모드", value: "UNAVAILABLE", source: "system_status", fetchedAt: "2026-10-21T00:00:00.000Z" },
    ]);

    const summary = await buildResearchWorkspaceSummary();

    expect(summary.stage).toBe("unknown");
    expect(summary.evidenceReadStatus).toBe("unavailable");
    expect(summary.evidenceNoteKo).toContain("비어 있는지 판단할 수 없");
    expect(summary.plan.summaryKo).toContain("비어 있다고 판단하지 않았습니다");
    expect(summary.plan.proposedAction.actionType).toBe("navigate");
    expect(summary.plan.proposedAction.targetRoute).toBe("/ai-desk");
    expect(summary.plan.proposedAction.requiresApproval).toBe(false);
  });

  it("requests strict read failures so fetcher fallbacks cannot masquerade as empty stores", async () => {
    const failedRead = () => Promise.reject(new Error("isolated store read failure"));
    reads.search.mockImplementation((_viewer, _jobId, options) =>
      options?.propagateReadErrors ? failedRead() : Promise.resolve([]),
    );
    reads.strategies.mockImplementation((_hint, _viewer, options) =>
      options?.propagateReadErrors ? failedRead() : Promise.resolve([]),
    );
    reads.backtests.mockImplementation((_symbol, _viewer, options) =>
      options?.propagateReadErrors ? failedRead() : Promise.resolve([]),
    );
    reads.paper.mockImplementation((_context, _viewer, options) =>
      options?.propagateReadErrors ? failedRead() : Promise.resolve([]),
    );
    reads.firstRun.mockImplementation((_intent, options) =>
      options?.propagateReadErrors ? failedRead() : Promise.resolve([]),
    );

    const summary = await buildResearchWorkspaceSummary();

    expect(summary.evidenceAvailable).toBe(false);
    expect(summary.evidenceReadStatus).toBe("unavailable");
    expect(summary.evidenceNoteKo).toContain("저장 근거를 읽지 못했습니다");
  });

  it("does not classify application-guidance failures as research-evidence failures", async () => {
    reads.search.mockResolvedValue([]);
    reads.firstRun.mockRejectedValue(new Error("isolated first-run-status failure"));

    const summary = await buildResearchWorkspaceSummary();

    expect(summary.evidenceAvailable).toBe(false);
    expect(summary.evidenceReadStatus).toBe("empty");
    expect(summary.evidenceNoteKo).toBe("검증된 증거가 없습니다.");
  });

  it("surfaces the selected persisted Search state in the workspace activity summary", async () => {
    reads.search.mockResolvedValue([
      {
        labelKo: "최근 작업 ID",
        value: "newer-job",
        source: "strategy_search_jobs",
        fetchedAt: "2026-10-16T00:00:00.000Z",
      },
      {
        labelKo: "최근 작업 상태",
        value: "취소 요청 중",
        source: "strategy_search_jobs",
        fetchedAt: "2026-10-16T00:00:00.000Z",
      },
      {
        labelKo: "선택 작업 ID",
        value: "selected-job",
        source: "strategy_search_jobs",
        fetchedAt: "2026-10-16T00:00:00.000Z",
      },
      {
        labelKo: "선택 작업 상태",
        value: "일시 정지",
        source: "strategy_search_jobs",
        fetchedAt: "2026-10-16T00:00:00.000Z",
      },
    ]);

    const summary = await buildResearchWorkspaceSummary();

    expect(summary.searchJobId).toBe("selected-job");
    expect(summary.jobsKo).toContain("선택 탐색 일시 정지");
    expect(summary.jobsKo).not.toContain("취소 요청 중");
  });

  it("uses the selected failed Search stage instead of unrelated aggregate completion history", async () => {
    reads.search.mockResolvedValue([
      { labelKo: "완료됨", value: "1개", source: "strategy_search_jobs", fetchedAt: "2026-10-16T00:00:00.000Z" },
      { labelKo: "실패", value: "1개", source: "strategy_search_jobs", fetchedAt: "2026-10-16T00:00:00.000Z" },
      { labelKo: "선택 작업 ID", value: "selected-failed-job", source: "strategy_search_jobs", fetchedAt: "2026-10-16T00:00:00.000Z" },
      { labelKo: "선택 작업 상태", value: "실패", source: "strategy_search_jobs", fetchedAt: "2026-10-16T00:00:00.000Z" },
    ]);

    const summary = await buildResearchWorkspaceSummary();

    expect(summary.searchJobId).toBe("selected-failed-job");
    expect(summary.stage).toBe("search_failed");
    expect(summary.stageLabelKo).toBe("탐색 실패 검토");
    expect(summary.nextMilestoneKo).toBe("실패 원인 확인");
  });

  it("requests task-linked Backtest evidence instead of an unrelated recent run", async () => {
    const viewer = { userId: "owner", role: "operator" as const };
    reads.backtests.mockResolvedValue([{
      labelKo: "선택 완료 백테스트 ID",
      value: "bt_task_linked_run",
      source: "backtest_store",
      fetchedAt: "2026-10-25T00:00:00.000Z",
    }]);

    const summary = await buildResearchWorkspaceSummary({
      context: { runId: "bt_task_linked_run" },
      viewer,
    });

    expect(reads.backtests).toHaveBeenCalledWith(
      undefined,
      viewer,
      expect.objectContaining({
        requestedRunId: "bt_task_linked_run",
        propagateReadErrors: true,
      }),
    );
    expect(summary.completedBacktestRunId).toBe("bt_task_linked_run");
  });
});
