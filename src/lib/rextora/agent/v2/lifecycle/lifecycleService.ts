import crypto from "node:crypto";
import type { ToolResult } from "../tools/toolResult";
import { appendAgentEvent, readAgentEventLog } from "../events/eventStore";
import type { AgentEvent, AgentEventType } from "../events/eventTypes";
import { mutateTaskLedger, readTaskLedger } from "../tasks/taskStore";
import { TERMINAL_TASK_STATES, type TaskLedger } from "../tasks/taskTypes";
import { reduceTaskWithEvent } from "./lifecycleReducer";
import { reflectOnTerminalEvent } from "../memory/reflection";
import { loadSessionRecord, resolveOwnedAgentSessionId } from "../session/sessionPersistence";

export function createAgentEvent(input: Omit<AgentEvent, "eventId" | "at"> & { eventId?: string; at?: string }): AgentEvent {
  const at = input.at ?? new Date().toISOString();
  return {
    ...input,
    at,
    eventId: input.eventId ?? `event_${crypto.createHash("sha256").update(`${input.sessionId}:${input.type}:${input.entityId ?? ""}:${at}`).digest("hex").slice(0, 20)}`,
  };
}

function eventBelongsToTask(event: AgentEvent, task: TaskLedger["tasks"][number], tasks: TaskLedger["tasks"]): boolean {
  if (event.taskId) return task.taskId === event.taskId;

  if (event.entityId) {
    const entityOwners = tasks.filter((candidate) => Object.values(candidate.engineRefs).includes(event.entityId));
    if (entityOwners.length > 0) return entityOwners.some((candidate) => candidate.taskId === task.taskId);
  }

  // Direct operator actions are activity-feed evidence, not an implicit
  // instruction to advance whichever unrelated AI task happens to be active.
  if (event.source === "operator") return false;

  const latestActive = [...tasks].reverse().find((candidate) => !TERMINAL_TASK_STATES.has(candidate.state));
  if (!latestActive || latestActive.taskId !== task.taskId) return false;
  const eventAt = Date.parse(event.at);
  const taskCreatedAt = Date.parse(task.createdAt);
  // Unlinked legacy/tool events may be attributed to the current task only
  // after it exists. This prevents replaying an earlier task's event history
  // into a later active task after a process restart.
  return Number.isFinite(eventAt) && Number.isFinite(taskCreatedAt) && eventAt >= taskCreatedAt;
}

/** Persist a directly operated Paper transition into the caller's existing,
 * owner-scoped AI activity feed. A missing/stale conversation is intentionally
 * a no-op: activity logging must not become a Paper authorization dependency. */
export function recordOperatorPaperLifecycleEvent(input: {
  agentSessionId: string | null | undefined;
  ownerUserId: string;
  paperSession: { id: string; status: string; version: number };
  operation: "prepare" | "start" | "approve" | "pause" | "resume" | "stop";
  idempotencyKey?: string | null;
}): "recorded" | "already_recorded" | "not_linked" | "failed" {
  const typeByStatus: Record<string, AgentEventType | undefined> = {
    pending_approval: "paper.prepared",
    ready: "paper.prepared",
    active: "paper.activated",
    paused: "paper.paused",
    risk_halted: "paper.risk_halted",
    stopped: "paper.stopped",
    failed: "paper.failed",
  };
  const type = typeByStatus[input.paperSession.status];
  if (!input.agentSessionId?.trim() || !input.ownerUserId.trim() || !type ||
      !Number.isSafeInteger(input.paperSession.version) || input.paperSession.version < 0) {
    return "not_linked";
  }
  let sessionId: string;
  try {
    sessionId = resolveOwnedAgentSessionId(input.agentSessionId, input.ownerUserId);
  } catch {
    return "not_linked";
  }
  try {
    if (!loadSessionRecord(sessionId)) return "not_linked";
  } catch {
    return "failed";
  }

  const operationIdentity = input.idempotencyKey?.trim().slice(0, 256) ||
    `${input.paperSession.version}:${input.paperSession.status}`;
  const eventId = `operator_paper_${crypto.createHash("sha256")
    .update(`${sessionId}:${input.paperSession.id}:${input.operation}:${operationIdentity}`)
    .digest("hex").slice(0, 24)}`;
  const event = createAgentEvent({
    eventId,
    type,
    sessionId,
    entityId: input.paperSession.id,
    taskId: null,
    source: "operator",
    payload: { status: input.paperSession.status },
  });
  try {
    return applyAgentEvent(event).applied ? "recorded" : "already_recorded";
  } catch {
    // applyAgentEvent may fail after the append (for example, while updating a
    // task projection). Distinguish that recoverable projection failure from
    // an event that was never made durable.
    try {
      if (readAgentEventLog(sessionId).events.some((item) => item.eventId === eventId)) {
        return "recorded";
      }
    } catch {
      // The event store itself is unavailable; the caller must surface retry.
    }
    return "failed";
  }
}

