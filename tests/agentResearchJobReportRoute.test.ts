import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  requireAccess: vi.fn(),
  handleSummary: vi.fn(),
  projectReport: vi.fn(),
  factsFromReport: vi.fn(),
  createContext: vi.fn(),
  getJob: vi.fn(),
  denyPermission: vi.fn(),
  resolveOwnedSession: vi.fn(),
  appendReportTurn: vi.fn(),
  readTaskLedger: vi.fn(),
}));

vi.mock("../src/lib/rextora/auth/requireSearchJobAccess", () => ({ requireSearchJobAccess: mocks.requireAccess }));
vi.mock("../src/lib/rextora/agent/agentDataFetcher", () => ({ factsFromResearchReport: mocks.factsFromReport }));
vi.mock("../src/lib/rextora/agent/v2/tools/toolContext", () => ({ createToolContext: mocks.createContext }));
vi.mock("../src/lib/rextora/agent/v2/tools/readHandlers", () => ({ handleResearchSummary: mocks.handleSummary }));
vi.mock("../src/lib/rextora/agent/v2/research/researchReport", () => ({ projectCustomerResearchReport: mocks.projectReport }));
vi.mock("../src/lib/rextora/strategySearch/jobApiService", () => ({ getStrategySearchJobApi: mocks.getJob }));
vi.mock("../src/lib/rextora/auth/requireUser", () => ({ denyUnlessPermitted: mocks.denyPermission }));
vi.mock("../src/lib/rextora/agent/v2/session/sessionPersistence", () => ({
  resolveOwnedAgentSessionId: mocks.resolveOwnedSession,
}));
vi.mock("../src/lib/rextora/agent/v2/session/sessionStore", () => ({
  appendAgentResearchReportTurn: mocks.appendReportTurn,
}));
vi.mock("../src/lib/rextora/agent/v2/tasks/taskStore", () => ({
  readTaskLedger: mocks.readTaskLedger,
}));

import { GET, POST } from "../app/api/rextora/strategy-search/[jobId]/research-report/route";
import { SavedResearchUnavailableError } from "../src/lib/rextora/strategySearch/savedResearchEvidence";

afterEach(() => {
  vi.clearAllMocks();
  mocks.denyPermission.mockResolvedValue(null);
  mocks.resolveOwnedSession.mockReturnValue("agent_owned-session");
  mocks.readTaskLedger.mockReturnValue({ tasks: [{ engineRefs: { searchJobId: "job-1" } }] });
  mocks.appendReportTurn.mockReturnValue({ appended: true, session: {} });
});

