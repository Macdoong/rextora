import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { approvePlanV2, createPlanV2 } from "../src/lib/rextora/agent/v2/planner";
import { createTaskFromPlan } from "../src/lib/rextora/agent/v2/orchestration";
import { applyAgentEvent, createAgentEvent, recoverLifecycleFromEvents } from "../src/lib/rextora/agent/v2/lifecycle";
import { mutateTaskLedger, readTaskLedger } from "../src/lib/rextora/agent/v2/tasks/taskStore";

const sessionId = "agent_lifecycleownershiptest";
const environmentKeys = [
  "REXTORA_AGENT_TASKS_DIR",
  "REXTORA_AGENT_EVENTS_DIR",
  "REXTORA_DATA_DIR",
] as const;
const previousEnvironment = new Map<string, string | undefined>();
let root = "";

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-lifecycle-owner-"));
  for (const key of environmentKeys) previousEnvironment.set(key, process.env[key]);
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "tasks");
  process.env.REXTORA_AGENT_EVENTS_DIR = path.join(root, "events");
  process.env.REXTORA_DATA_DIR = path.join(root, "data");
});

afterEach(() => {
  for (const key of environmentKeys) {
    const value = previousEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnvironment.clear();
  fs.rmSync(root, { recursive: true, force: true });
});

function createSearchTask(idempotencyKey: string) {
  const plan = approvePlanV2(createPlanV2({
    sessionId,
    goal: "격리된 Search 작업",
    steps: [{
      stepId: "create",
      toolId: "search.create",
      arguments: {},
      dependsOn: [],
      requiresApproval: true,
    }],
  }));
  return createTaskFromPlan(plan, idempotencyKey).task;
}

describe("Agent V2 lifecycle event ownership", () => {
  it("does not replay a prior task's unlinked engine events into a later active task", () => {
    const priorTask = createSearchTask("prior-search-task");
    for (const type of ["search.started", "search.completed"] as const) {
      applyAgentEvent(createAgentEvent({
        type,
        sessionId,
        entityId: "search_prior_task",
        taskId: null,
        source: "tool",
        payload: { status: type === "search.started" ? "running" : "completed" },
      }));
    }
    mutateTaskLedger(sessionId, (ledger) => ({
      ...ledger,
      tasks: ledger.tasks.map((task) => task.taskId === priorTask.taskId
        ? { ...task, state: "completed" as const }
        : task),
    }));

    const currentTask = createSearchTask("current-search-task");
    expect(readTaskLedger(sessionId).tasks.find((task) => task.taskId === currentTask.taskId)).toMatchObject({
      state: "executing",
      engineRefs: { searchJobId: null, backtestRunId: null, paperSessionId: null },
    });

    recoverLifecycleFromEvents(sessionId);

    expect(readTaskLedger(sessionId).tasks.find((task) => task.taskId === currentTask.taskId)).toMatchObject({
      state: "executing",
      engineRefs: { searchJobId: null, backtestRunId: null, paperSessionId: null },
    });
  });
});
