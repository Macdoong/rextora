import fs from "node:fs";
import { spawnSync } from "node:child_process";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { saveBacktestResult } from "../src/lib/rextora/backtest/backtestStore";
import {
  claimBacktestExecutionJob,
  createBacktestExecutionJob,
  findBacktestExecutionJobByExecutionRef,
  getBacktestExecutionJob,
} from "../src/lib/rextora/backtest/backtestExecutionJobStore";
import { listSavedBacktests } from "../src/lib/rextora/backtest/backtestStore";
import { saveChartEvidence } from "../src/lib/rextora/backtest/chartEvidenceStore";
import type { BacktestConfig, BacktestReport } from "../src/lib/rextora/backtest/backtestTypes";
import { createAgentBacktestExecutionRef } from "../src/lib/rextora/backtest/backtestExecutionRef";
import { recoverCompletedAgentBacktest } from "../src/lib/rextora/backtest/agentBacktestRecovery";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { getToolById } from "../src/lib/rextora/agent/v2/tools/registry";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { claimToolIdempotency, writeToolIdempotency } from "../src/lib/rextora/agent/v2/tools/toolIdempotency";
import { approvePlanV2, createPlanV2, findPlanV2, savePlanV2 } from "../src/lib/rextora/agent/v2/planner";
import { approvalStepIdempotencyKey } from "../src/lib/rextora/agent/v2/reasoning/reasoningExecution";
import { reconcileUnknownReasoningApproval } from "../src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { createTaskFromPlan } from "../src/lib/rextora/agent/v2/orchestration/taskOrchestrator";
import { persistReasoningProposal } from "../src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { readTaskLedger } from "../src/lib/rextora/agent/v2/tasks/taskStore";
import { resolveOwnedAgentSessionId } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import {
  claimApprovalExecution,
  recordApprovalExecutionStep,
  readApprovalExecutionReceipt,
} from "../src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import { buildCandidateBacktestToolPlan } from "../src/lib/rextora/agent/v2/research/candidateBacktestPlan";
import { okResult } from "../src/lib/rextora/agent/v2/tools/toolResult";
import { GET as getBacktest } from "../app/api/rextora/backtest/run/route";
import { POST as postAgent } from "../app/api/rextora/agent/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createStrategy, ensureStrategyStore, getStrategyById } from "../src/lib/rextora/strategy/strategyStore";
import {
  DEFAULT_COST_STRESS_MULTIPLIERS,
  normalizeCostAssumptions,
} from "../src/lib/rextora/backtest/costAssumptions";

const childRecoveryMode = process.env.REXTORA_BACKTEST_TOOL_RECOVERY_CHILD === "1";
const isolatedReasoningProvider = vi.hoisted(() => ({
  available: false,
  primaryCheckResults: [] as boolean[],
  runSkipProviderValues: [] as boolean[],
  blockedProviderRuns: 0,
}));
const isolatedMarketData = vi.hoisted(() => ({ available: false, calls: 0 }));

vi.mock("@/src/lib/rextora/agent/v2/reasoning", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/lib/rextora/agent/v2/reasoning")>();
  return {
    ...actual,
    isReasoningActive: () => isolatedReasoningProvider.available,
    isReasoningPrimary: () => {
      isolatedReasoningProvider.primaryCheckResults.push(isolatedReasoningProvider.available);
      return isolatedReasoningProvider.available;
    },
    runReasoningEngine: (
      input: Parameters<typeof actual.runReasoningEngine>[0],
      options?: Parameters<typeof actual.runReasoningEngine>[1],
    ) => {
      const skipProvider = options?.skipProvider === true;
      isolatedReasoningProvider.runSkipProviderValues.push(skipProvider);
      if (!skipProvider) {
        isolatedReasoningProvider.blockedProviderRuns += 1;
        throw new Error("External reasoning provider calls are blocked in this isolated recovery test");
      }
      return actual.runReasoningEngine(input, options);
    },
  };
});

vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/binance/binanceReadOnlyService")>();
  return {
    ...actual,
    getKlinesRange: (...args: Parameters<typeof actual.getKlinesRange>) => {
      if (!isolatedMarketData.available) return actual.getKlinesRange(...args);
      isolatedMarketData.calls += 1;
      const [, interval, limit, startTime, endTime] = args;
      const rowLimit = limit ?? 100;
      const stepMs = interval === "15m" ? 15 * 60 * 1000 : 60 * 60 * 1000;
      const start = startTime ?? Date.UTC(2026, 9, 20);
      const end = endTime ?? start + stepMs * Math.max(0, rowLimit - 1);
      const data = [] as import("../src/lib/rextora/binance/binanceTypes").BinanceKline[];
      for (let time = start, index = 0; time <= end && index < rowLimit; time += stepMs, index += 1) {
        const base = 60_000 + Math.sin(index / 10) * 500 + index * 2;
        data.push([
          time,
          base.toFixed(2),
          (base + 120).toFixed(2),
          (base - 120).toFixed(2),
          (base + 40).toFixed(2),
          "100.0",
          time + stepMs - 1,
          "6000000.0",
          100,
          "50.0",
          "3000000.0",
          "0",
        ]);
      }
      return Promise.resolve({
        ok: true,
        configured: false,
        serviceState: "mock" as const,
        source: "mock" as const,
        message: "isolated deterministic Backtest candle fixture",
        data,
      });
    },
  };
});

const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_BACKTESTS_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR",
  "REXTORA_AGENT_TOOL_AUDIT_DIR",
  "REXTORA_AGENT_SESSIONS_DIR",
  "REXTORA_AGENT_TASKS_DIR",
  "REXTORA_AGENT_PLANS_DIR",
  "REXTORA_AGENT_APPROVAL_RECEIPTS_DIR",
  "REXTORA_BACKTEST_JOB_STRATEGY_ID",
  "REXTORA_BACKTEST_JOB_PLAN_ID",
  "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
] as const;

let root = "";
let previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

function setupIsolatedStore(): void {
  root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-tool-recovery-")));
  previousEnv = Object.fromEntries(ENV_KEYS.flatMap((key) =>
    process.env[key] == null ? [] : [[key, process.env[key]!]],
  ));
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "idempotency");
  process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "audit");
  process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "sessions");
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "tasks");
  process.env.REXTORA_AGENT_PLANS_DIR = path.join(root, "plans");
  process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = path.join(root, "approval-receipts");
}

