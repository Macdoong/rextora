import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getPaperSessionById: vi.fn(),
  getStrategyById: vi.fn(),
  canReadStoredStrategy: vi.fn(),
  buildFollowUpResearch: vi.fn(),
  readPaperBacktestBaseline: vi.fn(),
  loadPaperPositionsSnapshot: vi.fn(),
  getFreshMarketPrices: vi.fn(),
}));

vi.mock("../src/lib/rextora/paper/paperSessionService", () => ({
  getPaperSessionById: mocks.getPaperSessionById,
  getActivePaperSessionService: vi.fn(),
  listPaperSessionsService: vi.fn(),
  readPaperBacktestBaseline: mocks.readPaperBacktestBaseline,
}));
vi.mock("../src/lib/rextora/strategy/strategyStore", () => ({
  getStrategyById: mocks.getStrategyById,
  listStrategies: vi.fn(() => []),
}));
vi.mock("../src/lib/rextora/auth/searchResourceAccess", () => ({
  canReadStoredStrategy: mocks.canReadStoredStrategy,
}));
vi.mock("../src/lib/rextora/strategySearch/followUpResearch", () => ({
  buildFollowUpResearch: mocks.buildFollowUpResearch,
}));
vi.mock("../src/lib/rextora/storage/tradeStore", () => ({
  loadPaperPositionsSnapshot: mocks.loadPaperPositionsSnapshot,
}));
vi.mock("../src/lib/rextora/marketDataStore", () => ({
  getFreshMarketPrices: mocks.getFreshMarketPrices,
  readPaperMarkPrices: () => {
    const prices = mocks.getFreshMarketPrices() as Map<string, number>;
    return prices.size > 0
      ? { provenance: "real_market_snapshot" as const, prices }
      : { provenance: "unavailable" as const, prices: new Map<string, number>() };
  },
}));

import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { getToolById } from "../src/lib/rextora/agent/v2/tools";
import { routeConversationTurn } from "../src/lib/rextora/agent/v2/conversation";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { readArgumentsForConversationTool } from "../src/lib/rextora/agent/v2/conversation/readToolArguments";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { storedToDefinition } from "../src/lib/rextora/strategy/definition/bridge";
import { computeStrategyHash } from "../src/lib/rextora/strategy/strategyHash";

function strategyFixture(id = "strategy_owned_1", threshold = 35) {
  const definition = defaultDefinition({
    strategyId: id,
    strategyName: "Owned Strategy",
    strategyType: "condition_builder",
  });
  definition.entryConditions.long.children = [{
    id: "rsi",
    type: "rsi",
    category: "indicator",
    enabled: true,
    parameters: { period: 14 },
    comparison: "below",
    value: threshold,
    validationStatus: "ok",
  }];
  const strategy = {
    id,
    name: "Owned Strategy",
    locked: false,
    params: {},
    paramsHash: "params-hash",
    definition,
  };
  return {
    strategy,
    strategyHash: computeStrategyHash(storedToDefinition(strategy as never)),
  };
}

