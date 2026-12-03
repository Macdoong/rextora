import crypto from "node:crypto";
import type { PlanV2, PlanV2Step } from "../planner/planTypes";
import { mutateTaskLedger, readTaskLedger, writeTaskLedger, taskStoreRoot } from "../tasks/taskStore";
import { withAgentSessionWriteLock } from "../session/sessionPersistence";
import {
  TERMINAL_TASK_STATES,
  type EmployeeTask,
  type EmployeeTaskStep,
  type EmployeeTaskState,
  type TaskLedger,
} from "../tasks/taskTypes";

/**
 * A Paper follow-up Search is independent research, not a Paper control.
 * Permit only its exact, approval-pending two-step plan beside the monitored
 * Paper task; all other concurrent writes remain serialized by the ledger.
 */
export function isPaperFollowUpSearchPlan(
  plan: PlanV2,
  activeTask: EmployeeTask,
): boolean {
  if (
    plan.status !== "awaiting_approval" ||
    activeTask.state !== "monitoring" ||
    !activeTask.engineRefs.paperSessionId ||
    plan.steps.length !== 2
  ) return false;
  const [create, start] = plan.steps;
  const createBody = create?.arguments.createBody;
  const researchBasis = createBody && typeof createBody === "object" && !Array.isArray(createBody)
    ? (createBody as Record<string, unknown>).researchBasis
    : null;
  return Boolean(
    create?.toolId === "search.create" && create.requiresApproval &&
    start?.toolId === "search.start" && start.requiresApproval &&
    start.dependsOn.includes(create.stepId) &&
    start.arguments.jobId === `$${create.stepId}.jobId` &&
    researchBasis && typeof researchBasis === "object" && !Array.isArray(researchBasis) &&
    (researchBasis as Record<string, unknown>).source === "paper" &&
    (researchBasis as Record<string, unknown>).paperSessionId === activeTask.engineRefs.paperSessionId
  );
}

function isWriteStep(step: PlanV2Step): boolean {
  return !step.toolId.endsWith(".get") &&
    !step.toolId.endsWith(".list") &&
    !step.toolId.endsWith(".status") &&
    !step.toolId.endsWith(".detail") &&
    !step.toolId.endsWith(".summary");
}

export function orderTaskSteps(steps: EmployeeTaskStep[]): EmployeeTaskStep[] {
  const byId = new Map(steps.map((step) => [step.stepId, step]));
  const visiting = new Set<string>();
  const visited = new Set<string>();
  const ordered: EmployeeTaskStep[] = [];
  function visit(step: EmployeeTaskStep): void {
    if (visited.has(step.stepId)) return;
    if (visiting.has(step.stepId)) throw new Error("TASK_DEPENDENCY_CYCLE");
    visiting.add(step.stepId);
    for (const dependency of step.dependsOn) {
      const target = byId.get(dependency);
      if (!target) throw new Error(`TASK_DEPENDENCY_MISSING:${dependency}`);
      visit(target);
    }
    visiting.delete(step.stepId);
    visited.add(step.stepId);
    ordered.push(step);
  }
  for (const step of steps) visit(step);
  return ordered;
}

export function createTaskFromPlan(
  plan: PlanV2,
  idempotencyKey: string,
  ledger?: TaskLedger,
): { ledger: TaskLedger; task: EmployeeTask; replayed: boolean } {
  return withAgentSessionWriteLock(plan.sessionId, () => {
    const current = readTaskLedger(plan.sessionId);
    if (ledger && ledger.revision !== current.revision) throw new Error("STALE_TASK_LEDGER");
    const baseLedger = current;
    const replay = baseLedger.tasks.find((task) => task.idempotencyKey === idempotencyKey);
    if (replay) {
      if (replay.planId !== plan.planId || replay.planHash !== plan.meaningfulHash) {
        throw new Error("TASK_IDEMPOTENCY_CONFLICT");
      }
      return { ledger: baseLedger, task: replay, replayed: true };
    }
    const writeTask = plan.steps.some(isWriteStep);
    const activeWriteTasks = baseLedger.tasks.filter(
      (task) => task.writeTask && !TERMINAL_TASK_STATES.has(task.state),
    );
    if (writeTask && activeWriteTasks.length > 0 && !(
      activeWriteTasks.length === 1 &&
      isPaperFollowUpSearchPlan(plan, activeWriteTasks[0]!)
    )) throw new Error("ACTIVE_WRITE_TASK_EXISTS");
    const now = new Date().toISOString();
    const steps = orderTaskSteps(
      plan.steps.map((step) => ({
        ...step,
        status: "pending" as const,
        resultRef: null,
      })),
    );
    const task: EmployeeTask = {
      taskId: `task_${crypto.randomUUID().replaceAll("-", "").slice(0, 20)}`,
      sessionId: plan.sessionId,
      planId: plan.planId,
      planHash: plan.meaningfulHash,
      revision: 1,
      state: plan.status === "approved" ? "executing" : "awaiting_approval",
      writeTask,
      steps,
      engineRefs: { searchJobId: null, backtestRunId: null, paperSessionId: null },
      idempotencyKey,
      createdAt: now,
      updatedAt: now,
    };
    const saved = writeTaskLedger(
      { ...baseLedger, tasks: [...baseLedger.tasks, task] },
      baseLedger.revision,
    );
    return { ledger: saved, task, replayed: false };
  }, taskStoreRoot());
}

/**
 * Close an exact task after its completed Search has been summarized into a
 * research report. A task with any unfinished planned write step remains open.
 */
