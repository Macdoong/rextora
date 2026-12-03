import { spawn, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, test, vi } from "vitest";
import { approvePlanV2, createPlanV2 } from "../src/lib/rextora/agent/v2/planner";
import { createTaskFromPlan } from "../src/lib/rextora/agent/v2/orchestration/taskOrchestrator";
import { readTaskLedger, writeTaskLedger } from "../src/lib/rextora/agent/v2/tasks";

const childMode = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_CHILD === "1";
const workerName = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_WORKER;

async function waitForPath(target: string, timeoutMs = 20_000): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (fs.existsSync(target)) return;
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  throw new Error(`Timed out waiting for ${path.basename(target)}.`);
}

if (childMode) {
  test("child races an exact idempotent task creation", async () => {
    const root = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_ROOT;
    const sessionId = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_SESSION;
    const planPath = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_PLAN;
    if (!root || !sessionId || !planPath || !workerName) {
      throw new Error("Agent task idempotency child fixture is incomplete.");
    }
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8")) as Parameters<typeof createTaskFromPlan>[0];
    const readyPath = path.join(root, `ready-${workerName}`);
    const releasePath = path.join(root, "release");
    fs.writeFileSync(readyPath, "ready");
    await waitForPath(releasePath);

    const result = createTaskFromPlan(plan, "concurrent-exact-task-key");
    fs.writeFileSync(path.join(root, `result-${workerName}.json`), JSON.stringify({
      taskId: result.task.taskId,
      replayed: result.replayed,
    }));
  });

  test("child races a different plan under the same task idempotency key", async () => {
    const root = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_ROOT;
    const sessionId = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_SESSION;
    const planPath = workerName
      ? process.env[`REXTORA_AGENT_TASK_IDEMPOTENCY_PLAN_${workerName.toUpperCase()}`]
      : undefined;
    if (!root || !sessionId || !planPath || !workerName) {
      throw new Error("Agent changed-plan idempotency child fixture is incomplete.");
    }
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8")) as Parameters<typeof createTaskFromPlan>[0];
    const readyPath = path.join(root, `changed-ready-${workerName}`);
    const releasePath = path.join(root, "changed-release");
    fs.writeFileSync(readyPath, "ready");
    await waitForPath(releasePath);

    try {
      const result = createTaskFromPlan(plan, "concurrent-changed-task-key");
      fs.writeFileSync(path.join(root, `changed-result-${workerName}.json`), JSON.stringify({
        status: result.replayed ? "replayed" : "created",
        taskId: result.task.taskId,
        planId: result.task.planId,
        planHash: result.task.planHash,
      }));
    } catch (error) {
      fs.writeFileSync(path.join(root, `changed-result-${workerName}.json`), JSON.stringify({
        status: "rejected",
        error: error instanceof Error ? error.message : String(error),
      }));
    }
  });

  test("child crashes after task-ledger atomic rename", () => {
    const root = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_ROOT;
    const sessionId = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_SESSION;
    const planPath = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_PLAN;
    if (!root || !sessionId || !planPath || process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_CRASH !== "1") {
      throw new Error("Agent task crash-recovery child fixture is incomplete.");
    }
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8")) as Parameters<typeof createTaskFromPlan>[0];
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      const result = originalRename(oldPath, newPath);
      if (path.basename(target) === `${sessionId}.json`) process.reallyExit(86);
      return result;
    });
    createTaskFromPlan(plan, "crash-after-commit-key");
    throw new Error("Expected injected process loss after durable task-ledger rename.");
  });

  test("child crashes after moving the prior ledger to backup", () => {
    const root = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_ROOT;
    const sessionId = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_SESSION;
    const planPath = process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_PLAN;
    if (!root || !sessionId || !planPath || process.env.REXTORA_AGENT_TASK_IDEMPOTENCY_BACKUP_CRASH !== "1") {
      throw new Error("Agent task backup-recovery child fixture is incomplete.");
    }
    const plan = JSON.parse(fs.readFileSync(planPath, "utf8")) as Parameters<typeof createTaskFromPlan>[0];
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      const target = String(newPath);
      const result = originalRename(oldPath, newPath);
      if (path.basename(target) === `${sessionId}.json.bak`) process.reallyExit(86);
      return result;
    });
    createTaskFromPlan(plan, "backup-rotation-retry-key");
    throw new Error("Expected process loss after moving the previous task ledger to backup.");
  });
} else {
  test("two OS processes converge on one exact task for the same idempotency key", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-task-idempotency-"));
    const sessionId = "agent_taskidemprocess01";
    const planPath = path.join(root, "approved-plan.json");
    const taskRoot = path.join(root, "tasks");
    const previousTaskRoot = process.env.REXTORA_AGENT_TASKS_DIR;
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "격리된 작업 멱등성 검증",
      steps: [{
        stepId: "search-create",
        toolId: "search.create",
        arguments: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
        dependsOn: [],
        requiresApproval: true,
      }],
    }));
    fs.writeFileSync(planPath, JSON.stringify(plan));

    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const childProcesses = ["a", "b"].map((name) => spawn(process.execPath, [
      vitestBin,
      "run",
      "tests/agentTaskIdempotencyProcessConcurrency.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child races an exact idempotent task creation",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_DATA_DIR: root,
        REXTORA_AGENT_TASKS_DIR: taskRoot,
        REXTORA_AGENT_TASK_IDEMPOTENCY_CHILD: "1",
        REXTORA_AGENT_TASK_IDEMPOTENCY_ROOT: root,
        REXTORA_AGENT_TASK_IDEMPOTENCY_SESSION: sessionId,
        REXTORA_AGENT_TASK_IDEMPOTENCY_PLAN: planPath,
        REXTORA_AGENT_TASK_IDEMPOTENCY_WORKER: name,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }));
    const completionPromises = childProcesses.map((child) => new Promise<{ code: number | null; output: string }>((resolve) => {
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
      child.on("error", (error) => resolve({ code: -1, output: `${output}\n${error.message}` }));
      child.on("close", (code) => resolve({ code, output }));
    }));

    try {
      await Promise.all(["a", "b"].map((name) => waitForPath(path.join(root, `ready-${name}`))));
      fs.writeFileSync(path.join(root, "release"), "go");
      const results = await Promise.all(completionPromises);

      expect(results.map((result) => result.code), results.map((result) => result.output).join("\n")).toEqual([0, 0]);
      const childResults = ["a", "b"].map((name) => JSON.parse(
        fs.readFileSync(path.join(root, `result-${name}.json`), "utf8"),
      ) as { taskId: string; replayed: boolean });
      expect(new Set(childResults.map((result) => result.taskId)).size).toBe(1);
      expect(childResults.map((result) => result.replayed).sort()).toEqual([false, true]);

      process.env.REXTORA_AGENT_TASKS_DIR = taskRoot;
      const persisted = readTaskLedger(sessionId);
      expect(persisted.tasks).toHaveLength(1);
      expect(persisted.tasks[0]).toMatchObject({
        planId: plan.planId,
        planHash: plan.meaningfulHash,
        idempotencyKey: "concurrent-exact-task-key",
      });
    } finally {
      for (const child of childProcesses) {
        if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
      }
      if (previousTaskRoot === undefined) delete process.env.REXTORA_AGENT_TASKS_DIR;
      else process.env.REXTORA_AGENT_TASKS_DIR = previousTaskRoot;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test("two OS processes reject changed approved plans sharing one task idempotency key", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-task-changed-idempotency-"));
    const sessionId = "agent_taskidemchanged01";
    const planPaths = [path.join(root, "approved-plan-a.json"), path.join(root, "approved-plan-b.json")];
    const taskRoot = path.join(root, "tasks");
    const previousTaskRoot = process.env.REXTORA_AGENT_TASKS_DIR;
    const plans = ["BTCUSDT", "ETHUSDT"].map((symbol) => approvePlanV2(createPlanV2({
      sessionId,
      goal: `격리된 ${symbol} 계획 멱등성 충돌 검증`,
      parameters: { timeframe: "15m", symbols: [symbol] },
      steps: [{
        stepId: "search-create",
        toolId: "search.create",
        arguments: { createBody: { symbols: [symbol], timeframe: "15m" } },
        dependsOn: [],
        requiresApproval: true,
      }],
    })));
    expect(plans[0]?.planId).not.toBe(plans[1]?.planId);
    expect(plans[0]?.meaningfulHash).not.toBe(plans[1]?.meaningfulHash);
    plans.forEach((plan, index) => fs.writeFileSync(planPaths[index]!, JSON.stringify(plan)));

    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const childProcesses = ["a", "b"].map((name) => spawn(process.execPath, [
      vitestBin,
      "run",
      "tests/agentTaskIdempotencyProcessConcurrency.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child races a different plan under the same task idempotency key",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_DATA_DIR: root,
        REXTORA_AGENT_TASKS_DIR: taskRoot,
        REXTORA_AGENT_TASK_IDEMPOTENCY_CHILD: "1",
        REXTORA_AGENT_TASK_IDEMPOTENCY_ROOT: root,
        REXTORA_AGENT_TASK_IDEMPOTENCY_SESSION: sessionId,
        REXTORA_AGENT_TASK_IDEMPOTENCY_PLAN_A: planPaths[0],
        REXTORA_AGENT_TASK_IDEMPOTENCY_PLAN_B: planPaths[1],
        REXTORA_AGENT_TASK_IDEMPOTENCY_WORKER: name,
      },
      stdio: ["ignore", "pipe", "pipe"],
    }));
    const completionPromises = childProcesses.map((child) => new Promise<{ code: number | null; output: string }>((resolve) => {
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });
      child.on("error", (error) => resolve({ code: -1, output: `${output}\n${error.message}` }));
      child.on("close", (code) => resolve({ code, output }));
    }));

    try {
      await Promise.all(["a", "b"].map((name) => waitForPath(path.join(root, `changed-ready-${name}`))));
      fs.writeFileSync(path.join(root, "changed-release"), "go");
      const results = await Promise.all(completionPromises);
      expect(results.map((result) => result.code), results.map((result) => result.output).join("\n"))
        .toEqual([0, 0]);
      const childResults = ["a", "b"].map((name) => JSON.parse(
        fs.readFileSync(path.join(root, `changed-result-${name}.json`), "utf8"),
      ) as { status: string; taskId?: string; planId?: string; planHash?: string; error?: string });
      expect(childResults.filter((result) => result.status === "created")).toHaveLength(1);
      expect(childResults.filter((result) => result.status === "rejected")).toEqual([
        expect.objectContaining({ status: "rejected", error: "TASK_IDEMPOTENCY_CONFLICT" }),
      ]);
      expect(childResults.some((result) => result.status === "replayed")).toBe(false);

      process.env.REXTORA_AGENT_TASKS_DIR = taskRoot;
      const persisted = readTaskLedger(sessionId);
      const created = childResults.find((result) => result.status === "created");
      expect(persisted.tasks).toHaveLength(1);
      expect(persisted.tasks[0]).toMatchObject({
        taskId: created?.taskId,
        planId: created?.planId,
        planHash: created?.planHash,
        idempotencyKey: "concurrent-changed-task-key",
      });
    } finally {
      for (const child of childProcesses) {
        if (child.exitCode === null && !child.killed) child.kill("SIGTERM");
      }
      if (previousTaskRoot === undefined) delete process.env.REXTORA_AGENT_TASKS_DIR;
      else process.env.REXTORA_AGENT_TASKS_DIR = previousTaskRoot;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);

  test("replays the committed task after process loss before the caller receives acknowledgment", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-task-crash-recovery-"));
    const sessionId = "agent_taskidemcrash01";
    const planPath = path.join(root, "approved-plan.json");
    const taskRoot = path.join(root, "tasks");
    const previousTaskRoot = process.env.REXTORA_AGENT_TASKS_DIR;
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "격리된 저장 후 응답 유실 복구",
      steps: [{
        stepId: "search-create",
        toolId: "search.create",
        arguments: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
        dependsOn: [],
        requiresApproval: true,
      }],
    }));
    fs.writeFileSync(planPath, JSON.stringify(plan));
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");

    try {
      const child = spawn(process.execPath, [
        vitestBin,
        "run",
        "tests/agentTaskIdempotencyProcessConcurrency.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child crashes after task-ledger atomic rename",
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_DATA_DIR: root,
          REXTORA_AGENT_TASKS_DIR: taskRoot,
          REXTORA_AGENT_TASK_IDEMPOTENCY_CHILD: "1",
          REXTORA_AGENT_TASK_IDEMPOTENCY_CRASH: "1",
          REXTORA_AGENT_TASK_IDEMPOTENCY_ROOT: root,
          REXTORA_AGENT_TASK_IDEMPOTENCY_SESSION: sessionId,
          REXTORA_AGENT_TASK_IDEMPOTENCY_PLAN: planPath,
        },
        stdio: ["ignore", "pipe", "pipe"],
      });
      let output = "";
      child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); });
      child.stderr.on("data", (chunk: Buffer) => { output += chunk.toString(); });

      return new Promise<void>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => {
          try {
            expect(code, output).toBe(1);
            expect(output).toMatch(/Worker (?:forks|threads) emitted error/);
            process.env.REXTORA_AGENT_TASKS_DIR = taskRoot;
            const persisted = readTaskLedger(sessionId);
            expect(persisted.tasks).toHaveLength(1);
            const replay = createTaskFromPlan(plan, "crash-after-commit-key");
            expect(replay.replayed).toBe(true);
            expect(replay.task.taskId).toBe(persisted.tasks[0]?.taskId);
            expect(readTaskLedger(sessionId).tasks).toHaveLength(1);
            expect(fs.existsSync(path.join(taskRoot, `${sessionId}.write-lock`))).toBe(false);
            resolve();
          } catch (error) {
            reject(error);
          } finally {
            if (previousTaskRoot === undefined) delete process.env.REXTORA_AGENT_TASKS_DIR;
            else process.env.REXTORA_AGENT_TASKS_DIR = previousTaskRoot;
            fs.rmSync(root, { recursive: true, force: true });
          }
        });
      });
    } catch (error) {
      if (previousTaskRoot === undefined) delete process.env.REXTORA_AGENT_TASKS_DIR;
      else process.env.REXTORA_AGENT_TASKS_DIR = previousTaskRoot;
      fs.rmSync(root, { recursive: true, force: true });
      throw error;
    }
  }, 60_000);

  test("restores the prior ledger after process loss during atomic backup rotation", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-task-backup-recovery-"));
    const sessionId = "agent_taskidembackup01";
    const planPath = path.join(root, "approved-plan.json");
    const taskRoot = path.join(root, "tasks");
    const previousTaskRoot = process.env.REXTORA_AGENT_TASKS_DIR;
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "격리된 백업 회전 복구",
      steps: [{
        stepId: "search-create",
        toolId: "search.create",
        arguments: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
        dependsOn: [],
        requiresApproval: true,
      }],
    }));
    fs.writeFileSync(planPath, JSON.stringify(plan));
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");

    try {
      process.env.REXTORA_AGENT_TASKS_DIR = taskRoot;
      writeTaskLedger({ sessionId, revision: 0, tasks: [] }, 0);
      const child = spawnSync(process.execPath, [
        vitestBin,
        "run",
        "tests/agentTaskIdempotencyProcessConcurrency.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "child crashes after moving the prior ledger to backup",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 30_000,
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_DATA_DIR: root,
          REXTORA_AGENT_TASKS_DIR: taskRoot,
          REXTORA_AGENT_TASK_IDEMPOTENCY_CHILD: "1",
          REXTORA_AGENT_TASK_IDEMPOTENCY_BACKUP_CRASH: "1",
          REXTORA_AGENT_TASK_IDEMPOTENCY_ROOT: root,
          REXTORA_AGENT_TASK_IDEMPOTENCY_SESSION: sessionId,
          REXTORA_AGENT_TASK_IDEMPOTENCY_PLAN: planPath,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
      expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

      expect(fs.existsSync(path.join(taskRoot, `${sessionId}.json`))).toBe(false);
      expect(fs.existsSync(path.join(taskRoot, `${sessionId}.json.bak`))).toBe(true);
      const recoveredPrevious = readTaskLedger(sessionId);
      expect(recoveredPrevious).toMatchObject({ sessionId, revision: 1, tasks: [] });
      expect(fs.existsSync(path.join(taskRoot, `${sessionId}.json.tmp`))).toBe(false);
      expect(fs.existsSync(path.join(taskRoot, `${sessionId}.json.bak`))).toBe(false);

      const retried = createTaskFromPlan(plan, "backup-rotation-retry-key");
      expect(retried.replayed).toBe(false);
      expect(readTaskLedger(sessionId).tasks).toHaveLength(1);
    } finally {
      if (previousTaskRoot === undefined) delete process.env.REXTORA_AGENT_TASKS_DIR;
      else process.env.REXTORA_AGENT_TASKS_DIR = previousTaskRoot;
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 60_000);
}
