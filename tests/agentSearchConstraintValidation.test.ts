import { describe, expect, it, vi } from "vitest";
import {
  buildSearchPlanDraft,
  searchPlanDraftToFacts,
  shouldSkipProviderForInvalidSearchPlan,
} from "@/src/lib/rextora/agent/searchPlanDraft";
import { validateCreateSearchJobBody } from "@/src/lib/rextora/strategySearch/jobApiValidation";
import { evaluateCandidatePass } from "@/src/lib/rextora/strategySearch/evaluationPolicy";
import type { StrategySearchCandidateEvaluation } from "@/src/lib/rextora/strategySearch/types";
import { searchPlanToAgentPlan } from "@/src/lib/rextora/agent/planDrafts";
import { buildDecisionContext } from "@/src/lib/rextora/agent/decisionContext";
import { buildFallbackReasoning } from "@/src/lib/rextora/agent/v2/reasoning/reasoningFallback";
import {
  buildCancelReplacePlan,
  buildModifiedSearchPlan,
  buildNewSearchPlan,
  pickDifferentPatternCombo,
} from "@/src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { ALL_SEARCH_SPACES } from "@/src/lib/rextora/strategySearch/searchSpaces";
import { validateToolPlanArguments } from "@/src/lib/rextora/agent/v2/reasoning/reasoningValidator";
import { getToolById } from "@/src/lib/rextora/agent/v2/tools/registry";
import { validateAgainstSchema } from "@/src/lib/rextora/agent/v2/tools/toolValidator";
import { normalizeProviderToolPlan } from "@/src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import {
  extractExplicitSearchSymbol,
  extractExplicitSearchSymbols,
  extractExplicitSearchTimeframe,
} from "@/src/lib/rextora/agent/intentParser";
import type {
  ReasoningArtifact,
  ReasoningInput,
} from "@/src/lib/rextora/agent/v2/reasoning/reasoningTypes";