describe("Paper follow-up proposal in AI Desk", () => {
  let currentStrategyHash: string;

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.loadPaperPositionsSnapshot.mockReturnValue({ available: false, positions: [] });
    mocks.getFreshMarketPrices.mockReturnValue(new Map());
    const current = strategyFixture();
    currentStrategyHash = current.strategyHash;
    mocks.getPaperSessionById.mockReturnValue({
      id: "paper_owned_1",
      status: "stopped",
      heartbeatAt: "2026-01-10T00:01:00.000Z",
      lastError: "",
      stopReason: "user_stop",
      strategyId: "strategy_owned_1",
      strategyName: "Owned Strategy",
      symbol: "ETHUSDT",
      timeframe: "1h",
      strategyHash: current.strategyHash,
      backtestRunId: "backtest_1",
      realizedPnl: -25,
      tradeCount: 1,
      signalCount: 3,
      evaluationCount: 8,
      evaluationTrackingStartedAt: "2026-01-10T00:00:00.000Z",
      realizedMaxDrawdownPct: 8.25,
      realizedDrawdownTrackingStartedAt: "2026-01-10T00:00:00.000Z",
    });
    mocks.getStrategyById.mockReturnValue(current.strategy);
    mocks.canReadStoredStrategy.mockReturnValue(true);
    mocks.readPaperBacktestBaseline.mockReturnValue({
      status: "verified",
      runId: "bt_owned_1",
      strategyHash: current.strategyHash,
      symbol: "ETHUSDT",
      timeframe: "1h",
      fromDate: "2026-01-01",
      toDate: "2026-02-01",
      actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
      actualLastCandleTime: "2026-02-01T00:00:00.000Z",
      candleCount: 744,
      metrics: { totalReturn: 0.1, mdd: -0.04, tradeCount: 8, winRate: 0.625, profitFactor: 1.4 },
    });
    mocks.buildFollowUpResearch.mockReturnValue({
      ok: true,
      mutationBlocked: false,
      researchBasis: { suggestedResearchBasisId: "paper_supplement" },
      paperFeedback: { paperMetrics: { realizedPnl: -25, tradeCount: 1 } },
      suggestedCreateJobBody: { symbols: ["BTCUSDT"] },
      searchSpaceMutation: null,
      messageKo: "저장된 Paper 세션 근거를 바탕으로 한 후속 탐색 제안입니다.",
    });
  });

  it("routes the Paper follow-up request to a non-executing read tool", () => {
    const route = routeConversationTurn({
      query:
        "이 모의매매 세션의 실제 기록을 검토해서 후속 탐색안을 제안해줘. 탐색을 생성하거나 시작하지 마.",
      history: [],
      entities: { ...emptyEntityMemory(), paperSessionId: "paper_owned_1" },
      lifecycleStage: null,
      pendingApprovals: [],
    });

    expect(route.mode).toBe("READ_AND_ANSWER");
    expect(route.requestedReadTools).toEqual(["paper.follow_up_proposal"]);
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.requiresApproval).toBe(false);
  });

  it("clarifies instead of inventing a Paper session", () => {
    const route = routeConversationTurn({
      query: "모의매매 세션으로 후속 탐색안을 제안해줘",
      history: [],
      entities: emptyEntityMemory(),
      lifecycleStage: null,
      pendingApprovals: [],
    });
    expect(route.mode).toBe("CLARIFY_REFERENCE");
    expect(route.requestedReadTools).toEqual([]);
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.clarificationQuestionKo).toContain("세션을 선택");
  });

  it("prepares an approval-gated Search plan from Paper evidence without treating it as Paper preparation", () => {
    const route = routeConversationTurn({
      query: "이 제안과 모의매매 기록을 바탕으로 약점을 보완하는 전략 탐색 계획을 준비해줘. 승인 전에는 탐색을 생성하거나 시작하지 마.",
      history: [],
      entities: {
        ...emptyEntityMemory(),
        paperSessionId: "paper_owned_1",
        strategyId: "strategy_owned_1",
      },
      lifecycleStage: null,
      pendingApprovals: [],
    });

    expect(route).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      legacyIntent: "prepare_search_plan",
      requestedReadTools: ["paper.follow_up_proposal"],
      requestedWriteTools: ["search.create", "search.start"],
      requiresApproval: true,
    });
  });

  it("requires a selected persisted Paper session before drafting a Paper-grounded Search plan", () => {
    const route = routeConversationTurn({
      query: "모의매매 기록으로 약점을 보완하는 전략 탐색 계획을 준비해줘",
      history: [],
      entities: emptyEntityMemory(),
      lifecycleStage: null,
      pendingApprovals: [],
    });

    expect(route.mode).toBe("CLARIFY_REFERENCE");
    expect(route.requestedReadTools).toEqual([]);
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.requiresApproval).toBe(false);
    expect(route.clarificationQuestionKo).toContain("저장 모의매매 세션");
  });

  it("uses only owned persisted session evidence and cannot create or start work", async () => {
    const result = await executeTool({
      toolId: "paper.follow_up_proposal",
      input: { sessionId: "paper_owned_1" },
      context: { userId: "user-1", userRole: "operator", approved: false },
    });

    expect(result.ok).toBe(true);
    expect(getToolById("paper.follow_up_proposal")).toMatchObject({
      executionMode: "read",
      requiresApproval: false,
    });
    expect(mocks.getPaperSessionById).toHaveBeenCalledWith("paper_owned_1", {
      actor: { userId: "user-1", role: "operator" },
    });
    expect(mocks.buildFollowUpResearch).toHaveBeenCalledWith(
      expect.objectContaining({
        source: "paper",
        strategyId: "strategy_owned_1",
        paperSessionId: "paper_owned_1",
        paperRealizedPnl: -25,
        paperUnrealizedPnl: null,
        paperTradeCount: 1,
        paperSignalCount: 3,
        paperEvaluationCount: 8,
        paperExpectedTrades: 8,
        paperExpectedMdd: 0.04,
        paperMdd: 0.0825,
        strategyHash: currentStrategyHash,
        backtestResultId: "backtest_1",
        symbol: "ETHUSDT",
        timeframe: "1h",
        paperOperational: {
          status: "stopped",
          heartbeatAt: "2026-01-10T00:01:00.000Z",
          failureRecorded: false,
          stopReasonCategory: "operator_stop",
        },
        paperDataWarning: null,
      }),
    );
    expect(result.data).toMatchObject({
      evidence: {
        source: "persisted_paper_session",
        operationalState: {
          status: "stopped",
          heartbeatAt: "2026-01-10T00:01:00.000Z",
          failureRecorded: false,
          stopReasonCategory: "operator_stop",
        },
        realizedPnl: -25,
        unrealizedPnlAvailable: false,
        unrealizedPnl: null,
        tradeCount: 1,
        signalCount: 3,
        evaluationCount: 8,
        evaluationTrackingStartedAt: "2026-01-10T00:00:00.000Z",
        realizedDrawdown: {
          available: true,
          scope: "realized_session_closes",
          maxDrawdownPct: 8.25,
          measuredSince: "2026-01-10T00:00:00.000Z",
        },
      },
      backtestBaseline: { status: "verified", metrics: { totalReturn: 0.1, mdd: -0.04, tradeCount: 8 } },
      execution: {
        jobCreated: false,
        jobStarted: false,
        exchangeCalled: false,
      },
    });
  });

  it("does not compare against unverified Backtest or unavailable realized-drawdown evidence", async () => {
    mocks.readPaperBacktestBaseline.mockReturnValue({ status: "unavailable" });
    mocks.getPaperSessionById.mockReturnValue({
      id: "paper_owned_1",
      status: "stopped",
      strategyId: "strategy_owned_1",
      strategyName: "Owned Strategy",
      symbol: "ETHUSDT",
      timeframe: "1h",
      strategyHash: currentStrategyHash,
      realizedPnl: -25,
      tradeCount: 1,
      realizedMaxDrawdownPct: null,
      realizedDrawdownTrackingStartedAt: null,
    });

    await executeTool({
      toolId: "paper.follow_up_proposal",
      input: { sessionId: "paper_owned_1" },
      context: { userId: "user-1", userRole: "operator", approved: false },
    });

    expect(mocks.buildFollowUpResearch).toHaveBeenCalledWith(
      expect.objectContaining({
        paperExpectedTrades: null,
        paperExpectedMdd: null,
        paperMdd: null,
      }),
    );
  });

  it("includes unrealized PnL only from persisted positions owned by this Paper session and strategy", async () => {
    mocks.loadPaperPositionsSnapshot.mockReturnValue({
      available: true,
      positions: [
        {
          mode: "PAPER",
          paperSessionId: "paper_owned_1",
          paperStrategyId: "strategy_owned_1",
          side: "Long",
          quantity: 1,
          unrealizedPnl: -8.25,
        },
        {
          mode: "PAPER",
          paperSessionId: "paper_other_session",
          paperStrategyId: "strategy_owned_1",
          side: "Long",
          quantity: 1,
          unrealizedPnl: 100,
        },
        {
          mode: "PAPER",
          paperSessionId: "paper_owned_1",
          paperStrategyId: "strategy_other",
          side: "Long",
          quantity: 1,
          unrealizedPnl: 50,
        },
        {
          mode: "LIVE",
          paperSessionId: "paper_owned_1",
          paperStrategyId: "strategy_owned_1",
          side: "Long",
          quantity: 1,
          unrealizedPnl: 500,
        },
      ],
    });

    const result = await executeTool({
      toolId: "paper.follow_up_proposal",
      input: { sessionId: "paper_owned_1" },
      context: { userId: "user-1", userRole: "operator", approved: false },
    });

    expect(result.ok).toBe(true);
    expect(mocks.buildFollowUpResearch).toHaveBeenCalledWith(expect.objectContaining({
      paperUnrealizedPnl: null,
    }));
    expect(result.data).toMatchObject({
      evidence: {
        source: "persisted_paper_session",
        unrealizedPnlAvailable: false,
        unrealizedPnl: null,
        unrealizedPnlStatus: "market_data_unavailable",
      },
      execution: { jobCreated: false, jobStarted: false, exchangeCalled: false },
    });
  });

  it("denies missing actor or inaccessible Paper session before proposal generation", async () => {
    const noActor = await executeTool({
      toolId: "paper.follow_up_proposal",
      input: { sessionId: "paper_owned_1" },
    });
    expect(noActor.ok).toBe(false);
    expect(mocks.buildFollowUpResearch).not.toHaveBeenCalled();

    mocks.getPaperSessionById.mockReturnValue(null);
    const inaccessible = await executeTool({
      toolId: "paper.follow_up_proposal",
      input: { sessionId: "paper_other_user" },
      context: { userId: "user-1", userRole: "operator" },
    });
    expect(inaccessible.ok).toBe(false);
    expect(mocks.buildFollowUpResearch).not.toHaveBeenCalled();
  });

  it("refuses a follow-up when the saved strategy definition changed after Paper", async () => {
    mocks.getStrategyById.mockReturnValue(strategyFixture("strategy_owned_1", 42).strategy);

    const result = await executeTool({
      toolId: "paper.follow_up_proposal",
      input: { sessionId: "paper_owned_1" },
      context: { userId: "user-1", userRole: "operator", approved: false },
    });

    expect(result.ok).toBe(false);
    expect(result.errorMessage).toContain("PAPER_STRATEGY_DEFINITION_CHANGED");
    expect(mocks.buildFollowUpResearch).not.toHaveBeenCalled();
  });

  it("uses the selected Paper entity as the tool argument", () => {
    expect(
      readArgumentsForConversationTool("paper.follow_up_proposal", {
        ...emptyEntityMemory(),
        paperSessionId: "paper_selected_2",
      }),
    ).toEqual({ sessionId: "paper_selected_2" });
  });

  it("forwards unrealized PnL recalculated from the latest fresh quote", async () => {
    mocks.loadPaperPositionsSnapshot.mockReturnValue({
      available: true,
      positions: [{
        id: "position-owned",
        symbol: "ETHUSDT",
        side: "Long",
        entryPrice: 100,
        currentPrice: 101,
        quantity: 2,
        unrealizedPnl: 2,
        mode: "PAPER",
        paperSessionId: "paper_owned_1",
        paperStrategyId: "strategy_owned_1",
      }],
    });
    mocks.getFreshMarketPrices.mockReturnValue(new Map([["ETHUSDT", 110]]));

    const result = await executeTool({
      toolId: "paper.follow_up_proposal",
      input: { sessionId: "paper_owned_1" },
      context: { userId: "user-1", userRole: "operator", approved: false },
    });

    expect(result.ok).toBe(true);
    expect(mocks.buildFollowUpResearch).toHaveBeenCalledWith(
      expect.objectContaining({ paperUnrealizedPnl: 20 }),
    );
    expect(result.data).toMatchObject({
      evidence: {
        unrealizedPnlAvailable: true,
        unrealizedPnl: 20,
      },
      execution: { jobCreated: false, jobStarted: false, exchangeCalled: false },
    });
  });
});