function fixture(input: {
  ownerUserId: string;
  agentExecutionRef: string;
}) {
  const config: BacktestConfig = {
    strategyId: "stored-strategy",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    fromOpenTime: Date.UTC(2026, 0, 1),
    toOpenTime: Date.UTC(2026, 0, 2),
    balance: 10_000,
    feeRate: 0.0004,
    slippageRate: 0.0002,
    fundingRate: 0,
    applyFunding: false,
    applySpread: false,
    spreadRate: 0,
    costStressMultipliers: [1],
    costGuardK: 3,
    dataMode: "synthetic-test",
  };
  const report = {
    strategyName: "Isolated recovery fixture",
    strategyHash: "a".repeat(64),
    strategyId: config.strategyId,
    sourceStatus: "test",
    symbol: "BTCUSDT",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    fromDate: "2026-01-01",
    toDate: "2026-01-02",
    requestedFrom: null,
    requestedTo: null,
    actualFirstCandleTime: null,
    actualLastCandleTime: null,
    candleCount: 10,
    processedCandleCount: 10,
    dataSource: "synthetic-test",
    totalReturn: 0.01,
    mdd: -0.02,
    tradeCount: 1,
    winRate: 1,
    averageTrade: 0.01,
    profitFactor: 1,
    maxConsecutiveLosses: 0,
    feeImpact: 0,
    feeTotal: 0,
    slippageTotal: 0,
    fundingTotal: 0,
    spreadTotal: 0,
    costs: { fees: 0, slippage: 0, funding: 0, spread: 0, totalTradingCost: 0 },
    monthlyReturns: [],
    negativeMonths: 0,
    startingBalance: 10_000,
    endingBalance: 10_100,
    validation: {
      paramsHashVerified: true,
      feesApplied: true,
      slippageApplied: true,
      fundingApplied: true,
      spreadApplied: true,
      noRealOrders: true,
    },
  } as unknown as BacktestReport;
  return {
    config,
    report,
    trades: [],
    strategyId: config.strategyId,
    strategyHash: report.strategyHash,
    sourceType: "user_backtest_run" as const,
    status: "completed" as const,
    ownerUserId: input.ownerUserId,
    agentExecutionRef: input.agentExecutionRef,
    hasChartEvidence: true,
  };
}