export function applyAgentEvent(event: AgentEvent): { applied: boolean } {
  const persisted = appendAgentEvent(event);
  if (!persisted.appended) return { applied: false };
  mutateTaskLedger(event.sessionId, (ledger) => ({
    ...ledger,
    tasks: ledger.tasks.map((task) => {
      return eventBelongsToTask(event, task, ledger.tasks) ? reduceTaskWithEvent(task, event) : task;
    }),
  }));
  reflectOnTerminalEvent(event);
  return { applied: true };
}

function lifecycleType(toolId: string, result: ToolResult): AgentEventType | null {
  const resultData = result.data && typeof result.data === "object" && !Array.isArray(result.data)
    ? result.data as Record<string, unknown>
    : null;
  if (toolId === "search.create") return result.ok ? "search.created" : "search.failed";
  if (toolId === "search.start") return result.ok ? "search.started" : "search.failed";
  if (toolId === "search.pause") {
    if (!result.ok) return "search.failed";
    return resultData?.status === "paused" ? "search.paused" : "search.progress";
  }
  if (toolId === "search.cancel") {
    if (!result.ok) return "search.failed";
    return resultData?.status === "cancelled" ? "search.cancelled" : "search.progress";
  }
  if (toolId === "backtest.run") return result.ok ? "backtest.completed" : "backtest.failed";
  if (toolId === "paper.prepare") return result.ok ? "paper.prepared" : "paper.failed";
  if (toolId === "paper.approve_start" || toolId === "paper.resume") return result.ok ? "paper.activated" : "paper.failed";
  if (toolId === "paper.pause") return result.ok ? "paper.paused" : "paper.failed";
  if (toolId === "paper.stop") return result.ok ? "paper.stopped" : "paper.failed";
  if (toolId === "results.promote") return result.ok ? "strategy.promoted" : "tool.failed";
  if (toolId === "strategy.rename") return result.ok ? "strategy.renamed" : "tool.failed";
  if (toolId === "strategy.archive") return result.ok ? "strategy.archived" : "tool.failed";
  if (toolId === "strategy.restore") return result.ok ? "strategy.restored" : "tool.failed";
  if (toolId === "strategy.delete") return result.ok ? "strategy.deleted" : "tool.failed";
  return null;
}

