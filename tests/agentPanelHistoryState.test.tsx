// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  fetchAgentSessions: vi.fn(),
  listStrategySearchJobs: vi.fn(),
  getStrategySearchJob: vi.fn(),
  session: {
    turns: [],
    isThinking: false,
    sessionHydrated: true,
    sessionHydrationError: false,
    sessionRecoveryRequired: false,
    sessionSwitchRecoveryRequired: false,
    retrySessionHydration: vi.fn(),
    sessionPersistenceError: false,
    retrySessionPersistence: vi.fn(async () => true),
    activeSessionId: "agent_current",
    sendQuery: vi.fn(),
    stopResponse: vi.fn(),
    clearSession: vi.fn(),
    switchSession: vi.fn(),
    cancelPendingPlan: vi.fn(),
    resumeWhereLeftOff: vi.fn(),
    pinnedObjective: null,
    workspace: null,
    pendingProposedAction: null as unknown,
    missionTimeline: null,
    canResume: false,
    entityMemory: null,
    providerSelection: "local",
    setProviderSelection: vi.fn(),
  },
}));

vi.mock("../components/rextora/agent/agentSessionSync", () => ({
  fetchAgentSessions: mocks.fetchAgentSessions,
}));
vi.mock("../components/rextora/strategySearch/apiClient", () => ({
  listStrategySearchJobs: mocks.listStrategySearchJobs,
  getStrategySearchJob: mocks.getStrategySearchJob,
}));
vi.mock("../components/rextora/agent/AgentSessionProvider", () => ({
  useSharedAgentSession: () => mocks.session,
}));
vi.mock("../components/rextora/agent/GlobalAgentPresentationContext", () => ({
  useGlobalAgentPresentation: () => ({ open: false }),
}));
vi.mock("../components/rextora/agent/AgentInput", () => ({ AgentInput: () => null }));
vi.mock("../components/rextora/agent/AgentSuggestions", () => ({ AgentSuggestions: () => null }));
vi.mock("../components/rextora/agent/AgentMessage", () => ({ AgentMessage: () => null }));
vi.mock("../components/rextora/agent/AgentWorkspacePanel", () => ({
  AgentWorkspacePanel: () => <div data-testid="agent-workspace-panel">Persisted engine status</div>,
}));
vi.mock("../components/rextora/agent/AgentResearchJobReport", () => ({
  AgentResearchJobReport: ({ jobId }: { jobId: string }) => <div data-testid="mock-selected-research-activity">{jobId}</div>,
}));
vi.mock("../components/rextora/agent/ApprovalCenter", () => ({
  ApprovalCenter: ({ pendingAction, pendingPlan }: { pendingAction: unknown; pendingPlan: unknown }) =>
    pendingAction || pendingPlan
      ? <div data-testid="mock-pending-approval" />
      : <div data-testid="mock-empty-approval" />,
}));
vi.mock("../components/rextora/agent/AgentModelSelector", () => ({ AgentModelSelector: () => null }));

import { AgentPanel } from "../components/rextora/agent/AgentPanel";

afterEach(() => cleanup());
beforeEach(() => {
  mocks.fetchAgentSessions.mockReset();
  mocks.fetchAgentSessions.mockResolvedValue({
    ok: true,
    sessions: [],
    pagination: { hasMore: false, nextCursor: null },
  });
  mocks.listStrategySearchJobs.mockReset();
  mocks.listStrategySearchJobs.mockResolvedValue([]);
  mocks.getStrategySearchJob.mockReset();
  mocks.session.sessionHydrated = true;
  mocks.session.sessionHydrationError = false;
  mocks.session.sessionRecoveryRequired = false;
  mocks.session.sessionSwitchRecoveryRequired = false;
  mocks.session.retrySessionHydration.mockReset();
  mocks.session.sessionPersistenceError = false;
  mocks.session.retrySessionPersistence.mockReset();
  mocks.session.retrySessionPersistence.mockResolvedValue(true);
  mocks.session.pendingProposedAction = null;
});

