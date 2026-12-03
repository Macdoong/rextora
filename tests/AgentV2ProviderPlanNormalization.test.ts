import { describe, expect, it } from "vitest";
import { normalizeProviderToolPlan } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import { validateReasoningArtifact, validateToolPlanArguments } from "../src/lib/rextora/agent/v2/reasoning/reasoningValidator";
import type { ReasoningArtifact, ReasoningInput } from "../src/lib/rextora/agent/v2/reasoning/reasoningTypes";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { buildSearchPlanDraft } from "../src/lib/rextora/agent/searchPlanDraft";
import { buildApprovalDraft, searchPlanToAgentPlan } from "../src/lib/rextora/agent/planDrafts";

function baseInput(overrides: Partial<ReasoningInput> = {}): ReasoningInput {
  return {
    query: "test",
    sessionId: "agent_test",
    intentType: "prepare_backtest_plan",
    goal: null,
    facts: [{ labelKo: "후보 전략 ID", value: "demo_strategy_btc_v1", source: "strategy_store", fetchedAt: "2026-01-01T00:00:00.000Z" }],
    history: [],
    context: { strategyId: "demo_strategy_btc_v1" },
    entities: { strategyId: "demo_strategy_btc_v1" },
    workspace: { currentStrategyId: "demo_strategy_btc_v1" } as ReasoningInput["workspace"],
    lifecycleStage: null,
    availableToolIds: [],
    toolMetadata: [],
    pendingPlan: null,
    pendingProposedAction: null,
    policiesKo: [],
    taskProfile: "PLAN_AND_APPROVE",
    ...overrides,
  };
}

function baseArtifact(toolPlan: ReasoningArtifact["toolPlan"]): ReasoningArtifact {
  return {
    reasoningId: "rsn_test",
    sessionId: "agent_test",
    goal: "backtest",
    userIntent: "backtest",
    confidence: 0.9,
    currentStateSummary: "",
    verifiedFactRefs: [],
    assumptions: [],
    missingInformation: [],
    decision: "run backtest",
    decisionReason: "approved",
    recommendedAction: "approve",
    toolPlan,
    requiresApproval: true,
    riskLevel: "medium",
    blockedReason: null,
    fallbackUsed: false,
    provider: "openai",
    model: "gpt-5-mini",
    createdAt: "2026-01-01T00:00:00.000Z",
  };
}

