/**
 * AI Agent Intent Parser — unit tests.
 * Verifies Korean + English query classification without any I/O.
 */
import { describe, expect, it } from "vitest";
import {
  extractCompareSymbols,
  extractExplicitSearchSymbol,
  parseIntent,
} from "../src/lib/rextora/agent/intentParser";
import { detectGoal } from "../src/lib/rextora/agent/goalDetector";
import { routeConversationTurn } from "../src/lib/rextora/agent/v2/conversation/conversationRouter";

describe("agentIntentParser", () => {
  it("detects exact Search pause and resume requests", () => {
    expect(parseIntent("현재 작업 중지해").type).toBe("search_pause_request");
    expect(parseIntent("다시 시작해").type).toBe("search_resume_request");
    expect(parseIntent(
      "현재 저장된 전략 탐색을 재개해줘. 실행 계획만 준비하고, 내가 승인하기 전까지 실행은 시작하지 마.",
    ).type).toBe("search_resume_request");
  });

  it("distinguishes explicit Search cancellation from cancelling a pending approval", () => {
    const activeSearchQuery = "현재 탐색 작업을 취소해 주세요";
    expect(parseIntent(activeSearchQuery).type).toBe("search_cancel_request");
    expect(detectGoal({ query: activeSearchQuery, entities: { jobId: "search_owned" } }).intent.type)
      .toBe("search_cancel_request");
    expect(parseIntent("취소").type).toBe("cancel_pending");
  });

  it("distinguishes a plan comparison from strategy comparison", () => {
    expect(parseIntent("방금 계획과 무엇이 달라?").type).toBe("compare_plans");
  });

  it("routes a conversational timeframe edit to Search plan modification", () => {
    expect(parseIntent("15분 말고 1시간으로 해").type).toBe("prepare_search_plan");
    expect(parseIntent("같은 조건으로 1시간봉 탐색 계획을 준비해 주세요.").type).toBe("prepare_search_plan");
  });

  it("routes a polite strategy-discovery request into plan validation", () => {
    const objective = "BTCUSDT 15분봉에서 거래 빈도가 낮은 전략을 찾아 주세요.";
    expect(parseIntent(objective).type).toBe("prepare_search_plan");
    expect(extractExplicitSearchSymbol(objective)).toBe("BTCUSDT");
  });

  it("routes an explicitly requested strategy validation to plan validation even when its family is unsupported", () => {
    const objective = "BTCUSDT 15분봉 mean reversion 전략을 검증해 주세요.";
    expect(parseIntent(objective).type).toBe("prepare_search_plan");
    expect(routeConversationTurn({
      query: objective,
      history: [],
      entities: {} as never,
      lifecycleStage: null,
      pendingApprovals: [],
    })).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      legacyIntent: "prepare_search_plan",
      requiresApproval: true,
      requestedWriteTools: ["search.create", "search.start"],
    });
  });

  it("routes a SOLUSDT five-minute research objective to an approval-gated Search plan", () => {
    const objective = "SOLUSDT 5분봉에서 최대 낙폭 18% 이하인 후보를 한 개만 탐색하고 최대 1회 실험, 실행시간 60초로 제한해 주세요. 수수료율 0.04%, 슬리피지율 0.02%를 적용하고 실행 전 승인을 기다리세요.";
    expect(parseIntent(objective).type).toBe("prepare_search_plan");
    expect(extractExplicitSearchSymbol(objective)).toBe("SOLUSDT");
    expect(routeConversationTurn({
      query: objective,
      history: [],
      entities: {} as never,
      lifecycleStage: null,
      pendingApprovals: [],
    })).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      legacyIntent: "prepare_search_plan",
      requiresApproval: true,
      requestedWriteTools: ["search.create", "search.start"],
    });
  });

  it("routes a natural English XRP objective to an explicit Search approval plan", () => {
    const objective = "Please research a strategy for XRPUSDT on a 15m timeframe and find one candidate.";
    expect(parseIntent(objective).type).toBe("prepare_search_plan");
    expect(extractExplicitSearchSymbol(objective)).toBe("XRPUSDT");
    expect(routeConversationTurn({
      query: objective,
      history: [],
      entities: {} as never,
      lifecycleStage: null,
      pendingApprovals: [],
    })).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      legacyIntent: "prepare_search_plan",
      requiresApproval: true,
      requestedWriteTools: ["search.create", "search.start"],
    });
  });

  it("does not interpret ATR stop-loss language as a Search cancellation command", () => {
    const objective = "Please research a strategy for BTCUSDT on a 15m timeframe using ATR stop-loss and take-profit, limit it to one candidate, and wait for approval.";

    expect(parseIntent(objective).type).toBe("prepare_search_plan");
    expect(parseIntent(objective.replace("stop-loss", "stop loss")).type).toBe("prepare_search_plan");
    expect(parseIntent("Please stop the current BTCUSDT search.").type).toBe("search_cancel_request");
  });

  it("routes a hypothesis-validation plan request into approval instead of generic Results guidance", () => {
    const query = "BTCUSDT 15분봉 실제 과거 데이터에서 공급·수요(supply_demand) 재진입 가설을 검증할 계획을 준비하세요. 최대 낙폭 12% 이하, 거래 30회 이상, 누적 수익률 0% 이상. 후보·실험 최대 20회, 5분 제한, 비용 스트레스와 파라미터 안정성 검증은 유지하세요. 계획은 승인 전 실행하지 마세요.";

    expect(parseIntent(query).type).toBe("prepare_search_plan");
    expect(routeConversationTurn({
      query,
      history: [],
      entities: {} as never,
      lifecycleStage: null,
      pendingApprovals: [],
    })).toMatchObject({
      mode: "PLAN_AND_APPROVE",
      legacyIntent: "prepare_search_plan",
      requiresApproval: true,
      requestedWriteTools: ["search.create", "search.start"],
    });
  });

  it("routes Research Brain evidence questions", () => {
    for (const query of [
      "통과 후보가 없는 이유를 설명해줘",
      "필수 검증 근거 목록을 보여줘",
      "이전 탐색과 겹치지 않는 연구를 해줘",
      "왜 이 조합을 추천해?",
      "실패 원인을 분석하고 다른 설정으로 다시 해",
      "두 전략 중 무엇을 먼저 백테스트해야 해?",
      "수수료 때문에 실패한 건지 분석해",
      "MDD가 높아진 원인을 근거로 설명해",
      "아직 검증하지 않은 패턴 조합을 찾아줘",
    ]) {
      expect(parseIntent(query).type).toBe("research_analysis");
    }
  });

  it("routes no-candidate follow-ups to the selected persisted research report", () => {
    for (const query of [
      "통과 후보가 없는 이유를 설명해줘",
      "필수 검증 근거 목록을 보여줘",
    ]) {
      expect(routeConversationTurn({
        query,
        history: [],
        entities: { jobId: "search_selected_1" },
        lifecycleStage: "search_completed",
        pendingApprovals: [],
        selectedUiObject: null,
        priorConversationTopic: "backtest_analysis",
      })).toMatchObject({
        mode: "READ_AND_ANSWER",
        legacyIntent: "research_analysis",
        requestedReadTools: ["research.summary"],
        requestedWriteTools: [],
        requiresApproval: false,
      });
    }
  });

  it("routes result promotion through an explicit approval intent", () => {
    expect(parseIntent("선택한 결과를 전략으로 승격해").type).toBe(
      "results_promote_request",
    );
    expect(parseIntent("현재 선택한 탐색의 최상위 후보를 전략으로 등록해줘").type).toBe(
      "results_promote_request",
    );
    expect(parseIntent("best candidate promote to strategy").type).toBe(
      "results_promote_request",
    );
  });

  it("preserves an explicitly selected promotion candidate rank", () => {
    expect(parseIntent("후보 2를 전략으로 등록해줘")).toMatchObject({
      type: "results_promote_request",
      params: { candidateRank: "2" },
    });
    expect(parseIntent("2번 후보를 전략으로 승격해줘").params.candidateRank).toBe("2");
    expect(parseIntent("promote candidate #3 to strategy").params.candidateRank).toBe("3");
    expect(parseIntent("현재 선택한 탐색의 최상위 후보를 전략으로 등록해줘").params)
      .not.toHaveProperty("candidateRank");
  });

  it("routes verified memory recall questions", () => {
    expect(parseIntent("우리가 무엇을 배웠어?").type).toBe("memory_recall");
    expect(parseIntent("이전 거절 이유를 기억해서 알려줘").type).toBe("memory_recall");
  });

  it("detects search_status from Korean query", () => {
    expect(parseIntent("탐색 상태 알려줘").type).toBe("search_status");
    expect(parseIntent("현재 연구 어디까지 됐어").type).toBe("search_status");
    expect(parseIntent("전략 탐색 진행됐나").type).toBe("search_status");
  });

  it("detects search_status from English query", () => {
    expect(parseIntent("what is the search status").type).toBe("search_status");
    expect(parseIntent("strategy search progress").type).toBe("search_status");
  });

  it("detects explain_strategy", () => {
    expect(parseIntent("SAFE 전략 설명해줘").type).toBe("explain_strategy");
    expect(parseIntent("이 전략 어떻게 작동해").type).toBe("explain_strategy");
    expect(parseIntent("order block 전략 뭐야").type).toBe("explain_strategy");
  });

  it("detects backtest_summary", () => {
    expect(parseIntent("최근 백테스트 결과 보여줘").type).toBe("backtest_summary");
    expect(parseIntent("BTC 백테스트 어떻게 됐어").type).toBe("backtest_summary");
    expect(parseIntent("backtest summary").type).toBe("backtest_summary");
  });

  it("extracts symbol from backtest query", () => {
    const intent = parseIntent("ETH 백테스트 결과 어떻게 됐어");
    expect(intent.type).toBe("backtest_summary");
    expect(intent.params.symbol).toBe("ETH");
  });

  it("detects explain_rejection", () => {
    expect(parseIntent("왜 거부됐어").type).toBe("explain_rejection");
    expect(parseIntent("SAFE가 왜 차단했어").type).toBe("explain_rejection");
    expect(parseIntent("why was this rejected").type).toBe("explain_rejection");
  });

  it("detects compare_strategies and extracts two symbols", () => {
    const intent = parseIntent("BTC와 ETH 전략을 비교해줘");
    expect(intent.type).toBe("compare_strategies");
    expect(intent.params.symbolA).toBe("BTC");
    expect(intent.params.symbolB).toBe("ETH");
  });

  it("extractCompareSymbols keeps unique order", () => {
    expect(extractCompareSymbols("ETH BTC ETH")).toEqual({
      symbolA: "ETH",
      symbol: "ETH",
      symbolB: "BTC",
    });
  });

  it("detects risk_summary", () => {
    expect(parseIntent("리스크 현황 어때").type).toBe("risk_summary");
    expect(parseIntent("MDD 현재 얼마야").type).toBe("risk_summary");
    expect(parseIntent("왜 MDD 높아?").type).toBe("risk_summary");
    expect(parseIntent("손익비 알려줘").type).toBe("risk_summary");
  });

  it("detects market_status", () => {
    expect(parseIntent("시장 상황 어때").type).toBe("market_status");
    expect(parseIntent("지금 BTC 괜찮아").type).toBe("market_status");
  });

  it("routes required operator prompts to evidence-backed intents", () => {
    expect(parseIntent("현재 탐색 상태 알려줘").type).toBe("search_status");
    expect(parseIntent("이 전략의 MDD가 높은 이유는?").type).toBe("risk_summary");
    expect(parseIntent("비용이 수익에 얼마나 영향을 줬어?").type).toBe(
      "backtest_summary",
    );
    expect(parseIntent("모의매매 가능한 전략 보여줘").type).toBe(
      "explain_strategy",
    );
  });

  it("detects paper_start_request without executing", () => {
    expect(parseIntent("Paper 시작해줘").type).toBe("paper_start_request");
    expect(parseIntent("모의매매 시작").type).toBe("paper_start_request");
    expect(parseIntent("이 전략을 Paper로 시작해줘").type).toBe(
      "paper_start_request",
    );
    expect(parseIntent("paper 실행").type).toBe("paper_start_request");
  });

  it("detects search_failure_explanation", () => {
    expect(parseIntent("실패한 탐색 원인을 설명해줘").type).toBe(
      "search_failure_explanation",
    );
    expect(parseIntent("왜 탐색이 실패했어").type).toBe(
      "search_failure_explanation",
    );
  });

  it("detects recommend_next including best-strategy prompts", () => {
    expect(parseIntent("다음에 뭐 해야 해").type).toBe("recommend_next");
    expect(parseIntent("다음에 뭘 해야 하지?").type).toBe("recommend_next");
    expect(parseIntent("추천해줘").type).toBe("recommend_next");
    expect(parseIntent("현재 가장 좋은 전략은?").type).toBe("recommend_next");
    expect(parseIntent("왜 이 전략을 추천했어?").type).toBe("recommend_next");
  });

  it("detects first_run_help and demo_overview", () => {
    // "지금/오늘 뭘 해야" is lifecycle recommend (working session), not first-run-only
    expect(parseIntent("지금 뭘 해야 해?").type).toBe("recommend_next");
    expect(parseIntent("오늘 뭘 해야 해?").type).toBe("recommend_next");
    expect(parseIntent("결과가 왜 없어?").type).toBe("first_run_help");
    expect(parseIntent("처음에는 어떻게 시작해?").type).toBe("first_run_help");
    expect(parseIntent("데모 보여줘").type).toBe("demo_overview");
    expect(parseIntent("demo overview").type).toBe("demo_overview");
  });

  it("blocks write intents first", () => {
    expect(parseIntent("지금 BTC 매수해줘").type).toBe("execute_trade");
    expect(parseIntent("SAFE 전략 수정해줘").type).toBe("modify_safe");
    expect(parseIntent("실전 매매 시작해줘").type).toBe("start_live");
  });

  it("falls back to unknown for unrecognised queries", () => {
    expect(parseIntent("안녕하세요").type).toBe("unknown");
    expect(parseIntent("hello world").type).toBe("unknown");
    expect(parseIntent("").type).toBe("unknown");
  });

  it("confidence is positive for recognised intents and 0 for unknown", () => {
    expect(parseIntent("탐색 상태 알려줘").confidence).toBeGreaterThan(0);
    expect(parseIntent("unknown gibberish xyz").confidence).toBe(0);
  });

  it("preserves rawQuery", () => {
    const q = "  탐색 상태 알려줘  ";
    expect(parseIntent(q).rawQuery).toBe("탐색 상태 알려줘");
  });
});
