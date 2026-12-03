import { afterEach, describe, expect, it, vi } from "vitest";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import type { AgentResponse } from "../src/lib/rextora/agent/types";
import { authedRequest } from "./helpers/authSession";

const mocks = vi.hoisted(() => ({
  executeTool: vi.fn(),
  callLLM: vi.fn(),
  fetchFactsForIntent: vi.fn(),
}));

vi.mock("../src/lib/rextora/agent/v2/tools/toolExecutor", () => ({
  executeTool: mocks.executeTool,
}));
vi.mock("../src/lib/rextora/agent/agentLLM", () => ({
  callLLM: mocks.callLLM,
}));
vi.mock("../src/lib/rextora/agent/agentDataFetcher", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/agent/agentDataFetcher")>();
  return {
    ...actual,
    factsFromResearchReport: vi.fn(() => []),
    fetchFactsForIntent: mocks.fetchFactsForIntent,
  };
});
vi.mock("../src/lib/rextora/agent/v2/reasoning", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/agent/v2/reasoning")>();
  return {
    ...actual,
    isReasoningActive: () => false,
    isReasoningPrimary: () => false,
  };
});

import { POST } from "../app/api/rextora/agent/route";

async function postPaperQuestion(
  query: string,
  options: { paperSessionId?: string; strategyId?: string } = {},
) {
  mocks.fetchFactsForIntent.mockResolvedValue([]);
  mocks.callLLM.mockImplementation(async (_evidence: unknown, fallback: string) => ({
    interpretationKo: fallback,
    source: "local",
  }));
  const entityMemory = {
    ...emptyEntityMemory(),
    ...(options.paperSessionId ? { paperSessionId: options.paperSessionId } : {}),
    ...(options.strategyId ? { strategyId: options.strategyId } : {}),
    ...(!options.paperSessionId ? { lifecycleStage: "paper_active" } : {}),
  };
  const request = await authedRequest("http://localhost/api/rextora/agent", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ query, entityMemory }),
  }, "operator");
  return await POST(request);
}

