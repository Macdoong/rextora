import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { approvePlanV2, createPlanV2 } from "../src/lib/rextora/agent/v2/planner";
import { createTaskFromPlan } from "../src/lib/rextora/agent/v2/orchestration";
import { mutateTaskLedger, readTaskLedger } from "../src/lib/rextora/agent/v2/tasks";
import { readAgentEvents } from "../src/lib/rextora/agent/v2/events";
import { appendAgentEvent } from "../src/lib/rextora/agent/v2/events/eventStore";
import {
  applyAgentEvent,
  createAgentEvent,
  recordOperatorPaperLifecycleEvent,
  recordToolStartLifecycle,
  reconcileAuthoritativeLifecycle,
  recordToolResultLifecycle,
  recoverLifecycleFromEvents,
  startBoundedSearchLifecycleWatcher,
} from "../src/lib/rextora/agent/v2/lifecycle";
import { createSessionOnDisk, resolveOwnedAgentSessionId } from "../src/lib/rextora/agent/v2/session/sessionPersistence";
import type { SearchLifecycleSnapshot } from "../src/lib/rextora/agent/v2/lifecycle/boundedLifecycleWatcher";
import { okResult } from "../src/lib/rextora/agent/v2/tools/toolResult";
import { handleLifecycleCurrent } from "../src/lib/rextora/agent/v2/tools/readHandlers";
import { readTaskEngineStatuses } from "../src/lib/rextora/agent/v2/lifecycle/engineStatusReadModel";
import { handleSearchCreate } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import type { ToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { buildNewSearchPlan } from "../src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import { setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";
import { markSearchJobCancelled, markSearchJobCompleted, markSearchJobInterrupted, markSearchJobRunning, requestCancelSearchJob } from "../src/lib/rextora/strategySearch/jobStore";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { genericOutputSchema } from "../src/lib/rextora/agent/v2/tools/toolSchemas";
import {
  activatePaperSession,
  applySafePaperSessionCloseAccounting,
  preparePaperSession,
} from "../src/lib/rextora/paper/paperSessionStore";
import { saveBacktestResult } from "../src/lib/rextora/backtest/backtestStore";
import type { BacktestConfig, BacktestReport } from "../src/lib/rextora/backtest/backtestTypes";

const sessionId = "agent_eventlifecycletest";
let root = "";
let previousStrategiesDir: string | undefined;
let previousPaperSessionsDir: string | undefined;
let previousSearchDir: string | undefined;
let previousEventActiveLimit: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-events-"));
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "tasks");
  process.env.REXTORA_AGENT_EVENTS_DIR = path.join(root, "events");
  process.env.REXTORA_AGENT_MEMORY_DIR = path.join(root, "memory");
  process.env.REXTORA_DATA_DIR = path.join(root, "data");
  previousStrategiesDir = process.env.REXTORA_STRATEGIES_DIR;
  previousPaperSessionsDir = process.env.REXTORA_PAPER_SESSIONS_DIR;
  previousSearchDir = process.env.REXTORA_STRATEGY_SEARCH_DIR;
  previousEventActiveLimit = process.env.REXTORA_AGENT_EVENT_ACTIVE_LIMIT;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_PAPER_SESSIONS_DIR = path.join(root, "paper-sessions");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "search");
  setStrategySearchApiStoreOptionsForTests({ rootDir: process.env.REXTORA_STRATEGY_SEARCH_DIR });
});

