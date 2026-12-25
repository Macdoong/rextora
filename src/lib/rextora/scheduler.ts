import { registerRuntimeObservationReader } from "./runtimeObservability";
import { admitAndTrackExecution, trackMaintenanceSafeWork } from "./runtimeMaintenanceGate";
import { claimBusinessExecutionIdentity } from "./runtimeBusinessDedup";

export const PAPER_SCAN_TASK_ID = "rextora-scan-loop";

type ScheduledTask = {
  id: string;
  intervalMs: number;
  fn: () => void | Promise<void>;
  timer?: ReturnType<typeof setInterval>;
};

type SchedulerGlobal = typeof globalThis & {
  __rextoraSchedulerTasks?: Map<string, ScheduledTask>;
};

const schedulerGlobal = globalThis as SchedulerGlobal;
const tasks = (schedulerGlobal.__rextoraSchedulerTasks ??= new Map<string, ScheduledTask>());

registerRuntimeObservationReader(
  "scheduler",
  () => ({ scheduledTaskCount: schedulerGlobal.__rextoraSchedulerTasks?.size ?? 0 }),
  { instanceKey: Symbol.for("rextora.owner.scheduler.global") },
);

export function scheduleInterval(
  id: string,
  intervalMs: number,
  fn: () => void | Promise<void>,
  options?: { protective?: boolean },
): void {
  cancelScheduledTask(id);
  const task: ScheduledTask = { id, intervalMs, fn };
  task.timer = setInterval(() => {
    if (options?.protective) {
      const safeWork = trackMaintenanceSafeWork("scheduler-protective", id);
      void Promise.resolve(fn()).finally(() => safeWork.finish());
      return;
    }
    const admitted = admitAndTrackExecution("scheduler", id);
    if (!admitted.allowed) return;
    void Promise.resolve(fn()).finally(() => admitted.finish());
  }, intervalMs);
  tasks.set(id, task);
}

export function cancelScheduledTask(id: string): void {
  const task = tasks.get(id);
  if (task?.timer) clearInterval(task.timer);
  tasks.delete(id);
}

export function cancelAllScheduledTasks(): void {
  for (const id of tasks.keys()) cancelScheduledTask(id);
}

export function listScheduledTasks(): string[] {
  return Array.from(tasks.keys());
}

/** Count only; unlike listScheduledTasks this does not reveal task identifiers. */
export function getScheduledTaskCount(): number {
  return tasks.size;
}

export function hasScheduledTask(id: string): boolean {
  return tasks.has(id);
}

/**
 * Run one non-protective scheduled occurrence across processes at most once.
 * Protective tasks (`options.protective === true`) intentionally bypass dedup.
 */
export async function runScheduledOccurrenceOnce(input: {
  taskId: string;
  occurrenceKey: string;
  ownerScope?: string;
  protective?: boolean;
  requestId?: string;
  fn: () => void | Promise<void>;
}): Promise<{ executed: boolean; reason: "EXECUTED" | "BLOCKED_MAINTENANCE" | "DUPLICATE_OCCURRENCE" | "PREVIOUS_INTERRUPTED" | "DEDUP_STORE_UNAVAILABLE" }> {
  if (input.protective) {
    const safeWork = trackMaintenanceSafeWork("scheduler-protective", input.taskId);
    try {
      await input.fn();
      return { executed: true, reason: "EXECUTED" };
    } finally {
      safeWork.finish();
    }
  }

  const admitted = admitAndTrackExecution("scheduler", input.taskId);
  if (!admitted.allowed) {
    return { executed: false, reason: "BLOCKED_MAINTENANCE" };
  }
  try {
    const claim = claimBusinessExecutionIdentity({
      domain: "scheduler-occurrence",
      ownerScope: input.ownerScope ?? "system",
      businessKey: `${input.taskId}:${input.occurrenceKey}`,
      requestId: input.requestId,
    });
    if (!claim.allowed) {
      return {
        executed: false,
        reason:
          claim.reason === "PREVIOUS_INTERRUPTED"
            ? "PREVIOUS_INTERRUPTED"
            : claim.reason === "DEDUP_STORE_UNAVAILABLE"
              ? "DEDUP_STORE_UNAVAILABLE"
              : "DUPLICATE_OCCURRENCE",
      };
    }
    try {
      await input.fn();
      claim.finish("completed");
      return { executed: true, reason: "EXECUTED" };
    } catch (err) {
      claim.finish("failed", err instanceof Error ? err.name : "ERROR");
      throw err;
    }
  } finally {
    admitted.finish();
  }
}
