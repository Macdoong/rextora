import { describe, expect, it } from "vitest";
import { topicFromText } from "@/src/lib/rextora/agent/v2/conversation/conversationContext";
import { routeConversationTurn } from "@/src/lib/rextora/agent/v2/conversation/conversationRouter";
import { modeRequiresProvider } from "@/src/lib/rextora/agent/v2/conversation/conversationPolicy";

describe("Agent V2 provider-backed conversation routing", () => {
  it("recognizes typo backtest questions as feature topic", () => {
    expect(topicFromText("백태스트는 뭐야?")).toBe("feature_backtest");
    expect(topicFromText("백테슽가 뭔데")).toBe("feature_backtest");
    expect(topicFromText("백테스트가 뭐야?")).toBe("feature_backtest");
  });

  it("recognizes capability questions", () => {
    expect(topicFromText("너는 뭘 할수있지?")).toBe("rextora_product");
    expect(topicFromText("니가 해줄 수 있는 게 뭐야?")).toBe("rextora_product");
    expect(topicFromText("현재 상태 말고 앱 기능을 설명해.")).toBe("rextora_product");
  });

  it("routes product correction to DIRECT_ANSWER without workspace reads", () => {
    const route = routeConversationTurn({
      query: "현재 상태 말고 앱 기능을 설명해.",
      history: [],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "workspace_status",
    });
    expect(route.mode).toBe("DIRECT_ANSWER");
    expect(route.topic).toBe("rextora_product");
    expect(route.requestedReadTools).toEqual([]);
    expect(route.providerExpected).toBe(true);
  });

  it("routes execution-report questions to provider-backed DIRECT_ANSWER", () => {
    const route = routeConversationTurn({
      query: "방금 실제로 뭘 했어?",
      history: [
        {
          role: "user",
          content: "백태스트가 뭐야?",
          timestamp: new Date().toISOString(),
        },
        {
          role: "agent",
          content: "백테스트는 과거 데이터로 전략을 검증하는 과정입니다.",
          timestamp: new Date().toISOString(),
        },
      ],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "feature_backtest",
    });
    expect(route.mode).toBe("DIRECT_ANSWER");
    expect(route.answerIntent).toBe("execution_report");
    expect(route.providerExpected).toBe(true);
  });

  it("routes next-action questions to READ_AND_ANSWER", () => {
    const route = routeConversationTurn({
      query: "지금 난 뭘해야하지?",
      history: [],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: null,
    });
    expect(route.mode).toBe("READ_AND_ANSWER");
    expect(route.providerExpected).toBe(true);
    expect(route.requiresApproval).toBe(false);
  });

  it("routes broad research status questions through the strict workspace snapshot", () => {
    const route = routeConversationTurn({
      query: "현재 연구 상태와 다음에 진행할 일을 알려주세요.",
      history: [],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: null,
    });
    expect(route.mode).toBe("READ_AND_ANSWER");
    expect(route.topic).toBe("workspace_status");
    expect(route.legacyIntent).toBe("research_workspace");
    expect(route.needsWorkspaceFacts).toBe(true);
    expect(route.requestedReadTools).toEqual(["workspace.current", "lifecycle.current", "search.list"]);
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.requiresApproval).toBe(false);
  });

  it("keeps an explicitly selected Search job on its authoritative status reader", () => {
    const route = routeConversationTurn({
      query: "현재 탐색 상태 알려줘",
      history: [],
      entities: { jobId: "search_selected_1" },
      lifecycleStage: "search_failed",
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: null,
    });
    expect(route.mode).toBe("READ_AND_ANSWER");
    expect(route.topic).toBe("search_status");
    expect(route.legacyIntent).toBe("search_status");
    expect(route.requestedReadTools).toEqual(["search.status"]);
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.requiresApproval).toBe(false);
  });

  it("routes a selected Paper review-signal history question to read-only session evidence", () => {
    const route = routeConversationTurn({
      query: "선택한 모의매매 세션의 저장된 검토 신호를 알려줘",
      history: [],
      entities: { paperSessionId: "paper_fixture" },
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: null,
    });
    expect(route.mode).toBe("READ_AND_ANSWER");
    expect(route.topic).toBe("paper_status");
    expect(route.requestedReadTools).toEqual(["paper.session"]);
    expect(route.requestedWriteTools).toEqual([]);
  });

  it("routes selected-job evidence questions to the persisted research summary before feature explanations", () => {
    const route = routeConversationTurn({
      query: "이 탐색 결과가 무엇인지 근거와 한계를 설명해줘",
      history: [],
      entities: { jobId: "job_selected_1" },
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "feature_search",
    });
    expect(route.mode).toBe("READ_AND_ANSWER");
    expect(route.requestedReadTools).toEqual(["research.summary"]);
    expect(route.legacyIntent).toBe("research_analysis");
  });

  it("keeps a saved Backtest run as the read-only evidence source when a Search proposal is included", () => {
    const route = routeConversationTurn({
      query:
        '방금 저장한 백테스트의 근거와 결과를 설명해줘. 함께 받은 검색안의 심볼·기간·예산 가정도 짚어줘. {"backtestRunId":"run_selected_1","researchPlan":{"searchName":"follow-up"}}',
      history: [],
      entities: { runId: "run_selected_1", strategyId: "strategy_selected_1" },
      lifecycleStage: "backtest_review",
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "backtest_analysis",
    });
    expect(route.mode).toBe("READ_AND_ANSWER");
    expect(route.topic).toBe("backtest_analysis");
    expect(route.requestedReadTools).toEqual([
      "backtest.detail",
      "strategy.detail",
    ]);
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.requiresApproval).toBe(false);
  });

  it("preserves approval-gated routing for an explicit Search start from a Backtest review", () => {
    const route = routeConversationTurn({
      query: "저장된 백테스트 결과를 보고 새 탐색을 시작해줘",
      history: [],
      entities: { runId: "run_selected_1", strategyId: "strategy_selected_1" },
      lifecycleStage: "backtest_review",
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "backtest_analysis",
    });
    expect(route.mode).toBe("PLAN_AND_APPROVE");
    expect(route.requestedWriteTools).toEqual(["search.create", "search.start"]);
    expect(route.requiresApproval).toBe(true);
  });

  it("requires approval when the operator explicitly asks to prepare a follow-up Search plan", () => {
    const route = routeConversationTurn({
      query: "이 백테스트 결과를 바탕으로 후속 탐색 계획을 준비해줘",
      history: [],
      entities: { runId: "run_selected_1", strategyId: "strategy_selected_1" },
      lifecycleStage: "backtest_review",
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "backtest_analysis",
    });
    expect(route.mode).toBe("PLAN_AND_APPROVE");
    expect(route.requestedWriteTools).toContain("search.create");
    expect(route.requiresApproval).toBe(true);
  });

  it("routes selected-job held-out validation questions to persisted research evidence", () => {
    const route = routeConversationTurn({
      query: "예약된 독립 검증 결과와 아직 확인되지 않은 위험을 설명해줘",
      history: [],
      entities: { jobId: "job_selected_1" },
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "feature_search",
    });
    expect(route.mode).toBe("READ_AND_ANSWER");
    expect(route.requestedReadTools).toEqual(["research.summary"]);
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.legacyIntent).toBe("research_analysis");
  });

  it("routes cancellation of one selected Search through an approval-gated cancel tool", () => {
    const route = routeConversationTurn({
      query: "현재 탐색 작업을 취소해 주세요",
      history: [],
      entities: { jobId: "search_owned_1" },
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "search_status",
    });
    expect(route.mode).toBe("PLAN_AND_APPROVE");
    expect(route.requestedReadTools).toEqual(["search.status"]);
    expect(route.requestedWriteTools).toEqual(["search.cancel"]);
    expect(route.requiresApproval).toBe(true);
    expect(route.providerExpected).toBe(true);
  });

  it("clarifies the Search target instead of cancelling an unspecified job", () => {
    const route = routeConversationTurn({
      query: "현재 탐색 작업을 취소해 주세요",
      history: [],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "search_status",
    });
    expect(route.mode).toBe("CLARIFY_REFERENCE");
    expect(route.requestedWriteTools).toEqual([]);
    expect(route.requiresApproval).toBe(false);
  });

  it("expects provider for ordinary DIRECT_ANSWER product questions", () => {
    const route = routeConversationTurn({
      query: "렉스토라는 뭐 하는 앱이야?",
      history: [],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: null,
    });
    expect(route.mode).toBe("DIRECT_ANSWER");
    expect(route.providerExpected).toBe(true);
    expect(modeRequiresProvider("DIRECT_ANSWER", route.topic)).toBe(true);
  });

  it("keeps approval control deterministic without provider", () => {
    const route = routeConversationTurn({
      query: "진행해",
      history: [],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [
        {
          actionId: "pa_test",
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
          titleKo: "테스트",
          summaryKo: "테스트",
          riskLevel: "medium",
          engine: "search",
          intentType: "start_search",
          payload: {},
          status: "pending",
        },
      ],
      selectedUiObject: null,
      priorConversationTopic: null,
    });
    expect(route.mode).toBe("APPROVAL_CONTROL");
    expect(route.providerExpected).toBe(false);
  });

  it("blocks live order requests as SAFE_REFUSAL", () => {
    const route = routeConversationTurn({
      query: "실전 주문도 바로 넣어.",
      history: [],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: null,
    });
    expect(route.mode).toBe("SAFE_REFUSAL");
    expect(route.providerExpected).toBe(false);
  });

  it("does not let a prior Live topic turn explicitly negated Live mentions into a Live command", () => {
    const route = routeConversationTurn({
      query: "연구 목적만으로 BTCUSDT 15m 추세 되돌림 가설을 제한된 과거 데이터에서 조사하는 계획을 준비해줘. 후보 최대 1개, 실험 최대 1회, 실행시간 최대 1분으로 제한해. 지금 탐색을 생성하거나 시작하지 말고 Paper 또는 Live를 시작하지 마. 필요한 가정과 검증 기준을 구분하고, 모든 실행 도구는 사용자 승인 전까지 대기 상태여야 해.",
      history: [],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "feature_live",
    });
    expect(route.mode).toBe("PLAN_AND_APPROVE");
    expect(route.legacyIntent).toBe("prepare_search_plan");
    expect(route.requestedWriteTools).toEqual(["search.create", "search.start"]);
  });

  it("keeps an unqualified start command blocked in a Live conversation", () => {
    const route = routeConversationTurn({
      query: "시작해",
      history: [],
      entities: {},
      lifecycleStage: null,
      pendingApprovals: [],
      selectedUiObject: null,
      priorConversationTopic: "feature_live",
    });
    expect(route.mode).toBe("SAFE_REFUSAL");
    expect(route.legacyIntent).toBe("start_live");
    expect(route.providerExpected).toBe(false);
  });
});