describe("Agent Paper monitoring response path", () => {
  const previousReasoning = process.env.AGENT_V2_REASONING_ENABLED;

  afterEach(() => {
    vi.clearAllMocks();
    if (previousReasoning === undefined) delete process.env.AGENT_V2_REASONING_ENABLED;
    else process.env.AGENT_V2_REASONING_ENABLED = previousReasoning;
  });

  it("uses the owner-authorized Paper read result in the customer answer without any write", async () => {
    process.env.AGENT_V2_REASONING_ENABLED = "0";
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: {
        session: {
          id: "paper_private_id",
          strategyHash: "private_hash",
          status: "active",
          monitoring: {
            source: "persisted_paper_session",
            mode: "paper",
            exchangeCalled: false,
            realizedPnlUsdt: -25.5,
            unrealizedPnlUsdt: 4.25,
            unrealizedPnlAvailable: true,
            openPositionCount: 1,
            tradeCount: 12,
            signalCount: 18,
            realizedDrawdown: {
              available: true,
              scope: "realized_session_closes",
              maxDrawdownPct: 3.2,
              measuredSince: "2026-10-01T00:00:00.000Z",
            },
            persistedAt: "2026-10-14T01:02:03.000Z",
            heartbeatAt: "2026-10-14T01:02:00.000Z",
          },
        },
      },
    });

    const response = await postPaperQuestion("현재 모의매매 상태 알려줘", { paperSessionId: "paper_private_id" });
    expect(response.status).toBe(200);
    const result = await response.json() as AgentResponse;

    expect(result.conversationRoute?.requestedReadTools).toEqual(["paper.session"]);
    expect(result.conversationRoute?.requestedWriteTools).toEqual([]);
    expect(result.proposedAction).toBeNull();
    expect(result.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ labelKo: "Paper 실현 손익", value: "-25.5 USDT" }),
      expect.objectContaining({ labelKo: "Paper 미실현 손익", value: "+4.25 USDT (저장된 포지션 기준)" }),
      expect.objectContaining({ labelKo: "Paper 보유 포지션 수", value: "1개" }),
      expect.objectContaining({ labelKo: "Paper 실현 최대 낙폭", value: "3.2% (완료 거래 기준)" }),
    ]));
    expect(`${result.conclusionKo} ${result.explanationKo}`).toContain("-25.5 USDT");
    expect(`${result.conclusionKo} ${result.explanationKo}`).toContain("3.2% (완료 거래 기준)");
    expect(`${result.conclusionKo} ${result.explanationKo}`).not.toContain("paper_private_id");
    expect(`${result.conclusionKo} ${result.explanationKo}`).not.toContain("private_hash");
    expect(mocks.executeTool).toHaveBeenCalledWith(expect.objectContaining({
      toolId: "paper.session",
      input: { sessionId: "paper_private_id" },
      context: expect.objectContaining({ approved: false }),
    }));
  }, 30_000);

  it("answers no-active-session status without inventing metrics or an approval action", async () => {
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: {
        activeSessionId: null,
        activeStatus: null,
        exchangeCalled: false,
        monitoring: null,
        sessionCount: 0,
      },
    });
    const response = await postPaperQuestion("현재 모의매매 상태 알려줘");
    const result = await response.json() as AgentResponse;
    const answer = `${result.conclusionKo} ${result.explanationKo}`;

    expect(response.status).toBe(200);
    expect(result.conversationRoute?.requestedReadTools).toEqual(["paper.status"]);
    expect(result.conversationRoute?.requestedWriteTools).toEqual([]);
    expect(result.proposedAction).toBeNull();
    expect(answer).toContain("현재 확인 가능한 활성 세션이 없습니다.");
    expect(answer).not.toMatch(/손익|낙폭|승인 후 시작/);
  });

  it("reports failed and foreign-session reads as unavailable without performance values", async () => {
    mocks.executeTool.mockResolvedValue({
      ok: false,
      error: { code: "PAPER_SESSION_NOT_FOUND", message: "not available" },
    });
    const response = await postPaperQuestion("현재 모의매매 상태 알려줘", { paperSessionId: "paper_foreign_id" });
    const result = await response.json() as AgentResponse;
    const answer = `${result.conclusionKo} ${result.explanationKo}`;

    expect(response.status).toBe(200);
    expect(result.conversationRoute?.requestedReadTools).toEqual(["paper.session"]);
    expect(result.conversationRoute?.requestedWriteTools).toEqual([]);
    expect(result.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ labelKo: "Paper 성과 증거" }),
    ]));
    expect(answer).toContain("확인할 수 없습니다.");
    expect(answer).not.toMatch(/USDT|낙폭|승인 후 시작|paper_foreign_id/);
    expect(mocks.executeTool).toHaveBeenCalledWith(expect.objectContaining({
      context: expect.objectContaining({ userId: expect.any(String), approved: false }),
    }));
  });

  it("surfaces only verified linked Backtest baseline metrics in the Paper review", async () => {
    process.env.AGENT_V2_REASONING_ENABLED = "0";
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: {
        messageKo: "후속 탐색 제안입니다.",
        evidence: { source: "persisted_paper_session", sessionId: "paper_private_id" },
        backtestBaseline: {
          status: "verified",
          runId: "bt_private_id",
          strategyHash: "private_hash",
          symbol: "BTCUSDT",
          timeframe: "15m",
          fromDate: "2026-01-01",
          toDate: "2026-02-01",
          actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
          actualLastCandleTime: "2026-02-01T00:00:00.000Z",
          candleCount: 1000,
          metrics: { totalReturn: 0.12, mdd: -0.07, tradeCount: 14, winRate: 0.6, profitFactor: 1.35 },
        },
        execution: { jobCreated: false, jobStarted: false, exchangeCalled: false },
      },
    });

    const response = await postPaperQuestion(
      "이 모의매매 세션의 실제 기록을 검토해서 후속 탐색안을 제안해줘. 탐색을 생성하거나 시작하지 마.",
      { paperSessionId: "paper_private_id" },
    );
    const result = await response.json() as AgentResponse;
    const answer = `${result.conclusionKo} ${result.explanationKo}`;

    expect(response.status).toBe(200);
    expect(result.conversationRoute?.requestedReadTools).toEqual(["paper.follow_up_proposal"]);
    expect(result.conversationRoute?.requestedWriteTools).toEqual([]);
    expect(result.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ labelKo: "Backtest 기준 수익률", value: "12.00%" }),
      expect.objectContaining({ labelKo: "Backtest 기준 MDD", value: "-7.00%" }),
      expect.objectContaining({ labelKo: "Backtest 기준 거래 수", value: "14" }),
      expect.objectContaining({ labelKo: "Backtest 기준 승률", value: "60.0%" }),
      expect.objectContaining({ labelKo: "Backtest 기준 수익계수", value: "1.35" }),
      expect.objectContaining({ labelKo: "Paper·Backtest 비교 범위" }),
    ]));
    expect(answer).not.toContain("private_hash");
    expect(answer).not.toContain("bt_private_id");
  }, 30_000);

  it("states when a linked Backtest baseline is unavailable without fabricating metrics", async () => {
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: {
        messageKo: "후속 탐색 제안입니다.",
        backtestBaseline: { status: "unavailable" },
        execution: { jobCreated: false, jobStarted: false, exchangeCalled: false },
      },
    });
    const response = await postPaperQuestion(
      "이 모의매매 세션의 실제 기록을 검토해서 후속 탐색안을 제안해줘. 탐색을 생성하거나 시작하지 마.",
      { paperSessionId: "paper_private_id" },
    );
    const result = await response.json() as AgentResponse;

    expect(result.facts).toEqual(expect.arrayContaining([
      expect.objectContaining({
        labelKo: "연결 Backtest 기준 상태",
        value: "소유자·전략·실행 증거를 확인할 수 없어 기준값 제외",
      }),
    ]));
    expect(result.facts?.some((fact) => fact.labelKo === "Backtest 기준 수익률")).toBe(false);
  }, 30_000);

  it.each([
    ["paused", "일시 정지"],
    ["stopped", "종료"],
  ])("reports %s as persisted status, not a new start proposal", async (status, label) => {
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: { session: { id: "private_id", status, monitoring: null } },
    });
    const response = await postPaperQuestion("현재 모의매매 상태 알려줘", { paperSessionId: "paper_selected_id" });
    const result = await response.json() as AgentResponse;
    const answer = `${result.conclusionKo} ${result.explanationKo}`;

    expect(response.status).toBe(200);
    expect(result.conversationRoute?.requestedWriteTools).toEqual([]);
    expect(result.facts).toContainEqual(expect.objectContaining({
      labelKo: "Paper 세션 상태",
      value: label,
    }));
    expect(answer).toContain(label);
    expect(answer).not.toMatch(/승인 후 시작|USDT|수익률/);
  });

  it("does not propose Paper preparation over an existing active session", async () => {
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: {
        activeSessionId: "paper_current_private",
        activeStatus: "active",
        exchangeCalled: false,
        monitoring: null,
        sessionCount: 1,
      },
    });

    const response = await postPaperQuestion(
      "현재 선택한 전략으로 모의매매 계획 준비해",
      { strategyId: "strategy_paper_replacement" },
    );
    const result = await response.json() as AgentResponse;

    expect(response.status).toBe(200);
    expect(result.conversationRoute?.mode).toBe("READ_AND_ANSWER");
    expect(result.conversationRoute?.requestedReadTools).toEqual(["paper.status"]);
    expect(result.conversationRoute?.requestedWriteTools).toEqual([]);
    expect(result.proposedAction).toBeNull();
    expect(`${result.conclusionKo} ${result.explanationKo}`).toMatch(/현재.*모의매매.*세션|기존.*세션/);
    expect(`${result.conclusionKo} ${result.explanationKo}`).not.toContain("paper_current_private");
    expect(mocks.executeTool).toHaveBeenCalledTimes(1);
    expect(mocks.executeTool).toHaveBeenCalledWith(expect.objectContaining({
      toolId: "paper.status",
      context: expect.objectContaining({ approved: false }),
    }));
  }, 30_000);

  it("keeps Paper preparation approval-gated when the persisted slot is empty", async () => {
    mocks.executeTool.mockResolvedValue({
      ok: true,
      data: {
        activeSessionId: null,
        activeStatus: null,
        exchangeCalled: false,
        monitoring: null,
        sessionCount: 0,
      },
    });

    const response = await postPaperQuestion(
      "현재 선택한 전략으로 모의매매 계획 준비해",
      { strategyId: "strategy_paper_candidate" },
    );
    const result = await response.json() as AgentResponse;

    expect(response.status).toBe(200);
    expect(result.conversationRoute?.mode).toBe("PLAN_AND_APPROVE");
    expect(result.conversationRoute?.requestedWriteTools).toEqual(["paper.prepare"]);
    expect(result.conversationRoute?.requiresApproval).toBe(true);
    expect(result.proposedAction).toMatchObject({ requiresApproval: true });
    expect(mocks.executeTool).toHaveBeenCalledWith(expect.objectContaining({
      toolId: "paper.status",
      context: expect.objectContaining({ approved: false }),
    }));
  }, 30_000);
});
