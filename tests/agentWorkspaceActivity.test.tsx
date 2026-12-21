// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import type { ResearchWorkspaceSummary } from "../src/lib/rextora/agent/researchWorkspace";
import type { MissionTimeline } from "../src/lib/rextora/agent/missionTimeline";
import { AgentWorkspacePanel } from "../components/rextora/agent/AgentWorkspacePanel";

vi.mock("../components/rextora/agent/MissionTimeline", () => ({
  MissionTimeline: () => <div data-testid="mission-timeline" />,
}));

vi.mock("../components/rextora/agent/AgentResearchJobReport", () => ({
  AgentResearchJobReport: ({ jobId }: { jobId: string }) => (
    <div data-testid="agent-research-job-report" data-job-id={jobId} />
  ),
}));

const workspace = {
  searchJobId: "job-owner-visible",
  stage: "research" as never,
  stageLabelKo: "탐색",
  currentResearchKo: "탐색",
  jobsKo: "전체 1 · 완료 0 · 실행 중 1",
  topStrategyKo: "검증된 주목 전략 없음",
  riskKo: "검증된 리스크 요약 없음",
  openApprovalsKo: "없음",
  blockedActionsKo: "실전 주문 · SAFE 수정 · 자동 실행",
  nextMilestoneKo: "탐색",
  evidenceAvailable: true,
  evidenceNoteKo: "저장된 탐색 데이터 기준",
  fetchedAt: "2026-10-14T00:00:00.000Z",
  plan: {} as never,
} satisfies ResearchWorkspaceSummary;

const timeline = {
  currentObjectiveKo: "BTC 연구",
  lifecycleLabelKo: "탐색 중",
  blockersKo: [],
  nextRecommendation: null,
  whyRecommendedKo: null,
  whyRejectedKo: null,
  whyWaitingKo: null,
  stages: [],
} as unknown as MissionTimeline;

function response(data: unknown, ok = true) {
  return {
    ok,
    json: async () => ({ ok, data }),
  };
}