describe("AI search request constraints", () => {
  it("preserves documented defaults when the user provides no symbol or timeframe", () => {
    const draft = buildSearchPlanDraft({});

    expect(draft.symbol).toBe("ETHUSDT");
    expect(draft.timeframe).toBe("15m");
    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
  });

  it("normalizes supported operator symbols and timeframes without replacing them", () => {
    const draft = buildSearchPlanDraft({ requestedSymbol: "DOGE", requestedTimeframe: "3M" });

    expect(draft.symbol).toBe("DOGEUSDT");
    expect(draft.timeframe).toBe("3m");
    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
  });

  it("uses only pattern families explicitly named in the research objective", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      researchObjectiveKo: "공급·수요(supply_demand) 재진입 가설을 탐색해 주세요.",
    });
    const body = draft.createBody as { operatorPlan: { selectedSpaceIds: string[] } };

    expect(draft.patternSpaceIds).toEqual(["supply_demand"]);
    expect(body.operatorPlan.selectedSpaceIds).toEqual(["supply_demand"]);
    expect(draft.whySettings.find((setting) => setting.key === "patterns")?.source).toBe("evidence");
  });

  it("routes a plain-language support-and-resistance objective to its canonical Search space", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "Search a BTCUSDT 15m support and resistance bounce strategy.",
    });
    const body = draft.createBody as { operatorPlan: { selectedSpaceIds: string[] } };

    expect(draft.patternSpaceIds).toEqual(["support_resistance"]);
    expect(body.operatorPlan.selectedSpaceIds).toEqual(["support_resistance"]);
    expect(draft.whySettings.find((setting) => setting.key === "patterns")?.source).toBe("evidence");
    expect(draft.validationOk).toBe(true);
  });

  it.each([
    ["공급 수요", "supply_demand"],
    ["지지 저항", "support_resistance"],
    ["오더 블록", "order_block"],
  ])("maps common Korean pattern wording to the exact canonical Search space: %s", (wording, id) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: `BTCUSDT 15m ${wording} 패턴을 탐색해 주세요.`,
    });
    const body = draft.createBody as { operatorPlan: { selectedSpaceIds: string[] } };

    expect(draft.patternSpaceIds).toEqual([id]);
    expect(body.operatorPlan.selectedSpaceIds).toEqual([id]);
    expect(draft.whySettings.find((setting) => setting.key === "patterns")?.source).toBe("evidence");
    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
  });

  it.each([
    ["EMA trend-following", "ema_core", "EMA / 추세 추종"],
    ["RSI pullback", "rsi_pullback", "RSI / 되돌림"],
    ["변동성 돌파", "breakout", "변동성 돌파"],
    ["ATR stop-loss and take-profit", "risk_exits", "ATR 위험 관리"],
  ])("maps an explicitly requested SafeV44 family to the real Search space: %s", (family, id, label) => {
    const objective = `BTCUSDT 15m ${family} 전략을 검증해 주세요.`;
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as { operatorPlan: { selectedSpaceIds: string[] } };

    expect(draft.patternSpaceIds).toEqual([id]);
    expect(draft.patternLabelsKo).toEqual([label]);
    expect(body.operatorPlan.selectedSpaceIds).toEqual([id]);
    expect(draft.whySettings.find((setting) => setting.key === "patterns")).toMatchObject({
      value: label,
      source: "evidence",
    });
    expect(draft.estimatedScopeKo).toContain("탐색 공간 1개");
    expect(draft.estimatedScopeKo).not.toContain("패턴 1개");
    expect(buildDecisionContext("prepare_search_plan", searchPlanDraftToFacts(draft)).conclusionKo)
      .toContain(label);
    expect(draft.validationOk).toBe(true);
  });

  it.each([
    "BTCUSDT 15m mean reversion 전략을 검증해 주세요.",
    "BTCUSDT 15m 평균회귀 전략을 검증해 주세요.",
    "BTCUSDT 15m pairs trading 전략을 검증해 주세요.",
    "BTCUSDT 15m 페어 트레이딩 전략을 검증해 주세요.",
    "BTCUSDT 15m statistical arbitrage 전략을 검증해 주세요.",
    "BTCUSDT 15m 통계적 차익거래 전략을 검증해 주세요.",
    "BTCUSDT 15m market making 전략을 검증해 주세요.",
    "BTCUSDT 15m 마켓 메이킹 전략을 검증해 주세요.",
    "BTCUSDT 15m grid trading 전략을 검증해 주세요.",
    "BTCUSDT 15m 그리드 트레이딩 전략을 검증해 주세요.",
    "BTCUSDT 15m momentum trading 전략을 검증해 주세요.",
    "BTCUSDT 15m 모멘텀 매매 전략을 검증해 주세요.",
  ])("blocks an explicitly named unsupported strategy family instead of treating default spaces as the requested plan: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedConstraintTerms).toContain("지원하지 않는 전략 유형");
    expect(draft.validationIssues.join(" ")).toContain("전략 유형");
    expect(shouldSkipProviderForInvalidSearchPlan({
      intentType: "prepare_search_plan",
      validationOk: draft.validationOk,
    })).toBe(true);
  });

  it("maps the canonical EMA Search space to an untested gate hypothesis without claiming performance", () => {
    const objective = "BTCUSDT 15m EMA trend-following 전략을 검증해 주세요.";
    const draftFacts = searchPlanDraftToFacts(buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    }));
    const artifact = buildFallbackReasoning({
      intentType: "prepare_search_plan",
      query: objective,
      facts: draftFacts,
      sessionId: null,
      entities: {},
      context: null,
      workspace: null,
      pendingPlan: null,
    } as unknown as ReasoningInput);

    const createStep = artifact.toolPlan.find((step) => step.toolId === "search.create");
    expect(createStep).toBeDefined();
    expect((createStep?.arguments.createBody as { operatorPlan?: { selectedSpaceIds?: string[] } })
      .operatorPlan?.selectedSpaceIds).toEqual(["ema_core"]);
    const hypotheses = createStep?.arguments.researchHypotheses as Array<Record<string, unknown>>;
    expect(hypotheses).toHaveLength(1);
    expect(hypotheses[0]).toMatchObject({
      titleKo: "EMA 추세 검증 전 가설",
      patternSpaceId: "ema_core",
      status: "untested",
      hypothesisKo: expect.stringContaining("탐색 내부 통과 기준"),
      testablePredictionKo: expect.stringContaining("한 개 이상 기록"),
      falsificationCriteriaKo: expect.stringContaining("통과 후보가 없으면"),
    });
    expect(artifact.researchHypotheses).toEqual(hypotheses);
    expect(String(hypotheses[0]?.hypothesisKo)).not.toMatch(/수익|승률|추천|%/);
    expect(String(hypotheses[0]?.testablePredictionKo)).not.toMatch(/수익|승률|추천|%/);
    expect(artifact.missingInformation).not.toContain(
      "현재 확인 가능한 근거로 지원되는 탐색 영역에 안전하게 연결할 검증 가능한 가설을 구성하지 못했습니다.",
    );
  });

  it("preserves the owner-scoped objective and Search spaces through an approved active-job replacement", () => {
    const objective = "BTCUSDT 15m EMA trend-following, 최대 낙폭 8% 이하, 최소 거래 50회 이상, 최대 후보 2개, 최대 실험 2회, 수수료율 0.04%를 적용해 주세요.";
    const facts = [
      ...searchPlanDraftToFacts(buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: objective,
      })),
      { labelKo: "선택 탐색 실행 상태", value: "진행 중", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() },
    ];
    const artifact = buildFallbackReasoning({
      query: "현재 탐색을 취소하고 다른 설정으로 다시 해",
      sessionId: "cancel_replace_preserve_objective",
      intentType: "research_analysis",
      goal: "plan_search",
      facts,
      history: [],
      context: { jobId: "search_active_objective" },
      entities: {},
      workspace: null,
      lifecycleStage: null,
      availableToolIds: [],
      toolMetadata: [],
      pendingPlan: null,
      pendingProposedAction: null,
      policiesKo: [],
    } as unknown as ReasoningInput);
    const replacementCreate = artifact.toolPlan.find((step) => step.toolId === "search.create");
    const createBody = replacementCreate?.arguments.createBody as {
      symbols?: string[];
      timeframe?: string;
      operatorPlan?: { selectedSpaceIds?: string[]; candidateBudget?: number; maxExperiments?: number };
      passPolicy?: { thresholds?: { maxMdd?: number; minTradeCount?: number } };
      baseCostConfig?: { feeRate?: number };
    } | undefined;

    expect(artifact.toolPlan.map((step) => step.toolId), artifact.blockedReason ?? artifact.conclusionKo).toEqual([
      "search.cancel",
      "search.create",
      "search.start",
    ]);
    expect(artifact.toolPlan.every((step) => step.requiresApproval)).toBe(true);
    expect(createBody).toMatchObject({
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      operatorPlan: { selectedSpaceIds: ["order_block", "fvg"], candidateBudget: 2, maxExperiments: 2 },
      passPolicy: { thresholds: { maxMdd: -0.08, minTradeCount: 50 } },
      baseCostConfig: { feeRate: 0.0004 },
    });
  });

  it("does not cancel an active Search when same-condition replacement lacks its prior objective", () => {
    const artifact = buildFallbackReasoning({
      query: "현재 탐색을 취소하고 다른 설정으로 다시 해",
      sessionId: "cancel_replace_missing_objective",
      intentType: "research_analysis",
      goal: "plan_search",
      facts: [{ labelKo: "선택 탐색 실행 상태", value: "진행 중", source: "strategy_search_jobs", fetchedAt: new Date().toISOString() }],
      history: [],
      context: { jobId: "search_without_objective" },
      entities: {},
      workspace: null,
      lifecycleStage: null,
      availableToolIds: [],
      toolMetadata: [],
      pendingPlan: null,
      pendingProposedAction: null,
      policiesKo: [],
    } as unknown as ReasoningInput);

    expect(artifact.toolPlan).toEqual([]);
    expect(artifact.requiresApproval).toBe(false);
    expect(artifact.conclusionKo).toContain("이전 탐색 목표");
  });

  it("keeps every different-family replacement inside the canonical Search catalog", () => {
    const validIds = new Set(ALL_SEARCH_SPACES.map((space) => space.id));
    const previousCombos = [
      ["order_block", "fvg"],
      ["trendline", "support_resistance"],
      ["supply_demand", "order_block"],
      ["fvg", "trendline"],
      ["support_resistance", "supply_demand"],
    ];

    for (const previous of previousCombos) {
      const replacement = pickDifferentPatternCombo(previous);
      expect(replacement).not.toEqual(previous);
      expect(replacement.every((id) => validIds.has(id))).toBe(true);
    }
  });

  it("preserves explicit unsupported tickers and timeframes from search phrasing", () => {
    const ticker = extractExplicitSearchSymbol("AAPL 30분봉 새 전략 탐색해줘");
    const timeframe = extractExplicitSearchTimeframe("AAPL 30분봉 새 전략 탐색해줘");
    const draft = buildSearchPlanDraft({
      requestedSymbol: ticker,
      requestedTimeframe: timeframe,
    });

    expect(ticker).toBe("AAPL");
    expect(timeframe).toBe("30m");
    expect(draft.symbol).toBe("AAPL");
    expect(draft.timeframe).toBe("30m");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it("extracts multiple explicitly named markets in objective order", () => {
    expect(extractExplicitSearchSymbols("ethusdt, BTCUSDT와 LINK를 함께 분석해 주세요."))
      .toEqual(["ETHUSDT", "BTCUSDT", "LINKUSDT"]);
  });

  it("uses a named market in the objective ahead of a stale conversation symbol", () => {
    const objective = "비트코인 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상으로 탐색해 주세요.";
    const explicitSymbol = extractExplicitSearchSymbol(objective);
    const explicitTimeframe = extractExplicitSearchTimeframe(objective);
    expect(explicitSymbol).toBe("BTCUSDT");
    expect(explicitTimeframe).toBe("15m");
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: objective,
      requestedSymbol: explicitSymbol ?? "ETHUSDT",
      requestedSymbolSource: explicitSymbol ? undefined : "context",
      requestedTimeframe: explicitTimeframe ?? "1h",
      requestedTimeframeSource: explicitTimeframe ? undefined : "context",
    });
    expect(draft.symbol).toBe("BTCUSDT");
    expect(draft.timeframe).toBe("15m");
    expect(draft.validationOk).toBe(true);
    expect(draft.whySettings.find((setting) => setting.key === "symbol")).toMatchObject({
      source: "evidence",
      value: "BTCUSDT",
    });
    expect(draft.whySettings.find((setting) => setting.key === "timeframe")?.source).toBe("evidence");
    expect(draft.whySettings.find((setting) => setting.key === "feeRate")?.source).toBe("automatic");

    const conflicting = buildSearchPlanDraft({
      researchObjectiveKo: objective,
      requestedSymbol: "ETHUSDT",
      requestedSymbolSource: "context",
      requestedTimeframe: "1h",
      requestedTimeframeSource: "context",
    });
    expect(conflicting.validationOk).toBe(false);
    expect(conflicting.validationIssues.join(" ")).toContain("명시된 심볼 BTCUSDT");
    expect(conflicting.validationIssues.join(" ")).toContain("명시된 타임프레임 15m");
  });

  it("blocks an unsupported named market instead of replacing it with the default symbol", () => {
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: "나스닥 15분봉에서 탐색해 주세요.",
    });
    expect(draft.validationOk).toBe(false);
    expect(draft.validationIssues.join(" ")).toContain("지원하지 않는 시장");
    expect(draft.whySettings.find((setting) => setting.key === "symbol")?.source).toBe("automatic");
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it("preserves every supported market in a reviewed multi-market Search draft", () => {
    const objective = "ETHUSDT와 BTCUSDT를 함께 분석해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "ETHUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as { symbols: string[] };

    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
    expect(draft.symbols).toEqual(["ETHUSDT", "BTCUSDT"]);
    expect(body.symbols).toEqual(["ETHUSDT", "BTCUSDT"]);
    expect(draft.estimatedScopeKo).toContain("ETHUSDT, BTCUSDT");
    expect(searchPlanDraftToFacts(draft).find((fact) => fact.labelKo === "초안 조사 시장")?.value)
      .toBe("ETHUSDT, BTCUSDT");
    expect(validateCreateSearchJobBody(body).config.symbols).toEqual(["ETHUSDT", "BTCUSDT"]);
    const approvalPlan = searchPlanToAgentPlan(draft);
    expect(approvalPlan.summaryKo).toContain("ETHUSDT, BTCUSDT");
    expect(approvalPlan.typedCommand?.factsSnapshot).toContainEqual({
      labelKo: "조사 시장",
      value: "ETHUSDT, BTCUSDT",
    });
    expect(shouldSkipProviderForInvalidSearchPlan({
      intentType: "prepare_search_plan",
      validationOk: draft.validationOk,
    })).toBe(false);
  });

  it("blocks a multi-market objective when any requested market is unsupported", () => {
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: "ETHUSDT와 SHIBUSDT를 함께 분석해 주세요.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.validationIssues.join(" ")).toContain("SHIBUSDT");
    expect(shouldSkipProviderForInvalidSearchPlan({
      intentType: "prepare_search_plan",
      validationOk: draft.validationOk,
    })).toBe(true);
  });

  it.each([
    "BTCUSDT는 제외하고 ETHUSDT만 탐색해 주세요.",
    "BTCUSDT 없이 ETHUSDT만 분석해 주세요.",
    "BTCUSDT 말고 ETHUSDT만 탐색해 주세요.",
    "Search ETHUSDT and exclude BTCUSDT.",
    "Search ETHUSDT instead of BTCUSDT.",
    "Use ETHUSDT, not BTCUSDT.",
    "Search ETHUSDT, but do not trade BTCUSDT.",
  ])("blocks an explicit market-exclusion constraint instead of treating the excluded ticker as a target: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "ETHUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedConstraintTerms).toContain("시장 제외 조건");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    const plan = buildNewSearchPlan({ researchObjectiveKo: objective });
    expect(plan.steps).toEqual([]);
    expect(searchPlanToAgentPlan(plan.draft).typedCommand).toBeNull();
  });

  it("does not mistake an objective's MDD acronym or date range for ticker/timeframe", () => {
    const query = "MDD 12% 이하, 최근 30일 데이터로 전략 탐색해줘";
    expect(extractExplicitSearchSymbol(query)).toBeNull();
    expect(extractExplicitSearchTimeframe(query)).toBeNull();
  });

  it("does not mistake a bounded execution duration for a candle timeframe", () => {
    const objective = "2024-01-01부터 2024-04-29까지 BTCUSDT 15분봉 워크포워드, 최대 2분 동안 탐색해 주세요.";
    const draft = buildSearchPlanDraft({ requestedSymbol: "BTCUSDT", researchObjectiveKo: objective });
    const body = draft.createBody as { timeframe: string; operatorPlan: { maxRuntimeMs: number } };

    expect(extractExplicitSearchTimeframe("최대 2분 동안 탐색해 주세요.")).toBeNull();
    expect(extractExplicitSearchTimeframe(objective)).toBe("15m");
    expect(body.timeframe).toBe("15m");
    expect(body.operatorPlan.maxRuntimeMs).toBe(120_000);
    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
  });

  it.each([
    "최대 실행 시간 1분으로 제한해 주세요.",
    "최대 실행 시간은 1분으로 제한해 주세요.",
    "최대 실행 시간을 1분으로 제한해 주세요.",
  ])("preserves the prior 15m timeframe when a follow-up sets execution duration with '%s'", (runtimePhrase) => {
    const followUp = `같은 조건을 재검증하기 위해 다시 탐색 계획을 준비해 주세요. ${runtimePhrase}`;
    const explicitTimeframe = extractExplicitSearchTimeframe(followUp);
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: explicitTimeframe ?? "15m",
      researchObjectiveKo: followUp,
    });
    const body = draft.createBody as { timeframe: string; operatorPlan: { maxRuntimeMs: number } };

    expect(explicitTimeframe).toBeNull();
    expect(body.timeframe).toBe("15m");
    expect(body.operatorPlan.maxRuntimeMs).toBe(60_000);
    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
  });

  it("does not mistake a bounded holding duration for a candle timeframe", () => {
    const objective = "최대 보유시간 24시간으로 제한해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: objective,
    });

    expect(extractExplicitSearchTimeframe(objective)).toBeNull();
    expect(draft.timeframe).toBe("1h");
    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedConstraintTerms).toContain("보유 시간·기간 제한 조건");

    expect(extractExplicitSearchTimeframe("maximum holding period 24h")).toBeNull();
    expect(extractExplicitSearchTimeframe("24h holding period")).toBeNull();
    expect(extractExplicitSearchTimeframe("Maximum holding period 3 days")).toBeNull();
    expect(extractExplicitSearchTimeframe("최대 보유 기간 3일")).toBeNull();
    expect(extractExplicitSearchTimeframe("Maximum position duration 3 days")).toBeNull();
    expect(extractExplicitSearchTimeframe("BTCUSDT 1h candles, maximum holding period 24h"))
      .toBe("1h");
    const reverseOrderDraft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: "24h holding period",
    });
    expect(reverseOrderDraft.validationOk).toBe(false);
    expect(reverseOrderDraft.unresolvedConstraintTerms).toContain("보유 시간·기간 제한 조건");
  });

  it("renders inferred numeric constraints as customer labels, never internal field names", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "최대 낙폭 12% 이하, 최소 거래 30회 이상, 최소 수익률 8% 이상",
    });
    const facts = searchPlanDraftToFacts(draft);
    const summary = facts.find((item) => item.labelKo === "초안 사유")?.value ?? "";

    expect(summary).toContain("최대 낙폭 12%");
    expect(summary).toContain("최소 거래 30회");
    expect(summary).toContain("최소 수익률 8%");
    expect(summary).not.toMatch(/maxMdd|minTradeCount|minTotalReturn/);
    expect(JSON.stringify(facts)).not.toMatch(/maxMdd|minTradeCount|minTotalReturn/);
    expect(draft.formState.maxMdd).toBe("12");
    expect(draft.formState.minTradeCount).toBe("30");
    expect(draft.formState.minTotalReturn).toBe("8");
  });

  it.each([
    ["최소 거래: 30회", "30"],
    ["minimum trades: 30", "30"],
    ["minimum 30 trades", "30"],
    ["최소 30회 거래", "30"],
  ])("preserves an explicit minimum-trade constraint in %s", (objective, expected) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as {
      passPolicy: { thresholds: { minTradeCount: number | null } };
    };

    expect(
      draft.interpretedConstraints.filter((constraint) => constraint.key === "minTradeCount"),
    ).toEqual([{ key: "minTradeCount", value: expected }]);
    expect(body.passPolicy.thresholds.minTradeCount).toBe(Number(expected));
  });

  it("uses the strictest of repeated same-direction minimum-trade bounds", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "최소 거래 30회 이상이고 최소 거래 40회 이상인 후보를 찾아 주세요.",
    });
    const body = draft.createBody as {
      passPolicy: { thresholds: { minTradeCount: number | null } };
    };

    expect(body.passPolicy.thresholds.minTradeCount).toBe(40);
    expect(draft.interpretedConstraints.filter((constraint) => constraint.key === "minTradeCount"))
      .toEqual([{ key: "minTradeCount", value: "40" }]);
    expect(draft.validationOk).toBe(true);
  });

  it.each([
    ["최대 낙폭 15% 이하이고 최대 낙폭 10% 이하", "maxMdd", "10"],
    ["최소 수익률 5% 이상이고 최소 수익률 12% 이상", "minTotalReturn", "12"],
    ["최소 승률 50% 이상이고 최소 승률 60% 이상", "minWinRate", "60"],
  ])("uses the strictest repeated bound for %s", (objective, key, expected) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.interpretedConstraints.filter((constraint) => constraint.key === key))
      .toEqual([{ key, value: expected }]);
    expect(draft.validationOk).toBe(true);
  });

  it.each([
    "BTCUSDT 15분봉에서 MDD -12% 이하로 탐색해 주세요.",
    "BTCUSDT 15분봉에서 MDD -12.5% 이하로 탐색해 주세요.",
    "BTCUSDT 15분봉에서 MDD -12 이하로 탐색해 주세요.",
    "BTCUSDT 15분봉에서 최대 낙폭 -12% 이내로 탐색해 주세요.",
    "BTCUSDT 15분봉에서 maximum drawdown -12% at most",
  ])("blocks an ambiguous signed drawdown bound instead of silently applying a gate: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as {
      passPolicy: { thresholds: { maxMdd: number | null } };
    };

    expect(draft.interpretedConstraints.some((constraint) => constraint.key === "maxMdd")).toBe(false);
    expect(draft.unresolvedConstraintTerms).toContain("최대 낙폭 부호·방향 조건");
    expect(body.passPolicy.thresholds.maxMdd).toBe(-0.25);
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it("blocks an unsupported return cap even when a supported return floor is also present", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "최소 수익률 5% 이상, 최대 수익률 20% 이하인 후보를 찾아 주세요.",
    });

    expect(draft.unresolvedConstraintTerms).toContain("최대 수익률 상한 조건");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it.each([
    ["최대 낙폭 10% 이하, 최소 낙폭 5% 이상", "최소 낙폭 하한 조건"],
    ["최소 거래 10회 이상, 최대 거래 횟수 100회", "최대 거래 횟수 상한 조건"],
    ["최소 승률 50% 이상, 최대 승률 80%", "최대 승률 상한 조건"],
  ])("blocks unsupported opposite-direction bounds: %s", (objective, unresolvedTerm) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedConstraintTerms).toContain(unresolvedTerm);
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it.each([
    ["minimum return: 8%", "minTotalReturn", "8"],
    ["maximum drawdown: 12%", "maxMdd", "12"],
    ["minimum win rate: 60%", "minWinRate", "60"],
  ])("maps an explicitly labeled hard performance bound: %s", (objective, key, value) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as {
      passPolicy: { thresholds: Record<string, number | null> };
    };

    expect(draft.interpretedConstraints).toContainEqual({ key, value });
    expect(body.passPolicy.thresholds[key]).toBe(
      key === "maxMdd" ? -Number(value) / 100 : Number(value) / 100,
    );
    expect(draft.validationOk).toBe(true);
  });

  it.each([
    ["drawdown should not exceed 12%", "maxMdd", "12", -0.12],
    ["maximum drawdown <= 12%", "maxMdd", "12", -0.12],
    ["낙폭이 12%를 넘지 않게", "maxMdd", "12", -0.12],
    ["limit drawdown to 12%", "maxMdd", "12", -0.12],
    ["no fewer than 30 trades", "minTradeCount", "30", 30],
    ["trade count >= 30", "minTradeCount", "30", 30],
    ["거래가 30회보다 적지 않게", "minTradeCount", "30", 30],
    ["win rate must exceed 60%", "minWinRate", "60", 0.6],
    ["win rate >= 60%", "minWinRate", "60", 0.6],
    ["승률 60%를 넘어야 함", "minWinRate", "60", 0.6],
    ["return must be at least 5%", "minTotalReturn", "5", 0.05],
    ["수익률은 -5%보다 낮지 않게", "minTotalReturn", "-5", -0.05],
  ] as const)("applies an unambiguous equivalent hard bound: %s", (objective, key, value, expected) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as {
      passPolicy: { thresholds: Record<string, number | null> };
    };

    expect(draft.interpretedConstraints).toContainEqual({ key, value });
    expect(body.passPolicy.thresholds[key]).toBe(expected);
    expect(draft.unresolvedConstraintTerms).toEqual([]);
    expect(draft.validationOk).toBe(true);
    if (key !== "minTradeCount") {
      expect(body.passPolicy.thresholds.minTradeCount).toBe(10);
    }
  });

  it("does not mistake an explicitly named volatility-breakout family for a volatility constraint", () => {
    const objective = "ETHUSDT 1시간봉 변동성 돌파 전략 중 최대 낙폭 40% 이하인 후보를 한 개만 탐색하고 최대 1회 실험, 실행시간 60초로 제한해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "ETHUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: objective,
    });
    const body = draft.createBody as { operatorPlan: { selectedSpaceIds: string[] } };

    expect(draft.patternSpaceIds).toEqual(["breakout"]);
    expect(body.operatorPlan.selectedSpaceIds).toEqual(["breakout"]);
    expect(draft.unresolvedConstraintTerms).toEqual([]);
    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
  });

  it("still blocks a numeric volatility limit when it is an actual requested constraint", () => {
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: "변동성 돌파 중 최대 낙폭 40% 이하이고 변동성 20% 이하인 후보를 찾아 주세요.",
    });

    expect(draft.patternSpaceIds).toEqual(["breakout"]);
    expect(draft.unresolvedConstraintTerms).toContain("변동성 한도 조건");
    expect(draft.validationOk).toBe(false);
  });

  it("blocks familiar hard-bound language when no canonical Search gate supports the metric", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "Sharpe ratio should exceed 1.2",
    });

    expect(draft.unresolvedConstraintTerms).toContain("샤프 비율 조건");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it.each([
    "최대 연속 손실 3회 이하인 전략만 찾아 주세요.",
    "maximum consecutive losses: 3",
    "consecutive losses no more than 3",
  ])("blocks an explicit unsupported consecutive-loss risk limit instead of silently dropping it: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedConstraintTerms).toContain("연속 손실 한도 조건");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it.each([
    ["maximize Sharpe ratio for BTCUSDT", "최적화 목표 미지원: 샤프 비율 조건"],
    ["최대 샤프 비율 전략을 찾아 주세요.", "최적화 목표 미지원: 샤프 비율 조건"],
    ["optimize for the highest Sortino ratio", "최적화 목표 미지원: 소르티노 비율 조건"],
    ["최대 베타 전략을 찾아 주세요.", "최적화 목표 미지원: 베타 한도 조건"],
    ["거래 빈도가 낮은 전략을 찾아 주세요.", "낮은 거래 빈도 최적화 목표 미지원"],
  ])("blocks an optimization objective the active ranking contract does not represent: %s", (objective, unresolvedTerm) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedConstraintTerms).toContain(unresolvedTerm);
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it("maps an explicit maximize-return objective without treating timeframe digits as a gate", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "Maximize total return for BTCUSDT on 15m",
    });

    expect(draft.interpretedConstraints).not.toContainEqual(
      expect.objectContaining({ key: "minTotalReturn" }),
    );
    expect(draft.unresolvedConstraintTerms).not.toContain("최소 수익률 조건");
    expect(draft.rankingObjective).toBe("maximize_total_return");
    expect((draft.createBody as { rankingObjective?: string }).rankingObjective)
      .toBe("maximize_total_return");
    expect(draft.whySettings.find((item) => item.key === "rankingObjective")?.value)
      .toBe("총수익률 우선");
    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
    const validated = validateCreateSearchJobBody(draft.createBody);
    expect(validated.execution.rankingObjective).toBe("maximize_total_return");
  });

  it.each([
    ["minimize maximum drawdown for BTCUSDT 15m", "minimize_max_drawdown"],
    ["maximize win rate for BTCUSDT 15m", "maximize_win_rate"],
    ["총수익률을 최대화하는 BTCUSDT 15분봉", "maximize_total_return"],
    ["최대 낙폭을 최소화하는 BTCUSDT 15분봉", "minimize_max_drawdown"],
    ["승률을 최대화하는 BTCUSDT 15분봉", "maximize_win_rate"],
  ] as const)("maps an explicit supported ranking objective: %s", (objectiveText, expected) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objectiveText,
    });
    expect(draft.rankingObjective).toBe(expected);
    expect((draft.createBody as { rankingObjective?: string }).rankingObjective).toBe(expected);
    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
  });

  it("blocks ambiguous multiple ranking objectives and keeps hard gates unchanged", () => {
    const explicit = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "Maximize total return and minimize drawdown for BTCUSDT on 15m",
    });
    const constrained = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "Maximize total return for BTCUSDT on 15m with maximum drawdown 20%",
    });

    expect(explicit.validationOk).toBe(false);
    expect(explicit.unresolvedConstraintTerms).toContain("서로 다른 복수 순위 최적화 목표");
    expect(constrained.validationOk, constrained.validationIssues.join(" | ")).toBe(true);
    expect(constrained.rankingObjective).toBe("maximize_total_return");
    const constrainedBody = constrained.createBody as {
      passPolicy: { thresholds: { maxMdd: number | null } };
    };
    expect(constrainedBody.passPolicy.thresholds.maxMdd).toBe(-0.2);
    expect(() => validateCreateSearchJobBody({
      ...(constrained.createBody as Record<string, unknown>),
      rankingObjective: "maximize_sharpe",
    })).toThrow(expect.objectContaining({
      details: expect.arrayContaining(["rankingObjective is not supported"]),
    }));
  });

  it.each([
    ["Maximum holding period 12 bars.", "보유 시간·기간 제한 조건"],
    ["Hold at most 10 bars.", "보유 시간·기간 제한 조건"],
    ["Maximum holding period 3 days.", "보유 시간·기간 제한 조건"],
    ["최대 보유 기간 3일로 제한해 주세요.", "보유 시간·기간 제한 조건"],
    ["Hold no longer than 3 days.", "보유 시간·기간 제한 조건"],
    ["Maximum position duration 3 days.", "보유 시간·기간 제한 조건"],
    ["포지션 유지 기간을 3일 이내로 제한해 주세요.", "보유 시간·기간 제한 조건"],
    ["Do not trade on weekends.", "거래 시간·이벤트 필터 조건"],
    ["Weekdays only.", "거래 시간·이벤트 필터 조건"],
    ["Avoid trading around earnings announcements.", "거래 시간·이벤트 필터 조건"],
    ["No trades during news events.", "거래 시간·이벤트 필터 조건"],
    ["Maximum 3 trades per day.", "일일 거래 횟수 상한 조건"],
    ["하루 최대 거래 3회.", "일일 거래 횟수 상한 조건"],
    ["Maximum 2 open positions at once.", "동시 포지션 한도 조건"],
    ["동시에 포지션은 최대 2개로 제한해 주세요.", "동시 포지션 한도 조건"],
    ["risk no more than 1% of equity per trade.", "거래당 위험 한도 조건"],
    ["risk 1% of account per trade.", "거래당 위험 한도 조건"],
  ])("blocks a requested execution constraint not represented by the Search contract: %s", (objective, unresolvedTerm) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedConstraintTerms).toContain(unresolvedTerm);
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it.each([
    "공매도를 하지 말고 롱 전략만 조사해 주세요.",
    "롱 포지션만 허용해 주세요.",
    "long-only strategy, no shorting.",
    "short only; longs are not allowed.",
    "한 번에 계좌 잔고의 2%만 사용해 주세요.",
    "Use only 2% of account balance per trade.",
  ])("blocks an explicit direction or account-allocation constraint the current Search engine cannot guarantee: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedConstraintTerms).toEqual(expect.arrayContaining([
      objective.toLowerCase().includes("2%") ? "계좌 자본 사용 비율 조건" : "방향 제한 조건",
    ]));
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it("does not mistake an unconstrained mention of both trade directions for a hard direction limit", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "1h",
      researchObjectiveKo: "롱과 숏 전략을 모두 비교해 주세요.",
    });

    expect(draft.unresolvedConstraintTerms).not.toContain("방향 제한 조건");
  });

  it("carries parsed hard constraints through the canonical candidate evaluator", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "minimum return: 8%, maximum drawdown: 12%, minimum 30 trades, minimum win rate: 60%",
    });
    const validated = validateCreateSearchJobBody(draft.createBody);
    const candidate = (overrides: {
      totalReturn?: number;
      mdd?: number;
      trades?: number;
      winRate?: number;
    } = {}) => ({
      candidateId: "search_constraint_candidate_00000001",
      paramsHash: "1234567890ab",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      windows: [{
        window: { id: "primary", label: "Primary", requestedFrom: 1, requestedTo: 2, requiredForPass: true },
        symbol: "BTCUSDT",
        timeframe: "15m",
        candidateId: "search_constraint_candidate_00000001",
        paramsHash: "1234567890ab",
        metrics: {
          startingBalance: 10_000,
          endingBalance: 10_800,
          totalReturn: overrides.totalReturn ?? 0.08,
          mdd: overrides.mdd ?? -0.12,
          trades: overrides.trades ?? 30,
          winRate: overrides.winRate ?? 0.6,
          profitFactor: 1.2,
          monthlyReturns: [],
          negativeMonths: 0,
          feeTotal: 0,
          slippageTotal: 0,
        },
        tradeCount: overrides.trades ?? 30,
        processedCandleCount: 2,
        firstProcessedOpenTime: 1,
        lastProcessedOpenTime: 2,
        durationMs: 1,
      }],
      costConfig: {
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0.0001,
        applyFunding: false,
        applySpread: true,
        spreadRate: 0.0001,
      },
      startedAt: "2024-01-01T00:00:00.000Z",
      completedAt: "2024-01-01T00:00:01.000Z",
      durationMs: 1,
    }) as StrategySearchCandidateEvaluation;

    expect(evaluateCandidatePass({
      evaluation: candidate(),
      policy: validated.execution.passPolicy,
    }).passed).toBe(true);
    expect(evaluateCandidatePass({
      evaluation: candidate({ mdd: -0.1201 }),
      policy: validated.execution.passPolicy,
    }).passed).toBe(false);
  });

  it("preserves the sign of an explicit negative minimum-return hard constraint", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "최소 수익률 -5% 이상인 전략만 조사해 주세요.",
    });
    const body = draft.createBody as {
      passPolicy: { thresholds: { minTotalReturn: number | null } };
    };
    const facts = searchPlanDraftToFacts(draft);

    expect(draft.interpretedConstraints).toContainEqual({ key: "minTotalReturn", value: "-5" });
    expect(draft.formState.minTotalReturn).toBe("-5");
    expect(body.passPolicy.thresholds.minTotalReturn).toBe(-0.05);
    expect(facts.find((item) => item.labelKo === "초안 사유")?.value).toContain("최소 수익률 -5%");
  });

  it("maps a supported win-rate hard constraint and blocks an unsupported Sharpe constraint", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "승률 60% 이상, 샤프 비율 1.5 이상인 후보를 찾아 주세요.",
    });
    const body = draft.createBody as {
      passPolicy: { thresholds: { minWinRate: number | null } };
    };
    const validated = validateCreateSearchJobBody(draft.createBody);
    const facts = searchPlanDraftToFacts(draft);

    expect(body.passPolicy.thresholds.minWinRate).toBe(0.6);
    expect(validated.execution.passPolicy.thresholds.minWinRate).toBe(0.6);
    expect(draft.interpretedConstraints).toContainEqual({ key: "minWinRate", value: "60" });
    expect(draft.unresolvedConstraintTerms).toContain("샤프 비율 조건");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    expect(facts.find((item) => item.labelKo === "요구 조건 검토")?.value).toContain("샤프 비율");
    expect(buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: draft.researchObjectiveKo,
    }).steps).toEqual([]);
  });

  it("applies an explicit experiment ceiling without relabeling it as a candidate target", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "최대 5회 실험으로 승률 60% 이상 후보를 조사해 주세요.",
    });
    const body = draft.createBody as {
      operatorPlan: { candidateBudget: number; maxExperiments: number | null };
    };
    const validated = validateCreateSearchJobBody(draft.createBody);
    const budgetSetting = draft.whySettings.find((setting) => setting.key === "budget");

    expect(body.operatorPlan.maxExperiments).toBe(5);
    expect(validated.operatorPlan?.maxExperiments).toBe(5);
    expect(body.operatorPlan.candidateBudget).toBeLessThanOrEqual(5);
    expect(budgetSetting?.value).toContain("최대 5회 실험");
    expect(budgetSetting?.value).not.toContain("후보 최대 5개");
    expect(draft.formState.minWinRate).toBe("60");
    expect(draft.validationOk).toBe(true);
  });

  it("blocks explicit experiment ceilings outside the supported bounded range", () => {
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: "최대 50001회 실험으로 후보를 조사해 주세요.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    expect(draft.unresolvedBudgetTerms).toContain("실험 횟수 제한");
  });

  it("blocks candidate ceilings beyond the Search safety limit instead of dropping them", () => {
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: "최대 50001개 후보를 비교해 주세요.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    expect(draft.unresolvedBudgetTerms).toContain("후보 수 제한");
  });

  it.each([
    ["최대 후보 수: 5개", "candidateBudget", 5],
    ["maximum candidates: 5", "candidateBudget", 5],
    ["최대 실험 횟수: 5회", "maxExperiments", 5],
    ["maximum experiments: 5", "maxExperiments", 5],
  ])("preserves a labeled execution cap: %s", (objective, key, expected) => {
    const draft = buildSearchPlanDraft({ researchObjectiveKo: objective });
    const body = draft.createBody as {
      operatorPlan: { candidateBudget: number; maxExperiments: number | null };
    };

    expect(body.operatorPlan[key as "candidateBudget" | "maxExperiments"]).toBe(expected);
    expect(draft.validationOk).toBe(true);
  });

  it("keeps candidate and experiment ceilings jointly executable when the experiment cap is stricter", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "최대 후보 10개, 최대 실험 5회로 탐색해 주세요.",
    });
    const body = draft.createBody as {
      operatorPlan: { candidateBudget: number; maxExperiments: number | null };
    };

    expect(draft.validationOk, draft.validationIssues.join(" | ")).toBe(true);
    expect(body.operatorPlan.maxExperiments).toBe(5);
    expect(body.operatorPlan.candidateBudget).toBe(5);
    expect(body.operatorPlan.candidateBudget).toBeLessThanOrEqual(5);
    expect(body.operatorPlan.candidateBudget).toBeLessThanOrEqual(10);
    const budgetExplanation = draft.whySettings.find((setting) => setting.key === "budget");
    expect(budgetExplanation?.value).toContain("후보 상한 10개 요청 → 5개 적용");
    expect(budgetExplanation?.reasonKo).toContain("실험 한도");
    expect(draft.estimatedScopeKo).toContain("후보 최대 5개");
  });

  it.each([
    "maximum candidate count: 50001",
    "maximum experiment count: 50001",
  ])("blocks an over-limit labeled cap instead of dropping it: %s", (objective) => {
    const draft = buildSearchPlanDraft({ researchObjectiveKo: objective });

    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    expect(draft.unresolvedBudgetTerms.length).toBeGreaterThan(0);
  });

  it("maps explicitly applied fee and slippage assumptions into the Search cost model", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "수수료율 0.1%로 계산하고 슬리피지율 0.05%를 적용해 조사해 주세요.",
    });
    const body = draft.createBody as {
      baseCostConfig: { feeRate: number; slippageRate: number };
    };

    expect(draft.validationOk).toBe(true);
    expect(body.baseCostConfig).toMatchObject({ feeRate: 0.001, slippageRate: 0.0005 });
    expect(draft.whySettings.find((setting) => setting.key === "feeRate")?.value).toBe("0.001");
    expect(draft.whySettings.find((setting) => setting.key === "slippageRate")?.value).toBe("0.0005");
    const facts = searchPlanDraftToFacts(draft);
    const costSummary = facts.find((fact) => fact.labelKo === "초안 비용 가정")?.value ?? "";
    const plan = searchPlanToAgentPlan(draft);

    expect(costSummary).toContain("수수료율 0.1%");
    expect(costSummary).toContain("슬리피지율 0.05%");
    expect(plan.fields.find((field) => field.labelKo === "비용 가정")?.value).toContain("사용자가 명시한 수수료율 가정");
    expect(plan.typedCommand).not.toBeNull();
  });

  it("maps explicitly applied English fee and slippage assumptions into the Search cost model", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "Commission rate 0.04% applied to the model, and slippage rate 0.02% applied to the model.",
    });
    const body = draft.createBody as {
      baseCostConfig: { feeRate: number; slippageRate: number };
    };

    expect(draft.validationOk).toBe(true);
    expect(draft.unresolvedCostTerms).toEqual([]);
    expect(body.baseCostConfig).toMatchObject({ feeRate: 0.0004, slippageRate: 0.0002 });
  });

  it("maps English cost assumptions when the application verb precedes the rate", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "Apply a 0.04% commission and 0.02% slippage to the model.",
    });
    const body = draft.createBody as {
      baseCostConfig: { feeRate: number; slippageRate: number };
    };

    expect(draft.validationOk).toBe(true);
    expect(draft.unresolvedCostTerms).toEqual([]);
    expect(body.baseCostConfig).toMatchObject({ feeRate: 0.0004, slippageRate: 0.0002 });
  });

  it("maps explicit English plural fees with a direct use instruction", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "Use 0.04% fees and 0.02% slippage in the model.",
    });
    const body = draft.createBody as {
      baseCostConfig: { feeRate: number; slippageRate: number };
    };

    expect(draft.validationOk).toBe(true);
    expect(draft.unresolvedCostTerms).toEqual([]);
    expect(body.baseCostConfig).toMatchObject({ feeRate: 0.0004, slippageRate: 0.0002 });
  });

  it("maps English rates placed before their cost terms when application is explicit", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "0.04% commission applied and 0.02% slippage applied to the model.",
    });
    const body = draft.createBody as {
      baseCostConfig: { feeRate: number; slippageRate: number };
    };

    expect(draft.validationOk).toBe(true);
    expect(draft.unresolvedCostTerms).toEqual([]);
    expect(body.baseCostConfig).toMatchObject({ feeRate: 0.0004, slippageRate: 0.0002 });
  });

  it("blocks conflicting explicit percentage assumptions for the same cost input", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "수수료율 0.1%를 적용하고 수수료율 0.2%를 적용해 조사해 주세요.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedCostTerms).toContain("수수료");
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it("blocks mixed fraction and percent cost notation instead of silently preferring one", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "수수료율 0.001로 계산하고 수수료율 0.1%를 적용해 조사해 주세요.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedCostTerms).toContain("수수료");
  });

  it("accepts repeated identical explicit cost assumptions", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "수수료율 0.1%로 계산하고 수수료율 0.1%를 적용해 조사해 주세요.",
    });

    expect(draft.validationOk).toBe(true);
    expect(draft.unresolvedCostTerms).toEqual([]);
  });

  it("does not treat a maker or taker fee as the general Search fee", () => {
    const maker = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "메이커 수수료 0.02%를 적용해 BTCUSDT 15분봉을 조사해 주세요.",
    });
    const taker = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "Apply a 0.04% taker fee to the model for BTCUSDT 15m research.",
    });

    for (const draft of [maker, taker]) {
      expect(draft.validationOk).toBe(false);
      expect(draft.unresolvedCostTerms).toContain("수수료");
      expect(draft.whySettings.find((setting) => setting.key === "feeRate")?.source).not.toBe("evidence");
      expect(draft.proposedAction.riskLevel).toBe("blocked");
    }
    const makerBody = maker.createBody as { baseCostConfig: { feeRate: number } };
    expect(makerBody.baseCostConfig.feeRate).not.toBe(0.0002);
  });

  it("maps an explicitly applied funding rate into the Search cost model", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "펀딩률 0.01%를 적용하고 funding rate 0.01% applied로 조사해 주세요.",
    });
    const body = draft.createBody as {
      baseCostConfig: { fundingRate: number; applyFunding: boolean };
    };

    expect(draft.validationOk).toBe(true);
    expect(draft.unresolvedCostTerms).toEqual([]);
    expect(body.baseCostConfig).toMatchObject({ fundingRate: 0.0001, applyFunding: true });
    expect(draft.whySettings.find((setting) => setting.key === "fundingRate")).toMatchObject({
      value: "0.0001",
      source: "evidence",
    });
  });

  it("blocks conversational Search execution when cost wording cannot be mapped unambiguously", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "수수료와 펀딩비를 현실적으로 고려해서 조사해 주세요.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.validationIssues.join(" ")).toContain("거래 비용 조건");
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    expect(draft.whySettings.some((setting) => setting.key === "costReview")).toBe(true);
    const facts = searchPlanDraftToFacts(draft);
    const decision = buildDecisionContext("prepare_search_plan", facts);
    const artifact = buildFallbackReasoning({
      intentType: "prepare_search_plan",
      query: "수수료와 펀딩비를 현실적으로 고려해서 조사해 주세요.",
      facts,
      sessionId: null,
      entities: {},
      context: null,
      workspace: null,
      pendingPlan: null,
    } as unknown as ReasoningInput);
    const plan = searchPlanToAgentPlan(draft);

    expect(facts.find((fact) => fact.labelKo === "비용 가정 검토")?.value).toContain("비용 설정");
    expect(decision.conclusionKo).toContain("비용");
    expect(decision.recommendedActionKo).toContain("비용 값");
    expect(decision.recommendedActionKo).toContain("적용 여부");
    expect(plan.typedCommand).toBeNull();
    expect(plan.fields.find((field) => field.labelKo === "비용 조건 확인")?.value).toContain("펀딩 비용");
    expect(artifact.toolPlan).toEqual([]);
    expect(artifact.requiresApproval).toBe(false);
    expect(artifact.riskLevel).toBe("blocked");
    expect(artifact.blockedReason).toContain("비용 조건");
  });

  it("does not silently substitute the default analysis period for an explicit recent-day range", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-16T00:10:00.000Z"));
    try {
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: "지난 45일 데이터로 BTCUSDT 15분봉 전략을 조사해 주세요.",
      });
      const window = (draft.createBody as { evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }> }).evaluationWindows[0]!;
      const startDate = new Date(window.fromOpenTime).toISOString().slice(0, 10);
      const endDate = new Date(window.toOpenTime).toISOString().slice(0, 10);

      expect(startDate).toBe("2026-09-01");
      expect(endDate).toBe("2026-10-15");
      expect(searchPlanDraftToFacts(draft).find((fact) => fact.labelKo === "초안 분석 기간")?.value)
        .toContain(startDate);
    } finally {
      vi.useRealTimers();
    }
  });

  it("maps explicit Korean month durations into calendar-aligned Search dates", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-16T00:10:00.000Z"));
    try {
      const objective = "최근 3개월 데이터만 사용해 탐색해 주세요.";
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: objective,
      });
      const window = (draft.createBody as { evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }> }).evaluationWindows[0]!;
      const startDate = new Date(window.fromOpenTime).toISOString().slice(0, 10);
      const endDate = new Date(window.toOpenTime).toISOString().slice(0, 10);

      expect(draft.validationOk).toBe(true);
      expect(draft.explicitAnalysisPeriod).toEqual({ fromDate: "2026-07-16", toDate: "2026-10-16" });
      expect(startDate).toBe("2026-07-16");
      // The explicit request ends on Oct 16, but only fully closed 15m bars are executable.
      expect(endDate).toBe("2026-10-15");
      expect(draft.unresolvedPeriodTerms).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it.each([
    ["지난 2주 데이터로 탐색해 주세요.", "2026-10-02", "2026-10-16"],
    ["Use the past 2 weeks of data.", "2026-10-02", "2026-10-16"],
    ["지난 1년 데이터로 탐색해 주세요.", "2025-10-16", "2026-10-16"],
    ["Use the past 12 months of data.", "2025-10-16", "2026-10-16"],
  ])("maps explicit week/month/year durations to the requested window: %s", (objective, fromDate, toDate) => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-10-16T00:10:00.000Z"));
    try {
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: objective,
      });
      expect(draft.validationOk).toBe(true);
      expect(draft.explicitAnalysisPeriod).toEqual({ fromDate, toDate });
      expect(draft.unresolvedPeriodTerms).toEqual([]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("clamps month subtraction to the final valid day of the target month", () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(new Date("2026-03-31T00:10:00.000Z"));
    try {
      const draft = buildSearchPlanDraft({
        requestedSymbol: "BTCUSDT",
        requestedTimeframe: "15m",
        researchObjectiveKo: "지난 1개월 데이터로 탐색해 주세요.",
      });
      expect(draft.explicitAnalysisPeriod).toEqual({ fromDate: "2026-02-28", toDate: "2026-03-31" });
    } finally {
      vi.useRealTimers();
    }
  });

  it("blocks unsupported or over-limit calendar durations instead of using defaults", () => {
    const objective = "최근 11년 데이터만 사용해 탐색해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });
    const facts = searchPlanDraftToFacts(draft);
    const decision = buildDecisionContext("prepare_search_plan", facts);
    const plan = searchPlanToAgentPlan(draft);
    const artifact = buildFallbackReasoning({
      intentType: "prepare_search_plan",
      query: objective,
      facts,
      sessionId: null,
      entities: {},
      context: null,
      workspace: null,
      pendingPlan: null,
    } as unknown as ReasoningInput);

    expect(draft.validationOk).toBe(false);
    expect(draft.validationIssues.join(" ")).toContain("기간");
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    expect(facts.find((fact) => fact.labelKo === "기간 가정 검토")?.value)
      .toContain("기간");
    expect(plan.typedCommand).toBeNull();
    expect(plan.fields.find((field) => field.labelKo === "기간 조건 확인")?.value).toContain("분석 기간");
    expect(decision.conclusionKo).toContain("분석 기간");
    expect(artifact).toMatchObject({ toolPlan: [], requiresApproval: false, riskLevel: "blocked" });
  });

  it.each([
    "2025-01 to 2025-03 데이터만 사용해 탐색해 주세요.",
    "from 2024 to 2025 데이터로 전략을 조사해 주세요.",
  ])("blocks an explicit but unsupported partial-date range: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedPeriodTerms).toContain("분석 기간 조건");
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it("preserves an explicit ISO date interval as the Search evaluation window", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "2025-01-01부터 2025-03-01까지의 데이터로 전략을 탐색해 주세요.",
    });
    const window = (draft.createBody as { evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }> }).evaluationWindows[0]!;

    expect(draft.validationOk).toBe(true);
    expect(draft.explicitAnalysisPeriod).toEqual({ fromDate: "2025-01-01", toDate: "2025-03-01" });
    expect(draft.formState.periodPreset).toBe("custom");
    expect(new Date(window.fromOpenTime).toISOString()).toBe("2025-01-01T00:00:00.000Z");
    expect(window.toOpenTime).toBe(Date.parse("2025-03-02T00:00:00.000Z") - 1);
    expect(searchPlanDraftToFacts(draft).find((fact) => fact.labelKo === "초안 분석 기간")?.value)
      .toContain("2025-01-01 — 2025-03-01");
  });

  it("blocks an invalid or future explicit date range", () => {
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: "2099-03-01부터 2099-02-01까지의 데이터로 전략을 탐색해 주세요.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.unresolvedPeriodTerms).toContain("분석 기간 조건");
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it("turns an explicit one-candidate objective into a visible one-candidate, one-experiment cap", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상인 후보를 한 개만 탐색하고 탐색을 60초 이내로 제한하는 계획을 먼저 보여줘.",
    });
    const body = draft.createBody as {
      operatorPlan?: { candidateBudget?: number; maxExperiments?: number | null; maxRuntimeMs?: number | null };
      maxIterations?: number;
    };
    const facts = searchPlanDraftToFacts(draft);
    const summary = facts.find((item) => item.labelKo === "초안 범위")?.value ?? "";
    const rationale = facts.find((item) => item.labelKo === "초안 사유")?.value ?? "";

    expect(body.operatorPlan?.candidateBudget).toBe(1);
    expect(body.operatorPlan?.maxExperiments).toBe(1);
    expect(body.maxIterations).toBe(1);
    expect(body.operatorPlan?.maxRuntimeMs).toBe(60_000);
    expect(summary).toContain("후보 최대 1개");
    expect(rationale).toContain("후보 최대 1개 · 최대 1회 실험");
    expect(draft.formState.minTradeCount).toBe("30");
    expect(draft.formState.maxRuntimeMinutesOverride).toBe("1");
  });

  it.each([
    ["후보를 2개만 탐색", 2],
    ["최대 세 개 후보로 비교", 3],
    ["단일 후보를 탐색", 1],
    ["one candidate", 1],
  ])("applies only an explicit candidate budget in %s", (objective, expectedBudget) => {
    const draft = buildSearchPlanDraft({ researchObjectiveKo: objective });
    const body = draft.createBody as { operatorPlan?: { candidateBudget?: number; maxExperiments?: number | null } };
    expect(body.operatorPlan?.candidateBudget).toBe(expectedBudget);
    expect(body.operatorPlan?.maxExperiments).toBe(expectedBudget);
  });

  it("carries the explicit candidate cap into the approved Search creation step", () => {
    const plan = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "BTCUSDT 15분봉에서 단일 후보를 탐색합니다.",
    });
    const createBody = plan.steps[0]?.arguments.createBody as {
      operatorPlan?: { candidateBudget?: number; maxExperiments?: number | null };
    };

    expect(createBody.operatorPlan?.candidateBudget).toBe(1);
    expect(createBody.operatorPlan?.maxExperiments).toBe(1);
  });

  it("does not infer a search budget from trade counts or invent a budget when none was requested", () => {
    const tradeOnly = buildSearchPlanDraft({ researchObjectiveKo: "최소 거래 30회 이상으로 탐색해줘." });
    const noBudget = buildSearchPlanDraft({});
    const tradeBody = tradeOnly.createBody as { operatorPlan?: { candidateBudget?: number; maxExperiments?: number | null } };
    const defaultBody = noBudget.createBody as { operatorPlan?: { candidateBudget?: number; maxExperiments?: number | null } };

    expect(tradeBody.operatorPlan?.candidateBudget).toBeGreaterThan(1);
    expect(tradeBody.operatorPlan?.maxExperiments).toBeNull();
    expect(defaultBody.operatorPlan?.candidateBudget).toBe(tradeBody.operatorPlan?.candidateBudget);
    expect(defaultBody.operatorPlan?.maxExperiments).toBeNull();
  });

  it("does not mistake the timeframe for an execution-time limit", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "15분봉 데이터로 후보를 탐색하고 계획을 보여줘.",
    });
    const body = draft.createBody as { operatorPlan?: { maxRuntimeMs?: number | null } };

    expect(draft.formState.maxRuntimeMinutesOverride).toBe("180");
    expect(body.operatorPlan?.maxRuntimeMs).toBe(180 * 60_000);
    expect(draft.whySettings.some((item) => item.key === "runtimeBudget")).toBe(false);
  });

  it("applies an explicit hour-based runtime ceiling instead of substituting the default", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "최대 2시간 동안 탐색해 주세요.",
    });
    const body = draft.createBody as { operatorPlan?: { maxRuntimeMs?: number | null } };

    expect(body.operatorPlan?.maxRuntimeMs).toBe(2 * 60 * 60 * 1000);
    expect(draft.whySettings.find((item) => item.key === "runtimeBudget")?.value).toContain("최대 120분");
  });

  it("blocks an explicit runtime ceiling beyond the supported 24-hour bound", () => {
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: "최대 2일 동안 탐색해 주세요.",
    });

    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    expect(draft.unresolvedBudgetTerms).toContain("실행 시간 제한");
  });

  it("does not confuse a candle-data window with an execution-time ceiling", () => {
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: "최대 2시간 데이터로 분석할 전략을 탐색해 주세요.",
    });

    expect(draft.unresolvedPeriodTerms).toContain("분석 기간 조건");
    expect(draft.unresolvedBudgetTerms).not.toContain("실행 시간 제한");
    expect(draft.validationOk).toBe(false);
  });

  it("extracts a supported compact ticker and timeframe when explicitly requested", () => {
    expect(extractExplicitSearchSymbol("BTCUSDT 15m 탐색 계획" )).toBe("BTCUSDT");
    expect(extractExplicitSearchTimeframe("BTCUSDT 15m 탐색 계획")).toBe("15m");
  });

  it("blocks an unsupported requested symbol instead of silently substituting BTCUSDT", () => {
    const draft = buildSearchPlanDraft({ requestedSymbol: "AAPL", requestedTimeframe: "15m" });
    const agentPlan = searchPlanToAgentPlan(draft);
    const generated = buildNewSearchPlan({ symbol: "AAPL", timeframe: "15m" });

    expect(draft.symbol).toBe("AAPL");
    expect(draft.validationOk).toBe(false);
    expect(draft.validationIssues.join(" ")).toContain("심볼 AAPL");
    expect(agentPlan.typedCommand).toBeNull();
    expect(agentPlan.proposedAction.riskLevel).toBe("blocked");
    expect(generated.steps).toEqual([]);
    expect(buildCancelReplacePlan("owned-running-job", draft)).toEqual([]);
  });

  it.each(["30m", "4h", "1d"])(
    "blocks unsupported requested timeframe %s without substituting 15m",
    (timeframe) => {
      const draft = buildSearchPlanDraft({ requestedSymbol: "BTCUSDT", requestedTimeframe: timeframe });
      const generated = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe });

      expect(draft.timeframe).toBe(timeframe);
      expect(draft.validationOk).toBe(false);
      expect(draft.validationIssues.join(" ")).toContain(`타임프레임 ${timeframe}`);
      expect(generated.steps).toEqual([]);
      const validBase = buildSearchPlanDraft({ requestedSymbol: "BTCUSDT", requestedTimeframe: "15m" });
      expect(buildModifiedSearchPlan({ base: validBase, timeframe }).steps).toEqual([]);
    },
  );

  it("rejects provider-generated search tools that bypass supported symbol/timeframe constraints", () => {
    const makeArtifact = (symbols: string[], timeframe: string) => ({
      toolPlan: [{
        stepId: "create_search",
        toolId: "search.create",
        arguments: { createBody: { symbols, timeframe } },
        dependsOn: [],
        purpose: "create search",
        expectedResult: "jobId",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      }],
    }) as unknown as ReasoningArtifact;

    expect(validateToolPlanArguments(makeArtifact(["AAPL"], "15m")))
      .toContain("unsupported_search_symbol");
    expect(validateToolPlanArguments(makeArtifact(["BTCUSDT"], "30m")))
      .toContain("unsupported_search_timeframe");
    expect(validateToolPlanArguments(makeArtifact(["DOGEUSDT"], "3m"))).toEqual([]);
  });

  it("turns provider plans into a blocked, write-free result when the requested symbol is unsupported", () => {
    const artifact = {
      reasoningId: "reasoning_constraint_fixture",
      sessionId: null,
      goal: "prepare_search",
      userIntent: "AAPL 연구",
      confidence: 0.99,
      currentStateSummary: "새 탐색 준비",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "탐색 계획 검토",
      decisionReason: "사용자 요청 심볼을 확인합니다.",
      recommendedAction: "지원 심볼을 선택해 주세요.",
      toolPlan: [],
      requiresApproval: true,
      riskLevel: "low",
      blockedReason: null,
      fallbackUsed: false,
      provider: "fixture-provider",
      model: "fixture-model",
      createdAt: new Date(0).toISOString(),
    } as ReasoningArtifact;
    const input = {
      intentType: "prepare_search_plan",
      query: "AAPL 연구 계획",
      entities: { symbol: "AAPL" },
      context: null,
      facts: [],
      workspace: null,
    } as unknown as ReasoningInput;

    const normalized = normalizeProviderToolPlan(artifact, input);

    expect(normalized.toolPlan).toEqual([]);
    expect(normalized.requiresApproval).toBe(false);
    expect(normalized.riskLevel).toBe("blocked");
    expect(normalized.blockedReason).toContain("심볼 AAPL");
  });

  it("blocks a provider Search plan when the user explicitly excludes one named market", () => {
    const objective = "Search ETHUSDT and exclude BTCUSDT.";
    const artifact = {
      reasoningId: "reasoning_market_exclusion_fixture",
      sessionId: null,
      goal: "prepare_search",
      userIntent: objective,
      confidence: 0.99,
      currentStateSummary: "새 탐색 준비",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "탐색 계획 검토",
      decisionReason: "사용자 요청 시장을 확인합니다.",
      recommendedAction: "제외 조건을 지원하는 탐색 설정을 확인해 주세요.",
      toolPlan: [{
        stepId: "create_search",
        toolId: "search.create",
        arguments: { createBody: { symbols: ["BTCUSDT", "ETHUSDT"], timeframe: "15m" } },
        dependsOn: [],
        purpose: "create search",
        expectedResult: "jobId",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      }],
      requiresApproval: true,
      riskLevel: "low",
      blockedReason: null,
      fallbackUsed: false,
      provider: "fixture-provider",
      model: "fixture-model",
      createdAt: new Date(0).toISOString(),
    } as unknown as ReasoningArtifact;
    const input = {
      intentType: "prepare_search_plan",
      query: objective,
      entities: { symbol: "ETHUSDT", timeframe: "15m" },
      context: null,
      facts: [],
      workspace: null,
    } as unknown as ReasoningInput;

    const normalized = normalizeProviderToolPlan(artifact, input);

    expect(normalized.toolPlan).toEqual([]);
    expect(normalized.requiresApproval).toBe(false);
    expect(normalized.riskLevel).toBe("blocked");
    expect(normalized.blockedReason).toContain("시장 제외 조건");
  });

  it("rebuilds provider plans with explicitly used English plural fee and slippage rates", () => {
    const objective = "Use 0.04% fees and 0.02% slippage in the model for BTCUSDT 15m research.";
    const artifact = {
      reasoningId: "reasoning_cost_assumption_fixture",
      sessionId: null,
      goal: "prepare_search",
      userIntent: objective,
      confidence: 0.99,
      currentStateSummary: "새 탐색 준비",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "탐색 계획 검토",
      decisionReason: "명시한 비용 가정을 적용합니다.",
      recommendedAction: "비용 설정을 검토하세요.",
      toolPlan: [],
      requiresApproval: true,
      riskLevel: "low",
      blockedReason: null,
      fallbackUsed: false,
      provider: "fixture-provider",
      model: "fixture-model",
      createdAt: new Date(0).toISOString(),
    } as unknown as ReasoningArtifact;
    const input = {
      intentType: "prepare_search_plan",
      query: objective,
      entities: { symbol: "BTCUSDT", timeframe: "15m" },
      context: null,
      facts: [],
      workspace: null,
    } as unknown as ReasoningInput;

    const normalized = normalizeProviderToolPlan(artifact, input);
    const createStep = normalized.toolPlan.find((step) => step.toolId === "search.create");
    const createBody = createStep?.arguments.createBody as {
      baseCostConfig: { feeRate: number; slippageRate: number };
    } | undefined;

    expect(normalized.riskLevel).not.toBe("blocked");
    expect(createBody?.baseCostConfig).toMatchObject({ feeRate: 0.0004, slippageRate: 0.0002 });
  });

  it("rebuilds provider search plans with the customer-stated candidate cap", () => {
    const artifact = {
      reasoningId: "reasoning_candidate_budget_fixture",
      sessionId: null,
      goal: "prepare_search",
      userIntent: "BTCUSDT 한 개 후보만 탐색",
      confidence: 0.99,
      currentStateSummary: "새 탐색 준비",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "탐색 계획 검토",
      decisionReason: "명시한 후보 수를 적용합니다.",
      recommendedAction: "계획을 검토하세요.",
      toolPlan: [],
      requiresApproval: true,
      riskLevel: "low",
      blockedReason: null,
      fallbackUsed: false,
      provider: "fixture-provider",
      model: "fixture-model",
      createdAt: new Date(0).toISOString(),
    } as ReasoningArtifact;
    const input = {
      intentType: "prepare_search_plan",
      query: "BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상인 후보를 한 개만 탐색해줘.",
      entities: { symbol: "BTCUSDT", timeframe: "15m" },
      context: null,
      facts: [],
      workspace: null,
    } as unknown as ReasoningInput;

    const normalized = normalizeProviderToolPlan(artifact, input);
    const createBody = normalized.toolPlan[0]?.arguments.createBody as {
      operatorPlan?: { candidateBudget?: number; maxExperiments?: number | null };
    };

    expect(normalized.requiresApproval).toBe(true);
    expect(normalized.toolPlan[0]?.toolId).toBe("search.create");
    expect(createBody.operatorPlan?.candidateBudget).toBe(1);
    expect(createBody.operatorPlan?.maxExperiments).toBe(1);
  });

  it("binds provider plans to explicit experiment, runtime, and validation ceilings", () => {
    const artifact = {
      reasoningId: "reasoning_explicit_execution_bounds_fixture",
      sessionId: null,
      goal: "prepare_search",
      userIntent: "BTCUSDT bounded historical research",
      confidence: 0.99,
      currentStateSummary: "새 탐색 준비",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "탐색 계획 검토",
      decisionReason: "명시한 실행 한도와 검증 기준을 유지합니다.",
      recommendedAction: "계획을 검토하세요.",
      toolPlan: [],
      requiresApproval: true,
      riskLevel: "high",
      blockedReason: null,
      fallbackUsed: false,
      provider: "fixture-provider",
      model: "fixture-model",
      createdAt: new Date(0).toISOString(),
    } as ReasoningArtifact;
    const query = "BTCUSDT 15분봉 탐색 계획만 준비해 주세요. 최대 낙폭 12% 이하, 최소 거래 30회, 실험 1회, 최대 60초로 설정하고 자동 실행하지 말고 승인만 기다리세요.";
    const input = {
      intentType: "prepare_search_plan",
      query,
      entities: { symbol: "BTCUSDT", timeframe: "15m" },
      context: null,
      facts: [],
      workspace: null,
    } as unknown as ReasoningInput;

    const normalized = normalizeProviderToolPlan(artifact, input);
    const createBody = normalized.toolPlan[0]?.arguments.createBody as {
      operatorPlan?: { candidateBudget?: number; maxExperiments?: number | null; maxRuntimeMs?: number | null };
      passPolicy?: { thresholds?: { maxMdd?: number | null; minTradeCount?: number | null } };
    };

    expect(normalized.requiresApproval).toBe(true);
    expect(normalized.toolPlan).toHaveLength(2);
    expect(normalized.toolPlan[0]?.toolId).toBe("search.create");
    expect(createBody.operatorPlan?.maxExperiments).toBe(1);
    expect(createBody.operatorPlan?.maxRuntimeMs).toBe(60_000);
    expect(createBody.passPolicy?.thresholds?.maxMdd).toBe(-0.12);
    expect(createBody.passPolicy?.thresholds?.minTradeCount).toBe(30);
  });

  it("turns an explicit dated Walk-Forward objective into a chronological bounded approval plan", () => {
    const objective = "2024-01-01부터 2024-04-29까지 BTCUSDT 15분봉을 워크포워드로 검증하고 실험 3회, 최대 2분으로 제한해줘.";
    const built = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: objective,
    });
    const body = built.draft.createBody as {
      evaluationWindows: Array<{ fromOpenTime: number; toOpenTime: number }>;
      heldOutValidationWindow: { fromOpenTime: number; toOpenTime: number };
      operatorPlan: { maxExperiments: number; maxRuntimeMs: number };
    };
    const protocol = built.draft.walkForwardProtocolRequest;

    expect(built.draft.validationOk).toBe(true);
    const validatedBody = validateCreateSearchJobBody(body);
    expect(validatedBody.heldOutValidationWindows).toEqual([body.heldOutValidationWindow]);
    expect(body.operatorPlan).toMatchObject({ maxExperiments: 3, maxRuntimeMs: 120_000 });
    expect(protocol).toMatchObject({
      rankingCompatibilityGroup: "event_sequence_execution_price_v1",
      folds: [{ id: "fold-1" }, { id: "fold-2" }],
      executionBudget: { maxExperimentsPerFold: 3, maxRuntimeMsPerFold: 120_000 },
    });
    expect(protocol!.folds[0]!.training.toOpenTime).toBe(
      Math.floor(validatedBody.config.evaluationWindows[0]!.toOpenTime / (15 * 60_000)) * (15 * 60_000),
    );
    expect(protocol!.folds[0]!.test).toEqual(body.heldOutValidationWindow);
    expect(protocol!.folds[1]!.training.toOpenTime).toBe(body.heldOutValidationWindow.toOpenTime);
    expect(protocol!.folds[1]!.test.toOpenTime).toBeGreaterThan(protocol!.folds[0]!.test.toOpenTime);
    expect(protocol!.folds[0]!.training.toOpenTime).toBeLessThan(protocol!.folds[0]!.test.fromOpenTime);
    expect(protocol!.folds[0]!.test.toOpenTime).toBeLessThan(protocol!.folds[1]!.test.fromOpenTime);
    expect(built.steps.map((step) => step.toolId)).toEqual([
      "search.create",
      "research.reserve_walk_forward",
      "research.start_walk_forward",
    ]);
    expect(built.steps[2]!.dependsOn).toEqual(["reserve_walk_forward"]);
    expect(built.steps.every((step) => step.requiresApproval)).toBe(true);
    for (const step of built.steps) {
      const tool = getToolById(step.toolId);
      expect(tool).toBeDefined();
      expect(validateAgainstSchema(tool!.inputSchema, step.arguments).ok).toBe(true);
    }
    const providerNormalized = normalizeProviderToolPlan({
      reasoningId: "reasoning_walk_forward_plan_fixture",
      sessionId: null,
      goal: "prepare_search",
      userIntent: objective,
      confidence: 0.99,
      currentStateSummary: "새 탐색 계획",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "탐색 계획 검토",
      decisionReason: "사용자가 지정한 두 개의 순차 검증 구간을 유지합니다.",
      recommendedAction: "실험 계획을 검토하세요.",
      toolPlan: [],
      requiresApproval: true,
      riskLevel: "high",
      blockedReason: null,
      fallbackUsed: false,
      provider: "fixture-provider",
      model: "fixture-model",
      createdAt: new Date(0).toISOString(),
    } as ReasoningArtifact, {
      intentType: "prepare_search_plan",
      query: objective,
      entities: { symbol: "BTCUSDT", timeframe: "15m" },
      context: null,
      facts: [],
      workspace: null,
    } as unknown as ReasoningInput);
    expect(providerNormalized.toolPlan.map((step) => step.toolId)).toEqual([
      "search.create", "research.reserve_walk_forward", "research.start_walk_forward",
    ]);
    expect(built.draft.whySettings.find((setting) => setting.key === "walkForward")?.value)
      .toContain("동시 실행 1");
  });

  it("does not infer Walk-Forward and blocks explicit requests without a valid period", () => {
    const ordinary = buildSearchPlanDraft({ researchObjectiveKo: "최근 60일 BTCUSDT를 탐색해줘." });
    const missingPeriod = buildSearchPlanDraft({ researchObjectiveKo: "BTCUSDT 워크포워드 검증을 해줘." });
    const shortPeriod = buildSearchPlanDraft({ researchObjectiveKo: "2024-01-01부터 2024-01-10까지 워크포워드 검증해줘." });

    expect(ordinary.walkForwardProtocolRequest).toBeNull();
    expect(ordinary.formState.walkForwardEnabled).toBe(false);
    expect(missingPeriod.validationOk).toBe(false);
    expect(missingPeriod.walkForwardProtocolRequest).toBeNull();
    expect(missingPeriod.validationIssues.join(" ")).toContain("명시적으로 해석 가능한 분석 기간");
    expect(shortPeriod.validationOk).toBe(false);
    expect(shortPeriod.walkForwardProtocolRequest).toBeNull();
    expect(shortPeriod.validationIssues.join(" ")).toContain("각 검증 구간 7일 이상");
  });

  it("caps default Walk-Forward fold experiments to the persisted Search stage budget", () => {
    const plan = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "2024-01-01부터 2024-04-29까지 Walk-Forward로 검증해 주세요.",
    });
    const body = plan.draft.createBody as {
      maxIterations: number;
      operatorPlan: { stageBatchSize: number; candidateBudget: number; maxExperiments: number };
    };

    expect(plan.draft.validationOk).toBe(true);
    expect(body.operatorPlan.maxExperiments).toBe(body.maxIterations);
    expect(body.operatorPlan.maxExperiments).toBe(body.operatorPlan.stageBatchSize);
    expect(plan.draft.walkForwardProtocolRequest?.executionBudget.maxExperimentsPerFold)
      .toBe(body.operatorPlan.maxExperiments);
    expect(plan.draft.whySettings.find((setting) => setting.key === "walkForward")?.reasonKo)
      .toContain(`Search 단계당 ${body.operatorPlan.stageBatchSize}회 상한`);
  });

  it.each([
    "동시 실행 3개로 최대 실험 12회 탐색해 주세요.",
    "병렬 실험 4개, 최대 후보 20개로 탐색해 주세요.",
    "maximum concurrency: 2, maximum experiments: 8",
  ])("blocks an explicit concurrency request that has no per-request execution contract: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedBudgetTerms).toContain("동시 실행 한도");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    expect(draft.validationIssues.join(" ")).toContain("동시 실행 한도");
    const plan = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m", researchObjectiveKo: objective });
    expect(plan.steps).toEqual([]);
    expect(searchPlanToAgentPlan(plan.draft).typedCommand).toBeNull();
    expect(shouldSkipProviderForInvalidSearchPlan({ intentType: "prepare_search_plan", validationOk: plan.draft.validationOk })).toBe(true);
  });

  it.each([
    "이번 연구 비용은 최대 5달러로 제한하고 BTCUSDT를 탐색해 주세요.",
    "For this research, cap the API and compute spend at USD 2.",
  ])("blocks an explicit per-research monetary budget that Search cannot enforce: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedBudgetTerms).toContain("연구 비용 한도");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
    const plan = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m", researchObjectiveKo: objective });
    expect(plan.steps).toEqual([]);
    expect(searchPlanToAgentPlan(plan.draft).typedCommand).toBeNull();
    expect(shouldSkipProviderForInvalidSearchPlan({ intentType: "prepare_search_plan", validationOk: plan.draft.validationOk })).toBe(true);
  });

  it("does not treat trading capital or execution fees as a research-spend limit", () => {
    const capital = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "계좌 자본 1,000 USDT를 가정해 BTCUSDT를 탐색해 주세요.",
    });
    const fee = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "수수료 0.1% 적용, BTCUSDT를 탐색해 주세요.",
    });

    expect(capital.unresolvedBudgetTerms).not.toContain("연구 비용 한도");
    expect(fee.unresolvedBudgetTerms).not.toContain("연구 비용 한도");
    expect(fee.unresolvedCostTerms).toEqual([]);
    expect(shouldSkipProviderForInvalidSearchPlan({ intentType: "prepare_search_plan", validationOk: fee.validationOk })).toBe(false);
    expect(shouldSkipProviderForInvalidSearchPlan({ intentType: "unknown", validationOk: false })).toBe(false);
  });

  it.each([
    "BTCUSDT 15분봉에서 저장된 비용 가정으로 1주 구간을 최대 1회 실험해 주세요.",
    "격리 연구: BTCUSDT 15분봉, 60일 과거 데이터에서 비용 스트레스를 포함해 최대 20회 탐색합니다.",
    "Research BTCUSDT 15m using stored transaction-cost assumptions for one bounded experiment.",
  ])("does not read a symbol suffix and timeframe as a research-spend cap: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedBudgetTerms).not.toContain("연구 비용 한도");
    expect(draft.validationIssues.join(" ")).not.toContain("연구별 금액 한도");
  });

  it.each([
    "이번 연구 비용은 최대 5달러로 제한하고 BTCUSDT 15분봉을 탐색해 주세요.",
    "For this research on BTCUSDT 15m, cap API and compute spend at USD 2.",
  ])("still blocks an explicit spend cap when symbol and timeframe are present: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.unresolvedBudgetTerms).toContain("연구 비용 한도");
    expect(draft.validationOk).toBe(false);
  });

  it("includes the reserved schedule in the plan hash", () => {
    const withProtocol = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "2024-01-01부터 2024-04-29까지 워크포워드 검증해줘.",
    });
    const withoutProtocol = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: "2024-01-01부터 2024-04-29까지 탐색해줘.",
    });
    expect(withProtocol.requestHash).not.toBe(withoutProtocol.requestHash);
  });
});
