import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  approvePlanV2,
  comparePlans,
  createPlanV2,
  readPlanLedger,
  modifyPlanV2,
  supersedePlanV2,
} from "../src/lib/rextora/agent/v2/planner";
import {
  cancelReplaceSteps,
  completeAnalyzedBacktestTask,
  completeAnalyzedResearchTask,
  createTaskFromPlan,
  exactEngineControlStep,
  reconcileTaskState,
} from "../src/lib/rextora/agent/v2/orchestration";
import {
  persistApprovedExecution,
  persistReasoningProposal,
} from "../src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { savePlanV2 } from "../src/lib/rextora/agent/v2/planner";
import { mutateTaskLedger, readTaskLedger } from "../src/lib/rextora/agent/v2/tasks";
import {
  approvalMatchesPlan,
  type PlanApproval,
} from "../src/lib/rextora/agent/v2/approval/approvalState";

const sessionId = "agent_plannerv2test";
let root = "";
let previousStoreEnv: Record<string, string | undefined> = {};

function searchSteps(timeframe = "15m") {
  return [
    {
      stepId: "create",
      toolId: "search.create",
      arguments: { symbol: "BTCUSDT", timeframe },
      dependsOn: [],
      requiresApproval: true,
    },
    {
      stepId: "start",
      toolId: "search.start",
      arguments: { jobId: "$create.jobId" },
      dependsOn: ["create"],
      requiresApproval: true,
    },
  ];
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-planner-v2-"));
  previousStoreEnv = {
    REXTORA_DATA_DIR: process.env.REXTORA_DATA_DIR,
    REXTORA_AGENT_TASKS_DIR: process.env.REXTORA_AGENT_TASKS_DIR,
    REXTORA_AGENT_PLANS_DIR: process.env.REXTORA_AGENT_PLANS_DIR,
  };
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_AGENT_TASKS_DIR = root;
  process.env.REXTORA_AGENT_PLANS_DIR = path.join(root, "agent-plans-v2");
});