function stubSearchAndWalkForward(fetchMock: ReturnType<typeof vi.fn>) {
  vi.stubGlobal("fetch", vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    if (String(input).includes("/walk-forward")) {
      return Promise.resolve(response({ protocol: null, state: null, canResume: false }));
    }
    return fetchMock(input, init);
  }));
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("AI workspace persisted search activity", () => {
  it("uses distinct reconciliation keys for the activity feed and engine status", () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => {});
    vi.stubGlobal("fetch", vi.fn(async () => ({
      ok: true,
      json: async () => ({
        ok: true,
        events: [],
        nextCursor: null,
        hasMore: false,
        olderAvailable: false,
        integrity: { status: "complete" },
        session: { taskQueueSummary: { engineStatuses: {} } },
      }),
    })));
    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={null}
        sessionId="agent-unique-keys"
      />,
    );

    expect(consoleError.mock.calls.flat().join(" ")).not.toMatch(/same key/i);
  });

  it("loads owner-scoped persisted events and allows an explicit refresh", async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        id: "job-owner-visible",
        status: "running",
        updatedAt: "2026-10-14T00:00:00.000Z",
        recentActivityEvents: [{
          type: "candidate_evaluated",
          at: "2026-10-14T00:00:00.000Z",
          evaluatedCount: 3,
        }],
      }))
      .mockResolvedValueOnce(response({
        id: "job-owner-visible",
        status: "completed",
        updatedAt: "2026-10-14T00:01:00.000Z",
        recentActivityEvents: [{
          type: "candidate_rejected",
          at: "2026-10-14T00:01:00.000Z",
          evaluatedCount: 4,
          reasonCodes: ["MIN_TRADE_COUNT"],
        }],
      }));
    stubSearchAndWalkForward(fetchMock);

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={workspace} />,
    );

    expect(await screen.findByText("후보 전략 3번째 평가 완료")).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rextora/strategy-search/job-owner-visible",
      { cache: "no-store", credentials: "same-origin" },
    );
    expect(screen.getByText(/실행 중 · 최근 확인/)).toBeTruthy();
    expect(screen.queryByText(/%/)).toBeNull();

    fireEvent.click(screen.getByRole("button", { name: "탐색 기록 새로고침" }));
    expect(await screen.findByText("최소 거래 수 조건 미통과")).toBeTruthy();
    await waitFor(() => expect(screen.getByText(/완료 · 최근 확인/)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("renders an incomplete evaluation as unavailable evidence, not a gate rejection", async () => {
    stubSearchAndWalkForward(vi.fn().mockResolvedValue(response({
      id: "job-owner-visible",
      status: "running",
      updatedAt: "2026-10-14T00:00:00.000Z",
      recentActivityEvents: [{
        type: "candidate_evaluation_incomplete",
        at: "2026-10-14T00:00:00.000Z",
        evaluatedCount: 1,
        error: "private evaluator stack",
      }],
    })));

    render(<AgentWorkspacePanel timeline={timeline} workspace={workspace} />);

    expect(await screen.findByText("후보 전략 1번째 전체 평가 미완료")).toBeTruthy();
    expect(screen.queryByText("적격 조건 미통과")).toBeNull();
    expect(screen.queryByText(/private evaluator stack/)).toBeNull();
  });

  it("continues refreshing queued Search activity until the job reaches a terminal status", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        id: "job-owner-visible",
        status: "queued",
        updatedAt: "2026-10-14T00:00:00.000Z",
        recentActivityEvents: [],
      }))
      .mockResolvedValueOnce(response({
        id: "job-owner-visible",
        status: "running",
        updatedAt: "2026-10-14T00:00:05.000Z",
        recentActivityEvents: [],
      }))
      .mockResolvedValue(response({
        id: "job-owner-visible",
        status: "completed",
        updatedAt: "2026-10-14T00:00:10.000Z",
        recentActivityEvents: [],
      }));
    stubSearchAndWalkForward(fetchMock);
    const view = render(
      <AgentWorkspacePanel timeline={timeline} workspace={workspace} />,
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(screen.getByText(/대기 중 · 최근 확인/)).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(screen.getByText(/실행 중 · 최근 확인/)).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(screen.getByText(/완료 · 최근 확인/)).toBeTruthy();

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    view.unmount();
    vi.useRealTimers();
  });

  it("keeps polling through persisted Search pause and cancellation transitions", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ id: "job-owner-visible", status: "running", recentActivityEvents: [] }))
      .mockResolvedValueOnce(response({ id: "job-owner-visible", status: "cancel_requested", recentActivityEvents: [] }))
      .mockResolvedValueOnce(response({ id: "job-owner-visible", status: "cancelling", recentActivityEvents: [] }))
      .mockResolvedValueOnce(response({ id: "job-owner-visible", status: "cancelled", recentActivityEvents: [] }));
    stubSearchAndWalkForward(fetchMock);
    const view = render(
      <AgentWorkspacePanel timeline={timeline} workspace={workspace} />,
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(/실행 중 · 최근 확인/)).toBeTruthy();
    for (const [index, expected] of [
      "취소 요청 중",
      "취소 처리 중",
      "취소됨",
    ].entries()) {
      await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
      expect(screen.getByText(new RegExp(`${expected} · 최근 확인`))).toBeTruthy();
      expect(fetchMock).toHaveBeenCalledTimes(index + 2);
    }

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(fetchMock).toHaveBeenCalledTimes(4);
    view.unmount();
    vi.useRealTimers();
  });

  it("shows and continues polling a Search pause request until it is persisted as paused", async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({ id: "job-owner-visible", status: "pause_requested", recentActivityEvents: [] }))
      .mockResolvedValueOnce(response({ id: "job-owner-visible", status: "paused", recentActivityEvents: [] }));
    stubSearchAndWalkForward(fetchMock);
    const view = render(
      <AgentWorkspacePanel timeline={timeline} workspace={workspace} />,
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText(/일시 정지 요청 중 · 최근 확인/)).toBeTruthy();
    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(screen.getByText(/일시 정지 · 최근 확인/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    view.unmount();
    vi.useRealTimers();
  });

  it("polls queued engine-linked Search jobs until completion and then stops", async () => {
    vi.useFakeTimers();
    const states = ["queued", "running", "completed"];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/rextora/agent/session/events?")) {
        return response({ events: [], nextCursor: null, hasMore: false, olderAvailable: false, integrity: { status: "complete" } });
      }
      if (String(input).includes("/api/rextora/strategy-search/")) {
        return {
          ok: true,
          json: async () => ({
            ok: true,
            data: {
              id: "task-linked-search",
              status: "completed",
              updatedAt: new Date().toISOString(),
              recentActivityEvents: [],
            },
          }),
        };
      }
      const status = states.shift() ?? "completed";
      return {
        ok: true,
        json: async () => ({
          ok: true,
          session: {
            taskQueueSummary: {
              engineStatuses: {
                search: {
                  id: "task-linked-search",
                  status,
                  progress: 0,
                  updatedAt: new Date().toISOString(),
                },
              },
            },
          },
        }),
      };
    });
    const sessionReadCount = () => fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("/api/rextora/agent/session?"),
    ).length;
    vi.stubGlobal("fetch", fetchMock);
    const view = render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent-task-queued" />,
    );

    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(sessionReadCount()).toBe(1);
    expect(screen.getByTestId("agent-engine-status-search").textContent).toBe("대기 중");

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(sessionReadCount()).toBe(2);
    expect(screen.getByTestId("agent-engine-status-search").textContent).toBe("실행 중");
    expect(screen.getByTestId("agent-search-manage-job").getAttribute("href"))
      .toBe("/strategy-search?jobId=task-linked-search");

    await act(async () => { await vi.advanceTimersByTimeAsync(5_000); });
    expect(sessionReadCount()).toBe(3);
    expect(screen.getByTestId("agent-engine-status-search").textContent).toBe("완료");
    expect(screen.queryByTestId("agent-search-manage-job")).toBeNull();

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(sessionReadCount()).toBe(3);
    view.unmount();
    vi.useRealTimers();
  });

  it("keeps engine status fresh through Search cancellation transitions", async () => {
    vi.useFakeTimers();
    const states = ["running", "cancel_requested", "cancelling", "cancelled"];
    const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
      if (String(input).includes("/api/rextora/agent/session/events?")) {
        return response({ events: [], nextCursor: null, hasMore: false, olderAvailable: false, integrity: { status: "complete" } });
      }
      if (String(input).includes("/api/rextora/strategy-search/")) {
        return response({ id: "task-cancel-search", status: "cancelled", recentActivityEvents: [] });
      }
      const status = states.shift() ?? "cancelled";
      return {
        ok: true,
        json: async () => ({
          ok: true,
          session: {
            taskQueueSummary: {
              engineStatuses: {
                search: {
                  id: "task-cancel-search",
                  status,
                  progress: 2,
                  updatedAt: new Date().toISOString(),
                },
              },
            },
          },
        }),
      };
    });
    const sessionReadCount = () => fetchMock.mock.calls.filter(([input]) =>
      String(input).includes("/api/rextora/agent/session?"),
    ).length;
    vi.stubGlobal("fetch", fetchMock);
    const view = render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent-task-cancelling" />,
    );

    for (const [index, expected] of [
      "실행 중",
      "취소 요청 중",
      "취소 처리 중",
      "취소됨",
    ].entries()) {
      await act(async () => { await vi.advanceTimersByTimeAsync(index === 0 ? 0 : 5_000); });
      expect(sessionReadCount()).toBe(index + 1);
      expect(screen.getByTestId("agent-engine-status-search").textContent).toBe(expected);
      if (expected === "취소 처리 중") {
        expect(screen.getByTestId("agent-engine-status-search").closest("li")?.className)
          .toContain("border-amber-500/20");
      }
    }

    await act(async () => { await vi.advanceTimersByTimeAsync(10_000); });
    expect(sessionReadCount()).toBe(4);
    view.unmount();
    vi.useRealTimers();
  });

  it("shows the persisted research objective alongside a recovered Search status", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        session: {
          taskQueueSummary: {
            summaryKo: "승인된 탐색을 모니터링하고 있습니다.",
            engineStatuses: {
              search: {
                id: "recovered-objective-job",
                status: "running",
                progress: 4,
                updatedAt: "2026-10-14T00:00:00.000Z",
                researchObjectiveKo: "BTCUSDT 15분봉에서 MDD 12% 이하 후보를 검증한다",
              },
            },
          },
        },
      }),
    }));

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent-recovered-objective" />,
    );

    expect(
      (await screen.findByTestId("agent-engine-status-search-objective")).textContent,
    ).toContain("비트코인 15분봉에서 MDD 12% 이하 후보를 검증한다");
  });

  it("routes a paused Search resume request through AI Desk chat without directly resuming the job", async () => {
    const onRequestSearchResume = vi.fn();
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        session: {
          taskQueueSummary: {
            engineStatuses: {
              search: {
                id: "paused-search-for-ai-desk",
                status: "interrupted",
                progress: 4,
                updatedAt: "2026-10-14T00:00:00.000Z",
              },
            },
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={null}
        sessionId="agent-interrupted-search"
        onRequestSearchResume={onRequestSearchResume}
      />,
    );

    fireEvent.click(await screen.findByTestId("agent-search-resume-plan-request"));
    expect(onRequestSearchResume).toHaveBeenCalledWith(
      "현재 저장된 전략 탐색을 재개해줘. 실행 계획만 준비하고, 내가 승인하기 전까지 실행은 시작하지 마.",
    );
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith("/resume"))).toBe(false);
  });

  it("recovers persisted Search activity from the owner-authorized session job when workspace summary is absent", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      if (String(input).includes("/api/rextora/agent/session?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
              taskQueueSummary: {
                engineStatuses: {
                  search: {
                    id: "recovered-session-search",
                    status: "completed",
                    progress: 1,
                    updatedAt: "2026-10-14T00:00:00.000Z",
                  },
                },
              },
            },
          }),
        });
      }
      return Promise.resolve(response({
        id: "recovered-session-search",
        status: "completed",
        updatedAt: "2026-10-14T00:00:00.000Z",
        recentActivityEvents: [{
          type: "candidate_evaluated",
          at: "2026-10-14T00:00:00.000Z",
          evaluatedCount: 1,
        }],
      }));
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent-recovered-search" />,
    );

    expect((await screen.findByTestId("agent-search-activity-events")).textContent)
      .toContain("후보 전략 1번째 평가 완료");
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rextora/strategy-search/recovered-session-search",
      { cache: "no-store", credentials: "same-origin" },
    );
  });

  it("uses the current owner-authorized task Search for activity instead of a stale workspace fallback", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
              taskQueueSummary: {
                engineStatuses: {
                  search: {
                    id: "task-linked-search",
                    status: "running",
                    progress: 2,
                    updatedAt: "2026-10-14T00:01:00.000Z",
                  },
                },
              },
            },
          }),
        });
      }
      const jobId = url.split("/api/rextora/strategy-search/")[1];
      return Promise.resolve(response({
        id: jobId,
        status: "running",
        updatedAt: "2026-10-14T00:01:00.000Z",
        recentActivityEvents: [{
          type: "candidate_evaluated",
          at: "2026-10-14T00:01:00.000Z",
          evaluatedCount: jobId === "task-linked-search" ? 8 : 3,
        }],
      }));
    });
    stubSearchAndWalkForward(fetchMock);

    const view = render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-task-search-priority"
      />,
    );

    expect(await screen.findByText("후보 전략 8번째 평가 완료")).toBeTruthy();
    expect(screen.queryByText("후보 전략 3번째 평가 완료")).toBeNull();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rextora/strategy-search/task-linked-search",
      { cache: "no-store", credentials: "same-origin" },
    );
    expect(fetchMock.mock.calls.some(([input]) =>
      String(input).includes("/api/rextora/strategy-search/job-owner-visible"),
    )).toBe(false);
  });

  it("offers an in-chat evidence report request only for the completed task-linked Search", async () => {
    const onRequestResearchReport = vi.fn();
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
              taskQueueSummary: {
                summaryKo: "완료된 결과를 분석할 준비가 됐습니다.",
                engineStatuses: {
                  search: {
                    id: "task-linked-completed-search",
                    status: "completed",
                    progress: 1,
                    updatedAt: "2026-10-14T00:02:00.000Z",
                  },
                },
              },
            },
          }),
        });
      }
      return Promise.resolve(response({
        id: "task-linked-completed-search",
        status: "completed",
        updatedAt: "2026-10-14T00:02:00.000Z",
        recentActivityEvents: [],
      }));
    });
    stubSearchAndWalkForward(fetchMock);

    const view = render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-completed-search-report"
        onRequestResearchReport={onRequestResearchReport}
      />,
    );

    const reportRequest = await screen.findByTestId("agent-search-report-request");
    expect(
      (await screen.findByTestId("agent-research-job-report")).getAttribute("data-job-id"),
    ).toBe("task-linked-completed-search");
    fireEvent.click(reportRequest);
    expect(onRequestResearchReport).toHaveBeenCalledOnce();
    expect(onRequestResearchReport).toHaveBeenCalledWith(
      "이 탐색 결과의 실험 수와 검증 한계를 설명해줘",
    );
    expect(screen.queryByTestId("agent-search-resume-plan-request")).toBeNull();

    view.rerender(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-completed-search-report"
        existingReportJobIds={["task-linked-completed-search"]}
        onRequestResearchReport={onRequestResearchReport}
      />,
    );
    expect(screen.queryByTestId("agent-research-job-report")).toBeNull();
  });

  it("shows a persisted partial-evidence report for a cancelled task-linked Search without resume controls", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
              taskQueueSummary: {
                summaryKo: "탐색이 중지됐습니다. 지금까지 저장된 근거를 검토할 수 있습니다.",
                engineStatuses: {
                  search: {
                    id: "task-linked-cancelled-search",
                    status: "cancelled",
                    progress: 1,
                    updatedAt: "2026-10-14T00:02:00.000Z",
                  },
                },
              },
            },
          }),
        });
      }
      return Promise.resolve(response({
        id: "task-linked-cancelled-search",
        status: "cancelled",
        updatedAt: "2026-10-14T00:02:00.000Z",
        recentActivityEvents: [],
      }));
    });
    stubSearchAndWalkForward(fetchMock);

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-cancelled-search-report"
        onRequestSearchResume={vi.fn()}
        onRequestResearchReport={vi.fn()}
      />,
    );

    expect((await screen.findByTestId("agent-research-job-report")).getAttribute("data-job-id"))
      .toBe("task-linked-cancelled-search");
    expect(screen.getByTestId("agent-engine-status-search").textContent).toBe("취소됨");
    expect(screen.queryByTestId("agent-search-resume-plan-request")).toBeNull();
    expect(screen.queryByTestId("agent-search-report-request")).toBeNull();
  });

  it("shows a task-linked failed Search report when terminal evidence is available", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
              taskQueueSummary: {
                summaryKo: "탐색이 실패했습니다. 저장된 부분 근거를 검토할 수 있습니다.",
                engineStatuses: {
                  search: {
                    id: "task-linked-failed-search",
                    status: "failed",
                    progress: 1,
                    updatedAt: "2026-10-14T00:02:00.000Z",
                  },
                },
              },
            },
          }),
        });
      }
      return Promise.resolve(response({
        id: "task-linked-failed-search",
        status: "failed",
        updatedAt: "2026-10-14T00:02:00.000Z",
        recentActivityEvents: [],
      }));
    });
    stubSearchAndWalkForward(fetchMock);

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-failed-search-report"
      />,
    );

    expect((await screen.findByTestId("agent-research-job-report")).getAttribute("data-job-id"))
      .toBe("task-linked-failed-search");
    expect(screen.getByTestId("agent-engine-status-search").textContent).toBe("실패");
    expect(screen.queryByTestId("agent-search-resume-plan-request")).toBeNull();
    expect(screen.queryByTestId("agent-search-report-request")).toBeNull();
  });

  it("refreshes owner-linked engine status when the activity feed first observes cancellation", async () => {
    let sessionReads = 0;
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session?")) {
        sessionReads += 1;
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
            taskQueueSummary: {
              summaryKo: "현재 진행 중인 작업이 없습니다.",
              engineStatuses: sessionReads === 1 ? {} : {
                search: {
                  id: "job-owner-visible",
                  status: "cancelled",
                  progress: 1,
                  updatedAt: "2026-10-14T00:02:00.000Z",
                },
              },
            },
          },
          }),
        });
      }
      return Promise.resolve(response({
        id: "job-owner-visible",
        status: "cancelled",
        updatedAt: "2026-10-14T00:02:00.000Z",
        recentActivityEvents: [],
      }));
    });
    stubSearchAndWalkForward(fetchMock);

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-cancelled-status-refresh"
      />,
    );

    expect((await screen.findByTestId("agent-research-job-report")).getAttribute("data-job-id"))
      .toBe("job-owner-visible");
    expect(screen.getByTestId("agent-engine-status-search").textContent).toBe("취소됨");
    expect(sessionReads).toBe(2);
  });

  it("shows an interrupted Search report as partial while preserving the explicit resume path", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
              taskQueueSummary: {
                summaryKo: "탐색 작업이 중단되어 검토가 필요합니다.",
                engineStatuses: {
                  search: {
                    id: "task-linked-interrupted-search",
                    status: "interrupted",
                    progress: 1,
                    updatedAt: "2026-10-14T00:02:00.000Z",
                  },
                },
              },
            },
          }),
        });
      }
      return Promise.resolve(response({
        id: "task-linked-interrupted-search",
        status: "interrupted",
        updatedAt: "2026-10-14T00:02:00.000Z",
        recentActivityEvents: [],
      }));
    });
    stubSearchAndWalkForward(fetchMock);

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-interrupted-search-report"
        onRequestSearchResume={vi.fn()}
      />,
    );

    expect((await screen.findByTestId("agent-research-job-report")).getAttribute("data-job-id"))
      .toBe("task-linked-interrupted-search");
    expect(screen.getByTestId("agent-engine-status-search").textContent).toBe("중단됨");
    expect(screen.getByTestId("agent-search-resume-plan-request").textContent)
      .toContain("재개 승인 계획 요청");
  });

  it("does not offer a report request while the task-linked Search is running", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
              taskQueueSummary: {
                engineStatuses: {
                  search: {
                    id: "task-linked-running-search",
                    status: "running",
                    progress: 1,
                    updatedAt: "2026-10-14T00:01:00.000Z",
                  },
                },
              },
            },
          }),
        });
      }
      return Promise.resolve(response({
        id: "task-linked-running-search",
        status: "running",
        updatedAt: "2026-10-14T00:01:00.000Z",
        recentActivityEvents: [],
      }));
    });
    stubSearchAndWalkForward(fetchMock);

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-running-search-report"
        onRequestResearchReport={vi.fn()}
      />,
    );

    await screen.findByTestId("agent-engine-status-search");
    expect(screen.queryByTestId("agent-search-report-request")).toBeNull();
  });

  it("hides the report action when a refresh fails after a completed Search was observed", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session?")) {
        if (fetchMock.mock.calls.filter(([request]) =>
          String(request).includes("/api/rextora/agent/session?"),
        ).length === 2) {
          return Promise.reject(new Error("temporary session read failure"));
        }
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
              taskQueueSummary: {
                engineStatuses: {
                  search: {
                    id: "task-linked-stale-completed-search",
                    status: "completed",
                    progress: 1,
                    updatedAt: "2026-10-14T00:02:00.000Z",
                  },
                },
              },
            },
          }),
        });
      }
      return Promise.resolve(response({
        id: "task-linked-stale-completed-search",
        status: "completed",
        updatedAt: "2026-10-14T00:02:00.000Z",
        recentActivityEvents: [],
      }));
    });
    stubSearchAndWalkForward(fetchMock);

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-stale-completed-search"
        onRequestResearchReport={vi.fn()}
      />,
    );

    expect(await screen.findByTestId("agent-search-report-request")).toBeTruthy();
    fireEvent.click(screen.getByTestId("agent-engine-status-refresh"));
    expect(await screen.findByText(/저장된 실행 상태를 확인할 수 없습니다/)).toBeTruthy();
    expect(screen.queryByTestId("agent-search-report-request")).toBeNull();
    expect(screen.getByTestId("agent-engine-status").textContent)
      .toContain("아래 표시는 마지막 확인 기록");

    fireEvent.click(screen.getByTestId("agent-engine-status-refresh"));
    expect(await screen.findByTestId("agent-search-report-request")).toBeTruthy();
  });

  it("suppresses the standalone report when the same report is already in persisted session turns", async () => {
    const jobId = "session-linked-completed-search";
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session?")) {
        return Promise.resolve({
          ok: true,
          json: async () => ({
            ok: true,
            session: {
              conversationTurns: [{
                response: { scope: { jobId }, researchReport: { objectiveKo: "저장된 보고서" } },
              }],
              taskQueueSummary: {
                engineStatuses: {
                  search: {
                    id: jobId,
                    status: "completed",
                    progress: 1,
                    updatedAt: "2026-10-14T00:02:00.000Z",
                  },
                },
              },
            },
          }),
        });
      }
      return Promise.resolve(response({
        id: jobId,
        status: "completed",
        updatedAt: "2026-10-14T00:02:00.000Z",
        recentActivityEvents: [],
      }));
    });
    stubSearchAndWalkForward(fetchMock);

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={workspace}
        sessionId="agent-session-linked-completed-report"
      />,
    );

    await screen.findByTestId("agent-engine-status-search");
    expect(screen.queryByTestId("agent-research-job-report")).toBeNull();
  });

  it("does not expose job details when the owner-scoped route denies access", async () => {
    stubSearchAndWalkForward(vi.fn().mockResolvedValue(response(null, false)));

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={workspace} />,
    );

    expect(await screen.findByText(/이 작업을 확인할 수 없습니다/)).toBeTruthy();
    expect(screen.queryByText("후보 전략 3번째 평가 완료")).toBeNull();
  });

  it("clears the previous job activity immediately when the workspace switches jobs", async () => {
    let resolveSecond!: (value: ReturnType<typeof response>) => void;
    const secondResponse = new Promise<ReturnType<typeof response>>((resolve) => {
      resolveSecond = resolve;
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(response({
        id: "job-owner-visible",
        status: "completed",
        updatedAt: "2026-10-14T00:00:00.000Z",
        recentActivityEvents: [{
          type: "candidate_evaluated",
          at: "2026-10-14T00:00:00.000Z",
          evaluatedCount: 3,
        }],
      }))
      .mockImplementationOnce(() => secondResponse);
    stubSearchAndWalkForward(fetchMock);

    const view = render(
      <AgentWorkspacePanel timeline={timeline} workspace={workspace} />,
    );
    expect(await screen.findByText("후보 전략 3번째 평가 완료")).toBeTruthy();

    view.rerender(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={{ ...workspace, searchJobId: "job-next-visible" }}
      />,
    );

    expect(screen.queryByText("후보 전략 3번째 평가 완료")).toBeNull();
    expect(screen.getByText("저장된 작업 상태를 확인하는 중입니다.")).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
    resolveSecond(response({
      id: "job-next-visible",
      status: "running",
      updatedAt: "2026-10-14T00:01:00.000Z",
      recentActivityEvents: [{
        type: "candidate_evaluated",
        at: "2026-10-14T00:01:00.000Z",
        evaluatedCount: 9,
      }],
    }));
    expect(await screen.findByText("후보 전략 9번째 평가 완료")).toBeTruthy();
  });

  it("omits the feed when there is no persisted job identity", () => {
    const { searchJobId: _searchJobId, ...withoutJob } = workspace;
    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={withoutJob as ResearchWorkspaceSummary}
      />,
    );
    expect(screen.queryByTestId("agent-search-activity")).toBeNull();
  });

  it("shows whether stored research evidence is available, partial, or unreadable", () => {
    const { rerender } = render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={{
          ...workspace,
          searchJobId: null,
          evidenceReadStatus: "partial",
          evidenceNoteKo: "일부 저장 근거를 읽지 못했습니다.",
        }}
      />,
    );

    const status = screen.getByTestId("agent-workspace-evidence-status");
    expect(status.getAttribute("role")).toBe("status");
    expect(status.textContent).toBe("일부 저장 근거를 읽지 못했습니다.");
    expect(status.className).toContain("amber");

    rerender(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={{
          ...workspace,
          searchJobId: null,
          evidenceAvailable: false,
          evidenceReadStatus: "unavailable",
          evidenceNoteKo: "저장 근거를 읽지 못했습니다.",
        }}
      />,
    );
    expect(screen.getByTestId("agent-workspace-evidence-status").textContent)
      .toBe("저장 근거를 읽지 못했습니다.");
    expect(screen.getByTestId("agent-workspace-evidence-status").className)
      .toContain("rose");
  });

  it("shows fresh persisted Search, Backtest, and Paper engine states in the customer workspace", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        session: {
          taskQueueSummary: {
            summaryKo: "현재 작업이 완료됐습니다.",
            engineStatuses: {
              search: { id: "owner-search", status: "completed", progress: 12, updatedAt: "2026-10-14T00:00:00.000Z" },
              backtest: { id: "owner-backtest", status: "completed", createdAt: "2026-10-14T00:00:00.000Z" },
              paper: {
                id: "owner-paper",
                status: "pending_approval",
                updatedAt: "2026-10-14T00:00:00.000Z",
                exchangeCalled: false,
                realizedPnlUsdt: -25.5,
                tradeCount: 12,
                signalCount: 18,
                evaluationCount: 40,
                rejectedEvaluationCount: 22,
                evaluationTrackingStartedAt: "2026-10-13T00:00:00.000Z",
                realizedMaxDrawdownPct: 3.2,
                realizedDrawdownTrackingStartedAt: "2026-10-01T00:00:00.000Z",
                heartbeatAt: "2026-10-14T00:00:00.000Z",
                drawdownComparison: {
                  baselineStatus: "verified",
                  backtestMddPct: 4,
                  differencePercentagePoints: 5.5,
                  alertThresholdPercentagePoints: 5,
                  alert: true,
                  backtestFromDate: "2026-09-01",
                  backtestToDate: "2026-09-30",
                },
              },
            },
          },
        },
      }),
    });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={null}
        sessionId="agent_owner_session"
      />,
    );

    expect((await screen.findByTestId("agent-engine-status-search")).textContent).toBe("완료");
    expect(screen.getByTestId("agent-engine-status-backtest").textContent).toBe("완료");
    expect(screen.getByTestId("agent-engine-status-paper").textContent).toBe("승인 대기");
    expect(screen.getByText("실주문 호출 없음")).toBeTruthy();
    expect(screen.getByTestId("agent-task-summary").textContent).toContain("현재 작업이 완료됐습니다.");
    const evidenceLinks = screen.getAllByRole("link", { name: "상세 기록 보기" });
    expect(evidenceLinks.map((link) => link.getAttribute("href"))).toEqual([
      "/results?jobId=owner-search",
      "/backtest?runId=owner-backtest",
      "/paper-trading?sessionId=owner-paper",
    ]);
    expect(screen.getByTestId("agent-paper-realized-pnl").textContent).toBe("-25.5 USDT");
    expect(screen.getByTestId("agent-paper-evaluation-count").textContent).toBe("40회");
    expect(screen.getByTestId("agent-paper-rejected-evaluation-count").textContent).toBe("22회");
    expect(screen.getByTestId("agent-paper-realized-drawdown").textContent).toBe("3.20% · 완료 거래 기준");
    expect(screen.getByTestId("agent-paper-backtest-mdd").textContent)
      .toBe("4.00% · 2026-09-01 ~ 2026-09-30");
    expect(screen.getByTestId("agent-paper-drawdown-comparison").getAttribute("role"))
      .toBe("alert");
    expect(screen.getByTestId("agent-paper-drawdown-comparison").textContent)
      .toContain("+5.50%p");
    expect(screen.getByTestId("agent-paper-drawdown-comparison").textContent)
      .toContain("자동 중지 한도는 아닙니다");
    expect(screen.getByText("12회")).toBeTruthy();
    expect(screen.getByText("18회")).toBeTruthy();
    expect(screen.getByText(/세션 기록 갱신/)).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/rextora/agent/session?sessionId=agent_owner_session",
      { method: "GET", cache: "no-store", credentials: "same-origin" },
    );
  });

  it("shows session-scoped persisted unrealized Paper PnL when the position snapshot is verified", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        session: {
          taskQueueSummary: {
            engineStatuses: {
              activePaper: {
                id: "owner-paper-open-position",
                status: "active",
                updatedAt: "2026-10-14T00:00:00.000Z",
                exchangeCalled: false,
                realizedPnlUsdt: 12,
                unrealizedPnlAvailable: true,
                unrealizedPnlUsdt: 4.25,
                openPositionCount: 1,
                tradeCount: 3,
                signalCount: 4,
                realizedMaxDrawdownPct: 1.2,
                realizedDrawdownTrackingStartedAt: "2026-10-01T00:00:00.000Z",
                heartbeatAt: "2026-10-14T00:00:00.000Z",
                heartbeatFreshness: { state: "fresh", ageMs: 1000, expectedIntervalMs: 15000, delayedAfterMs: 45000 },
              },
            },
          },
        },
      }),
    }));

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent_owner_session" />,
    );

    expect((await screen.findByTestId("agent-paper-unrealized-pnl")).textContent)
      .toBe("+4.25 USDT · 저장된 포지션 기준");
    expect(screen.getByTestId("agent-paper-open-position-count").textContent).toBe("1개");
  });

  it("withholds stale Paper unrealized PnL and explains that the market mark is unavailable", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        session: {
          taskQueueSummary: {
            engineStatuses: {
              activePaper: {
                id: "owner-paper-stale-mark",
                status: "active",
                updatedAt: "2026-10-14T00:00:00.000Z",
                exchangeCalled: false,
                realizedPnlUsdt: 12,
                unrealizedPnlAvailable: false,
                unrealizedPnlUsdt: null,
                unrealizedPnlStatus: "market_data_unavailable",
                openPositionCount: 1,
                tradeCount: 3,
                heartbeatAt: "2026-10-14T00:00:00.000Z",
                heartbeatFreshness: { state: "fresh", ageMs: 1000, expectedIntervalMs: 15000, delayedAfterMs: 45000 },
              },
            },
          },
        },
      }),
    }));

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent_owner_session" />,
    );

    expect((await screen.findByTestId("agent-paper-unrealized-pnl")).textContent)
      .toBe("시장 가격 확인 대기 · 미실현 손익 갱신 보류");
    expect(screen.getByTestId("agent-paper-open-position-count").textContent).toBe("1개");
  });

  it("does not fabricate missing Paper monitoring values", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        session: {
          taskQueueSummary: {
            engineStatuses: {
              paper: {
                id: "owner-paper",
                status: "active",
                updatedAt: "2026-10-14T00:00:00.000Z",
                exchangeCalled: false,
                realizedPnlUsdt: null,
                tradeCount: null,
                signalCount: null,
                realizedMaxDrawdownPct: null,
                realizedDrawdownTrackingStartedAt: null,
                heartbeatAt: null,
                heartbeatFreshness: {
                  state: "missing",
                  ageMs: null,
                  expectedIntervalMs: 15_000,
                  delayedAfterMs: 45_000,
                },
              },
            },
          },
        },
      }),
    }));

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent_owner_session" />,
    );

    expect(await screen.findByTestId("agent-paper-monitoring-evidence")).toBeTruthy();
    expect(screen.getByTestId("agent-paper-realized-pnl").textContent).toBe("기록 없음");
    expect(screen.getByTestId("agent-paper-evaluation-count").textContent).toBe("추적 전");
    expect(screen.getByTestId("agent-paper-rejected-evaluation-count").textContent).toBe("추적 전");
    expect(screen.getByTestId("agent-paper-realized-drawdown").textContent).toBe("기록 부족");
    expect(screen.getAllByText("기록 없음")).toHaveLength(4);
    expect(screen.queryByText(/0\.00%/)).toBeNull();
    expect(screen.getByTestId("agent-paper-heartbeat-warning").textContent)
      .toContain("실행 확인 기록이 없습니다");
  });

  it("warns when an active Paper executor heartbeat is delayed", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        session: {
          taskQueueSummary: {
            engineStatuses: {
              paper: {
                id: "owner-paper-delayed",
                status: "active",
                updatedAt: "2026-10-14T00:00:00.000Z",
                exchangeCalled: false,
                realizedPnlUsdt: 1,
                tradeCount: 1,
                signalCount: 1,
                realizedMaxDrawdownPct: 0,
                realizedDrawdownTrackingStartedAt: "2026-10-14T00:00:00.000Z",
                heartbeatAt: "2026-10-14T00:00:00.000Z",
                heartbeatFreshness: {
                  state: "delayed",
                  ageMs: 60_000,
                  expectedIntervalMs: 15_000,
                  delayedAfterMs: 45_000,
                },
              },
            },
          },
        },
      }),
    }));

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent_owner_session" />,
    );

    const warning = await screen.findByTestId("agent-paper-heartbeat-warning");
    expect(warning.textContent).toContain("모의매매 실행 확인이 지연되었습니다");
    expect(warning.textContent).not.toContain("중단되었습니다");
  });

  it("shows persisted orchestration state even before any engine is linked", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        session: {
          taskQueueSummary: {
            summaryKo: "현재 계획을 준비하고 있습니다.",
            engineStatuses: null,
          },
        },
      }),
    }));

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent-planning-task" />,
    );

    expect((await screen.findByTestId("agent-task-summary")).textContent)
      .toContain("현재 계획을 준비하고 있습니다.");
    expect(screen.queryByText("연결된 엔진 정보가 없습니다.")).toBeNull();
  });

  it("shows the owner's active Paper session even when it is not linked to the current AI task", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        session: { taskQueueSummary: { engineStatuses: null } },
        activePaperStatus: {
          id: "active-paper-owned",
          status: "active",
          updatedAt: "2026-10-14T00:00:00.000Z",
          exchangeCalled: false,
          realizedPnlUsdt: 18.25,
          tradeCount: 3,
          signalCount: 7,
          realizedMaxDrawdownPct: 1.25,
          realizedDrawdownTrackingStartedAt: "2026-10-13T00:00:00.000Z",
          heartbeatAt: "2026-10-14T00:00:00.000Z",
        },
      }),
    }));

    render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent_owner_session" />,
    );

    expect((await screen.findByTestId("agent-engine-status-active-paper")).textContent).toBe("모의매매 중");
    expect(screen.getByTestId("agent-paper-realized-pnl").textContent).toBe("+18.25 USDT");
    expect(screen.getByText("3회")).toBeTruthy();
  });

  it("drops persisted engine status when switching AI sessions before the next read completes", async () => {
    const fetchMock = vi.fn((input: RequestInfo | URL) => {
      const url = String(input);
      if (url.includes("/api/rextora/agent/session/events?")) {
        return Promise.resolve(response({ events: [], nextCursor: null, hasMore: false, olderAvailable: false, integrity: { status: "complete" } }));
      }
      if (url.includes("sessionId=agent-second-session")) return new Promise(() => undefined);
      return Promise.resolve({
        ok: true,
        json: async () => ({
          ok: true,
          session: {
            taskQueueSummary: {
              engineStatuses: {
                activePaper: {
                  id: "paper-first-session",
                  status: "active",
                  updatedAt: "2026-10-14T00:00:00.000Z",
                  exchangeCalled: false,
                  realizedPnlUsdt: 18.25,
                  tradeCount: 3,
                  signalCount: 7,
                  realizedMaxDrawdownPct: 1.25,
                  realizedDrawdownTrackingStartedAt: "2026-10-13T00:00:00.000Z",
                  heartbeatAt: "2026-10-14T00:00:00.000Z",
                },
              },
            },
          },
        }),
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const { rerender } = render(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent-first-session" />,
    );

    expect((await screen.findByTestId("agent-paper-realized-pnl")).textContent)
      .toBe("+18.25 USDT");

    rerender(
      <AgentWorkspacePanel timeline={timeline} workspace={null} sessionId="agent-second-session" />,
    );

    expect(screen.queryByText("+18.25 USDT")).toBeNull();
    expect(screen.getByText("저장된 실행 상태를 확인하는 중입니다.")).toBeTruthy();
    await waitFor(() => expect(fetchMock).toHaveBeenLastCalledWith(
      "/api/rextora/agent/session?sessionId=agent-second-session",
      { method: "GET", cache: "no-store", credentials: "same-origin" },
    ));
  });

  it("shows an unavailable state without leaking linked engine IDs when the session read is denied", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: false,
      json: async () => ({ ok: false, error: "SESSION_READ_FAILED" }),
    }));

    render(
      <AgentWorkspacePanel
        timeline={timeline}
        workspace={null}
        sessionId="agent_other_owner_session"
      />,
    );

    expect(await screen.findByText(/저장된 실행 상태를 확인할 수 없습니다/)).toBeTruthy();
    expect(screen.queryByText("owner-search")).toBeNull();
  });
});