afterEach(() => {
  vi.useRealTimers();
  delete process.env.REXTORA_AGENT_TASKS_DIR;
  delete process.env.REXTORA_AGENT_EVENTS_DIR;
  delete process.env.REXTORA_AGENT_MEMORY_DIR;
  delete process.env.REXTORA_DATA_DIR;
  if (previousStrategiesDir === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
  else process.env.REXTORA_STRATEGIES_DIR = previousStrategiesDir;
  if (previousPaperSessionsDir === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
  else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperSessionsDir;
  if (previousSearchDir === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
  else process.env.REXTORA_STRATEGY_SEARCH_DIR = previousSearchDir;
  if (previousEventActiveLimit === undefined) delete process.env.REXTORA_AGENT_EVENT_ACTIVE_LIMIT;
  else process.env.REXTORA_AGENT_EVENT_ACTIVE_LIMIT = previousEventActiveLimit;
  setStrategySearchApiStoreOptionsForTests(null);
  fs.rmSync(root, { recursive: true, force: true });
});

function seedTask() {
  const plan = approvePlanV2(createPlanV2({
    sessionId,
    goal: "탐색",
    steps: [
      { stepId: "create", toolId: "search.create", arguments: {}, dependsOn: [], requiresApproval: true },
      { stepId: "start", toolId: "search.start", arguments: { jobId: "$create.jobId" }, dependsOn: ["create"], requiresApproval: true },
    ],
  }));
  return createTaskFromPlan(plan, "event-seed").task;
}

function seedTaskForTool(toolId: string) {
  const plan = approvePlanV2(createPlanV2({
    sessionId,
    goal: "작업 상태 확인",
    steps: [{ stepId: "engine", toolId, arguments: {}, dependsOn: [], requiresApproval: true }],
  }));
  return createTaskFromPlan(plan, `engine-seed-${toolId}`).task;
}

function createOwnerStrategy(ownerUserId: string) {
  return createStrategy({ name: "Lifecycle isolated owner strategy", ownerUserId });
}

describe("Agent V2 persisted event lifecycle", () => {
  const actor: ToolContext = {
    sessionId,
    userId: "lifecycle-owner",
    userRole: "operator",
    approved: true,
    approvalId: "lifecycle-approval",
    lifecycleContext: null,
    entityMemory: null,
  };

  it("persists Backtest start only after approval and only once for an idempotent execution", async () => {
    let handlerCalls = 0;
    const resolveTool = () => ({
      id: "backtest.run",
      name: "Backtest",
      description: "isolated test tool",
      category: "backtest" as const,
      inputSchema: { type: "object" as const, properties: {}, additionalProperties: true },
      outputSchema: genericOutputSchema,
      requiresApproval: true,
      executionMode: "write" as const,
      capabilities: ["run" as const],
      handler: async () => {
        handlerCalls += 1;
        return { runId: "run_fixture", status: "completed" };
      },
    });

    const denied = await executeTool({
      toolId: "backtest.run",
      input: {},
      context: { sessionId, approved: false, approvalId: "approval_fixture" },
      resolveTool,
    });
    expect(denied.status).toBe("denied");
    expect(readAgentEvents(sessionId)).toEqual([]);

    const approvedOptions = {
      toolId: "backtest.run",
      input: { idempotencyKey: "backtest-idempotency-fixture" },
      context: { sessionId, approved: true, approvalId: "approval_fixture", toolIdempotencyKey: "backtest-idempotency-fixture" },
      resolveTool,
    };
    expect((await executeTool(approvedOptions)).ok).toBe(true);
    expect((await executeTool(approvedOptions)).ok).toBe(true);
    expect(handlerCalls).toBe(1);
    expect(readAgentEvents(sessionId)).toMatchObject([{
      type: "backtest.started",
      payload: { status: "running" },
      source: "tool",
    }]);
  });

  it("persists direct Paper UI transitions in the owned Agent feed without advancing an unrelated task", () => {
    const ownerUserId = "operator-paper-event-owner";
    const publicAgentSessionId = "agent_operatorpaperfeed_12345678";
    const ownerSessionId = resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId);
    createSessionOnDisk(ownerSessionId);
    const plan = approvePlanV2(createPlanV2({
      sessionId: ownerSessionId,
      goal: "다른 연구 작업",
      steps: [{ stepId: "create", toolId: "search.create", arguments: {}, dependsOn: [], requiresApproval: true }],
    }));
    const task = createTaskFromPlan(plan, "operator-paper-unrelated-task").task;
    const before = readTaskLedger(ownerSessionId).tasks.find((item) => item.taskId === task.taskId);
    expect(before).toBeDefined();

    const eventInput = {
      agentSessionId: publicAgentSessionId,
      ownerUserId,
      paperSession: { id: "paper_operator_fixture", status: "paused", version: 7 },
      operation: "pause" as const,
      idempotencyKey: "paper-pause-idempotency-fixture",
    };
    expect(recordOperatorPaperLifecycleEvent(eventInput)).toBe("recorded");
    expect(recordOperatorPaperLifecycleEvent(eventInput)).toBe("already_recorded");
    expect(readAgentEvents(ownerSessionId)).toContainEqual(expect.objectContaining({
      type: "paper.paused",
      entityId: "paper_operator_fixture",
      source: "operator",
      payload: { status: "paused" },
    }));
    expect(readTaskLedger(ownerSessionId).tasks.find((item) => item.taskId === task.taskId)).toEqual(before);
    recoverLifecycleFromEvents(ownerSessionId);
    expect(readTaskLedger(ownerSessionId).tasks.find((item) => item.taskId === task.taskId)).toEqual(before);
  });

  it("does not attach operator Paper activity to another owner's Agent session", () => {
    const otherOwner = "operator-paper-event-other-owner";
    const publicAgentSessionId = "agent_operatorpaperforeign_12345678";
    const otherSessionId = resolveOwnedAgentSessionId(publicAgentSessionId, otherOwner);
    createSessionOnDisk(otherSessionId);

    expect(recordOperatorPaperLifecycleEvent({
      agentSessionId: publicAgentSessionId,
      ownerUserId: "operator-paper-event-owner",
      paperSession: { id: "paper_foreign_fixture", status: "active", version: 2 },
      operation: "start",
      idempotencyKey: "paper-foreign-start-fixture",
    })).toBe("not_linked");
    expect(readAgentEvents(otherSessionId)).toEqual([]);
  });

  it("reports a durable Paper activity event as pending when the Agent event store is unavailable", () => {
    const ownerUserId = "operator-paper-event-store-failure-owner";
    const publicAgentSessionId = "agent_operatorpaperstorefail_12345678";
    const ownerSessionId = resolveOwnedAgentSessionId(publicAgentSessionId, ownerUserId);
    createSessionOnDisk(ownerSessionId);
    const blockedEventRoot = path.join(root, "event-root-is-a-file");
    fs.writeFileSync(blockedEventRoot, "blocked");
    process.env.REXTORA_AGENT_EVENTS_DIR = blockedEventRoot;

    expect(recordOperatorPaperLifecycleEvent({
      agentSessionId: publicAgentSessionId,
      ownerUserId,
      paperSession: { id: "paper_event_store_failure", status: "stopped", version: 4 },
      operation: "stop",
      idempotencyKey: "paper-event-store-failure-key",
    })).toBe("failed");
    expect(fs.readFileSync(blockedEventRoot, "utf8")).toBe("blocked");
  });

  it("preserves progress event order and idempotency across persisted log rotation", () => {
    process.env.REXTORA_AGENT_EVENT_ACTIVE_LIMIT = "50";
    const appendedIds: string[] = [];
    for (let progress = 1; progress <= 125; progress += 1) {
      const event = createAgentEvent({
        type: "search.progress",
        sessionId,
        entityId: "search_rotation",
        taskId: null,
        source: "engine_store",
        payload: { progress },
        at: new Date(Date.UTC(2024, 0, 1, 0, 0, 0, progress)).toISOString(),
      });
      appendedIds.push(event.eventId);
      expect(appendAgentEvent(event).appended).toBe(true);
    }

    const replayed = readAgentEvents(sessionId);
    expect(replayed.map((event) => event.eventId)).toEqual(appendedIds);
    expect(replayed.map((event) => event.payload.progress)).toEqual(
      Array.from({ length: 125 }, (_, index) => index + 1),
    );
    expect(appendAgentEvent(replayed[0]!).appended).toBe(false);
    expect(readAgentEvents(sessionId)).toHaveLength(125);
  });

  it("deduplicates an identical persisted event identity", () => {
    const event = createAgentEvent({
      type: "search.progress",
      sessionId,
      entityId: "search_same_identity",
      taskId: null,
      source: "engine_store",
      payload: { progress: 10 },
      at: "2024-01-01T00:00:00.000Z",
    });

    expect(appendAgentEvent(event).appended).toBe(true);
    expect(appendAgentEvent(event).appended).toBe(false);
    expect(readAgentEvents(sessionId)).toEqual([event]);
  });

  it("keeps distinct approved Backtest lifecycle events created in the same millisecond", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2024-01-01T00:00:00.000Z"));

    recordToolStartLifecycle({
      sessionId,
      toolId: "backtest.run",
      approvalId: "approval_same_millisecond_a",
      idempotencyKey: null,
    });
    recordToolStartLifecycle({
      sessionId,
      toolId: "backtest.run",
      approvalId: "approval_same_millisecond_b",
      idempotencyKey: null,
    });

    const events = readAgentEvents(sessionId).filter((event) => event.type === "backtest.started");
    expect(events).toHaveLength(2);
    expect(events[0]?.at).toBe("2024-01-01T00:00:00.000Z");
    expect(events[1]?.at).toBe("2024-01-01T00:00:00.000Z");
    expect(events[0]?.eventId).not.toBe(events[1]?.eventId);
  });

  async function createLinkedSearchTask() {
    const task = seedTask();
    const { draft } = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });
    const created = await handleSearchCreate({ createBody: draft.createBody }, actor) as { jobId: string };
    applyAgentEvent(createAgentEvent({
      type: "search.started",
      sessionId,
      entityId: created.jobId,
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "running" },
    }));
    return { task, jobId: created.jobId };
  }

  function createOwnedBacktest() {
    const strategy = createOwnerStrategy(actor.userId!);
    const config: BacktestConfig = {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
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
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      strategyName: strategy.name,
      symbol: "BTCUSDT",
      timeframe: "15m",
      fromDate: "2026-01-01",
      toDate: "2026-01-02",
      totalReturn: 0,
      mdd: 0,
      tradeCount: 0,
      winRate: 0,
      profitFactor: 0,
      endingBalance: 10_000,
      processedCandleCount: 0,
      candleCount: 0,
      dataSource: "synthetic-test",
    } as BacktestReport;
    const run = saveBacktestResult({
      config,
      report,
      trades: [],
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      sourceType: "user_backtest_run",
      status: "completed",
      ownerUserId: actor.userId,
    });
    return { strategy, run };
  }

  it("persists events and applies each event id only once", () => {
    const task = seedTask();
    const event = createAgentEvent({
      eventId: "event_exact_once",
      type: "search.started",
      sessionId,
      entityId: "search_real",
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "running" },
    });
    expect(applyAgentEvent(event).applied).toBe(true);
    expect(applyAgentEvent(event).applied).toBe(false);
    expect(readAgentEvents(sessionId)).toHaveLength(1);
    const stored = readTaskLedger(sessionId).tasks[0];
    expect(stored.state).toBe("monitoring");
    expect(stored.engineRefs.searchJobId).toBe("search_real");
  });

  it("moves completed Search from monitoring to analyzing", () => {
    const task = seedTask();
    applyAgentEvent(createAgentEvent({ type: "search.started", sessionId, entityId: "search_real", taskId: task.taskId, source: "engine_store", payload: {} }));
    applyAgentEvent(createAgentEvent({ type: "search.completed", sessionId, entityId: "search_real", taskId: task.taskId, source: "engine_store", payload: { status: "completed" } }));
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "analyzing",
      engineRefs: { searchJobId: "search_real" },
      steps: [
        { stepId: "create", status: "completed", resultRef: "search_real" },
        { stepId: "start", status: "completed", resultRef: "search_real" },
      ],
    });
  });

  it("does not treat a failed Search tool call as a successful create/start receipt", () => {
    const task = seedTask();
    applyAgentEvent(createAgentEvent({
      type: "search.failed",
      sessionId,
      entityId: "search_failed_tool",
      taskId: task.taskId,
      source: "tool",
      payload: { ok: false },
    }));
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "failed",
      steps: [
        { stepId: "create", status: "pending", resultRef: null },
        { stepId: "start", status: "pending", resultRef: null },
      ],
    });
  });

  it("records semantic engine events from actual Tool Registry results", () => {
    const task = seedTask();
    recordToolResultLifecycle({
      sessionId,
      stepId: "create",
      toolId: "search.create",
      result: okResult("search.create", { jobId: "search_tool" }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId,
      }),
    });
    expect(readAgentEvents(sessionId).at(-1)).toMatchObject({
      type: "search.created",
      entityId: "search_tool",
      source: "tool",
    });
    expect(readTaskLedger(sessionId).tasks.find((candidate) => candidate.taskId === task.taskId)?.steps)
      .toMatchObject([
        { stepId: "create", status: "completed", resultRef: "search_tool" },
        { stepId: "start", status: "pending", resultRef: null },
      ]);
  });

  it.each([
    { toolId: "search.pause", status: "pause_requested" },
    { toolId: "search.cancel", status: "cancel_requested" },
  ] as const)("does not record $status as a terminal Search event", ({ toolId, status }) => {
    seedTaskForTool(toolId);
    recordToolResultLifecycle({
      sessionId,
      stepId: "engine",
      toolId,
      result: okResult(toolId, { jobId: "search_control_pending", status }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId,
      }),
    });

    expect(readAgentEvents(sessionId).at(-1)).toMatchObject({
      type: "search.progress",
      entityId: "search_control_pending",
      source: "tool",
    });
    expect(readTaskLedger(sessionId).tasks.at(-1)).toMatchObject({
      state: "monitoring",
    });
  });

  it("reconciles authoritative stores after restart idempotently", () => {
    seedTask();
    expect(reconcileAuthoritativeLifecycle({
      sessionId,
      search: [{ id: "search_recovered", status: "running", progress: 12 }],
    })).toBe(1);
    expect(reconcileAuthoritativeLifecycle({
      sessionId,
      search: [{ id: "search_recovered", status: "running", progress: 12 }],
    })).toBe(0);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "monitoring",
      engineRefs: { searchJobId: "search_recovered" },
    });
  });

  it("keeps a queued or running Backtest in execution instead of replaying it as completed", () => {
    const task = seedTaskForTool("backtest.run");

    expect(reconcileAuthoritativeLifecycle({
      sessionId,
      backtests: [{ id: "bt_running_reconciled", status: "running" }],
    })).toBe(1);

    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      taskId: task.taskId,
      state: "executing",
      engineRefs: { backtestRunId: "bt_running_reconciled" },
      steps: [{ toolId: "backtest.run", status: "pending" }],
    });
    expect(readAgentEvents(sessionId).at(-1)).toMatchObject({
      type: "backtest.started",
      entityId: "bt_running_reconciled",
      payload: { status: "running" },
    });
    expect(reconcileAuthoritativeLifecycle({
      sessionId,
      backtests: [{ id: "bt_running_reconciled", status: "cancelled" }],
    })).toBe(1);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      taskId: task.taskId,
      state: "cancelled",
      engineRefs: { backtestRunId: "bt_running_reconciled" },
      steps: [{ toolId: "backtest.run", status: "cancelled", resultRef: "bt_running_reconciled" }],
    });
    expect(readAgentEvents(sessionId).at(-1)).toMatchObject({
      type: "backtest.cancelled",
      entityId: "bt_running_reconciled",
      payload: { status: "cancelled" },
    });
  });

  it("keeps an interrupted Search visibly interrupted until its authoritative resume", () => {
    const task = seedTask();
    reconcileAuthoritativeLifecycle({
      sessionId,
      search: [{ id: "search_interrupted", status: "running", progress: 12, taskId: task.taskId }],
    });
    reconcileAuthoritativeLifecycle({
      sessionId,
      search: [{ id: "search_interrupted", status: "paused", progress: 12, taskId: task.taskId }],
    });
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("paused");
    applyAgentEvent(createAgentEvent({
      type: "search.progress",
      sessionId,
      entityId: "search_interrupted",
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "running", progress: 12 },
    }));
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("paused");

    expect(reconcileAuthoritativeLifecycle({
      sessionId,
      search: [{ id: "search_interrupted", status: "interrupted", progress: 12, taskId: task.taskId }],
    })).toBe(1);
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("interrupted");
    expect(readAgentEvents(sessionId).at(-1)?.type).toBe("search.interrupted");
    applyAgentEvent(createAgentEvent({
      type: "search.progress",
      sessionId,
      entityId: "search_interrupted",
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "running", progress: 12 },
    }));
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("interrupted");

    expect(reconcileAuthoritativeLifecycle({
      sessionId,
      search: [{ id: "search_interrupted", status: "running", progress: 12, taskId: task.taskId }],
    })).toBe(1);
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("monitoring");
  });

  it("recovers an interrupted persisted Search as resumable after lifecycle restart", async () => {
    const { task, jobId } = await createLinkedSearchTask();
    markSearchJobInterrupted(jobId, { rootDir: path.join(root, "search") });

    const current = await handleLifecycleCurrent({}, actor);
    expect(current.employeeTask).toMatchObject({
      taskId: task.taskId,
      state: "interrupted",
      engineRefs: { searchJobId: jobId },
      engineStatuses: { search: { id: jobId, status: "interrupted" } },
    });
    expect(readAgentEvents(sessionId).at(-1)).toMatchObject({
      type: "search.interrupted",
      entityId: jobId,
      payload: { status: "interrupted" },
    });
  });

  it("recovers a persisted event when restart interrupted the task projection write", async () => {
    const task = seedTask();
    appendAgentEvent(createAgentEvent({
      eventId: "event_restart_projection_gap",
      type: "approval.created",
      sessionId,
      entityId: null,
      taskId: task.taskId,
      source: "approval",
      payload: {},
    }));

    const result = await handleLifecycleCurrent({}, actor);
    expect(result.employeeTask).toMatchObject({
      taskId: task.taskId,
      state: "awaiting_approval",
    });
    const recovered = readTaskLedger(sessionId);
    const revision = recovered.revision;

    await handleLifecycleCurrent({}, actor);
    expect(readTaskLedger(sessionId).revision).toBe(revision);
  });

  it("reconciles the exact owner-authorized Search state when lifecycle is read after restart", async () => {
    const { task, jobId } = await createLinkedSearchTask();
    markSearchJobRunning(jobId, { rootDir: path.join(root, "search") });
    markSearchJobCompleted(jobId, { rootDir: path.join(root, "search") });

    const result = await handleLifecycleCurrent({}, actor);
    expect(result.employeeTask).toMatchObject({
      taskId: task.taskId,
      state: "analyzing",
      engineRefs: { searchJobId: jobId },
    });
    const eventCount = readAgentEvents(sessionId).length;
    await handleLifecycleCurrent({}, actor);
    expect(readTaskLedger(sessionId).tasks[0].state).toBe("analyzing");
    expect(readAgentEvents(sessionId)).toHaveLength(eventCount);
  });

  it("does not regress a completed Search or duplicate its completion when delayed progress replays", async () => {
    const { task, jobId } = await createLinkedSearchTask();
    markSearchJobRunning(jobId, { rootDir: path.join(root, "search") });
    markSearchJobCompleted(jobId, { rootDir: path.join(root, "search") });
    applyAgentEvent(createAgentEvent({
      type: "search.completed",
      sessionId,
      entityId: jobId,
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "completed" },
    }));
    appendAgentEvent(createAgentEvent({
      type: "search.progress",
      sessionId,
      entityId: jobId,
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "running", progress: 7 },
    }));

    const result = await handleLifecycleCurrent({}, actor);
    expect(result.employeeTask).toMatchObject({
      taskId: task.taskId,
      state: "analyzing",
      engineRefs: { searchJobId: jobId },
      engineStatuses: { search: { id: jobId, status: "completed" } },
    });
    expect(readAgentEvents(sessionId).filter((event) => event.type === "search.completed")).toHaveLength(1);

    const eventCount = readAgentEvents(sessionId).length;
    const repeated = await handleLifecycleCurrent({}, actor);
    expect(repeated.employeeTask?.state).toBe("analyzing");
    expect(readAgentEvents(sessionId)).toHaveLength(eventCount);
    expect(readAgentEvents(sessionId).filter((event) => event.type === "search.completed")).toHaveLength(1);
  });

  it("does not append a stale nonterminal Search snapshot after a terminal event", async () => {
    const { task, jobId } = await createLinkedSearchTask();
    markSearchJobRunning(jobId, { rootDir: path.join(root, "search") });
    markSearchJobCompleted(jobId, { rootDir: path.join(root, "search") });
    applyAgentEvent(createAgentEvent({
      type: "search.completed",
      sessionId,
      entityId: jobId,
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "completed", progress: 20 },
    }));

    const eventCount = readAgentEvents(sessionId).length;
    expect(reconcileAuthoritativeLifecycle({
      sessionId,
      search: [{ id: jobId, status: "running", progress: 7, taskId: task.taskId }],
    })).toBe(0);
    expect(readAgentEvents(sessionId)).toHaveLength(eventCount);
    expect(readAgentEvents(sessionId).filter((event) => event.entityId === jobId)
      .map((event) => event.type)).toEqual(["search.started", "search.completed"]);
  });

  it("recovers the persisted research objective from the owner-linked Search plan", async () => {
    const objective = "BTCUSDT 15분봉에서 MDD 12% 이하 후보를 찾고 검증한다";
    const task = seedTask();
    const { draft } = buildNewSearchPlan({
      symbol: "BTCUSDT",
      timeframe: "15m",
      researchObjectiveKo: objective,
    });
    const created = await handleSearchCreate({
      createBody: draft.createBody,
      researchObjectiveKo: objective,
    }, actor) as { jobId: string };
    applyAgentEvent(createAgentEvent({
      type: "search.started",
      sessionId,
      entityId: created.jobId,
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "queued" },
    }));

    const taskWithSearch = readTaskLedger(sessionId).tasks[0]!;
    const statuses = readTaskEngineStatuses(taskWithSearch, {
      userId: actor.userId!,
      role: actor.userRole!,
    });

    expect(statuses.search).toMatchObject({
      id: created.jobId,
      researchObjectiveKo: objective,
    });
  });

  it("keeps a queued Search in execution until the authoritative start event arrives", async () => {
    const task = seedTask();
    const { draft } = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });
    const created = await handleSearchCreate({ createBody: draft.createBody }, actor) as { jobId: string };
    applyAgentEvent(createAgentEvent({
      type: "search.created",
      sessionId,
      entityId: created.jobId,
      taskId: task.taskId,
      source: "tool",
      payload: { status: "queued" },
    }));

    const result = await handleLifecycleCurrent({}, actor);

    expect(result.employeeTask).toMatchObject({
      taskId: task.taskId,
      state: "executing",
      engineRefs: { searchJobId: created.jobId },
    });
    expect(result.employeeTask?.engineStatuses?.search).toMatchObject({
      id: created.jobId,
      status: "queued",
    });
    expect(readAgentEvents(sessionId).filter((event) =>
      event.entityId === created.jobId,
    ).map((event) => event.type)).toEqual(["search.created"]);
    expect(readTaskLedger(sessionId).tasks[0]?.steps).toMatchObject([
      { stepId: "create", status: "completed", resultRef: created.jobId },
      { stepId: "start", status: "pending", resultRef: null },
    ]);
  });

  it("reconstructs a queued Search as created, not started, when its lifecycle event is missing", async () => {
    const task = seedTask();
    const { draft } = buildNewSearchPlan({ symbol: "BTCUSDT", timeframe: "15m" });
    const created = await handleSearchCreate({ createBody: draft.createBody }, actor) as { jobId: string };

    reconcileAuthoritativeLifecycle({
      sessionId,
      search: [{ id: created.jobId, status: "queued", taskId: task.taskId }],
    });

    expect(readAgentEvents(sessionId).map((event) => event.type)).toEqual(["search.created"]);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "executing",
      engineRefs: { searchJobId: created.jobId },
      steps: [
        { stepId: "create", status: "completed", resultRef: created.jobId },
        { stepId: "start", status: "pending", resultRef: null },
      ],
    });
  });

  it("does not expose or reconcile a Search job owned by another actor", async () => {
    const { jobId } = await createLinkedSearchTask();
    markSearchJobRunning(jobId, { rootDir: path.join(root, "search") });
    const foreignActor = { ...actor, userId: "different-owner" };

    await expect(handleLifecycleCurrent({}, foreignActor)).rejects.toThrow("SEARCH_JOB_ACCESS_DENIED");
    expect(readTaskLedger(sessionId).tasks[0].state).toBe("monitoring");
    expect(readAgentEvents(sessionId).map((event) => event.type)).toEqual(["search.started"]);
  });

  it("marks the exact lifecycle task cancelled when its persisted Search job was cancelled", async () => {
    const { task, jobId } = await createLinkedSearchTask();
    markSearchJobRunning(jobId, { rootDir: path.join(root, "search") });
    requestCancelSearchJob(jobId, { rootDir: path.join(root, "search") });
    markSearchJobCancelled(jobId, { rootDir: path.join(root, "search") });

    const result = await handleLifecycleCurrent({}, actor);
    expect(result.employeeTask).toMatchObject({
      taskId: task.taskId,
      state: "cancelled",
      engineRefs: { searchJobId: jobId },
    });
    const eventCount = readAgentEvents(sessionId).length;
    await handleLifecycleCurrent({}, actor);
    expect(readAgentEvents(sessionId)).toHaveLength(eventCount);
  });

  it("returns a persisted Backtest status only for its owner and linked strategy owner", async () => {
    const task = seedTaskForTool("backtest.run");
    const { run } = createOwnedBacktest();
    applyAgentEvent(createAgentEvent({
      type: "backtest.completed",
      sessionId,
      entityId: run.id,
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "completed" },
    }));

    const result = await handleLifecycleCurrent({}, actor);
    expect(result.employeeTask).toMatchObject({
      taskId: task.taskId,
      engineRefs: { backtestRunId: run.id },
      engineStatuses: { backtest: { id: run.id, status: "completed" } },
    });
    await expect(handleLifecycleCurrent({}, { ...actor, userId: "other-owner" }))
      .rejects.toThrow("BACKTEST_ACCESS_DENIED");
  });

  it("does not reopen a terminal Backtest task when its completion event is replayed", () => {
    const task = seedTaskForTool("backtest.run");
    const runId = "bt_terminal_replay";
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? {
            ...candidate,
            state: "completed" as const,
            engineRefs: { ...candidate.engineRefs, backtestRunId: runId },
            steps: candidate.steps.map((step) => ({
              ...step,
              status: "completed" as const,
              resultRef: runId,
            })),
          }
        : candidate),
    }));
    appendAgentEvent(createAgentEvent({
      eventId: "event_terminal_backtest_replay",
      type: "backtest.completed",
      sessionId,
      entityId: runId,
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: "completed" },
    }));

    const before = readTaskLedger(sessionId);
    expect(recoverLifecycleFromEvents(sessionId)).toBe(1);
    expect(readTaskLedger(sessionId)).toEqual(before);
  });

  it("returns Paper approval status without starting an executor", async () => {
    const task = seedTaskForTool("paper.prepare");
    const strategy = createOwnerStrategy(actor.userId!);
    const session = preparePaperSession({
      strategyId: strategy.id,
      ownerUserId: actor.userId,
      requireApproval: true,
    }, { rootDir: path.join(root, "paper-sessions") });
    applyAgentEvent(createAgentEvent({
      type: "paper.prepared",
      sessionId,
      entityId: session.id,
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: session.status },
    }));

    const result = await handleLifecycleCurrent({}, actor);
    expect(result.employeeTask).toMatchObject({
      taskId: task.taskId,
      state: "awaiting_approval",
      engineRefs: { paperSessionId: session.id },
      engineStatuses: { paper: { id: session.id, status: "pending_approval", exchangeCalled: false } },
    });
    await expect(handleLifecycleCurrent({}, { ...actor, userId: "other-owner" }))
      .rejects.toThrow("PAPER_SESSION_ACCESS_DENIED");
  });

  it("reconciles the exact owner-authorized Paper state when the lifecycle is read after an external state change", async () => {
    const task = seedTaskForTool("paper.prepare");
    const strategy = createStrategy({
      name: "Lifecycle external Paper reconciliation fixture",
      ownerUserId: actor.userId!,
      strategyType: "safe_params",
    });
    const paperRoot = path.join(root, "paper-sessions");
    const prepared = preparePaperSession({
      strategyId: strategy.id,
      ownerUserId: actor.userId,
      requireApproval: true,
    }, { rootDir: paperRoot });
    const active = activatePaperSession(prepared.id, { rootDir: paperRoot });
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? { ...candidate, engineRefs: { ...candidate.engineRefs, paperSessionId: active.id } }
        : candidate),
    }));

    const result = await handleLifecycleCurrent({}, actor);

    expect(result.employeeTask).toMatchObject({
      taskId: task.taskId,
      state: "monitoring",
      engineRefs: { paperSessionId: active.id },
      engineStatuses: { paper: { id: active.id, status: "active", exchangeCalled: false } },
    });
    expect(readAgentEvents(sessionId).filter((event) => event.entityId === active.id))
      .toMatchObject([{ type: "paper.activated", source: "reconciliation", payload: { status: "active" } }]);
    const eventCount = readAgentEvents(sessionId).length;
    await handleLifecycleCurrent({}, actor);
    expect(readAgentEvents(sessionId)).toHaveLength(eventCount);

    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? { ...candidate, state: "executing" as const }
        : candidate),
    }));
    const replayed = await handleLifecycleCurrent({}, actor);
    expect(replayed.employeeTask?.state).toBe("monitoring");
    expect(readAgentEvents(sessionId)).toHaveLength(eventCount);

    await expect(handleLifecycleCurrent({}, { ...actor, userId: "different-paper-owner" }))
      .rejects.toThrow("PAPER_SESSION_ACCESS_DENIED");
    expect(readAgentEvents(sessionId)).toHaveLength(eventCount);
  });

  it("persists repeated external Paper state transitions without duplicate reads", () => {
    const paperSessionId = "paper_external_state_cycle";
    const reconcile = (status: string) => reconcileAuthoritativeLifecycle({
      sessionId,
      paper: [{ id: paperSessionId, status }],
    });

    expect(reconcile("active")).toBe(1);
    expect(reconcile("paused")).toBe(1);
    expect(reconcile("active")).toBe(1);
    expect(reconcile("active")).toBe(0);
    expect(readAgentEvents(sessionId)
      .filter((event) => event.entityId === paperSessionId)
      .map((event) => [event.type, event.payload.status]))
      .toEqual([
        ["paper.activated", "active"],
        ["paper.paused", "paused"],
        ["paper.activated", "active"],
      ]);
  });

  it("exposes only persisted owner-scoped Paper monitoring metrics in lifecycle status", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-15T00:00:00.000Z"));
    const task = seedTaskForTool("paper.prepare");
    const strategy = createStrategy({
      name: "Lifecycle Paper monitoring fixture",
      ownerUserId: actor.userId!,
      strategyType: "safe_params",
    });
    const paperRoot = path.join(root, "paper-sessions");
    const prepared = preparePaperSession({
      strategyId: strategy.id,
      ownerUserId: actor.userId,
      requireApproval: true,
      virtualBalance: 10_000,
    }, { rootDir: paperRoot });
    const active = activatePaperSession(prepared.id, { rootDir: paperRoot });
    vi.setSystemTime(Date.now() + 60_000);
    applySafePaperSessionCloseAccounting({
      paperSessionId: active.id,
      paperStrategyId: strategy.id,
      closeId: "paper-close-monitoring-fixture",
      realizedNetUsdt: -25.5,
      options: { rootDir: paperRoot },
    });
    applyAgentEvent(createAgentEvent({
      type: "paper.activated",
      sessionId,
      entityId: active.id,
      taskId: task.taskId,
      source: "engine_store",
      payload: { status: active.status },
    }));

    const result = await handleLifecycleCurrent({}, actor);
    expect(result.employeeTask).toMatchObject({
      engineStatuses: {
        paper: {
          id: active.id,
          status: "active",
          exchangeCalled: false,
          realizedPnlUsdt: -25.5,
          tradeCount: 1,
          signalCount: null,
          realizedMaxDrawdownPct: 0.255,
          realizedDrawdownTrackingStartedAt: expect.any(String),
          heartbeatAt: expect.any(String),
          heartbeatFreshness: { state: "delayed" },
        },
      },
    });
    await expect(handleLifecycleCurrent({}, { ...actor, userId: "other-owner" }))
      .rejects.toThrow("PAPER_SESSION_ACCESS_DENIED");
  });

  it("compares persisted Paper drawdown with its verified owner-linked Backtest baseline", () => {
    const task = seedTaskForTool("paper.prepare");
    const strategy = createStrategy({
      name: "Lifecycle Paper drawdown comparison fixture",
      ownerUserId: actor.userId!,
      strategyType: "safe_params",
    });
    const config: BacktestConfig = {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: "binance",
    };
    const report = {
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      strategyName: strategy.name,
      symbol: "BTCUSDT",
      timeframe: "15m",
      fromDate: "2026-01-01",
      toDate: "2026-01-31",
      totalReturn: 0.08,
      mdd: -0.04,
      tradeCount: 12,
      winRate: 0.58,
      profitFactor: 1.4,
      endingBalance: 10_800,
      processedCandleCount: 1000,
      candleCount: 1000,
      dataSource: "binance",
      validation: { noRealOrders: true },
    } as BacktestReport;
    const run = saveBacktestResult({
      config,
      report,
      trades: [],
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      sourceType: "user_backtest_run",
      status: "completed",
      ownerUserId: actor.userId,
    });
    const paperRoot = path.join(root, "paper-sessions");
    const prepared = preparePaperSession({
      strategyId: strategy.id,
      ownerUserId: actor.userId,
      backtestRunId: run.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
      requireApproval: true,
      virtualBalance: 10_000,
      drawdownDeviationAlertThresholdPct: 6.5,
    }, { rootDir: paperRoot });
    const active = activatePaperSession(prepared.id, { rootDir: paperRoot });
    applySafePaperSessionCloseAccounting({
      paperSessionId: active.id,
      paperStrategyId: strategy.id,
      closeId: "paper-close-drawdown-comparison-fixture",
      realizedNetUsdt: -950,
      options: { rootDir: paperRoot },
    });

    const statuses = readTaskEngineStatuses({
      ...task,
      engineRefs: { ...task.engineRefs, paperSessionId: active.id },
    }, actor);

    expect(statuses.paper).toMatchObject({
      id: active.id,
      exchangeCalled: false,
      realizedMaxDrawdownPct: 9.5,
      drawdownComparison: {
        baselineStatus: "verified",
        backtestMddPct: 4,
        differencePercentagePoints: 5.5,
        alertThresholdPercentagePoints: 6.5,
        alert: false,
        backtestFromDate: "2026-01-01",
        backtestToDate: "2026-01-31",
      },
    });
    expect(statuses.paper).not.toHaveProperty("backtestRunId");
    expect(statuses.paper).not.toHaveProperty("strategyHash");
    expect(statuses.paper?.drawdownComparison).not.toHaveProperty("runId");
  });

  it("replays persisted events without creating autonomous tasks", () => {
    const task = seedTask();
    applyAgentEvent(createAgentEvent({ type: "search.progress", sessionId, entityId: "search_real", taskId: task.taskId, source: "engine_store", payload: { progress: 10 } }));
    const beforeCount = readTaskLedger(sessionId).tasks.length;
    expect(recoverLifecycleFromEvents(sessionId)).toBe(1);
    expect(readTaskLedger(sessionId).tasks).toHaveLength(beforeCount);
  });

  it("uses bounded polling and moves terminal Search to analyzing without a message", async () => {
    const task = seedTask();
    let reads = 0;
    const watcher = startBoundedSearchLifecycleWatcher({
      sessionId,
      jobId: "search_watched",
      intervalMs: 1,
      maxPolls: 4,
      readStatus: () => {
        reads += 1;
        return reads < 2
          ? { status: "running", progress: 20 }
          : { status: "completed", progress: 40 };
      },
    });
    await watcher.done;
    const stored = readTaskLedger(sessionId).tasks.find((item) => item.taskId === task.taskId);
    expect(stored?.state).toBe("analyzing");
    expect(reads).toBe(2);
    expect(readAgentEvents(sessionId).map((event) => event.type)).toEqual([
      "search.progress",
      "search.completed",
    ]);
  });

  it("preserves repeated Search state transitions after resume while deduplicating polls", async () => {
    const snapshots: SearchLifecycleSnapshot[] = [
      { status: "running", progress: 20 },
      { status: "paused", progress: 20 },
      { status: "running", progress: 20 },
      { status: "paused", progress: 20 },
      { status: "completed", progress: 30 },
    ];
    let reads = 0;
    const watcher = startBoundedSearchLifecycleWatcher({
      sessionId,
      jobId: "search_repeated_pause_cycle",
      intervalMs: 1,
      maxPolls: 8,
      readStatus: () => snapshots[Math.min(reads++, snapshots.length - 1)]!,
    });

    await watcher.done;

    expect(readAgentEvents(sessionId)
      .filter((event) => event.entityId === "search_repeated_pause_cycle")
      .map((event) => [event.type, event.payload]))
      .toEqual([
        ["search.progress", { status: "running", progress: 20 }],
        ["search.paused", { status: "paused", progress: 20 }],
        ["search.progress", { status: "running", progress: 20 }],
        ["search.paused", { status: "paused", progress: 20 }],
        ["search.completed", { status: "completed", progress: 30 }],
      ]);
  });

  it("records terminal Search immediately when the in-process worker settles between polls", async () => {
    let resolveWorker!: () => void;
    const workerCompletion = new Promise<void>((resolve) => {
      resolveWorker = resolve;
    });
    let status: SearchLifecycleSnapshot = { status: "running", progress: 0 };
    const watcher = startBoundedSearchLifecycleWatcher({
      sessionId,
      jobId: "search_worker_completion",
      intervalMs: 60_000,
      maxPolls: 4,
      waitForCompletion: workerCompletion,
      readStatus: () => status,
    });

    await Promise.resolve();
    status = { status: "completed", progress: 1 };
    resolveWorker();
    await watcher.done;

    expect(readAgentEvents(sessionId)
      .filter((event) => event.entityId === "search_worker_completion")
      .map((event) => [event.type, event.payload])).toEqual([
      ["search.progress", { status: "running", progress: 0 }],
      ["search.completed", { status: "completed", progress: 1 }],
    ]);
  });

  it("records one final authoritative state when a long Search settles after bounded polling ends", async () => {
    vi.useFakeTimers();
    let resolveWorker!: () => void;
    const workerCompletion = new Promise<void>((resolve) => {
      resolveWorker = resolve;
    });
    let status: SearchLifecycleSnapshot = { status: "running", progress: 12 };
    const watcher = startBoundedSearchLifecycleWatcher({
      sessionId,
      jobId: "search_after_poll_limit",
      intervalMs: 10,
      maxPolls: 2,
      waitForCompletion: workerCompletion,
      readStatus: () => status,
    });

    await vi.advanceTimersByTimeAsync(10);
    await watcher.done;
    expect(readAgentEvents(sessionId)
      .filter((event) => event.entityId === "search_after_poll_limit")
      .map((event) => event.type)).toEqual(["search.progress"]);

    status = { status: "completed", progress: 100 };
    resolveWorker();
    await Promise.resolve();
    await Promise.resolve();

    expect(readAgentEvents(sessionId)
      .filter((event) => event.entityId === "search_after_poll_limit")
      .map((event) => [event.type, event.payload])).toEqual([
      ["search.progress", { status: "running", progress: 12 }],
      ["search.completed", { status: "completed", progress: 100 }],
    ]);
  });
});