afterEach(() => {
  vi.unstubAllGlobals();
  isolatedReasoningProvider.available = false;
  isolatedReasoningProvider.primaryCheckResults.length = 0;
  isolatedReasoningProvider.runSkipProviderValues.length = 0;
  isolatedReasoningProvider.blockedProviderRuns = 0;
  isolatedMarketData.available = false;
  isolatedMarketData.calls = 0;
  if (root) fs.rmSync(root, { recursive: true, force: true });
  root = "";
  for (const key of ENV_KEYS) {
    const value = previousEnv[key];
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnv = {};
});

describe("approved Agent Backtest recovery", () => {
  it("reconciles an interrupted multi-window candidate plan from persisted per-step idempotency results", async () => {
    setupIsolatedStore();
    const sessionId = "agent_candidate_multiwindow_recovery";
    const ownerUserId = "isolated-candidate-recovery-owner";
    const approvalId = "approval_candidate_multiwindow_recovery";
    ensureStrategyStore();
    const strategy = createStrategy({
      name: "isolated candidate recovery strategy",
      timeframe: "15m",
      ownerUserId,
    });
    const registeredStrategyId = strategy.id;
    const binding = {
      candidateRank: 1,
      iteration: 9,
      paramsHash: "persisted-candidate-hash",
      symbol: "BTCUSDT",
      timeframe: "15m",
      name: "Persisted candidate",
      costAssumptions: normalizeCostAssumptions({
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
      }),
      costGuardK: 3,
      evaluationWindows: [
        { id: "window-a", fromOpenTime: Date.UTC(2024, 0, 1), toOpenTime: Date.UTC(2024, 0, 2) },
        { id: "window-b", fromOpenTime: Date.UTC(2024, 0, 2), toOpenTime: Date.UTC(2024, 0, 3) },
      ],
    };
    const toolPlan = buildCandidateBacktestToolPlan({
      jobId: "persisted-search-job",
      binding,
      backtestArguments: { balance: 1000, save: true },
    });
    const plan = createPlanV2({
      sessionId,
      goal: "Recover approved candidate Backtests",
      steps: toolPlan.map((step) => ({
        stepId: step.stepId,
        toolId: step.toolId,
        arguments: step.arguments,
        dependsOn: step.dependsOn,
        requiresApproval: step.requiresApproval,
      })),
    });
    const approvedPlan = approvePlanV2(plan, approvalId);
    savePlanV2(approvedPlan);
    createTaskFromPlan(approvedPlan, `plan:${approvedPlan.planId}`);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({ state: "executing", writeTask: true });
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);

    const registrationStep = toolPlan[0]!;
    const registrationKey = approvalStepIdempotencyKey({ sessionId, approvalId }, registrationStep)!;
    const registrationArguments = { ...registrationStep.arguments, idempotencyKey: registrationKey };
    expect(claimToolIdempotency({
      toolId: registrationStep.toolId,
      sessionId,
      idempotencyKey: registrationKey,
      arguments: registrationArguments,
    })).toEqual({ kind: "claimed" });
    const registrationData = {
      mode: "single",
      jobId: "persisted-search-job",
      iteration: binding.iteration,
      strategyId: registeredStrategyId,
      strategyName: binding.name,
      paramsHash: binding.paramsHash,
      strategyHash: "verified-strategy-hash",
      alreadyExists: true,
    };
    writeToolIdempotency({
      toolId: registrationStep.toolId,
      sessionId,
      idempotencyKey: registrationKey,
      arguments: registrationArguments,
      data: registrationData,
    });
    recordApprovalExecutionStep({
      approvalId,
      sessionId,
      planId: plan.planId,
      stepId: registrationStep.stepId,
      toolId: registrationStep.toolId,
      result: okResult(registrationStep.toolId, registrationData, {
        durationMs: 0,
        approved: true,
        requiresApproval: true,
        category: "results",
        executionMode: "write",
        sessionId,
      }),
    });

    let recoveredExecutionJobId: string | null = null;
    for (const [index, step] of toolPlan.slice(1).entries()) {
      const idempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, step)!;
      const arguments_ = { ...step.arguments, strategyId: registeredStrategyId };
      expect(claimToolIdempotency({
        toolId: step.toolId,
        sessionId,
        idempotencyKey,
        arguments: arguments_,
      })).toEqual({ kind: "claimed" });
      if (index === 0) {
        const resultData = {
          runId: "bt_recovered_window_1",
          strategyId: registeredStrategyId,
          symbol: binding.symbol,
          timeframe: binding.timeframe,
          status: "completed",
          exchangeCalled: false,
        };
        writeToolIdempotency({
          toolId: step.toolId,
          sessionId,
          idempotencyKey,
          arguments: arguments_,
          data: resultData,
        });
        recordApprovalExecutionStep({
          approvalId,
          sessionId,
          planId: plan.planId,
          stepId: step.stepId,
          toolId: step.toolId,
          result: okResult(step.toolId, resultData, {
            durationMs: 0,
            approved: true,
            requiresApproval: true,
            category: "backtest",
            executionMode: "write",
            sessionId,
          }),
        });
      } else {
        const agentExecutionRef = createAgentBacktestExecutionRef(arguments_, {
          sessionId,
          userId: ownerUserId,
          toolIdempotencyKey: idempotencyKey,
          approvalId,
        });
        expect(agentExecutionRef).toMatch(/^[a-f0-9]{64}$/);
        const executionConfig: BacktestConfig = {
          strategyId: registeredStrategyId,
          symbols: [binding.symbol],
          timeframe: binding.timeframe,
          fromOpenTime: Number(step.arguments.fromOpenTime),
          toOpenTime: Number(step.arguments.toOpenTime),
          balance: 1000,
          feeRate: 0.0004,
          slippageRate: 0.0002,
          fundingRate: 0,
          applyFunding: false,
          applySpread: false,
          spreadRate: 0,
          costStressMultipliers: [...DEFAULT_COST_STRESS_MULTIPLIERS],
          costGuardK: 3,
          costAssumptions: normalizeCostAssumptions({
            feeRate: 0.0004,
            slippageRate: 0.0002,
            fundingRate: 0,
            applyFunding: false,
            applySpread: false,
            spreadRate: 0,
          }),
          dataMode: "synthetic-test",
        };
        const executionJob = createBacktestExecutionJob({
          ownerUserId,
          idempotencyKey: agentExecutionRef!,
          agentExecutionRef: agentExecutionRef!,
          strategyHash: strategy.strategyHash!,
          config: executionConfig,
        }).job;
        const claimedJob = claimBacktestExecutionJob(executionJob.id, ownerUserId);
        const executionJobFile = path.join(root, "backtests", "execution-jobs", `${executionJob.id}.json`);
        fs.writeFileSync(executionJobFile, JSON.stringify({
          ...claimedJob,
          workerPid: 2_000_000_000,
        }));
        recoveredExecutionJobId = executionJob.id;
      }
    }

    const inFlightReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(inFlightReceipt).toMatchObject({ inFlight: true, stepCheckpoints: [
      { stepId: "register_selected_candidate", ok: true },
      { stepId: "backtest_selected_candidate_window_1", ok: true },
    ] });
    await reconcileUnknownReasoningApproval(sessionId, inFlightReceipt!, ownerUserId, "operator");

    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: "persisted-search-job",
      runId: expect.stringMatching(/^bt_/),
      stepToolIds: ["results.promote", "backtest.run"],
      stepCheckpoints: [
        { stepId: "register_selected_candidate", ok: true },
        { stepId: "backtest_selected_candidate_window_1", ok: true },
        { stepId: "backtest_selected_candidate_window_2", ok: true, data: { runId: expect.stringMatching(/^bt_/) } },
      ],
    });
    const recoveredJob = getBacktestExecutionJob(recoveredExecutionJobId!, ownerUserId);
    expect(recoveredJob).toMatchObject({
      status: "completed",
      attemptCount: 2,
      savedRunId: expect.stringMatching(/^bt_/),
      agentExecutionRef: expect.any(String),
    });
    const savedBacktests = listSavedBacktests(10);
    expect(savedBacktests).toHaveLength(1);
    expect(savedBacktests[0]).toMatchObject({
      id: recoveredJob?.savedRunId,
      ownerUserId,
      strategyId: registeredStrategyId,
      sourceType: "user_backtest_run",
      status: "completed",
      agentExecutionRef: recoveredJob?.agentExecutionRef,
      config: {
        fromOpenTime: binding.evaluationWindows[1]!.fromOpenTime,
        toOpenTime: binding.evaluationWindows[1]!.toOpenTime,
        dataMode: "synthetic-test",
      },
      report: {
        dataSource: "synthetic-test",
        validation: { noRealOrders: true },
      },
    });
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "analyzing",
      engineRefs: { searchJobId: "persisted-search-job", backtestRunId: recoveredJob?.savedRunId },
      steps: [
        { stepId: "register_selected_candidate", status: "completed" },
        { stepId: "backtest_selected_candidate_window_1", status: "completed", resultRef: "bt_recovered_window_1" },
        { stepId: "backtest_selected_candidate_window_2", status: "completed", resultRef: recoveredJob?.savedRunId },
      ],
    });
  });

  it("rejects a reused Agent execution reference when canonical result evidence differs", () => {
    setupIsolatedStore();
    const ownerUserId = "isolated-backtest-owner";
    const agentExecutionRef = "c".repeat(64);
    saveBacktestResult(fixture({ ownerUserId, agentExecutionRef }));

    expect(() => saveBacktestResult({
      ...fixture({ ownerUserId, agentExecutionRef }),
      report: {
        ...fixture({ ownerUserId, agentExecutionRef }).report,
        totalReturn: 0.02,
      },
    })).toThrowError("BACKTEST_EXECUTION_REF_RESULT_CONFLICT");
  });

  it("reconciles a saved owner-bound run from an in-flight idempotency claim without executing again", async () => {
    setupIsolatedStore();
    const sessionId = "agent_backtest_recovery_session";
    const ownerUserId = "isolated-backtest-owner";
    const idempotencyKey = "approval_step_backtest_1";
    const input = {
      strategyId: "not-loaded-if-recovery-works",
      symbol: "BTCUSDT",
      timeframe: "15m",
      startDate: "2026-01-01",
      endDate: "2026-01-02",
    };
    const context = {
      sessionId,
      userId: ownerUserId,
      userRole: "operator" as const,
      approved: true,
      approvalId: "approval_backtest_recovery",
      toolIdempotencyKey: idempotencyKey,
    };
    const agentExecutionRef = createAgentBacktestExecutionRef(input, context);
    expect(agentExecutionRef).toMatch(/^[a-f0-9]{64}$/);
    const saved = saveBacktestResult(fixture({ ownerUserId, agentExecutionRef: agentExecutionRef! }));
    saveChartEvidence({
      runId: saved.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
      dataVersion: "synthetic-test",
      actualFirstCandleTime: null,
      actualLastCandleTime: null,
      processedCandleCount: 1,
      candles: [{ openTime: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 }],
      equityCurve: [10_000],
      chartSamplingApplied: false,
    });

    expect(claimToolIdempotency({
      toolId: "backtest.run",
      sessionId,
      idempotencyKey,
      arguments: input,
    })).toEqual({ kind: "claimed" });

    expect(saved.agentExecutionRef).toBe(agentExecutionRef);
    const { findCompletedBacktestByAgentExecutionRef } = await import(
      "../src/lib/rextora/backtest/backtestStore"
    );
    expect(findCompletedBacktestByAgentExecutionRef({
      agentExecutionRef: agentExecutionRef!,
      ownerUserId,
    })?.id).toBe(saved.id);
    expect(findCompletedBacktestByAgentExecutionRef({
      agentExecutionRef: agentExecutionRef!,
      ownerUserId: "another-owner",
    })).toBeNull();

    // Drop the in-memory module graph to exercise recovery from persisted files.
    vi.resetModules();
    const [{ executeTool: reloadedExecuteTool }, { getToolById: reloadedGetToolById }] = await Promise.all([
      import("../src/lib/rextora/agent/v2/tools/toolExecutor"),
      import("../src/lib/rextora/agent/v2/tools/registry"),
    ]);
    const replay = await reloadedExecuteTool({
      toolId: "backtest.run",
      input,
      context,
      resolveTool: reloadedGetToolById,
    });

    expect(replay).toMatchObject({
      ok: true,
      data: {
        runId: saved.id,
        strategyId: saved.strategyId,
        symbol: "BTCUSDT",
        timeframe: "15m",
        status: "completed",
        exchangeCalled: false,
      },
    });
    const terminalReplay = await reloadedExecuteTool({
      toolId: "backtest.run",
      input,
      context,
      resolveTool: reloadedGetToolById,
    });
    expect(terminalReplay).toMatchObject({ ok: true, data: replay.data });
  });

  it("keeps an in-flight run unknown when the matching saved run lacks chart evidence", async () => {
    setupIsolatedStore();
    const sessionId = "agent_backtest_recovery_missing";
    const ownerUserId = "isolated-backtest-owner";
    const idempotencyKey = "approval_step_backtest_missing";
    const input = { strategyId: "not-loaded", symbol: "BTCUSDT", timeframe: "15m" };
    const context = {
      sessionId,
      userId: ownerUserId,
      userRole: "operator" as const,
      approved: true,
      approvalId: "approval_backtest_recovery_missing",
      toolIdempotencyKey: idempotencyKey,
    };
    const agentExecutionRef = createAgentBacktestExecutionRef(input, context);
    saveBacktestResult(fixture({ ownerUserId, agentExecutionRef: agentExecutionRef! }));
    expect(claimToolIdempotency({
      toolId: "backtest.run",
      sessionId,
      idempotencyKey,
      arguments: input,
    })).toEqual({ kind: "claimed" });

    const replay = await executeTool({
      toolId: "backtest.run",
      input,
      context,
      resolveTool: getToolById,
    });

    expect(replay.ok).toBe(false);
    expect(replay.errorMessage).toContain("IDEMPOTENCY_OUTCOME_UNKNOWN");
  });

  it("reconciles an in-flight approval receipt and task from the exact completed saved run", () => {
    setupIsolatedStore();
    const sessionId = "agent_backtest_approval_recovery";
    const ownerUserId = "isolated-backtest-approval-owner";
    const approvalId = "approval_backtest_process_loss";
    const input = {
      strategyId: "stored-strategy",
      symbol: "BTCUSDT",
      timeframe: "15m",
      startDate: "2026-01-01",
      endDate: "2026-01-02",
    };
    const draft = createPlanV2({
      sessionId,
      goal: "후보 백테스트 결과 복구",
      steps: [{
        stepId: "backtest-run",
        toolId: "backtest.run",
        arguments: input,
        dependsOn: [],
        requiresApproval: true,
      }],
    });
    const approved = approvePlanV2(draft, approvalId);
    savePlanV2(approved);
    createTaskFromPlan(approved, `plan:${approved.planId}`);
    const step = approved.steps[0]!;
    const idempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, step);
    expect(idempotencyKey).toBeTruthy();
    const agentExecutionRef = createAgentBacktestExecutionRef(input, {
      sessionId,
      userId: ownerUserId,
      toolIdempotencyKey: idempotencyKey,
    });
    const saved = saveBacktestResult(fixture({ ownerUserId, agentExecutionRef: agentExecutionRef! }));
    saveChartEvidence({
      runId: saved.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
      dataVersion: "synthetic-test",
      actualFirstCandleTime: null,
      actualLastCandleTime: null,
      processedCandleCount: 1,
      candles: [{ openTime: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 }],
      equityCurve: [10_000],
      chartSamplingApplied: false,
    });
    const claim = claimApprovalExecution({ approvalId, sessionId, planId: approved.planId });
    expect(claim.claimed).toBe(true);
    if (!claim.claimed) throw new Error("approval fixture claim was not acquired");
    const inFlightReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(inFlightReceipt?.inFlight).toBe(true);
    if (!inFlightReceipt) throw new Error("approval fixture receipt is missing");

    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
      "run",
      "tests/backtestToolRecovery.test.ts",
      "--maxWorkers=1",
      "-t",
      "cross-process persisted approval recovery",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        REXTORA_BACKTEST_TOOL_RECOVERY_CHILD: "1",
      },
      encoding: "utf8",
      timeout: 30_000,
    });
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);

    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      runId: saved.id,
      stepToolIds: ["backtest.run"],
    });
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "analyzing",
      engineRefs: { backtestRunId: saved.id },
      steps: [{ stepId: "backtest-run", status: "completed", resultRef: saved.id }],
    });
  }, 30_000);

  it("resumes a dead worker's exact approved job in a fresh process", async () => {
    setupIsolatedStore();
    ensureStrategyStore();
    const sessionId = "agent_backtest_job_process_recovery";
    const ownerUserId = "isolated-backtest-job-owner";
    const approvalId = "approval_backtest_job_process_loss";
    const strategy = createStrategy({ name: "isolated durable recovery strategy", timeframe: "15m", ownerUserId });
    const loadedStrategy = getStrategyById(strategy.id)!;
    const input = {
      strategyId: strategy.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
      startDate: "2026-01-01",
      endDate: "2026-01-01",
    };
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "복구 가능한 승인 백테스트",
      steps: [{ stepId: "backtest-run", toolId: "backtest.run", arguments: input, dependsOn: [], requiresApproval: true }],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    const step = plan.steps[0]!;
    const idempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, step)!;
    const agentExecutionRef = createAgentBacktestExecutionRef(input, {
      sessionId,
      userId: ownerUserId,
      toolIdempotencyKey: idempotencyKey,
    })!;
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);

    const fromOpenTime = Date.UTC(2026, 0, 1);
    const created = createBacktestExecutionJob({
      ownerUserId,
      idempotencyKey: agentExecutionRef,
      agentExecutionRef,
      strategyHash: loadedStrategy.strategyHash!,
      config: {
        strategyId: strategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime,
        toOpenTime: Date.UTC(2026, 0, 2) - 1,
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
        costStressMultipliers: [1, 1.5, 2],
        costGuardK: 3,
        dataMode: "synthetic-test",
      },
    });
    claimBacktestExecutionJob(created.job.id, ownerUserId);
    const jobFile = path.join(root, "backtests", "execution-jobs", `${created.job.id}.json`);
    const running = JSON.parse(fs.readFileSync(jobFile, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(jobFile, JSON.stringify({ ...running, workerPid: 2_000_000_000 }));
    process.env.REXTORA_BACKTEST_JOB_STRATEGY_ID = strategy.id;
    process.env.REXTORA_BACKTEST_JOB_PLAN_ID = plan.planId;

    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
      "run",
      "tests/backtestToolRecovery.test.ts",
      "--maxWorkers=1",
      "-t",
      "cross-process interrupted Backtest job recovery",
    ], {
      cwd: process.cwd(),
      env: { ...process.env, REXTORA_BACKTEST_TOOL_RECOVERY_CHILD: "1" },
      encoding: "utf8",
      timeout: 60_000,
    });
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
    expect(getBacktestExecutionJob(created.job.id, ownerUserId)).toMatchObject({
      status: "completed",
      attemptCount: 2,
      savedRunId: expect.stringMatching(/^bt_/),
    });
  }, 20_000);

  it("does not expose the internal execution correlation in the customer Backtest API", async () => {
    setupIsolatedStore();
    const owner = await createUser({
      username: "backtest_recovery_projection",
      displayName: "Isolated Backtest owner",
      role: "operator",
      password: "backtest-recovery-projection-test-password",
    });
    const session = createSession(owner.userId);
    const agentExecutionRef = "a".repeat(64);
    const saved = saveBacktestResult(fixture({
      ownerUserId: owner.userId,
      agentExecutionRef,
    }));

    const response = await getBacktest(new Request(
      `http://localhost/api/rextora/backtest/run?runId=${encodeURIComponent(saved.id)}`,
      {
        headers: {
          Cookie: `${AUTH_SESSION_COOKIE}=${session.token}`,
          Origin: "http://localhost",
        },
      },
    ));
    const body = await response.json() as { data?: Record<string, unknown> };

    expect(response.status).toBe(200);
    expect(body.data?.id).toBe(saved.id);
    expect(body.data).not.toHaveProperty("agentExecutionRef");
  });

  it("authenticated Agent route recovers a real saved Backtest after process loss before its step checkpoint", async () => {
    isolatedReasoningProvider.available = false;
    isolatedReasoningProvider.primaryCheckResults.length = 0;
    isolatedReasoningProvider.runSkipProviderValues.length = 0;
    isolatedReasoningProvider.blockedProviderRuns = 0;
    setupIsolatedStore();
    const owner = await createUser({
      username: `backtest_precheckpoint_${Math.random().toString(36).slice(2, 9)}`,
      displayName: "Isolated Backtest checkpoint recovery owner",
      role: "operator",
      password: "isolated-backtest-precheckpoint-password",
    });
    const token = createSession(owner.userId).token;
    ensureStrategyStore();
    const strategy = createStrategy({ name: "Isolated route recovery strategy", timeframe: "15m", ownerUserId: owner.userId });
    const strategyRecord = getStrategyById(strategy.id)!;
    const clientSessionId = "agent_backtest_precheckpoint";
    const sessionId = resolveOwnedAgentSessionId(clientSessionId, owner.userId);
    const input = {
      strategyId: strategy.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
      startDate: "2026-10-20",
      endDate: "2026-10-24",
    };
    const step = {
      stepId: "backtest-run",
      toolId: "backtest.run",
      arguments: input,
      dependsOn: [],
      purpose: "승인된 기존 전략 백테스트",
      expectedResult: "저장된 백테스트 실행 결과",
      requiresApproval: true,
      executionOrder: 1,
      onFailure: "abort" as const,
      status: "pending" as const,
    };
    const artifact = {
      goal: "실제 저장 백테스트의 승인 체크포인트 복구를 검증합니다.",
      decision: "승인된 기존 전략 백테스트",
      conclusionKo: "승인된 기존 전략 백테스트",
      requestHash: "backtest-precheckpoint-crash",
      requiresApproval: true,
      toolPlan: [step],
    } as unknown as import("../src/lib/rextora/agent/v2/reasoning/reasoningTypes").ReasoningArtifact;
    expect(persistReasoningProposal(sessionId, artifact)).toBe(true);
    const approvalId = artifact.approvalId!;
    const plan = findPlanV2(sessionId, artifact.planId)!;
    const toolIdempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, step)!;
    const agentExecutionRef = createAgentBacktestExecutionRef(input, {
      sessionId,
      userId: owner.userId,
      approvalId,
      toolIdempotencyKey,
    })!;
    const pending = {
      actionId: approvalId,
      actionType: "open_backtest",
      summary: "승인된 전략의 백테스트 실행",
      reason: "기존 canonical Backtest 서비스에서 실제 과거 시장 데이터를 평가합니다.",
      targetRoute: "/backtest",
      strategyId: strategy.id,
      jobId: null,
      runId: null,
      symbol: input.symbol,
      timeframe: input.timeframe,
      parameters: { planId: plan.planId, requestHash: plan.meaningfulHash, toolPlan: plan.steps },
      requiresApproval: true,
      riskLevel: "medium",
      blockedReason: null,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const requestBody = {
      query: "진행해",
      sessionId: clientSessionId,
      turnId: "turn_backtest_precheckpoint_crash",
      history: [],
      pendingProposedAction: pending,
      pendingApprovals: [pending],
      entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
    };
    const inputPath = path.join(root, "backtest-precheckpoint-crash-input.json");
    const tracePath = path.join(root, "backtest-precheckpoint-crash-trace.json");
    fs.writeFileSync(inputPath, JSON.stringify({
      token,
      requestBody,
      receiptPath: path.join(root, "approval-receipts", `${sessionId}__${approvalId}.json`),
      tracePath,
      sessionId,
      ownerUserId: owner.userId,
      approvalId,
      agentExecutionRef,
    }), { mode: 0o600 });
    const externalFetch = vi.fn(async () => {
      throw new Error("External network requests are blocked in isolated Backtest recovery tests");
    });
    vi.stubGlobal("fetch", externalFetch);
    const unavailableReplay = await postAgent(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `${AUTH_SESSION_COOKIE}=${token}`, Origin: "http://localhost" },
      body: JSON.stringify({ ...requestBody, turnId: "turn_backtest_precheckpoint_provider_unavailable" }),
    }));
    const unavailableBody = await unavailableReplay.json() as { messageKo?: string };
    expect(unavailableReplay.status).toBe(409);
    expect(unavailableBody.messageKo).toContain("승인 실행 서비스를 사용할 수 없어 실행하지 않았습니다.");
    expect(isolatedReasoningProvider.primaryCheckResults).toContain(false);
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toBeNull();
    expect(listSavedBacktests(20).filter((run) => run.agentExecutionRef === agentExecutionRef)).toHaveLength(0);
    expect(externalFetch).not.toHaveBeenCalled();

    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
      "run", "tests/backtestToolRecovery.test.ts", "--maxWorkers=1", "--no-file-parallelism",
      "-t", "child hard exits after canonical Backtest result is durable and before its approval checkpoint",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        REXTORA_BACKTEST_TOOL_RECOVERY_CHILD: "1",
        REXTORA_BACKTEST_PRECHECKPOINT_CRASH_INPUT: inputPath,
      },
      encoding: "utf8",
      timeout: 90_000,
    });
    const childOutput = `${child.stdout}\n${child.stderr}`;
    expect(child.status, childOutput).toBe(1);
    expect(childOutput).toMatch(/Worker (?:forks|threads) emitted error|Worker exited unexpectedly/);
    const boundary = JSON.parse(fs.readFileSync(tracePath, "utf8")) as {
      runId: string;
      jobId: string;
      savedRunCount: number;
      jobStatus: string;
      ownerUserId: string;
      exchangeCalled: boolean;
      marketDataCalls: number;
      reasoningPrimaryChecks: boolean[];
      blockedProviderRuns: number;
    };
    expect(boundary).toMatchObject({
      savedRunCount: 1,
      jobStatus: "completed",
      ownerUserId: owner.userId,
      exchangeCalled: false,
    });
    expect(boundary.marketDataCalls).toBeGreaterThan(0);
    expect(boundary.reasoningPrimaryChecks).toContain(true);
    expect(boundary.blockedProviderRuns).toBe(0);
    const receiptAfterCrash = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(receiptAfterCrash).toMatchObject({ sessionId, approvalId, planId: plan.planId, inFlight: true });
    expect(receiptAfterCrash?.stepCheckpoints ?? []).toEqual([]);
    const savedRuns = listSavedBacktests(20).filter((run) => run.agentExecutionRef === agentExecutionRef);
    expect(savedRuns).toHaveLength(1);
    expect(savedRuns[0]).toMatchObject({
      id: boundary.runId,
      ownerUserId: owner.userId,
      strategyId: strategy.id,
      strategyHash: strategyRecord.strategyHash,
      config: { dataMode: "binance", symbols: ["BTCUSDT"], timeframe: "15m" },
    });
    expect(savedRuns[0]?.report.dataSource).toBe("binance");
    const executionJob = findBacktestExecutionJobByExecutionRef(agentExecutionRef, owner.userId);
    expect(executionJob).toMatchObject({ id: boundary.jobId, status: "completed", savedRunId: boundary.runId, attemptCount: 1 });

    isolatedReasoningProvider.available = true;
    const outsider = await createUser({
      username: `backtest_precheckpoint_outsider_${Math.random().toString(36).slice(2, 9)}`,
      displayName: "Isolated unauthorized recovery owner",
      role: "operator",
      password: "isolated-backtest-outsider-password",
    });
    const unauthorizedReplay = await postAgent(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `${AUTH_SESSION_COOKIE}=${createSession(outsider.userId).token}`, Origin: "http://localhost" },
      body: JSON.stringify({ ...requestBody, turnId: "turn_backtest_precheckpoint_unauthorized" }),
    }));
    expect(unauthorizedReplay.status).toBe(409);
    expect(listSavedBacktests(20).filter((run) => run.agentExecutionRef === agentExecutionRef)).toHaveLength(1);

    const replay = await postAgent(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json", Cookie: `${AUTH_SESSION_COOKIE}=${token}`, Origin: "http://localhost" },
      body: JSON.stringify({ ...requestBody, turnId: "turn_backtest_precheckpoint_recovery" }),
    }));
    expect(replay.status).toBe(200);
    await replay.json();
    expect(isolatedReasoningProvider.blockedProviderRuns).toBe(0);
    expect(externalFetch).not.toHaveBeenCalled();
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      runId: boundary.runId,
      stepToolIds: ["backtest.run"],
      stepCheckpoints: [{ stepId: step.stepId, toolId: "backtest.run", ok: true, data: { runId: boundary.runId } }],
    });
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "analyzing",
      engineRefs: { backtestRunId: boundary.runId },
      steps: [{ stepId: step.stepId, status: "completed", resultRef: boundary.runId }],
    });
    expect(listSavedBacktests(20).filter((run) => run.agentExecutionRef === agentExecutionRef)).toHaveLength(1);
    expect(findBacktestExecutionJobByExecutionRef(agentExecutionRef, owner.userId)).toMatchObject({
      id: boundary.jobId,
      attemptCount: 1,
      savedRunId: boundary.runId,
    });
  }, 120_000);

  it.skipIf(!childRecoveryMode)("child hard exits after canonical Backtest result is durable and before its approval checkpoint", async () => {
    isolatedReasoningProvider.available = true;
    isolatedMarketData.available = true;
    isolatedMarketData.calls = 0;
    const inputPath = process.env.REXTORA_BACKTEST_PRECHECKPOINT_CRASH_INPUT;
    if (!inputPath) throw new Error("pre-checkpoint crash input is missing");
    const crash = JSON.parse(fs.readFileSync(inputPath, "utf8")) as {
      token: string;
      requestBody: Record<string, unknown>;
      receiptPath: string;
      tracePath: string;
      sessionId: string;
      ownerUserId: string;
      approvalId: string;
      agentExecutionRef: string;
    };
    const originalRename = fs.renameSync.bind(fs);
    fs.renameSync = ((source, target) => {
      if (String(target) === crash.receiptPath && String(source).endsWith(".tmp")) {
        const nextReceipt = JSON.parse(fs.readFileSync(String(source), "utf8")) as {
          inFlight?: boolean;
          stepCheckpoints?: Array<{ stepId: string; toolId: string; ok: boolean; data: { runId?: string } }>;
        };
        const checkpoint = nextReceipt.stepCheckpoints?.find((entry) =>
          entry.toolId === "backtest.run" && typeof entry.data.runId === "string",
        );
        if (nextReceipt.inFlight === true && checkpoint) {
          const run = listSavedBacktests(20).find((item) =>
            item.id === checkpoint.data.runId && item.agentExecutionRef === crash.agentExecutionRef && item.ownerUserId === crash.ownerUserId,
          );
          const job = findBacktestExecutionJobByExecutionRef(crash.agentExecutionRef, crash.ownerUserId);
          if (run && job?.status === "completed" && job.savedRunId === run.id) {
            fs.writeFileSync(crash.tracePath, JSON.stringify({
              runId: run.id,
              jobId: job.id,
              savedRunCount: listSavedBacktests(20).filter((item) => item.agentExecutionRef === crash.agentExecutionRef).length,
              jobStatus: job.status,
              ownerUserId: run.ownerUserId,
              exchangeCalled: false,
              marketDataCalls: isolatedMarketData.calls,
              reasoningPrimaryChecks: isolatedReasoningProvider.primaryCheckResults,
              blockedProviderRuns: isolatedReasoningProvider.blockedProviderRuns,
            }), { mode: 0o600 });
            process.reallyExit(94);
          }
        }
      }
      return originalRename(source as never, target as never);
    }) as typeof fs.renameSync;
    try {
      const response = await postAgent(new Request("http://localhost/api/rextora/agent", {
        method: "POST",
        headers: { "Content-Type": "application/json", Cookie: `${AUTH_SESSION_COOKIE}=${crash.token}`, Origin: "http://localhost" },
        body: JSON.stringify(crash.requestBody),
      }));
      const responseBody = await response.json() as { error?: unknown; messageKo?: unknown; executionResult?: unknown };
      throw new Error("route returned before the Backtest approval checkpoint boundary: " + JSON.stringify({
        status: response.status,
        error: responseBody.error,
        messageKo: responseBody.messageKo,
        executionResult: responseBody.executionResult,
      }));
    } finally {
      fs.renameSync = originalRename;
    }
  });

  it("authenticated Agent route finalizes one persisted Backtest after terminal-receipt process loss", async () => {
    setupIsolatedStore();
    const owner = await createUser({
      username: `backtest_route_recovery_${Math.random().toString(36).slice(2, 9)}`,
      displayName: "Isolated Backtest recovery owner",
      role: "operator",
      password: "isolated-backtest-route-recovery-password",
    });
    const token = createSession(owner.userId).token;
    const clientSessionId = "agent_backtest_route_recovery";
    const sessionId = resolveOwnedAgentSessionId(clientSessionId, owner.userId);
    const approvalId = "approval_backtest_route_receipt_crash";
    const input = {
      strategyId: "stored-strategy",
      symbol: "BTCUSDT",
      timeframe: "15m",
      startDate: "2026-01-01",
      endDate: "2026-01-02",
    };
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "복구된 저장 백테스트의 승인 영수증을 마무리합니다.",
      steps: [{
        stepId: "backtest-run",
        toolId: "backtest.run",
        arguments: input,
        dependsOn: [],
        requiresApproval: true,
      }],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    const step = plan.steps[0]!;
    const toolIdempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, step)!;
    const agentExecutionRef = createAgentBacktestExecutionRef(input, {
      sessionId,
      userId: owner.userId,
      approvalId,
      toolIdempotencyKey,
    })!;
    const saved = saveBacktestResult(fixture({ ownerUserId: owner.userId, agentExecutionRef }));
    saveChartEvidence({
      runId: saved.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
      dataVersion: "synthetic-test",
      actualFirstCandleTime: new Date(Date.UTC(2026, 0, 1)).toISOString(),
      actualLastCandleTime: new Date(Date.UTC(2026, 0, 2)).toISOString(),
      processedCandleCount: 2,
      candles: [
        { openTime: Date.UTC(2026, 0, 1), open: 100, high: 101, low: 99, close: 100, volume: 1 },
        { openTime: Date.UTC(2026, 0, 1, 0, 15), open: 100, high: 102, low: 99, close: 101, volume: 1 },
      ],
      equityCurve: [10_000, 10_100],
      chartSamplingApplied: false,
    });
    expect(recoverCompletedAgentBacktest(input, {
      sessionId,
      userId: owner.userId,
      approvalId,
      toolIdempotencyKey,
    })?.saved.id).toBe(saved.id);
    expect(claimApprovalExecution({ sessionId, approvalId, planId: plan.planId }).claimed).toBe(true);
    expect(listSavedBacktests(10)).toHaveLength(1);

    const pending = {
      actionId: approvalId,
      actionType: "open_backtest",
      summary: "저장된 백테스트 결과 확인",
      reason: "승인된 백테스트 결과를 복구합니다.",
      targetRoute: "/backtest",
      strategyId: input.strategyId,
      jobId: null,
      runId: saved.id,
      symbol: input.symbol,
      timeframe: input.timeframe,
      parameters: {
        planId: plan.planId,
        requestHash: plan.meaningfulHash,
        toolPlan: plan.steps,
      },
      requiresApproval: true,
      riskLevel: "medium",
      blockedReason: null,
      createdAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };
    const requestBody = {
      query: "진행해",
      sessionId: clientSessionId,
      turnId: "turn_backtest_receipt_recovery",
      history: [],
      pendingProposedAction: pending,
      pendingApprovals: [pending],
      entityMemory: { ...emptyEntityMemory(), pendingProposedAction: pending },
    };
    const receiptPath = path.join(
      root,
      "approval-receipts",
      `${sessionId}__${approvalId}.json`,
    );
    const inputPath = path.join(root, "backtest-route-crash-input.json");
    const tracePath = path.join(root, "backtest-route-crash-trace.json");
    fs.writeFileSync(inputPath, JSON.stringify({
      token,
      requestBody,
      receiptPath,
      tracePath,
      expectedRunId: saved.id,
      sessionId,
      approvalId,
    }), { mode: 0o600 });

    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules/vitest/vitest.mjs"),
      "run",
      "tests/backtestToolRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child hard exits after authenticated Backtest receipt finalization is durable but before rename",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        REXTORA_BACKTEST_TOOL_RECOVERY_CHILD: "1",
        REXTORA_BACKTEST_ROUTE_CRASH_INPUT: inputPath,
      },
      encoding: "utf8",
      timeout: 45_000,
    });
    const childTrace = fs.existsSync(tracePath) ? fs.readFileSync(tracePath, "utf8") : "";
    expect(child.status, `${child.stdout}\n${child.stderr}\n${childTrace}`).toBe(1);
    expect(`${child.stdout}\n${child.stderr}\n${childTrace}`).toMatch(/Worker (?:forks|threads) emitted error|Worker exited unexpectedly/);
    const boundary = JSON.parse(fs.readFileSync(tracePath, "utf8")) as {
      inFlight?: boolean;
      runId?: string | null;
      stepToolIds?: string[];
      stepCheckpoints?: Array<{ stepId?: string; toolId?: string; ok?: boolean; data?: { runId?: string } }>;
    };
    expect(boundary).toMatchObject({
      inFlight: false,
      runId: saved.id,
      stepToolIds: ["backtest.run"],
      stepCheckpoints: [{ stepId: step.stepId, toolId: "backtest.run", ok: true, data: { runId: saved.id } }],
    });
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      sessionId,
      approvalId,
      planId: plan.planId,
      inFlight: true,
      runId: saved.id,
    });
    expect(listSavedBacktests(10).filter((run) => run.agentExecutionRef === agentExecutionRef)).toHaveLength(1);

    const replay = await postAgent(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify(requestBody),
    }));
    expect(replay.status).toBe(200);
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      runId: saved.id,
      stepToolIds: ["backtest.run"],
    });
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "analyzing",
      engineRefs: { backtestRunId: saved.id },
      steps: [{ stepId: step.stepId, status: "completed", resultRef: saved.id }],
    });
    expect(listSavedBacktests(10).filter((run) => run.agentExecutionRef === agentExecutionRef)).toHaveLength(1);
  }, 60_000);

  it.skipIf(!childRecoveryMode)("cross-process persisted approval recovery", async () => {
    const sessionId = "agent_backtest_approval_recovery";
    const ownerUserId = "isolated-backtest-approval-owner";
    const approvalId = "approval_backtest_process_loss";
    const inFlightReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(inFlightReceipt?.inFlight).toBe(true);
    if (!inFlightReceipt) throw new Error("persisted in-flight approval receipt is missing");

    await reconcileUnknownReasoningApproval(sessionId, inFlightReceipt, ownerUserId);

    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      runId: expect.stringMatching(/^bt_/),
    });
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "analyzing",
      engineRefs: { backtestRunId: expect.stringMatching(/^bt_/) },
      steps: [{ status: "completed", resultRef: expect.stringMatching(/^bt_/) }],
    });
  });

  it.skipIf(!childRecoveryMode)("child hard exits after authenticated Backtest receipt finalization is durable but before rename", async () => {
    const inputPath = process.env.REXTORA_BACKTEST_ROUTE_CRASH_INPUT;
    if (!inputPath) throw new Error("Backtest route crash fixture path is missing.");
    const input = JSON.parse(fs.readFileSync(inputPath, "utf8")) as {
      token: string;
      requestBody: Record<string, unknown>;
      receiptPath: string;
      tracePath: string;
      expectedRunId: string;
      sessionId: string;
      approvalId: string;
    };
    const originalRename = fs.renameSync.bind(fs);
    fs.renameSync = ((source, target) => {
      if (String(target) === input.receiptPath && String(source).endsWith(".tmp")) {
        const next = JSON.parse(fs.readFileSync(String(source), "utf8")) as {
          inFlight?: boolean;
          runId?: string | null;
          stepToolIds?: string[];
          stepCheckpoints?: Array<{ stepId?: string; toolId?: string; ok?: boolean; data?: { runId?: string } }>;
        };
        if (next.inFlight === false && next.runId === input.expectedRunId) {
          fs.writeFileSync(input.tracePath, JSON.stringify(next));
          process.reallyExit(94);
        }
      }
      return originalRename(source as never, target as never);
    }) as typeof fs.renameSync;

    const response = await postAgent(new Request("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Cookie: `${AUTH_SESSION_COOKIE}=${input.token}`,
        Origin: "http://localhost",
      },
      body: JSON.stringify(input.requestBody),
    }));
    const receiptExists = fs.existsSync(input.receiptPath);
    fs.writeFileSync(input.tracePath, JSON.stringify({
      returnedStatus: response.status,
      expectedReceiptPath: input.receiptPath,
      receiptExists,
      receipt: receiptExists ? JSON.parse(fs.readFileSync(input.receiptPath, "utf8")) : null,
      receiptFiles: fs.existsSync(path.dirname(input.receiptPath))
        ? fs.readdirSync(path.dirname(input.receiptPath))
        : [],
    }));
    throw new Error(`Agent route returned before the persisted Backtest approval-receipt boundary: ${response.status}`);
  });

  it.skipIf(!childRecoveryMode)("cross-process interrupted Backtest job recovery", async () => {
    ensureStrategyStore();
    const sessionId = "agent_backtest_job_process_recovery";
    const ownerUserId = "isolated-backtest-job-owner";
    const approvalId = "approval_backtest_job_process_loss";
    const input = {
      strategyId: process.env.REXTORA_BACKTEST_JOB_STRATEGY_ID!,
      symbol: "BTCUSDT",
      timeframe: "15m",
      startDate: "2026-01-01",
      endDate: "2026-01-01",
    };
    expect(getStrategyById(input.strategyId)).toBeTruthy();
    const draft = findPlanV2(sessionId, process.env.REXTORA_BACKTEST_JOB_PLAN_ID!);
    expect(draft).toBeTruthy();
    const receipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(receipt?.inFlight).toBe(true);
    if (!receipt) throw new Error("persisted process-loss receipt is missing");

    await reconcileUnknownReasoningApproval(sessionId, receipt, ownerUserId);

    const idempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, draft!.steps[0]!);
    const ref = createAgentBacktestExecutionRef(input, {
      sessionId,
      userId: ownerUserId,
      toolIdempotencyKey: idempotencyKey,
    });
    const job = findBacktestExecutionJobByExecutionRef(ref!, ownerUserId);
    expect(job?.status, `${job?.errorCode ?? "no-error-code"}: ${job?.errorDetail ?? "no-error-detail"}`).toBe("completed");
    expect(job).toMatchObject({ attemptCount: 2 });
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      runId: job?.savedRunId,
    });
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "analyzing",
      engineRefs: { backtestRunId: job?.savedRunId },
      steps: [{ status: "completed", resultRef: job?.savedRunId }],
    });
  });
});