describe("AgentV2ProviderPlanNormalization", () => {
  it("uses provider hypotheses only when mapped to an approved Search family", () => {
    const mapped = {
      titleKo: "오더블럭 가설",
      hypothesisKo: "오더블럭 계열 조건을 확인합니다.",
      rationaleKo: "탐색 전에 둔 가정입니다.",
      testablePredictionKo: "연결된 계열의 통과 후보 수를 확인합니다.",
      falsificationCriteriaKo: "완료 결과에서 조건을 충족하지 못하면 지지하지 않습니다.",
      assumptionsKo: [],
      patternSpaceId: "order_block",
      status: "untested" as const,
    };
    const pendingPlan = buildApprovalDraft(searchPlanToAgentPlan(buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      patternSpaceIds: ["order_block", "fvg"],
    })));
    const normalize = (hypotheses: ReasoningArtifact["researchHypotheses"]) =>
      normalizeProviderToolPlan({
        ...baseArtifact([]),
        researchHypotheses: hypotheses,
      }, baseInput({
        intentType: "prepare_search_plan",
        query: "BTCUSDT 15분봉 탐색 계획",
        pendingPlan,
      }));

    const partial = normalize([mapped, {
      ...mapped,
      titleKo: "매핑되지 않은 가설",
      patternSpaceId: undefined,
    }]);
    expect(partial.toolPlan.find((step) => step.toolId === "search.create")?.arguments)
      .toMatchObject({ researchHypotheses: [{ patternSpaceId: "order_block" }] });
    expect((partial.toolPlan.find((step) => step.toolId === "search.create")?.arguments.createBody as {
      operatorPlan?: { selectedSpaceIds?: string[] };
    })?.operatorPlan?.selectedSpaceIds).toEqual(["order_block", "fvg"]);
    expect(partial.researchHypotheses?.[0]?.patternSpaceId).toBe("order_block");
    expect(partial.researchHypotheses?.[1]).not.toHaveProperty("patternSpaceId");

    const unmapped = normalize([{ ...mapped, patternSpaceId: undefined }]);
    expect(unmapped.toolPlan.find((step) => step.toolId === "search.create")?.arguments)
      .not.toHaveProperty("researchHypotheses");

    const wrongFamily = normalize([{ ...mapped, patternSpaceId: "supply_demand" }]);
    expect(wrongFamily.toolPlan.find((step) => step.toolId === "search.create")?.arguments)
      .not.toHaveProperty("researchHypotheses");
    expect(wrongFamily.researchHypotheses?.[0]).not.toHaveProperty("patternSpaceId");

    const duplicate = normalize([mapped, { ...mapped, titleKo: "중복 가설" }]);
    expect(duplicate.toolPlan.find((step) => step.toolId === "search.create")?.arguments)
      .not.toHaveProperty("researchHypotheses");
    expect(duplicate.researchHypotheses?.map((hypothesis) => hypothesis.patternSpaceId))
      .toEqual(["order_block", "order_block"]);
    expect(validateReasoningArtifact(duplicate, baseInput({
      intentType: "prepare_search_plan",
      query: "BTCUSDT 15분봉 탐색 계획",
      pendingPlan,
    })).issues).toContain("research_hypothesis_duplicate_pattern_space");
  });

  it("collapses placeholder strategy lookup into direct backtest.run", () => {
    const artifact = baseArtifact([
      {
        stepId: "list",
        toolId: "strategy.list",
        arguments: {},
        dependsOn: [],
        purpose: "",
        expectedResult: "",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      },
      {
        stepId: "detail",
        toolId: "strategy.detail",
        arguments: { strategyId: "<확정된_strategyId>" },
        dependsOn: ["list"],
        purpose: "",
        expectedResult: "",
        requiresApproval: true,
        executionOrder: 2,
        onFailure: "abort",
        status: "pending",
      },
      {
        stepId: "run",
        toolId: "backtest.run",
        arguments: { strategyId: "<확정된_strategyId>" },
        dependsOn: ["detail"],
        purpose: "",
        expectedResult: "",
        requiresApproval: true,
        executionOrder: 3,
        onFailure: "abort",
        status: "pending",
      },
    ]);

    const normalized = normalizeProviderToolPlan(artifact, baseInput());
    expect(normalized.toolPlan.map((step) => step.toolId)).toEqual(["backtest.run"]);
    expect(normalized.toolPlan[0]?.arguments.strategyId).toBe("demo_strategy_btc_v1");
  });

  it("injects search.start when provider omits it", () => {
    const artifact = baseArtifact([
      {
        stepId: "create_search",
        toolId: "search.create",
        arguments: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
        dependsOn: [],
        purpose: "",
        expectedResult: "",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      },
    ]);

    const normalized = normalizeProviderToolPlan(
      artifact,
      baseInput({
        intentType: "prepare_search_plan",
        query: "BTCUSDT 15분봉 탐색 계획",
      }),
    );
    expect(normalized.toolPlan.map((step) => step.toolId)).toEqual([
      "search.create",
      "search.start",
    ]);
    expect(normalized.toolPlan[1]?.arguments.jobId).toBe("$create_search.jobId");
  });

  it("binds the explicit customer objective to an approved provider Search create step", () => {
    const objective = "수수료율 0.04%로 계산하고 슬리피지율 0.02%를 적용해 최대 낙폭 12% 이하를 지킬 BTC 연구를 요청합니다.";
    const artifact = baseArtifact([
      {
        stepId: "create_search",
        toolId: "search.create",
        arguments: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
        dependsOn: [],
        purpose: "",
        expectedResult: "",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      },
    ]);

    const normalized = normalizeProviderToolPlan(
      artifact,
      baseInput({ intentType: "prepare_search_plan", query: objective }),
    );
    expect(normalized.toolPlan[0]?.arguments.researchObjectiveKo).toBe(objective);
    expect(normalized.toolPlan[0]?.arguments.createBody).toMatchObject({
      symbols: ["BTCUSDT"],
      timeframe: "15m",
    });
    expect(normalized.toolPlan.find((step) => step.toolId === "search.create")?.requiresApproval).toBe(true);
  });

  it("binds an approved Backtest-page Search plan to the exact selected saved run", () => {
    const artifact = baseArtifact([{
      stepId: "create_search",
      toolId: "search.create",
      arguments: {
        createBody: {
          symbols: ["BTCUSDT"],
          timeframe: "15m",
          researchBasis: {
            source: "backtest",
            backtestRunId: "bt_provider_forged_run",
            strategyId: "provider-forged-strategy",
            metrics: { totalReturn: 999 },
          },
        },
      },
      dependsOn: [],
      purpose: "follow up on selected Backtest",
      expectedResult: "jobId",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }]);

    const normalized = normalizeProviderToolPlan(artifact, baseInput({
      intentType: "prepare_search_plan",
      query: "이 백테스트 근거로 후속 탐색 계획을 준비해줘",
      context: {
        route: "/backtest",
        runId: "bt_selected_owner_run",
        strategyId: "strategy_selected_owner",
        symbol: "BTCUSDT",
        timeframe: "15m",
      },
      entities: {
        runId: "bt_selected_owner_run",
        strategyId: "strategy_selected_owner",
      },
    }));
    const createBody = normalized.toolPlan.find((step) => step.toolId === "search.create")
      ?.arguments.createBody as Record<string, unknown>;
    expect(createBody.researchBasis).toEqual({
      source: "backtest",
      backtestRunId: "bt_selected_owner_run",
      strategyId: "strategy_selected_owner",
    });
    expect(JSON.stringify(createBody.researchBasis)).not.toContain("999");
    expect(normalized.toolPlan.find((step) => step.toolId === "search.create")?.requiresApproval)
      .toBe(true);
  });

  it("preserves exact Backtest source binding in a local-fallback Search plan", () => {
    const artifact = baseArtifact([{
      stepId: "create_search",
      toolId: "search.create",
      arguments: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
      dependsOn: [],
      purpose: "local fallback follow-up",
      expectedResult: "jobId",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }]);
    const normalized = normalizeProviderToolPlan({
      ...artifact,
      fallbackUsed: true,
      provider: "local",
    }, baseInput({
      intentType: "prepare_search_plan",
      context: {
        route: "/backtest",
        runId: "bt_selected_owner_run",
        strategyId: "strategy_selected_owner",
        symbol: "BTCUSDT",
        timeframe: "15m",
      },
    }));

    expect(normalized.toolPlan[0]?.arguments.createBody).toMatchObject({
      researchBasis: {
        source: "backtest",
        backtestRunId: "bt_selected_owner_run",
        strategyId: "strategy_selected_owner",
      },
    });
    expect(normalized.toolPlan[0]?.requiresApproval).toBe(true);
  });

  it("blocks a Backtest follow-up plan when the proposed Search market differs from the selected run", () => {
    const artifact = baseArtifact([{
      stepId: "create_search",
      toolId: "search.create",
      arguments: { createBody: { symbols: ["ETHUSDT"], timeframe: "1h" } },
      dependsOn: [],
      purpose: "mismatched follow-up",
      expectedResult: "jobId",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }]);
    const normalized = normalizeProviderToolPlan(artifact, baseInput({
      intentType: "prepare_search_plan",
      query: "이 백테스트 근거와 다른 ETHUSDT 1시간봉으로 탐색을 시작해줘",
      context: {
        route: "/backtest",
        runId: "bt_selected_owner_run",
        strategyId: "strategy_selected_owner",
        symbol: "BTCUSDT",
        timeframe: "15m",
      },
    }));

    expect(normalized.toolPlan).toEqual([]);
    expect(normalized.requiresApproval).toBe(false);
    expect(normalized.riskLevel).toBe("blocked");
    expect(normalized.blockedReason).toContain("심볼·타임프레임");
  });

  it("rebuilds provider create arguments from the typed authoritative Search draft", () => {
    const artifact = baseArtifact([
      {
        stepId: "provider_create",
        toolId: "search.create",
        arguments: { symbols: ["BTCUSDT"], timeframe: "15m" },
        dependsOn: [],
        purpose: "provider plan",
        expectedResult: "jobId",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      },
    ]);
    const normalized = normalizeProviderToolPlan(
      artifact,
      baseInput({
        intentType: "prepare_search_plan",
        query: "BTCUSDT 15분봉 탐색 계획",
      }),
    );

    expect(normalized.toolPlan.map((step) => step.toolId)).toEqual([
      "search.create",
      "search.start",
    ]);
    expect(normalized.toolPlan[0]?.arguments.createBody).toMatchObject({
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      operatorPlan: expect.any(Object),
    });
    expect(validateToolPlanArguments(normalized)).toEqual([]);
    expect(normalized.toolPlan.every((step) => step.requiresApproval)).toBe(true);
  });

  it("rebuilds prepare_search_plan when provider returns no create step", () => {
    const artifact = baseArtifact([
      {
        stepId: "workspace",
        toolId: "workspace.current",
        arguments: {},
        dependsOn: [],
        purpose: "",
        expectedResult: "",
        requiresApproval: false,
        executionOrder: 1,
        onFailure: "continue",
        status: "pending",
      },
    ]);

    const normalized = normalizeProviderToolPlan(
      artifact,
      baseInput({
        intentType: "prepare_search_plan",
        query: "BTCUSDT 15분봉 탐색 계획",
        entities: { symbol: "BTCUSDT", timeframe: "15m" },
      }),
    );
    expect(normalized.toolPlan.some((step) => step.toolId === "search.create")).toBe(true);
    expect(normalized.toolPlan.some((step) => step.toolId === "search.start")).toBe(true);
  });

  it("overwrites provider Paper identity with the authenticated strategy hash", () => {
    ensureStrategyStore();
    const strategy = createStrategy({
      name: "Paper identity normalization fixture",
      ownerUserId: "paper-plan-owner",
    });
    const artifact = baseArtifact([{
      stepId: "prepare_paper",
      toolId: "paper.prepare",
      arguments: {
        strategyId: strategy.id,
        strategyHash: "provider-forged-hash",
        backtestRunId: "bt_provider_forged_run",
        backtestResultId: "bt_provider_forged_alias",
      },
      dependsOn: [],
      purpose: "provider plan",
      expectedResult: "pending approval session",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }]);

    const normalized = normalizeProviderToolPlan(artifact, baseInput({
      intentType: "prepare_paper_plan",
      userId: "paper-plan-owner",
      entities: { strategyId: strategy.id },
      context: { strategyId: strategy.id },
    }));

    expect(normalized.toolPlan[0]?.arguments).toMatchObject({
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
    });
    expect(normalized.toolPlan[0]?.arguments.strategyHash).not.toBe("provider-forged-hash");
    expect(normalized.toolPlan[0]?.arguments).not.toHaveProperty("backtestRunId");
    expect(normalized.toolPlan[0]?.arguments).not.toHaveProperty("backtestResultId");
    expect(validateToolPlanArguments(normalized)).toEqual([]);
  });

  it("binds Paper preparation to the run restored from authenticated conversation context", () => {
    ensureStrategyStore();
    const strategy = createStrategy({
      name: "Paper run-link normalization fixture",
      ownerUserId: "paper-plan-owner",
    });
    const artifact = baseArtifact([{
      stepId: "prepare_paper",
      toolId: "paper.prepare",
      arguments: {
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        backtestRunId: "bt_provider_forged_run",
      },
      dependsOn: [],
      purpose: "provider plan",
      expectedResult: "pending approval session",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort",
      status: "pending",
    }]);

    const normalized = normalizeProviderToolPlan(artifact, baseInput({
      intentType: "prepare_paper_plan",
      userId: "paper-plan-owner",
      entities: { strategyId: strategy.id },
      context: { strategyId: strategy.id, runId: "bt_saved_conversation_run" },
    }));

    expect(normalized.toolPlan[0]?.arguments).toMatchObject({
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      backtestRunId: "bt_saved_conversation_run",
    });
    expect(normalized.toolPlan[0]?.arguments).not.toHaveProperty("backtestResultId");
    expect(validateToolPlanArguments(normalized)).toEqual([]);
  });
});