export function recordToolResultLifecycle(input: {
  sessionId: string | null;
  stepId: string;
  toolId: string;
  result: ToolResult;
}): void {
  if (!input.sessionId) return;
  const type = lifecycleType(input.toolId, input.result);
  if (!type) return;
  const data = input.result.data as Record<string, unknown> | null;
  const entityId = data && typeof data === "object"
    ? [data.jobId, data.runId, data.sessionId, data.strategyId].find((value) => typeof value === "string") as string | undefined
    : undefined;
  try {
    applyAgentEvent(createAgentEvent({
      eventId: `event_${crypto.createHash("sha256").update(`${input.sessionId}:${input.stepId}:${input.toolId}:${entityId ?? "none"}:${input.result.status}`).digest("hex").slice(0, 20)}`,
      type,
      sessionId: input.sessionId,
      entityId: entityId ?? null,
      taskId: null,
      source: "tool",
      payload: { stepId: input.stepId, toolId: input.toolId, ok: input.result.ok },
    }));
    if (type === "search.started" && entityId && process.env.NODE_ENV !== "test") {
      void import("./boundedLifecycleWatcher").then(async ({ startBoundedSearchLifecycleWatcher }) => {
        const { waitForSearchJobExecution } = await import("@/src/lib/rextora/strategySearch/jobExecutionRegistry");
        startBoundedSearchLifecycleWatcher({
          sessionId: input.sessionId!,
          jobId: entityId,
          waitForCompletion: waitForSearchJobExecution(entityId),
          readStatus: async () => {
            const { getStrategySearchJobApi } = await import("@/src/lib/rextora/strategySearch/jobApiService");
            const job = getStrategySearchJobApi(entityId);
            return {
              status: job.status,
              progress: job.checkpoint?.completedIterations ?? null,
            };
          },
        });
      });
    }
  } catch {
    // Lifecycle observation must never break an otherwise valid tool result.
  }
}

export function recordToolStartLifecycle(input: {
  sessionId: string | null;
  toolId: string;
  approvalId: string | null;
  idempotencyKey: string | null;
}): void {
  if (!input.sessionId || input.toolId !== "backtest.run") return;
  try {
    const stableExecutionKey = input.idempotencyKey?.trim() || input.approvalId?.trim() || null;
    const eventId = stableExecutionKey
      ? `backtest_started_${crypto.createHash("sha256").update(`${input.sessionId}:${stableExecutionKey}`).digest("hex").slice(0, 24)}`
      : undefined;
    applyAgentEvent(createAgentEvent({
      ...(eventId ? { eventId } : {}),
      type: "backtest.started",
      sessionId: input.sessionId,
      entityId: null,
      taskId: null,
      source: "tool",
      payload: { status: "running" },
    }));
  } catch {
    // Lifecycle observation must never change the established Backtest contract.
  }
}

export function recoverLifecycleFromEvents(sessionId: string): number {
  const ledger = readTaskLedger(sessionId);
  const eventLog = readAgentEventLog(sessionId);
  // A partial log cannot establish a reliable replay order. Preserve the
  // persisted task projection and let authoritative engine stores reconcile it.
  if (eventLog.integrity.status !== "complete") return eventLog.events.length;
  const events = eventLog.events;
  let tasks = ledger.tasks;
  for (const event of events) {
    tasks = tasks.map((task) => {
      return eventBelongsToTask(event, task, tasks) ? reduceTaskWithEvent(task, event) : task;
    });
  }

  const changed = tasks.some((task, index) => {
    const prior = ledger.tasks[index];
    return !prior || task.state !== prior.state ||
      task.updatedAt !== prior.updatedAt ||
      task.engineRefs.searchJobId !== prior.engineRefs.searchJobId ||
      task.engineRefs.backtestRunId !== prior.engineRefs.backtestRunId ||
      task.engineRefs.paperSessionId !== prior.engineRefs.paperSessionId;
  });
  if (changed) {
    mutateTaskLedger(sessionId, (current) => ({
      ...current,
      tasks: tasks.map((task, index) => {
        const prior = current.tasks[index];
        const projectionChanged = !prior || task.state !== prior.state ||
          task.updatedAt !== prior.updatedAt ||
          task.engineRefs.searchJobId !== prior.engineRefs.searchJobId ||
          task.engineRefs.backtestRunId !== prior.engineRefs.backtestRunId ||
          task.engineRefs.paperSessionId !== prior.engineRefs.paperSessionId;
        return projectionChanged && prior
          ? { ...task, revision: prior.revision + 1 }
          : task;
      }),
    }));
  }
  return events.length;
}