afterEach(() => {
  for (const [key, value] of Object.entries(previousStoreEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe("Agent V2 Planner and orchestration", () => {
  it("creates, meaningfully modifies, diffs, and compares versioned plans", () => {
    const original = createPlanV2({
      sessionId,
      goal: "새 탐색",
      parameters: { timeframe: "15m", patterns: ["order_block", "fvg"] },
      steps: searchSteps(),
    });
    const { plan: modified, diff } = modifyPlanV2(original, {
      parameters: { timeframe: "1h", patterns: ["trendline", "support_resistance"] },
      steps: searchSteps("1h"),
    });
    expect(original.schemaVersion).toBe(2);
    expect(diff.meaningfulChanged).toBe(true);
    expect(modified.meaningfulHash).not.toBe(original.meaningfulHash);
    expect(comparePlans(original, modified).entries.length).toBeGreaterThan(0);
  });

  it("keeps the meaningful hash and approval for display-only changes", () => {
    const approved = approvePlanV2(createPlanV2({
      sessionId,
      goal: "새 탐색",
      parameters: { timeframe: "15m" },
      display: { title: "초안" },
      steps: searchSteps(),
    }), "approval_keep");
    const { plan, diff } = modifyPlanV2(approved, { display: { title: "새 제목" } });
    expect(plan.meaningfulHash).toBe(approved.meaningfulHash);
    expect(plan.approvalId).toBe("approval_keep");
    expect(diff.approvalInvalidated).toBe(false);
  });

  it("invalidates approval after a meaningful change and supersedes the old approval", () => {
    const approved = approvePlanV2(createPlanV2({
      sessionId,
      goal: "새 탐색",
      parameters: { timeframe: "15m" },
      steps: searchSteps(),
    }), "approval_old");
    const { plan: changed, diff } = modifyPlanV2(approved, {
      parameters: { timeframe: "1h" },
      steps: searchSteps("1h"),
    });
    expect(diff.approvalInvalidated).toBe(true);
    expect(changed.approvalId).toBeNull();
    const pair = supersedePlanV2(approved, changed);
    expect(pair.previous.status).toBe("superseded");
    expect(pair.previous.approvalId).toBeNull();
    expect(pair.replacement.supersedesPlanId).toBe(approved.planId);
  });

  it("matches approvals only to the exact plan hash", () => {
    const plan = createPlanV2({ sessionId, goal: "연구", steps: searchSteps() });
    const approval: PlanApproval = {
      approvalId: "approval_exact",
      planId: plan.planId,
      meaningfulHash: plan.meaningfulHash,
      status: "active",
      createdAt: new Date().toISOString(),
      resolvedAt: null,
    };
    expect(approvalMatchesPlan(approval, plan)).toBe(true);
    expect(approvalMatchesPlan({ ...approval, meaningfulHash: "stale" }, plan)).toBe(false);
  });

  it("targets exact jobs and orders cancel before replacement creation and start", () => {
    expect(exactEngineControlStep({ action: "pause", jobId: "job_exact" }).arguments)
      .toEqual({ jobId: "job_exact" });
    const ordered = cancelReplaceSteps("job_old", searchSteps());
    expect(ordered.map((step) => step.toolId)).toEqual([
      "search.cancel",
      "search.create",
      "search.start",
    ]);
    expect(ordered[1].dependsOn).toContain("cancel_search");
    expect(ordered[2].dependsOn).toContain("cancel_search");
  });

  it("provides idempotent replay and blocks a second active write task", () => {
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "새 탐색",
      steps: searchSteps(),
    }));
    const first = createTaskFromPlan(plan, "idem-1");
    const replay = createTaskFromPlan(plan, "idem-1", first.ledger);
    expect(replay.replayed).toBe(true);
    expect(replay.task.taskId).toBe(first.task.taskId);
    expect(() => createTaskFromPlan(plan, "idem-2", first.ledger))
      .toThrow("ACTIVE_WRITE_TASK_EXISTS");
  });

  it("rejects replaying a task idempotency key with a different approved plan", () => {
    const firstPlan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "BTC 연구 계획",
      parameters: { timeframe: "15m", symbols: ["BTCUSDT"] },
      steps: searchSteps("15m"),
    }));
    const first = createTaskFromPlan(firstPlan, "idem-plan-boundary");
    const changedPlan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "ETH 연구 계획",
      parameters: { timeframe: "1h", symbols: ["ETHUSDT"] },
      steps: searchSteps("1h"),
    }));

    expect(changedPlan.planId).not.toBe(firstPlan.planId);
    expect(changedPlan.meaningfulHash).not.toBe(firstPlan.meaningfulHash);
    expect(() => createTaskFromPlan(changedPlan, "idem-plan-boundary", first.ledger))
      .toThrow("TASK_IDEMPOTENCY_CONFLICT");
    expect(readTaskLedger(sessionId).tasks).toHaveLength(1);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      taskId: first.task.taskId,
      planId: firstPlan.planId,
      planHash: firstPlan.meaningfulHash,
    });
  });

  it("persists an approval-pending Paper follow-up Search without replacing the monitored Paper task", () => {
    const paperSessionId = "paper_session_follow_up";
    const paperPlan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "Paper 모의 세션 시작",
      steps: [{
        stepId: "paper-start",
        toolId: "paper.approve_start",
        arguments: { sessionId: paperSessionId },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), "paper-follow-up-seed-approval");
    const paperTask = createTaskFromPlan(paperPlan, "paper-follow-up-seed").task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((task) => task.taskId === paperTask.taskId
        ? {
            ...task,
            state: "monitoring" as const,
            engineRefs: { ...task.engineRefs, paperSessionId },
          }
        : task),
    }));

    const createBody = {
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      researchBasis: { source: "paper", paperSessionId },
    };
    const artifact = {
      reasoningId: "paper-follow-up-reasoning",
      sessionId,
      goal: "Paper 기록을 바탕으로 후속 탐색",
      decision: "승인 전 대기",
      conclusionKo: "승인 전 대기",
      requiresApproval: true,
      toolPlan: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody },
          dependsOn: [],
          purpose: "후속 탐색 생성",
          expectedResult: "승인 후 제한된 탐색 작업",
          requiresApproval: true,
          executionOrder: 1,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
          purpose: "후속 탐색 시작",
          expectedResult: "승인된 탐색 작업 시작",
          requiresApproval: true,
          executionOrder: 2,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
      ],
    } as Parameters<typeof persistReasoningProposal>[1];

    persistReasoningProposal(sessionId, artifact);

    const ledger = readTaskLedger(sessionId);
    expect(ledger.tasks).toHaveLength(2);
    expect(ledger.tasks.find((task) => task.taskId === paperTask.taskId)).toMatchObject({
      state: "monitoring",
      planId: paperPlan.planId,
      engineRefs: { paperSessionId },
    });
    const followUpTask = ledger.tasks.find((task) => task.planId === artifact.planId);
    expect(followUpTask).toMatchObject({ state: "awaiting_approval", writeTask: true });
    expect(artifact.approvalId).toBeTruthy();

    const unrelatedPlan = createPlanV2({
      sessionId,
      goal: "무관한 탐색",
      steps: searchSteps(),
    });
    expect(() => createTaskFromPlan(unrelatedPlan, "unrelated-paper-concurrent-search"))
      .toThrow("ACTIVE_WRITE_TASK_EXISTS");
  });

  it("does not persist an approval plan when another write task is still being reviewed", () => {
    const priorPlan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "저장된 백테스트 검토",
      steps: [{
        stepId: "run_backtest",
        toolId: "backtest.run",
        arguments: { strategyId: "strategy_prior", fromOpenTime: 1, toOpenTime: 2 },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), "prior-backtest-approval");
    savePlanV2(priorPlan);
    const priorTask = createTaskFromPlan(priorPlan, "prior-backtest-task").task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((task) => task.taskId === priorTask.taskId
        ? {
            ...task,
            state: "analyzing" as const,
            engineRefs: { ...task.engineRefs, backtestRunId: "bt_prior" },
            steps: task.steps.map((step) => ({ ...step, status: "completed" as const, resultRef: "bt_prior" })),
          }
        : task),
    }));

    const artifact = {
      reasoningId: "candidate-backtest-blocked-reasoning",
      sessionId,
      goal: "후보를 등록한 뒤 백테스트",
      decision: "기존 결과 검토 후 대기",
      conclusionKo: "기존 결과 검토 후 대기",
      requiresApproval: true,
      toolPlan: [
        {
          stepId: "register_selected_candidate",
          toolId: "results.promote",
          arguments: { jobId: "search_prior", candidateRank: 2, expectedIteration: 1, expectedParamsHash: "a".repeat(12) },
          dependsOn: [],
          purpose: "저장 후보 등록",
          expectedResult: "동일한 후보 정의의 전략 ID",
          requiresApproval: true,
          executionOrder: 1,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
        {
          stepId: "backtest_selected_candidate_window_1",
          toolId: "backtest.run",
          arguments: { strategyId: "$register_selected_candidate.strategyId", fromOpenTime: 1, toOpenTime: 2 },
          dependsOn: ["register_selected_candidate"],
          purpose: "저장 후보 백테스트",
          expectedResult: "저장된 canonical Backtest 결과",
          requiresApproval: true,
          executionOrder: 2,
          onFailure: "abort" as const,
          status: "pending" as const,
        },
      ],
    } as Parameters<typeof persistReasoningProposal>[1];

    expect(persistReasoningProposal(sessionId, artifact)).toBe(false);
    expect(artifact.planId).toBeUndefined();
    expect(artifact.approvalId).toBeUndefined();
    expect(readPlanLedger(sessionId).plans.map((plan) => plan.planId)).toEqual([priorPlan.planId]);
    expect(readTaskLedger(sessionId).tasks).toHaveLength(1);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      planId: priorPlan.planId,
      state: "analyzing",
    });
  });

  it("allows a new approved research task after the prior Search report is analyzed", () => {
    const firstPlan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "첫 번째 탐색",
      steps: searchSteps(),
    }));
    const first = createTaskFromPlan(firstPlan, "first-search").task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((task) => task.taskId === first.taskId
        ? {
            ...task,
            state: "analyzing" as const,
            engineRefs: { ...task.engineRefs, searchJobId: "completed-search" },
            steps: task.steps.map((step) => ({
              ...step,
              status: "completed" as const,
              resultRef: "completed-search",
            })),
          }
        : task),
    }));

    expect(completeAnalyzedResearchTask(sessionId, "completed-search")).toBe(true);
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("completed");

    const nextPlan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "후속 탐색",
      steps: searchSteps("1h"),
    }));
    expect(() => createTaskFromPlan(nextPlan, "after-analysis")).not.toThrow();
  });

  it("closes a monitoring task after its exact completed Search has a persisted report", () => {
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "완료 탐색 보고서 확인",
      steps: searchSteps(),
    }));
    const task = createTaskFromPlan(plan, "completed-search-report").task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? {
            ...candidate,
            state: "monitoring" as const,
            engineRefs: { ...candidate.engineRefs, searchJobId: "terminal-search" },
            steps: candidate.steps.map((step) => ({
              ...step,
              status: "completed" as const,
              resultRef: "terminal-search",
            })),
          }
        : candidate),
    }));

    expect(completeAnalyzedResearchTask(sessionId, "terminal-search")).toBe(true);
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("completed");
    expect(completeAnalyzedResearchTask(sessionId, "terminal-search")).toBe(false);
  });

  it("marks the exact Paper task completed after an approved stop succeeds", () => {
    const paperSessionId = "paper_session_exact";
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "Paper 세션 종료",
      steps: [{
        stepId: "stop-paper",
        toolId: "paper.stop",
        arguments: { sessionId: paperSessionId },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), "approval-paper-stop");
    savePlanV2(plan);
    const task = createTaskFromPlan(plan, "paper-stop-exact").task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? {
            ...candidate,
            state: "monitoring" as const,
            engineRefs: { ...candidate.engineRefs, paperSessionId },
          }
        : candidate),
    }));

    persistApprovedExecution({
      sessionId,
      planId: plan.planId,
      approvalId: plan.approvalId,
      ok: true,
      jobId: null,
      runId: null,
      paperSessionId,
      executedSteps: [{
        stepId: "stop-paper",
        result: {
          ok: true,
          status: "ok",
          toolId: "paper.stop",
          data: { sessionId: paperSessionId, status: "stopped", exchangeCalled: false },
          errorCode: null,
          errorMessage: null,
          durationMs: 1,
          approved: true,
          requiresApproval: true,
          audited: true,
          meta: { category: "paper", executionMode: "write", sessionId },
        },
      }],
    });

    const savedTask = readTaskLedger(sessionId).tasks.find((item) => item.taskId === task.taskId);
    expect(savedTask?.engineRefs.paperSessionId).toBe(paperSessionId);
    expect(savedTask?.steps).toEqual([
      expect.objectContaining({ stepId: "stop-paper", status: "completed", resultRef: paperSessionId }),
    ]);
    expect(savedTask?.state).toBe("completed");
  });

  it("marks the exact Paper task paused after an approved pause succeeds", () => {
    const paperSessionId = "paper_session_pause_exact";
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "Paper 세션 일시 정지",
      steps: [{
        stepId: "pause-paper",
        toolId: "paper.pause",
        arguments: { sessionId: paperSessionId },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), "approval-paper-pause");
    savePlanV2(plan);
    const task = createTaskFromPlan(plan, "paper-pause-exact").task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? {
            ...candidate,
            state: "monitoring" as const,
            engineRefs: { ...candidate.engineRefs, paperSessionId },
          }
        : candidate),
    }));

    persistApprovedExecution({
      sessionId,
      planId: plan.planId,
      approvalId: plan.approvalId,
      ok: true,
      jobId: null,
      runId: null,
      paperSessionId,
      executedSteps: [{
        stepId: "pause-paper",
        result: {
          ok: true,
          status: "ok",
          toolId: "paper.pause",
          data: { sessionId: paperSessionId, status: "paused", exchangeCalled: false },
          errorCode: null,
          errorMessage: null,
          durationMs: 1,
          approved: true,
          requiresApproval: true,
          audited: true,
          meta: { category: "paper", executionMode: "write", sessionId },
        },
      }],
    });

    const savedTask = readTaskLedger(sessionId).tasks.find((item) => item.taskId === task.taskId);
    expect(savedTask?.engineRefs.paperSessionId).toBe(paperSessionId);
    expect(savedTask?.steps).toEqual([
      expect.objectContaining({ stepId: "pause-paper", status: "completed", resultRef: paperSessionId }),
    ]);
    expect(savedTask?.state).toBe("paused");
  });

  it("does not close an analyzed task with an unfinished write step or a different Search", () => {
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "완료 전 탐색",
      steps: searchSteps(),
    }));
    const task = createTaskFromPlan(plan, "incomplete-analysis").task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? {
            ...candidate,
            state: "analyzing" as const,
            engineRefs: { ...candidate.engineRefs, searchJobId: "expected-search" },
            steps: candidate.steps.map((step, index) => ({
              ...step,
              status: index === 0 ? "completed" as const : "pending" as const,
              resultRef: index === 0 ? "expected-search" : null,
            })),
          }
        : candidate),
    }));

    expect(completeAnalyzedResearchTask(sessionId, "other-search")).toBe(false);
    expect(completeAnalyzedResearchTask(sessionId, "expected-search")).toBe(false);
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("analyzing");
  });

  it("completes only the exact analyzed Backtest after every planned step is complete", () => {
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "후보 백테스트 검토",
      steps: [{
        stepId: "backtest",
        toolId: "backtest.run",
        arguments: { strategyId: "strategy_exact" },
        dependsOn: [],
        requiresApproval: true,
      }],
    }));
    const task = createTaskFromPlan(plan, "analyzed-backtest").task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? {
            ...candidate,
            state: "analyzing" as const,
            engineRefs: { ...candidate.engineRefs, backtestRunId: "run_exact" },
            steps: candidate.steps.map((step) => ({
              ...step,
              status: "completed" as const,
              resultRef: "run_exact",
            })),
          }
        : candidate),
    }));

    expect(completeAnalyzedBacktestTask(sessionId, "different-run")).toBe(false);
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("analyzing");
    expect(completeAnalyzedBacktestTask(sessionId, "run_exact")).toBe(true);
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("completed");
    expect(completeAnalyzedBacktestTask(sessionId, "run_exact")).toBe(false);
  });

  it("keeps Backtest tasks open when a planned write step is unfinished", () => {
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "후보 등록 및 백테스트",
      steps: [
        {
          stepId: "promote",
          toolId: "results.promote",
          arguments: { jobId: "job_exact", iteration: 2 },
          dependsOn: [],
          requiresApproval: true,
        },
        {
          stepId: "backtest",
          toolId: "backtest.run",
          arguments: { strategyId: "$promote.strategyId" },
          dependsOn: ["promote"],
          requiresApproval: true,
        },
      ],
    }));
    const task = createTaskFromPlan(plan, "incomplete-backtest").task;
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? {
            ...candidate,
            state: "analyzing" as const,
            engineRefs: { ...candidate.engineRefs, backtestRunId: "run_partial" },
            steps: candidate.steps.map((step) => step.stepId === "promote"
              ? { ...step, status: "completed" as const, resultRef: "strategy_exact" }
              : step),
          }
        : candidate),
    }));

    expect(completeAnalyzedBacktestTask(sessionId, "run_partial")).toBe(false);
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("analyzing");
  });

  it("rejects a stale multi-tab ledger revision", async () => {
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "새 탐색",
      steps: searchSteps(),
    }));
    const tabA = readTaskLedger(sessionId);
    const tabB = readTaskLedger(sessionId);
    createTaskFromPlan(plan, "tab-a", tabA);
    expect(() => createTaskFromPlan(plan, "tab-b", tabB)).toThrow("STALE_TASK_LEDGER");
  });

  it("reconciles persisted engine state after restart without replacing it", () => {
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "새 탐색",
      steps: searchSteps(),
    }));
    const created = createTaskFromPlan(plan, "restart");
    const reloaded = readTaskLedger(sessionId).tasks[0];
    expect(reloaded.taskId).toBe(created.task.taskId);
    expect(reconcileTaskState({ task: reloaded, searchStatus: "running" }).state)
      .toBe("monitoring");
    expect(reconcileTaskState({ task: reloaded, searchStatus: "completed" }).state)
      .toBe("analyzing");
  });
});