describe("AI Desk saved conversation history states", () => {
  it("opens the exact owner-authorized research job when linked from a saved report", async () => {
    const jobId = "search_682251f1-5eba-189f-ea7c-39e3516d48f5";
    mocks.listStrategySearchJobs.mockResolvedValue([]);
    mocks.getStrategySearchJob.mockResolvedValue({
      id: jobId,
      status: "completed",
      createdAt: "2026-10-22T00:00:00.000Z",
      updatedAt: "2026-10-22T00:00:00.000Z",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      searchName: "저장 연구",
    });

    render(<AgentPanel variant="workspace" shared initialResearchJobId={jobId} />);

    const report = await screen.findByTestId("mock-selected-research-activity");
    expect(report.textContent).toBe(jobId);
    expect(mocks.getStrategySearchJob).toHaveBeenCalledWith(jobId);
    expect(screen.getByTestId("agent-research-history-selected")).toBeTruthy();
    expect(screen.getByTestId("agent-research-history-item").getAttribute("data-job-id")).toBe(jobId);
  });

  it("does not turn an owner lookup denial into an empty research store", async () => {
    const jobId = "search_682251f1-5eba-189f-ea7c-39e3516d48f5";
    mocks.listStrategySearchJobs.mockResolvedValue([]);
    mocks.getStrategySearchJob.mockRejectedValue(new Error("JOB_NOT_FOUND"));

    render(<AgentPanel variant="workspace" shared initialResearchJobId={jobId} />);

    expect(await screen.findByTestId("agent-research-job-lookup-unavailable")).toBeTruthy();
    expect(screen.queryByTestId("agent-research-history-empty")).toBeNull();
    expect(screen.queryByTestId("mock-selected-research-activity")).toBeNull();
  });

  it("paginates saved research jobs and deduplicates overlap between pages", async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      id: `search_page_${index}`,
      status: "completed",
      createdAt: `2026-10-${String(index + 1).padStart(2, "0")}T00:00:00.000Z`,
      updatedAt: "2026-10-22T00:00:00.000Z",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      searchName: `저장 탐색 ${index}`,
      evaluatedCount: index,
      gatePassedCount: 0,
    }));
    const lastPage = [firstPage[19], {
      id: "search_page_20",
      status: "completed",
      createdAt: "2026-10-22T00:00:00.000Z",
      updatedAt: "2026-10-22T00:00:00.000Z",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      searchName: "저장 탐색 20",
      evaluatedCount: 20,
      gatePassedCount: 0,
    }];
    mocks.listStrategySearchJobs.mockResolvedValueOnce(firstPage).mockResolvedValueOnce(lastPage);

    render(<AgentPanel variant="workspace" shared />);
    fireEvent.click(screen.getByTestId("agent-conversation-history"));
    const history = await screen.findByTestId("agent-research-history");
    expect(await within(history).findAllByTestId("agent-research-history-item")).toHaveLength(20);
    fireEvent.click(within(history).getByTestId("agent-research-history-load-more"));

    await waitFor(() => expect(within(history).getAllByTestId("agent-research-history-item")).toHaveLength(21));
    expect(mocks.listStrategySearchJobs).toHaveBeenNthCalledWith(2, {
      limit: 20,
      before: { createdAt: firstPage[19].createdAt, id: firstPage[19].id },
    });
    expect(within(history).getByText("저장 탐색 20")).toBeTruthy();
    expect(within(history).getAllByText("저장 탐색 19")).toHaveLength(1);
    expect(within(history).queryByTestId("agent-research-history-load-more")).toBeNull();
  });

  it("allows retrying a failed next page without losing the first page", async () => {
    const firstPage = Array.from({ length: 20 }, (_, index) => ({
      id: `search_retry_${index}`,
      status: "completed",
      createdAt: "2026-10-22T00:00:00.000Z",
      updatedAt: "2026-10-22T00:00:00.000Z",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      searchName: `재시도 탐색 ${index}`,
      evaluatedCount: 0,
      gatePassedCount: 0,
    }));
    mocks.listStrategySearchJobs
      .mockResolvedValueOnce(firstPage)
      .mockRejectedValueOnce(new Error("offline"))
      .mockResolvedValueOnce([{
        id: "search_retry_20",
        status: "completed",
        createdAt: "2026-10-22T00:00:00.000Z",
        updatedAt: "2026-10-22T00:00:00.000Z",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        searchName: "재시도 탐색 20",
        evaluatedCount: 0,
        gatePassedCount: 0,
      }]);

    render(<AgentPanel variant="workspace" shared />);
    fireEvent.click(screen.getByTestId("agent-conversation-history"));
    const history = await screen.findByTestId("agent-research-history");
    expect(await within(history).findAllByTestId("agent-research-history-item")).toHaveLength(20);
    fireEvent.click(within(history).getByTestId("agent-research-history-load-more"));
    expect(await within(history).findByRole("alert")).toBeTruthy();
    expect(within(history).getAllByTestId("agent-research-history-item")).toHaveLength(20);
    fireEvent.click(within(history).getByTestId("agent-research-history-more-retry"));
    await waitFor(() => expect(within(history).getAllByTestId("agent-research-history-item")).toHaveLength(21));
    expect(mocks.listStrategySearchJobs).toHaveBeenNthCalledWith(3, {
      limit: 20,
      before: { createdAt: firstPage[19].createdAt, id: firstPage[19].id },
    });
  });

  it("loads owner-visible research jobs and opens persisted activity without inventing metrics", async () => {
    const jobId = "search_owner_visible_01";
    mocks.listStrategySearchJobs.mockResolvedValue([{
      id: jobId,
      status: "completed",
      createdAt: "2026-10-21T00:00:00.000Z",
      updatedAt: "2026-10-22T00:00:00.000Z",
      startedAt: "2026-10-21T00:00:01.000Z",
      finishedAt: "2026-10-22T00:00:00.000Z",
      analysisStartUtc: null,
      analysisEndUtc: null,
      maxIterations: 20,
      completedIterations: 20,
      nextIteration: 21,
      progressRatio: 1,
      statistics: { generated: 20, evaluated: 18, passed: 3, failed: 15, stressPassed: 0, jitterPassed: 0, duplicates: 2, errors: 0, bestScore: null, averageScore: null, elapsedMs: 20_000, remainingEstimateMs: null },
      bestScore: null,
      bestCandidateHash: null,
      bestPassedCandidateHash: null,
      failureMessage: null,
      executionActive: false,
      searchVersion: "test",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      seed: 1,
      searchSpaceExhausted: false,
      searchName: "BTC momentum review",
      evaluatedCount: 18,
      gatePassedCount: 3,
    }]);
    mocks.fetchAgentSessions.mockResolvedValue({
      ok: true,
      sessions: [{
        sessionId: "agent_research_conversation",
        createdAt: "2026-10-21T00:00:00.000Z",
        updatedAt: "2026-10-22T00:00:00.000Z",
        turnCount: 4,
        title: "BTC 연구 대화",
        researchJobIds: [jobId],
      }],
      pagination: { hasMore: false, nextCursor: null },
    });
    mocks.session.switchSession.mockResolvedValue(true);

    render(<AgentPanel variant="workspace" shared />);
    fireEvent.click(screen.getByTestId("agent-conversation-history"));

    const researchHistory = await screen.findByTestId("agent-research-history");
    const item = await within(researchHistory).findByTestId("agent-research-history-item");
    expect(item.textContent).toContain("BTC momentum review");
    expect(item.textContent).toContain("정상 완료");
    expect(item.textContent).toContain("평가 18 · 조건 통과 3");
    expect(item.textContent).not.toMatch(/수익률|MDD|승률|점수|우승/);
    expect(mocks.listStrategySearchJobs).toHaveBeenCalledWith({ limit: 20 });

    fireEvent.click(item);
    expect(item.getAttribute("aria-pressed")).toBe("true");
    expect(screen.getByTestId("mock-selected-research-activity").textContent).toBe(jobId);
    const openConversation = screen.getByTestId("agent-research-history-open-conversation");
    expect(openConversation.textContent).toContain("BTC 연구 대화");
    fireEvent.click(openConversation);
    await waitFor(() => expect(mocks.session.switchSession).toHaveBeenCalledWith("agent_research_conversation"));
  });

  it("lets a selected research job search one older conversation page for its linked session", async () => {
    const jobId = "search_older_conversation_01";
    mocks.listStrategySearchJobs.mockResolvedValue([{
      id: jobId,
      status: "completed",
      createdAt: "2026-10-21T00:00:00.000Z",
      updatedAt: "2026-10-22T00:00:00.000Z",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      searchName: "이전 대화 연결 탐색",
      evaluatedCount: 1,
      gatePassedCount: 0,
    }]);
    mocks.fetchAgentSessions
      .mockResolvedValueOnce({
        ok: true,
        sessions: [],
        pagination: { hasMore: true, nextCursor: "agent_history_cursor" },
      })
      .mockResolvedValueOnce({
        ok: true,
        sessions: [],
        pagination: { hasMore: true, nextCursor: "agent_history_cursor_2" },
      })
      .mockResolvedValueOnce({
        ok: true,
        sessions: [{
          sessionId: "agent_older_research_conversation",
          createdAt: "2026-10-20T00:00:00.000Z",
          updatedAt: "2026-10-20T00:00:00.000Z",
          turnCount: 3,
          title: "이전 BTC 연구 대화",
          researchJobIds: [jobId],
        }],
        pagination: { hasMore: false, nextCursor: null },
      });
    mocks.session.switchSession.mockResolvedValue(true);

    render(<AgentPanel variant="workspace" shared />);
    fireEvent.click(screen.getByTestId("agent-conversation-history"));
    const researchHistory = await screen.findByTestId("agent-research-history");
    fireEvent.click(await within(researchHistory).findByTestId("agent-research-history-item"));

    const findOlder = await within(researchHistory).findByTestId("agent-research-history-find-conversation");
    fireEvent.click(findOlder);
    const openConversation = await within(researchHistory).findByTestId("agent-research-history-open-conversation");
    expect(openConversation.textContent).toContain("이전 BTC 연구 대화");
    expect(mocks.fetchAgentSessions).toHaveBeenNthCalledWith(2, "agent_history_cursor");
    expect(mocks.fetchAgentSessions).toHaveBeenNthCalledWith(3, "agent_history_cursor_2");

    fireEvent.click(openConversation);
    await waitFor(() => expect(mocks.session.switchSession).toHaveBeenCalledWith("agent_older_research_conversation"));
  });

  it("explains when an opened saved conversation is inconsistent and preserves current conversation", async () => {
    mocks.fetchAgentSessions.mockResolvedValue({
      ok: true,
      sessions: [{
        sessionId: "agent_inconsistent_saved",
        createdAt: "2026-10-20T00:00:00.000Z",
        updatedAt: "2026-10-20T00:00:00.000Z",
        turnCount: 2,
        title: "확인이 필요한 저장 대화",
      }],
      pagination: { hasMore: false, nextCursor: null },
    });
    mocks.session.switchSession.mockImplementation(async () => {
      mocks.session.sessionSwitchRecoveryRequired = true;
      return false;
    });

    render(<AgentPanel variant="workspace" shared />);
    fireEvent.click(screen.getByTestId("agent-conversation-history"));
    fireEvent.click(await screen.findByText("확인이 필요한 저장 대화"));

    const alert = await screen.findByTestId("agent-session-switch-error");
    expect(alert.textContent).toContain("일치하지 않아 열지 않았습니다");
    expect(alert.textContent).toContain("관리자 확인이 필요합니다");
    expect(screen.queryByRole("button", { name: "다시 시도" })).toBeNull();
    expect(mocks.session.activeSessionId).toBe("agent_current");
  });

  it("states clearly when no loaded conversation is linked to the selected research job", async () => {
    mocks.listStrategySearchJobs.mockResolvedValue([{
      id: "search_without_loaded_conversation",
      status: "completed",
      createdAt: "2026-10-21T00:00:00.000Z",
      updatedAt: "2026-10-22T00:00:00.000Z",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      searchName: "대화 연결 확인",
      evaluatedCount: 0,
      gatePassedCount: 0,
    }]);
    mocks.fetchAgentSessions.mockResolvedValue({
      ok: true,
      sessions: [],
      pagination: { hasMore: false, nextCursor: null },
    });

    render(<AgentPanel variant="workspace" shared />);
    fireEvent.click(screen.getByTestId("agent-conversation-history"));
    const item = await within(await screen.findByTestId("agent-research-history")).findByTestId("agent-research-history-item");
    fireEvent.click(item);

    expect(await screen.findByTestId("agent-research-history-conversation-not-found")).toBeTruthy();
    expect(screen.queryByTestId("agent-research-history-find-conversation")).toBeNull();
    expect(mocks.fetchAgentSessions).toHaveBeenCalledOnce();
  });

  it("does not label a failed research-history read as an empty store", async () => {
    mocks.listStrategySearchJobs.mockRejectedValue(new Error("offline"));
    render(<AgentPanel variant="workspace" shared />);
    fireEvent.click(screen.getByTestId("agent-conversation-history"));

    expect((await screen.findByRole("alert")).textContent).toContain("탐색 기록을 불러오지 못했습니다");
    expect(screen.queryByTestId("agent-research-history-empty")).toBeNull();
  });

  it("loads saved research conversations when the collapsible history drawer is opened", async () => {
    mocks.fetchAgentSessions.mockResolvedValue({
      ok: true,
      sessions: [{
        sessionId: "agent_saved_research",
        createdAt: "2026-10-21T00:00:00.000Z",
        updatedAt: "2026-10-22T00:00:00.000Z",
        turnCount: 4,
        title: "BTC 연구 진행",
      }],
      pagination: { hasMore: false, nextCursor: null },
    });

    render(<AgentPanel variant="workspace" shared />);

    expect(screen.getByTestId("agent-conversation-history").getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByRole("region", { name: "저장된 대화 목록" })).toBeNull();

    fireEvent.click(screen.getByTestId("agent-conversation-history"));
    expect(await screen.findByRole("region", { name: "저장된 대화 목록" })).toBeTruthy();
    expect(screen.getByTestId("agent-conversation-history").getAttribute("aria-expanded")).toBe("true");
    expect(await screen.findByText("BTC 연구 진행")).toBeTruthy();
    expect(mocks.fetchAgentSessions).toHaveBeenCalledOnce();

    cleanup();
    render(<AgentPanel variant="mobile-sheet" shared />);
    expect(screen.queryByRole("region", { name: "저장된 대화 목록" })).toBeNull();
  });

  it("keeps the workspace inspector collapsed by default on AI Desk and toggles open on demand", () => {
    render(<AgentPanel variant="workspace" shared />);

    const toggle = screen.getByTestId("agent-details-toggle");
    const detailsId = toggle.getAttribute("aria-controls");
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(detailsId).toBeTruthy();
    expect(screen.queryByTestId("agent-workspace-panel")).toBeNull();

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("true");
    expect(document.getElementById(detailsId!)).toBeTruthy();
    expect(screen.getByTestId("agent-workspace-panel").textContent).toContain("Persisted engine status");

    fireEvent.click(toggle);
    expect(toggle.getAttribute("aria-expanded")).toBe("false");
    expect(screen.queryByTestId("agent-workspace-panel")).toBeNull();

    cleanup();
    render(<AgentPanel variant="mobile-sheet" shared />);
    expect(screen.getByTestId("agent-details-toggle").getAttribute("aria-expanded")).toBe("false");
  });

  it("keeps mobile conversation in front without fetching closed history", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: false }));
    try {
      render(<AgentPanel variant="workspace" shared />);
      expect(screen.getByTestId("agent-details-toggle").getAttribute("aria-expanded")).toBe("false");
      expect(screen.getByTestId("agent-conversation-history").getAttribute("aria-expanded")).toBe("false");
      expect(mocks.fetchAgentSessions).not.toHaveBeenCalled();
    } finally {
      vi.unstubAllGlobals();
    }
  });

  it("announces while saved conversations are loading", async () => {
    let resolveHistory!: (result: { ok: true; sessions: [] }) => void;
    mocks.fetchAgentSessions.mockReturnValue(new Promise((resolve) => {
      resolveHistory = resolve;
    }));
    render(<AgentPanel variant="workspace" shared />);

    const historyButton = screen.getByTestId("agent-conversation-history");
    fireEvent.click(historyButton);

    expect(historyButton.getAttribute("aria-busy")).toBe("true");
    expect(screen.getByTestId("agent-history-loading-status").textContent)
      .toContain("저장된 대화를 불러오는 중입니다");

    resolveHistory({ ok: true, sessions: [] });
    await waitFor(() => expect(historyButton.getAttribute("aria-busy")).toBe("false"));
    expect(screen.getByText("저장된 대화가 없습니다.")).toBeTruthy();
  });

  it("shows a retrieval error instead of claiming history is empty", async () => {
    mocks.fetchAgentSessions.mockResolvedValue({ ok: false });
    render(<AgentPanel variant="workspace" shared />);

    fireEvent.click(screen.getByTestId("agent-conversation-history"));

    expect((await screen.findByRole("alert")).textContent).toContain("대화 기록을 불러오지 못했습니다");
    expect(screen.queryByText("저장된 대화가 없습니다.")).toBeNull();
    expect(screen.getByRole("button", { name: "다시 시도" })).toBeTruthy();
  });

  it("shows the empty state only after a successful empty response", async () => {
    mocks.fetchAgentSessions.mockResolvedValue({ ok: true, sessions: [] });
    render(<AgentPanel variant="workspace" shared />);

    fireEvent.click(screen.getByTestId("agent-conversation-history"));

    await waitFor(() => expect(screen.getByText("저장된 대화가 없습니다.")).toBeTruthy());
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("explains when the saved-session list requires recovery and avoids a useless retry", async () => {
    mocks.fetchAgentSessions.mockResolvedValue({ ok: false, recoveryRequired: true });
    render(<AgentPanel variant="workspace" shared />);
    fireEvent.click(screen.getByTestId("agent-conversation-history"));

    const alert = await screen.findByRole("alert");
    expect(alert.textContent).toContain("서로 일치하지 않는 기록");
    expect(alert.textContent).toContain("관리자 확인이 필요합니다");
    expect(within(alert).queryByRole("button", { name: "다시 시도" })).toBeNull();
  });

  it("does not present a new-conversation prompt while session recovery failed", () => {
    mocks.session.sessionHydrated = false;
    mocks.session.sessionHydrationError = true;
    render(<AgentPanel variant="workspace" shared />);

    expect(screen.getByRole("alert").textContent).toContain("저장된 대화를 확인하지 못했습니다");
    expect(screen.queryByText("오늘 무엇을 하면 좋을까요?")).toBeNull();
    fireEvent.click(screen.getByTestId("agent-session-hydration-retry"));
    expect(mocks.session.retrySessionHydration).toHaveBeenCalledOnce();
  });

  it("explains when a persisted session needs recovery and does not offer unsafe retry", () => {
    mocks.session.sessionHydrated = false;
    mocks.session.sessionHydrationError = true;
    mocks.session.sessionRecoveryRequired = true;
    render(<AgentPanel variant="workspace" shared />);

    expect(screen.getByRole("alert").textContent).toContain("자동 복구를 중단했습니다");
    expect(screen.getByRole("alert").textContent).toContain("관리자 확인이 필요합니다");
    expect(screen.queryByTestId("agent-session-hydration-retry")).toBeNull();
    expect(screen.queryByText("오늘 무엇을 하면 좋을까요?")).toBeNull();
  });

  it("shows a recovery status instead of empty-state actions while loading", () => {
    mocks.session.sessionHydrated = false;
    render(<AgentPanel variant="workspace" shared />);

    expect(screen.getByTestId("agent-conversation-scroll").querySelector('[role="status"]')?.textContent)
      .toContain("저장된 대화를 불러오는 중입니다");
    expect(screen.queryByText("오늘 무엇을 하면 좋을까요?")).toBeNull();
  });

  it("clearly reports failed server persistence and offers a retry", async () => {
    mocks.session.sessionPersistenceError = true;
    render(<AgentPanel variant="workspace" shared />);

    expect(screen.getByRole("alert").textContent).toContain("서버에 대화 저장이 확인되지 않았습니다");
    fireEvent.click(screen.getByTestId("agent-session-save-retry"));
    await waitFor(() => expect(mocks.session.retrySessionPersistence).toHaveBeenCalledOnce());
  });

  it("hides the redundant empty approval card in compact surfaces but keeps pending approvals visible", () => {
    render(<AgentPanel variant="mobile-sheet" shared />);
    expect(screen.queryByTestId("mock-empty-approval")).toBeNull();
    cleanup();

    mocks.session.pendingProposedAction = { requiresApproval: true };
    render(<AgentPanel variant="mobile-sheet" shared />);
    expect(screen.getByTestId("mock-pending-approval")).toBeTruthy();
    mocks.session.pendingProposedAction = null;
  });
});