export function reconcileAuthoritativeLifecycle(input: {
  sessionId: string;
  source?: AgentEvent["source"];
  search?: Array<{ id: string; status: string; progress?: number; taskId?: string | null }>;
  backtests?: Array<{ id: string; status: string }>;
  paper?: Array<{ id: string; status: string }>;
}): number {
  let applied = 0;
  const emit = (type: AgentEventType, entityId: string, payload: Record<string, unknown>, taskId: string | null = null) => {
    const entityEvents = readAgentEventLog(input.sessionId).events.filter((event) => event.entityId === entityId);
    const latestEvent = entityEvents.at(-1);
    if (latestEvent?.type === type && JSON.stringify(latestEvent.payload) === JSON.stringify(payload)) return;
    const terminalSearchEvents: AgentEventType[] = ["search.completed", "search.failed", "search.cancelled"];
    if (latestEvent && terminalSearchEvents.includes(latestEvent.type) && type.startsWith("search.")) return;
    const result = applyAgentEvent(createAgentEvent({
      eventId: `reconcile_${crypto.createHash("sha256").update(`${latestEvent?.eventId ?? "initial"}:${type}:${entityId}:${JSON.stringify(payload)}`).digest("hex").slice(0, 20)}`,
      type, sessionId: input.sessionId, entityId, taskId, source: input.source ?? "reconciliation", payload,
    }));
    if (result.applied) applied += 1;
  };
  for (const item of input.search ?? []) {
    if (item.status === "queued") {
      // A queued job has been created, but it has not started executing. Keep
      // the task in execution/wait state; search.progress would falsely mark
      // its separate start step complete. Reconstruct a create event only if
      // no lifecycle event for this authoritative job is already persisted.
      const hasPersistedSearchEvent = readAgentEventLog(input.sessionId).events.some((event) =>
        event.entityId === item.id && event.type.startsWith("search."),
      );
      if (!hasPersistedSearchEvent) {
        emit("search.created", item.id, { status: item.status, progress: item.progress ?? null }, item.taskId ?? null);
      }
      continue;
    }
    const linkedTask = item.taskId
      ? readTaskLedger(input.sessionId).tasks.find((task) => task.taskId === item.taskId)
      : null;
    const type: AgentEventType = item.status === "completed" ? "search.completed" : item.status === "failed" ? "search.failed" : item.status === "cancelled" ? "search.cancelled" : item.status === "paused" ? "search.paused" : item.status === "interrupted" ? "search.interrupted" : item.status === "running" && (linkedTask?.state === "paused" || linkedTask?.state === "interrupted") ? "search.started" : "search.progress";
    const terminalStateAlreadyReflected = linkedTask?.engineRefs.searchJobId === item.id && (
      (item.status === "completed" && linkedTask.state === "analyzing") ||
      (item.status === "failed" && linkedTask.state === "failed") ||
      (item.status === "cancelled" && linkedTask.state === "cancelled")
    );
    if (terminalStateAlreadyReflected) continue;
    emit(type, item.id, { status: item.status, progress: item.progress ?? null }, item.taskId ?? null);
  }
  for (const item of input.backtests ?? []) {
    const type: AgentEventType = item.status === "completed" ? "backtest.completed"
      : item.status === "failed" ? "backtest.failed"
        : item.status === "cancelled" ? "backtest.cancelled"
          : "backtest.started";
    emit(type, item.id, { status: item.status });
  }
  for (const item of input.paper ?? []) {
    const type: AgentEventType = item.status === "active" ? "paper.activated" : item.status === "paused" ? "paper.paused" : item.status === "risk_halted" ? "paper.risk_halted" : item.status === "stopped" ? "paper.stopped" : item.status === "failed" ? "paper.failed" : "paper.prepared";
    emit(type, item.id, { status: item.status });
  }
  return applied;
}
