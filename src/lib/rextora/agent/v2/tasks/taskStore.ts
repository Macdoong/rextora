import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "@/src/lib/rextora/storage/runtimePaths";
import { recoverAtomicJsonFile, writeAtomicJsonFile } from "@/src/lib/rextora/storage/atomicJsonWrite";
import { sanitizeSessionId, withAgentSessionWriteLock } from "../session/sessionPersistence";
import type { EmployeeTask, EmployeeTaskState, EmployeeTaskStep, TaskLedger } from "./taskTypes";

const TASK_STATES = new Set<EmployeeTaskState>([
  "idle", "planning", "awaiting_approval", "executing", "monitoring", "paused",
  "needs_attention", "interrupted", "outcome_unknown", "analyzing", "completed", "cancelled", "failed",
]);
const STEP_STATES = new Set<EmployeeTaskStep["status"]>([
  "pending", "executing", "completed", "cancelled", "failed",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isTaskStep(value: unknown): value is EmployeeTaskStep {
  if (!isRecord(value) || !isRecord(value.arguments)) return false;
  return typeof value.stepId === "string" &&
    typeof value.toolId === "string" &&
    Array.isArray(value.dependsOn) && value.dependsOn.every((item) => typeof item === "string") &&
    typeof value.status === "string" && STEP_STATES.has(value.status as EmployeeTaskStep["status"]) &&
    (value.resultRef === null || typeof value.resultRef === "string");
}

function isEmployeeTask(value: unknown, sessionId: string): value is EmployeeTask {
  if (!isRecord(value) || !isRecord(value.engineRefs)) return false;
  const engineRefs = value.engineRefs;
  return typeof value.taskId === "string" && value.taskId.length > 0 &&
    value.sessionId === sessionId &&
    typeof value.planId === "string" && typeof value.planHash === "string" &&
    Number.isSafeInteger(value.revision) && Number(value.revision) >= 0 &&
    typeof value.state === "string" && TASK_STATES.has(value.state as EmployeeTaskState) &&
    typeof value.writeTask === "boolean" &&
    Array.isArray(value.steps) && value.steps.every(isTaskStep) &&
    ["searchJobId", "backtestRunId", "paperSessionId"].every((key) =>
      engineRefs[key] === null || typeof engineRefs[key] === "string") &&
    typeof value.idempotencyKey === "string" &&
    typeof value.createdAt === "string" && typeof value.updatedAt === "string";
}

function isTaskLedger(value: unknown, sessionId: string): value is TaskLedger {
  return isRecord(value) && value.sessionId === sessionId &&
    Number.isSafeInteger(value.revision) && Number(value.revision) >= 0 &&
    Array.isArray(value.tasks) && value.tasks.every((task) => isEmployeeTask(task, sessionId));
}

export function taskStoreRoot(): string {
  const override = process.env.REXTORA_AGENT_TASKS_DIR?.trim();
  return override ? path.resolve(override) : path.join(rextoraDataRoot(), "agent-tasks");
}

function ledgerPath(sessionId: string): string {
  return path.join(taskStoreRoot(), `${sanitizeSessionId(sessionId)}.json`);
}

export function readTaskLedger(sessionId: string): TaskLedger {
  const id = sanitizeSessionId(sessionId);
  return withAgentSessionWriteLock(id, () => {
    const file = ledgerPath(id);
    recoverAtomicJsonFile(file);
    if (!fs.existsSync(file)) return { sessionId: id, revision: 0, tasks: [] };

    let parsed: unknown;
    try {
      parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      throw new Error(code === "ENOENT" ? "AGENT_TASK_LEDGER_READ_FAILED" : "AGENT_TASK_LEDGER_CORRUPT");
    }
    if (!isTaskLedger(parsed, id)) throw new Error("AGENT_TASK_LEDGER_CORRUPT");
    return parsed;
  }, taskStoreRoot());
}

export function writeTaskLedger(
  next: TaskLedger,
  expectedRevision: number,
): TaskLedger {
  const sessionId = sanitizeSessionId(next.sessionId);
  return withAgentSessionWriteLock(sessionId, () => {
    const current = readTaskLedger(sessionId);
    if (current.revision !== expectedRevision) throw new Error("STALE_TASK_LEDGER");
    const saved = { ...next, sessionId, revision: expectedRevision + 1 };
    if (!isTaskLedger(saved, sessionId)) throw new Error("AGENT_TASK_LEDGER_INVALID_WRITE");
    const file = ledgerPath(sessionId);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    writeAtomicJsonFile(file, JSON.stringify(saved, null, 2));
    return saved;
  }, taskStoreRoot());
}

export function mutateTaskLedger(
  sessionId: string,
  mutate: (ledger: TaskLedger) => TaskLedger,
): TaskLedger {
  const id = sanitizeSessionId(sessionId);
  return withAgentSessionWriteLock(id, () => {
    const current = readTaskLedger(id);
    return writeTaskLedger(mutate(current), current.revision);
  }, taskStoreRoot());
}
