import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { POST as followUpPost } from "../app/api/rextora/strategy-search/follow-up/route";
import { POST as createSearchPost } from "../app/api/rextora/strategy-search/route";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { getSavedBacktest, saveBacktestResult } from "../src/lib/rextora/backtest/backtestStore";
import type { BacktestConfig, BacktestReport } from "../src/lib/rextora/backtest/backtestTypes";
import { storedToDefinition } from "../src/lib/rextora/strategy/definition/bridge";
import { computeStrategyHash } from "../src/lib/rextora/strategy/strategyHash";
import { getSearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";
import { handleSearchCreate } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { normalizeProviderToolPlan } from "../src/lib/rextora/agent/v2/reasoning/reasoningEngine";
import type { ReasoningArtifact, ReasoningInput } from "../src/lib/rextora/agent/v2/reasoning/reasoningTypes";
import { createTypedCommand } from "../src/lib/rextora/agent/typedCommand";
import { executeApprovedCommand } from "../src/lib/rextora/agent/commandExecutor";
import * as strategySearchApi from "../src/lib/rextora/strategySearch/jobApiService";
import { buildFollowUpResearch } from "../src/lib/rextora/strategySearch/followUpResearch";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import {
  BacktestResearchBasisError,
  loadBacktestResearchBasis,
  resolveBacktestResearchBasisForCreate,
} from "../src/lib/rextora/strategySearch/backtestResearchBasis";

describe("Backtest follow-up uses exact owner-verified saved evidence", () => {
  let dataRoot: string;
  let previousDataRoot: string | undefined;
  let previousStrategiesRoot: string | undefined;
  let previousBacktestsRoot: string | undefined;
  let previousCommandsRoot: string | undefined;
  let ownerId: string;
  let otherId: string;
  let strategyId: string;
  let runId: string;
  let ownerCookie: string;

  beforeEach(async () => {
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-follow-up-backtest-"));
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    previousStrategiesRoot = process.env.REXTORA_STRATEGIES_DIR;
    previousBacktestsRoot = process.env.REXTORA_BACKTESTS_DIR;
    previousCommandsRoot = process.env.REXTORA_AGENT_COMMANDS_DIR;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
    process.env.REXTORA_BACKTESTS_DIR = path.join(dataRoot, "backtests");
    process.env.REXTORA_AGENT_COMMANDS_DIR = path.join(dataRoot, "agent-commands");
    invalidateJsonStoreCache();
    const owner = await createUser({
      username: `backtest_basis_owner_${Date.now()}`,
      displayName: "Backtest Basis Owner",
      role: "operator",
      password: "backtest-basis-owner-password-9f3a",
    });
    ownerId = owner.userId;
    ownerCookie = `${AUTH_SESSION_COOKIE}=${createSession(ownerId).token}`;
    otherId = (await createUser({
      username: `backtest_basis_other_${Date.now()}`,
      displayName: "Backtest Basis Other",
      role: "operator",
      password: "backtest-basis-other-password-9f3a",
    })).userId;
    const strategy = createStrategy({
      name: "Backtest evidence fixture",
      ownerUserId: ownerId,
      strategyType: "safe_params",
    });
    strategyId = strategy.id;
    const strategyHash = computeStrategyHash(storedToDefinition(strategy));
    const config = {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.parse("2026-01-01T00:00:00.000Z"),
      toOpenTime: Date.parse("2026-02-01T00:00:00.000Z"),
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
    } as BacktestConfig;
    const report = {
      strategyId,
      strategyHash,
      strategyName: strategy.name,
      symbol: "BTCUSDT",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromDate: "2026-01-01",
      toDate: "2026-02-01",
      actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
      actualLastCandleTime: "2026-01-31T23:45:00.000Z",
      totalReturn: 0.125,
      mdd: -0.08,
      tradeCount: 24,
      winRate: 0.625,
      profitFactor: 1.4,
      endingBalance: 11_250,
      candleCount: 2976,
      processedCandleCount: 2976,
      dataSource: "binance",
    } as BacktestReport;
    const saved = saveBacktestResult({
      config,
      report,
      trades: [{ id: "private-detail", symbol: "BTCUSDT" } as never],
      sourceType: "user_backtest_run",
      strategyId,
      strategyHash,
      status: "completed",
      ownerUserId: ownerId,
      completedAt: "2026-02-01T00:00:00.000Z",
    });
    runId = saved.id;
  });

  afterEach(() => {
    invalidateJsonStoreCache();
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (previousStrategiesRoot === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
    else process.env.REXTORA_STRATEGIES_DIR = previousStrategiesRoot;
    if (previousBacktestsRoot === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = previousBacktestsRoot;
    if (previousCommandsRoot === undefined) delete process.env.REXTORA_AGENT_COMMANDS_DIR;
    else process.env.REXTORA_AGENT_COMMANDS_DIR = previousCommandsRoot;
    fs.rmSync(dataRoot, { recursive: true, force: true });
  });

  it("loads the selected run's persisted metrics and excludes trade payloads", () => {
    const resolved = loadBacktestResearchBasis(runId, { userId: ownerId, role: "operator" });
    expect(resolved.snapshot).toMatchObject({
      source: "backtest",
      backtestRunId: runId,
      strategyId,
      symbol: "BTCUSDT",
      timeframe: "15m",
      metrics: { totalReturn: 0.125, mdd: -0.08, tradeCount: 24, winRate: 0.625, profitFactor: 1.4 },
      dataEvidence: { source: "binance", candleCount: 2976 },
    });
    expect(JSON.stringify(resolved.snapshot)).not.toContain("private-detail");
  });

  it("conceals missing and foreign-owner Backtest runs", () => {
    expect(() => loadBacktestResearchBasis(runId, { userId: otherId, role: "operator" }))
      .toThrowError(BacktestResearchBasisError);
    expect(() => loadBacktestResearchBasis("bt_missing", { userId: ownerId, role: "operator" }))
      .toThrowError(BacktestResearchBasisError);
  });

  it("fails closed when the saved run no longer matches current strategy identity", () => {
    const strategyPath = path.join(dataRoot, "strategies", `${strategyId}.json`);
    const strategy = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as { params?: Record<string, unknown> };
    const firstNumeric = Object.entries(strategy.params ?? {}).find(([, value]) => typeof value === "number");
    expect(firstNumeric).toBeTruthy();
    strategy.params = { ...strategy.params, [firstNumeric![0]]: Number(firstNumeric![1]) + 0.01 };
    fs.writeFileSync(strategyPath, JSON.stringify(strategy));
    expect(() => loadBacktestResearchBasis(runId, { userId: ownerId, role: "operator" }))
      .toThrowError(BacktestResearchBasisError);
  });

  it.each([
    ["foreign owner", "other"],
    ["changed strategy hash", "changed"],
  ] as const)("revalidates %s before legacy approved Search execution", async (_caseName, scenario) => {
    if (scenario === "changed") {
      const strategyPath = path.join(dataRoot, "strategies", `${strategyId}.json`);
      const strategy = JSON.parse(fs.readFileSync(strategyPath, "utf8")) as { params?: Record<string, unknown> };
      const firstNumeric = Object.entries(strategy.params ?? {}).find(([, value]) => typeof value === "number");
      expect(firstNumeric).toBeTruthy();
      strategy.params = { ...strategy.params, [firstNumeric![0]]: Number(firstNumeric![1]) + 0.01 };
      fs.writeFileSync(strategyPath, JSON.stringify(strategy));
    }
    const body = buildFollowUpResearch({
      source: "backtest",
      strategyId,
      backtestRunId: runId,
      symbol: "BTCUSDT",
      timeframe: "15m",
    }).suggestedCreateJobBody;
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: body },
      symbol: "BTCUSDT",
      timeframe: "15m",
    });
    const startSpy = vi.spyOn(strategySearchApi, "startStrategySearchJobApi")
      .mockRejectedValue(new Error("TEST_SEARCH_START_FORBIDDEN"));
    const actor = scenario === "other"
      ? { userId: otherId, role: "operator" as const }
      : { userId: ownerId, role: "operator" as const };

    const result = await executeApprovedCommand(command, actor);

    expect(result.command.executionStatus).toBe("failed");
    expect(result.command.errorMessage).toContain(scenario === "other"
      ? "완료된 백테스트를 찾을 수 없습니다"
      : "전략 정의가 변경되었습니다");
    expect(result.command.errorMessage).not.toContain(runId);
    expect(startSpy).not.toHaveBeenCalled();
    expect(fs.existsSync(path.join(dataRoot, "strategy-search"))).toBe(false);
    startSpy.mockRestore();
  });

  it("re-resolves only the opaque run reference at Search creation and rejects market mismatch", () => {
    const body = {
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      operatorPlan: { searchName: "verified follow-up" },
      researchBasis: { source: "backtest", backtestRunId: runId, metrics: { totalReturn: 999 } },
    };
    const snapshot = resolveBacktestResearchBasisForCreate(body, { userId: ownerId, role: "operator" });
    expect(snapshot?.metrics.totalReturn).toBe(0.125);
    expect(JSON.stringify(snapshot)).not.toContain("999");
    expect(() => resolveBacktestResearchBasisForCreate({
      ...body,
      symbols: ["ETHUSDT"],
    }, { userId: ownerId, role: "operator" })).toThrowError(BacktestResearchBasisError);
  });

  it("does not treat synthetic-test output as customer research evidence", () => {
    const saved = getSavedBacktest(runId)!;
    fs.writeFileSync(path.join(dataRoot, "backtests", `${runId}.json`), JSON.stringify({
      ...saved,
      report: { ...saved.report, dataSource: "synthetic-test" },
    }));
    expect(() => loadBacktestResearchBasis(runId, { userId: ownerId, role: "operator" }))
      .toThrowError(BacktestResearchBasisError);
  });

  it("carries the verified run through proposal into the persisted Search plan", async () => {
    const proposal = await followUpPost(new Request("http://localhost/api/rextora/strategy-search/follow-up", {
      method: "POST",
      headers: { "content-type": "application/json", Cookie: ownerCookie },
      body: JSON.stringify({ source: "backtest", backtestRunId: runId }),
    }));
    expect(proposal.status, await proposal.clone().text()).toBe(200);
    const payload = await proposal.json() as {
      data?: { suggestedCreateJobBody?: Record<string, unknown> };
    };
    const suggested = payload.data?.suggestedCreateJobBody;
    expect(suggested).toMatchObject({
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      researchBasis: { source: "backtest", backtestRunId: runId, strategyId },
    });
    const body = suggested as Record<string, unknown>;
    const basis = body.researchBasis as Record<string, unknown>;
    const created = await createSearchPost(new Request("http://localhost/api/rextora/strategy-search", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        Cookie: ownerCookie,
        "Idempotency-Key": `backtest-follow-up-${runId}`,
      },
      body: JSON.stringify({
        ...body,
        researchBasis: { ...basis, metrics: { totalReturn: 999 } },
      }),
    }));
    expect(created.status, await created.clone().text()).toBe(201);
    const createdBody = await created.json() as { data?: { id?: string } };
    const plan = getSearchPlan(createdBody.data!.id!);
    expect(plan?.backtestResearchBasis).toMatchObject({
      source: "backtest",
      backtestRunId: runId,
      strategyId,
      metrics: { totalReturn: 0.125, mdd: -0.08, tradeCount: 24 },
      dataEvidence: { source: "binance", candleCount: 2976 },
    });
    expect(plan?.backtestResearchBasis?.metrics?.totalReturn).not.toBe(999);

    const agentCreated = await handleSearchCreate({ createBody: {
      ...body,
      researchBasis: { ...basis, metrics: { totalReturn: 888 } },
    } }, createToolContext({
      userId: ownerId,
      userRole: "operator",
      sessionId: "backtest-follow-up-agent-session",
      approvalId: "backtest-follow-up-approved-create",
      approved: true,
    }));
    expect(getSearchPlan(agentCreated.jobId)?.backtestResearchBasis).toMatchObject({
      backtestRunId: runId,
      strategyId,
      metrics: { totalReturn: 0.125, mdd: -0.08 },
    });

    const normalizedPlan = normalizeProviderToolPlan({
      reasoningId: "backtest-follow-up-normalization",
      sessionId: "backtest-follow-up-agent-session",
      goal: "prepare_search_plan",
      userIntent: "follow up on selected Backtest",
      confidence: 0.9,
      currentStateSummary: "",
      verifiedFactRefs: [],
      assumptions: [],
      missingInformation: [],
      decision: "Prepare a follow-up Search",
      decisionReason: "Explicit user approval will be required",
      recommendedAction: "approve",
      toolPlan: [{
        stepId: "create_search",
        toolId: "search.create",
        arguments: { createBody: {
          ...body,
          researchBasis: {
            source: "backtest",
            backtestRunId: "bt_provider_forged_run",
            strategyId: "provider-forged-strategy",
            metrics: { totalReturn: 999 },
          },
        } },
        dependsOn: [],
        purpose: "Create a follow-up Search",
        expectedResult: "jobId",
        requiresApproval: true,
        executionOrder: 1,
        onFailure: "abort",
        status: "pending",
      }],
      requiresApproval: true,
      riskLevel: "medium",
      blockedReason: null,
      fallbackUsed: false,
      provider: "openai",
      model: "test-model",
      createdAt: new Date().toISOString(),
    } satisfies ReasoningArtifact, {
      query: "이 백테스트 결과를 바탕으로 후속 탐색 계획을 준비해줘",
      sessionId: "backtest-follow-up-agent-session",
      intentType: "prepare_search_plan",
      goal: null,
      facts: [],
      history: [],
      userId: ownerId,
      context: {
        route: "/backtest",
        runId,
        strategyId,
        symbol: "BTCUSDT",
        timeframe: "15m",
      },
      entities: { runId, strategyId },
      workspace: null,
      lifecycleStage: null,
      availableToolIds: ["search.create", "search.start"],
      toolMetadata: [],
      pendingPlan: null,
      pendingProposedAction: null,
      policiesKo: [],
      taskProfile: "PLAN_AND_APPROVE",
    } satisfies ReasoningInput);
    const createStep = normalizedPlan.toolPlan.find((step) => step.toolId === "search.create");
    expect(createStep?.requiresApproval).toBe(true);
    expect(createStep?.arguments.createBody).toMatchObject({
      researchBasis: { source: "backtest", backtestRunId: runId, strategyId },
    });
    const approvedPlanCreate = await handleSearchCreate(createStep!.arguments, createToolContext({
      userId: ownerId,
      userRole: "operator",
      sessionId: "backtest-follow-up-agent-session",
      approvalId: "backtest-follow-up-normalized-approved-create",
      approved: true,
    }));
    expect(getSearchPlan(approvedPlanCreate.jobId)?.backtestResearchBasis).toMatchObject({
      backtestRunId: runId,
      strategyId,
      metrics: { totalReturn: 0.125, mdd: -0.08 },
    });
  });
});