describe("GET saved AI Desk research report", () => {
  it("returns 503 for unavailable saved evidence after owner authorization", async () => {
    mocks.requireAccess.mockReturnValue({ ok: true, user: { userId: "owner-1", role: "member" } });
    mocks.handleSummary.mockRejectedValueOnce(new SavedResearchUnavailableError());
    const response = await GET(new Request("https://rextora.test/api"), { params: Promise.resolve({ jobId: "job-1" }) });
    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({ ok: false, data: null, code: "saved_research_unavailable" });
    expect(mocks.getJob).not.toHaveBeenCalled();
    expect(mocks.appendReportTurn).not.toHaveBeenCalled();
  });

  it("requires job read access and returns only the customer projection", async () => {
    mocks.requireAccess.mockReturnValue({ ok: true, user: { userId: "owner-1", role: "member" } });
    mocks.createContext.mockImplementation((value) => value);
    const internalReport = { outcome: { detailKo: "근거 부족" }, recommendation: { nextActionKo: "추가 검증" }, scope: { symbols: ["BTCUSDT"], timeframe: "15m" }, secretInternalField: "must-not-leak" };
    mocks.handleSummary.mockResolvedValue({ source: "results", report: internalReport });
    mocks.projectReport.mockReturnValue({ objectiveKo: "고객 보고서" });
    mocks.factsFromReport.mockReturnValue([{ label: "평가", value: "4", source: "strategy_search_jobs" }]);
    mocks.getJob.mockReturnValue({ status: "completed", executionActive: false, updatedAt: "2026-10-22T00:00:00.000Z", recentActivityEvents: [] });

    const response = await GET(new Request("https://rextora.test/api"), { params: Promise.resolve({ jobId: "job-1" }) });
    const body = await response.json();
    expect(response.status).toBe(200);
    expect(mocks.requireAccess).toHaveBeenCalledWith(expect.any(Request), "job-1", "read");
    expect(mocks.createContext).toHaveBeenCalledWith({ userId: "owner-1", userRole: "member" });
    expect(mocks.handleSummary).toHaveBeenCalledWith({ jobId: "job-1" }, expect.objectContaining({ userId: "owner-1" }));
    expect(body.data.response).toMatchObject({
      conclusionKo: "근거 부족",
      explanationKo: "추가 검증",
      facts: [{ label: "평가", value: "4", source: "strategy_search_jobs" }],
      researchReport: { objectiveKo: "고객 보고서" },
    });
    expect(JSON.stringify(body)).not.toContain("must-not-leak");
    expect(body.data.activity.status).toBe("completed");
    expect(body.data.activity.executionActive).toBe(false);
  });

  it("does not build a report when owner access is denied", async () => {
    const deniedResponse = new Response("hidden", { status: 404 });
    mocks.requireAccess.mockReturnValue({ ok: false, response: deniedResponse });
    const response = await GET(new Request("https://rextora.test/api"), { params: Promise.resolve({ jobId: "foreign-job" }) });
    expect(response).toBe(deniedResponse);
    expect(mocks.handleSummary).not.toHaveBeenCalled();
    expect(mocks.getJob).not.toHaveBeenCalled();
  });

  it("rejects a foreign Search before resolving or mutating any caller session", async () => {
    mocks.denyPermission.mockResolvedValue(null);
    const deniedResponse = new Response("hidden", { status: 404 });
    mocks.requireAccess.mockReturnValue({ ok: false, response: deniedResponse });
    const response = await POST(new Request("https://rextora.test/api", {
      method: "POST",
      headers: { Origin: "https://rextora.test", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "agent_foreignreport9876" }),
    }), { params: Promise.resolve({ jobId: "foreign-job" }) });

    expect(response).toBe(deniedResponse);
    expect(mocks.requireAccess).toHaveBeenCalledWith(expect.any(Request), "foreign-job", "read");
    expect(mocks.resolveOwnedSession).not.toHaveBeenCalled();
    expect(mocks.readTaskLedger).not.toHaveBeenCalled();
    expect(mocks.handleSummary).not.toHaveBeenCalled();
    expect(mocks.appendReportTurn).not.toHaveBeenCalled();
  });

  it("appends one canonical report turn to the exact linked owner session", async () => {
    mocks.denyPermission.mockResolvedValue(null);
    mocks.requireAccess.mockReturnValue({ ok: true, user: { userId: "owner-1", role: "member" } });
    mocks.resolveOwnedSession.mockReturnValue("agent_owner-1-session");
    mocks.readTaskLedger.mockReturnValue({ tasks: [{ engineRefs: { searchJobId: "job-1" } }] });
    mocks.handleSummary.mockResolvedValue({
      source: "results",
      report: {
        outcome: { detailKo: "근거 부족" },
        recommendation: { nextActionKo: "추가 검증" },
        scope: { symbols: ["BTCUSDT"], timeframe: "15m" },
        secretInternalField: "must-not-leak",
      },
    });
    mocks.projectReport.mockReturnValue({ objectiveKo: "고객 보고서" });
    mocks.factsFromReport.mockReturnValue([{ label: "평가", value: "4", source: "strategy_search_jobs" }]);
    mocks.getJob.mockReturnValue({ status: "completed" });

    const response = await POST(new Request("https://rextora.test/api", {
      method: "POST",
      headers: { Origin: "https://rextora.test", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "client-session-id" }),
    }), { params: Promise.resolve({ jobId: "job-1" }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.denyPermission).toHaveBeenCalledWith(expect.any(Request), "agent:operate");
    expect(mocks.requireAccess).toHaveBeenCalledWith(expect.any(Request), "job-1", "read");
    expect(mocks.resolveOwnedSession).toHaveBeenCalledWith("client-session-id", "owner-1");
    expect(mocks.readTaskLedger).toHaveBeenCalledWith("agent_owner-1-session");
    expect(mocks.createContext).toHaveBeenCalledWith({
      sessionId: "agent_owner-1-session",
      userId: "owner-1",
      userRole: "member",
    });
    expect(mocks.appendReportTurn).toHaveBeenCalledWith(
      "agent_owner-1-session",
      "job-1",
      expect.objectContaining({
        query: "완료된 탐색의 저장 증거 보고서",
        error: null,
        response: expect.objectContaining({
          scope: expect.objectContaining({ jobId: "job-1" }),
          researchReport: { objectiveKo: "고객 보고서" },
        }),
      }),
    );
    expect(body.data).toMatchObject({ jobId: "job-1", persisted: true, appended: true });
    expect(JSON.stringify(body)).not.toContain("must-not-leak");

    await POST(new Request("https://rextora.test/api", {
      method: "POST",
      headers: { Origin: "https://rextora.test", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "client-session-id" }),
    }), { params: Promise.resolve({ jobId: "job-1" }) });
    expect(mocks.appendReportTurn).toHaveBeenCalledTimes(2);
    expect(mocks.appendReportTurn.mock.calls[1][2].id).toBe(mocks.appendReportTurn.mock.calls[0][2].id);
  });

  it("persists cancelled Search evidence as an explicitly partial report in its linked owner session", async () => {
    mocks.denyPermission.mockResolvedValue(null);
    mocks.requireAccess.mockReturnValue({ ok: true, user: { userId: "owner-1", role: "member" } });
    mocks.resolveOwnedSession.mockReturnValue("agent_owner-1-session");
    mocks.readTaskLedger.mockReturnValue({ tasks: [{ engineRefs: { searchJobId: "job-1" } }] });
    mocks.getJob.mockReturnValue({ status: "cancelled" });
    mocks.handleSummary.mockResolvedValue({
      source: "results",
      report: {
        outcome: { detailKo: "사용자가 탐색을 중지했습니다. 중단 전 결과를 확인할 수 있습니다." },
        recommendation: { nextActionKo: "추가 검증이 필요합니다." },
        scope: { symbols: ["BTCUSDT"], timeframe: "15m" },
      },
    });
    mocks.projectReport.mockReturnValue({
      outcomeKo: "사용자가 탐색을 중지했습니다. 중단 전 결과를 확인할 수 있습니다.",
      candidateReviewPolicy: { eligibleCandidateCount: 0 },
    });

    const response = await POST(new Request("https://rextora.test/api", {
      method: "POST",
      headers: { Origin: "https://rextora.test", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "client-session-id" }),
    }), { params: Promise.resolve({ jobId: "job-1" }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.appendReportTurn).toHaveBeenCalledWith(
      "agent_owner-1-session",
      "job-1",
      expect.objectContaining({
        query: "중지된 탐색의 부분 증거 보고서",
        error: null,
        response: expect.objectContaining({
          scope: expect.objectContaining({ jobId: "job-1" }),
          researchReport: expect.objectContaining({
            outcomeKo: expect.stringContaining("탐색을 중지"),
            candidateReviewPolicy: { eligibleCandidateCount: 0 },
          }),
        }),
      }),
    );
    expect(body.data).toMatchObject({ jobId: "job-1", persisted: true, appended: true });
  });

  it("persists interrupted Search evidence with an explicit partial-report title", async () => {
    mocks.denyPermission.mockResolvedValue(null);
    mocks.requireAccess.mockReturnValue({ ok: true, user: { userId: "owner-1", role: "member" } });
    mocks.readTaskLedger.mockReturnValue({ tasks: [{ engineRefs: { searchJobId: "job-1" } }] });
    mocks.getJob.mockReturnValue({ status: "interrupted" });
    mocks.handleSummary.mockResolvedValue({
      source: "results",
      report: {
        outcome: { detailKo: "프로세스 중단 전까지 저장된 증거입니다." },
        recommendation: { nextActionKo: "실행 상태와 저장 증거를 검토하세요." },
        scope: { symbols: ["BTCUSDT"], timeframe: "15m" },
      },
    });
    mocks.projectReport.mockReturnValue({
      recommendationDecision: { kind: "NO_RECOMMENDATION" },
      candidateReviewPolicy: { eligibleCandidateCount: 0 },
    });

    const response = await POST(new Request("https://rextora.test/api", {
      method: "POST",
      headers: { Origin: "https://rextora.test", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "client-session-id" }),
    }), { params: Promise.resolve({ jobId: "job-1" }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.appendReportTurn).toHaveBeenCalledWith(
      "agent_owned-session",
      "job-1",
      expect.objectContaining({
        query: "중단된 탐색의 부분 증거 보고서",
        response: expect.objectContaining({
          researchReport: expect.objectContaining({
            recommendationDecision: { kind: "NO_RECOMMENDATION" },
            candidateReviewPolicy: { eligibleCandidateCount: 0 },
          }),
        }),
      }),
    );
    expect(body.data).toMatchObject({ jobId: "job-1", persisted: true, appended: true });
  });

  it("persists failed Search evidence as a partial report in its linked owner session", async () => {
    mocks.denyPermission.mockResolvedValue(null);
    mocks.requireAccess.mockReturnValue({ ok: true, user: { userId: "owner-1", role: "member" } });
    mocks.resolveOwnedSession.mockReturnValue("agent_owner-1-session");
    mocks.readTaskLedger.mockReturnValue({ tasks: [{ engineRefs: { searchJobId: "job-1" } }] });
    mocks.getJob.mockReturnValue({ status: "failed" });
    mocks.handleSummary.mockResolvedValue({
      source: "results",
      report: {
        outcome: { detailKo: "시장 데이터 없음 · 오류 발생 전 결과 보존" },
        recommendation: { nextActionKo: "저장된 실패 원인과 부분 결과를 검토하세요." },
        scope: { symbols: ["BTCUSDT"], timeframe: "15m" },
      },
    });
    mocks.projectReport.mockReturnValue({
      outcomeKo: "시장 데이터 없음 · 오류 발생 전 결과 보존",
      recommendationDecision: { kind: "NO_RECOMMENDATION" },
    });

    const response = await POST(new Request("https://rextora.test/api", {
      method: "POST",
      headers: { Origin: "https://rextora.test", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "client-session-id" }),
    }), { params: Promise.resolve({ jobId: "job-1" }) });
    const body = await response.json();

    expect(response.status).toBe(200);
    expect(mocks.requireAccess).toHaveBeenCalledWith(expect.any(Request), "job-1", "read");
    expect(mocks.readTaskLedger).toHaveBeenCalledWith("agent_owner-1-session");
    expect(mocks.appendReportTurn).toHaveBeenCalledWith(
      "agent_owner-1-session",
      "job-1",
      expect.objectContaining({
        query: "실패한 탐색의 부분 증거 보고서",
        response: expect.objectContaining({
          scope: expect.objectContaining({ jobId: "job-1" }),
          researchReport: expect.objectContaining({
            outcomeKo: expect.stringContaining("시장 데이터 없음"),
            recommendationDecision: { kind: "NO_RECOMMENDATION" },
          }),
        }),
      }),
    );
    const appendedTurn = mocks.appendReportTurn.mock.calls[0]?.[2];
    expect(appendedTurn.response).toMatchObject({
      conclusionKo: "시장 데이터 없음 · 오류 발생 전 결과 보존",
      interpretationKo: expect.stringContaining("시장 데이터 없음"),
    });
    expect(JSON.stringify(appendedTurn)).not.toContain("candle data unavailable");
    expect(body.data).toMatchObject({ jobId: "job-1", persisted: true, appended: true });
  });

  it("does not create a report turn for an incomplete or unlinked Search", async () => {
    mocks.denyPermission.mockResolvedValue(null);
    mocks.requireAccess.mockReturnValue({ ok: true, user: { userId: "owner-1", role: "member" } });
    mocks.getJob.mockReturnValue({ status: "running" });
    const request = () => new Request("https://rextora.test/api", {
      method: "POST",
      headers: { Origin: "https://rextora.test", "Content-Type": "application/json" },
      body: JSON.stringify({ sessionId: "client-session-id" }),
    });

    const incomplete = await POST(request(), { params: Promise.resolve({ jobId: "job-1" }) });
    expect(incomplete.status).toBe(409);
    expect(mocks.appendReportTurn).not.toHaveBeenCalled();
    expect(mocks.handleSummary).not.toHaveBeenCalled();

    mocks.getJob.mockReturnValue({ status: "completed" });
    mocks.readTaskLedger.mockReturnValue({ tasks: [] });
    const unlinked = await POST(request(), { params: Promise.resolve({ jobId: "job-1" }) });
    expect(unlinked.status).toBe(404);
    expect(mocks.handleSummary).not.toHaveBeenCalled();
    expect(mocks.appendReportTurn).not.toHaveBeenCalled();
  });

  it("does not inspect Search/session data when agent write permission is denied", async () => {
    const denied = new Response("forbidden", { status: 403 });
    mocks.denyPermission.mockResolvedValue(denied);
    const response = await POST(new Request("https://rextora.test/api", { method: "POST" }), {
      params: Promise.resolve({ jobId: "job-1" }),
    });
    expect(response).toBe(denied);
    expect(mocks.requireAccess).not.toHaveBeenCalled();
    expect(mocks.readTaskLedger).not.toHaveBeenCalled();
    expect(mocks.handleSummary).not.toHaveBeenCalled();
  });
});