export function completeAnalyzedResearchTask(
  sessionId: string,
  searchJobId: string,
): boolean {
  const session = sessionId.trim();
  const jobId = searchJobId.trim();
  if (!session || !jobId) return false;

  let completed = false;
  mutateTaskLedger(session, (ledger) => {
    const task = [...ledger.tasks].reverse().find((candidate) =>
      candidate.writeTask &&
      (candidate.state === "analyzing" || candidate.state === "monitoring") &&
      candidate.engineRefs.searchJobId === jobId &&
      candidate.steps.length > 0 &&
      candidate.steps.every((step) => step.status === "completed"),
    );
    if (!task) return ledger;
    completed = true;
    const now = new Date().toISOString();
    return {
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? {
            ...candidate,
            state: "completed" as const,
            revision: candidate.revision + 1,
            updatedAt: now,
          }
        : candidate),
    };
  });
  return completed;
}

/**
 * Close an exact Backtest task only after its completed, authorized saved run
 * has been opened for review. The task must already be analyzing and every
 * planned step must have a persisted completion receipt.
 */
export function completeAnalyzedBacktestTask(
  sessionId: string,
  backtestRunId: string,
): boolean {
  const session = sessionId.trim();
  const runId = backtestRunId.trim();
  if (!session || !runId) return false;

  let completed = false;
  mutateTaskLedger(session, (ledger) => {
    const task = [...ledger.tasks].reverse().find((candidate) =>
      candidate.writeTask &&
      candidate.state === "analyzing" &&
      candidate.engineRefs.backtestRunId === runId &&
      candidate.steps.length > 0 &&
      candidate.steps.every((step) => step.status === "completed"),
    );
    if (!task) return ledger;
    completed = true;
    const now = new Date().toISOString();
    return {
      ...ledger,
      tasks: ledger.tasks.map((candidate) => candidate.taskId === task.taskId
        ? {
            ...candidate,
            state: "completed" as const,
            revision: candidate.revision + 1,
            updatedAt: now,
          }
        : candidate),
    };
  });
  return completed;
}

/**
 * Restore the exact one-step approved Backtest task after its immutable saved
 * result is found during approval-receipt recovery. Does not execute tools.
 */
export function completeRecoveredBacktestTask(input: {
  sessionId: string;
  planId: string;
  planHash: string;
  stepId: string;
  backtestRunId: string;
}): boolean {
  let reconciled = false;
  mutateTaskLedger(input.sessionId, (ledger) => {
    let changed = false;
    const tasks = ledger.tasks.map((task) => {
      if (
        task.planId !== input.planId || task.planHash !== input.planHash ||
        !task.writeTask || task.steps.length !== 1
      ) return task;
      const step = task.steps[0];
      if (!step || step.stepId !== input.stepId || step.toolId !== "backtest.run" ||
          step.status === "failed" || step.status === "cancelled") return task;
      if (
        task.state === "analyzing" &&
        task.engineRefs.backtestRunId === input.backtestRunId &&
        step.status === "completed" && step.resultRef === input.backtestRunId
      ) {
        reconciled = true;
        return task;
      }
      if (
        task.state !== "executing" && task.state !== "outcome_unknown" &&
        task.state !== "interrupted"
      ) return task;
      reconciled = true;
      changed = true;
      return {
        ...task,
        state: "analyzing" as const,
        revision: task.revision + 1,
        engineRefs: { ...task.engineRefs, backtestRunId: input.backtestRunId },
        steps: [{ ...step, status: "completed" as const, resultRef: input.backtestRunId }],
        updatedAt: new Date().toISOString(),
      };
    });
    return changed ? { ...ledger, tasks } : ledger;
  });
  return reconciled;
}

export function exactEngineControlStep(input: {
  action: "cancel" | "pause";
  jobId: string;
}): EmployeeTaskStep {
  if (!input.jobId.trim()) throw new Error("JOB_ID_REQUIRED");
  return {
    stepId: `${input.action}_search`,
    toolId: `search.${input.action}`,
    arguments: { jobId: input.jobId },
    dependsOn: [],
    status: "pending",
    resultRef: null,
  };
}

export function cancelReplaceSteps(
  oldJobId: string,
  replacement: PlanV2Step[],
): EmployeeTaskStep[] {
  const cancel = exactEngineControlStep({ action: "cancel", jobId: oldJobId });
  return orderTaskSteps([
    cancel,
    ...replacement.map((step) => ({
      ...step,
      dependsOn: [...new Set([cancel.stepId, ...step.dependsOn])],
      status: "pending" as const,
      resultRef: null,
    })),
  ]);
}

export function reconcileTaskState(input: {
  task: EmployeeTask;
  searchStatus?: string | null;
  backtestStatus?: string | null;
  paperStatus?: string | null;
}): EmployeeTask {
  const statuses = [input.searchStatus, input.backtestStatus, input.paperStatus].filter(Boolean);
  let state: EmployeeTaskState = input.task.state;
  if (statuses.some((status) => status === "failed")) state = "failed";
  else if (statuses.some((status) => status === "cancelled" || status === "stopped")) state = "cancelled";
  else if (statuses.some((status) => status === "completed")) state = "analyzing";
  else if (statuses.some((status) => status === "interrupted")) state = "interrupted";
  else if (statuses.some((status) => status === "paused")) state = "paused";
  else if (statuses.some((status) => status === "running" || status === "queued" || status === "active")) state = "monitoring";
  else if (statuses.length === 0 && input.task.state === "executing") state = "executing";
  return state === input.task.state
    ? input.task
    : { ...input.task, state, revision: input.task.revision + 1, updatedAt: new Date().toISOString() };
}

