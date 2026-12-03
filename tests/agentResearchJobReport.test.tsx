// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";

const mocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  agentMessage: vi.fn(),
}));

vi.mock("../components/rextora/agent/AgentMessage", () => ({
  AgentMessage: (props: unknown) => {
    mocks.agentMessage(props);
    return <div data-testid="rendered-saved-report" />;
  },
}));

import { AgentResearchJobReport } from "../components/rextora/agent/AgentResearchJobReport";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  mocks.fetch.mockReset();
  mocks.agentMessage.mockClear();
});

beforeEach(() => {
  mocks.fetch.mockReset();
  mocks.agentMessage.mockClear();
  vi.stubGlobal("fetch", mocks.fetch);
});

const response = {
  intentType: "research_analysis",
  conclusionKo: "검증 근거가 부족합니다.",
  explanationKo: "추가 독립 검증이 필요합니다.",
  interpretationKo: "검증 근거가 부족합니다.\n\n추가 독립 검증이 필요합니다.",
  interpretationSource: "local",
  facts: [],
  actions: [],
  safetyBlocked: false,
  respondedAt: "2026-10-22T00:00:00.000Z",
  scope: { route: "/strategy-search", jobId: "search_owned_1", symbol: "BTCUSDT", timeframe: "15m" },
  researchReport: { outcomeKo: "INSUFFICIENT_EVIDENCE" },
} as never;

describe("AI Desk saved research job report", () => {
  it("requests only the selected job and renders its customer report and persisted activity", async () => {
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        data: {
          jobId: "search_owned_1",
          response,
          activity: { status: "completed", updatedAt: "2026-10-22T00:00:00.000Z", events: [] },
        },
      }),
    });
    render(<AgentResearchJobReport jobId="search_owned_1" />);

    expect(await screen.findByTestId("rendered-saved-report")).toBeTruthy();
    expect(mocks.fetch).toHaveBeenCalledOnce();
    expect(mocks.fetch.mock.calls[0]?.[0]).toBe("/api/rextora/strategy-search/search_owned_1/research-report");
    expect(mocks.agentMessage.mock.calls[0]?.[0]).toMatchObject({
      response,
      hideApprovalActions: true,
      isLoading: false,
    });
    expect(screen.getByTestId("agent-research-job-report-status").textContent).toContain("완료");
  });

  it("persists and displays a cancelled Search as a partial-evidence report", async () => {
    const onReportPersisted = vi.fn().mockResolvedValue(true);
    mocks.fetch
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({ ok: true, data: { jobId: "search_owned_1", persisted: true } }),
      })
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          ok: true,
          data: {
            jobId: "search_owned_1",
            response,
            activity: { status: "cancelled", executionActive: false, events: [] },
          },
        }),
      });
    render(
      <AgentResearchJobReport
        jobId="search_owned_1"
        sessionId="agent_owner-session"
        onReportPersisted={onReportPersisted}
      />,
    );

    expect(await screen.findByTestId("rendered-saved-report")).toBeTruthy();
    expect(screen.getByTestId("agent-research-job-report-status").textContent).toContain("취소됨");
    expect(mocks.fetch).toHaveBeenCalledTimes(2);
    expect(mocks.fetch.mock.calls[0]?.[1]).toMatchObject({
      method: "POST",
      body: JSON.stringify({ sessionId: "agent_owner-session" }),
    });
    expect(onReportPersisted).toHaveBeenCalledOnce();
    expect(mocks.agentMessage.mock.calls[0]?.[0]).toMatchObject({
      response,
      hideApprovalActions: true,
      isLoading: false,
    });
  });

  it("shows a recoverable error instead of fabricating an empty report", async () => {
    mocks.fetch.mockRejectedValue(new Error("offline"));
    render(<AgentResearchJobReport jobId="search_owned_1" />);

    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByTestId("rendered-saved-report")).toBeNull();
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({ ok: true, data: { jobId: "search_owned_1", response, activity: { events: [] } } }),
    });
    fireEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    expect(await screen.findByTestId("rendered-saved-report")).toBeTruthy();
    await waitFor(() => expect(mocks.fetch).toHaveBeenCalledTimes(2));
  });

  it("does not present an inactive-registry running record as confirmed execution", async () => {
    mocks.fetch.mockResolvedValue({
      ok: true,
      json: async () => ({
        ok: true,
        data: {
          jobId: "search_owned_1",
          response,
          activity: { status: "running", executionActive: false, events: [] },
        },
      }),
    });
    render(<AgentResearchJobReport jobId="search_owned_1" />);

    const status = await screen.findByTestId("agent-research-job-report-status");
    expect(status.textContent).toContain("실행 상태 확인 필요");
    expect(status.getAttribute("role")).toBe("status");
  });
});
