import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { mutateTaskLedger, readTaskLedger, writeTaskLedger } from "../src/lib/rextora/agent/v2/tasks/taskStore";
import type { EmployeeTask, TaskLedger } from "../src/lib/rextora/agent/v2/tasks/taskTypes";

const childMode = process.env.REXTORA_AGENT_TASK_CHILD === "1";
const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("cross-process Agent task-ledger writes", () => {
  if (childMode) {
    it("child mutator", async () => {
      const sessionId = process.env.REXTORA_AGENT_TASK_SESSION;
      const barrier = process.env.REXTORA_AGENT_TASK_BARRIER;
      const worker = process.env.REXTORA_AGENT_TASK_WORKER;
      if (!sessionId || !barrier || !worker) throw new Error("Agent task writer fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Agent task write barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      for (let index = 0; index < 8; index += 1) {
        const now = new Date().toISOString();
        const task: EmployeeTask = {
          taskId: `${worker}-${index}`,
          sessionId,
          planId: `plan-${worker}-${index}`,
          planHash: `hash-${worker}-${index}`,
          revision: 1,
          state: "awaiting_approval",
          writeTask: true,
          steps: [],
          engineRefs: { searchJobId: null, backtestRunId: null, paperSessionId: null },
          idempotencyKey: `${worker}-${index}`,
          createdAt: now,
          updatedAt: now,
        };
        mutateTaskLedger(sessionId, (ledger) => ({
          ...ledger,
          tasks: [...ledger.tasks, task],
        }));
      }
    });
  } else {
    it("retains every task added by concurrent worker processes", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-task-concurrency-"));
      roots.push(root);
      const tasksRoot = path.join(root, "tasks");
      const sessionsRoot = path.join(root, "sessions");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(tasksRoot, { recursive: true });
      fs.mkdirSync(sessionsRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });

      const sessionId = "agent_taskrace0001";
      const workerCount = 8;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `worker-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/AgentTaskStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child mutator"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_AGENT_TASKS_DIR: tasksRoot,
              REXTORA_AGENT_SESSIONS_DIR: sessionsRoot,
              REXTORA_AGENT_TASK_CHILD: "1",
              REXTORA_AGENT_TASK_SESSION: sessionId,
              REXTORA_AGENT_TASK_BARRIER: barrier,
              REXTORA_AGENT_TASK_WORKER: worker,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        );
      });
      const output: string[] = [];
      for (const child of children) {
        child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      }
      const readyDeadline = Date.now() + 30_000;
      while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
        if (Date.now() >= readyDeadline) {
          for (const child of children) child.kill();
          throw new Error(`Agent task workers did not reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

      const ledgerPath = path.join(tasksRoot, `${sessionId}.json`);
      const ledger = JSON.parse(fs.readFileSync(ledgerPath, "utf8")) as {
        revision: number;
        tasks: EmployeeTask[];
      };
      expect(ledger.tasks).toHaveLength(workerCount * 8);
      expect(ledger.revision).toBe(workerCount * 8);
      expect(new Set(ledger.tasks.map((task) => task.taskId)).size).toBe(workerCount * 8);
      expect(fs.existsSync(path.join(sessionsRoot, `${sessionId}.write-lock`))).toBe(false);
      expect(fs.existsSync(path.join(sessionsRoot, `${sessionId}.write-lock.recovery`))).toBe(false);
    }, 60_000);
  }
});

describe("Agent task-ledger corruption preservation", () => {
  const priorTasksRoot = process.env.REXTORA_AGENT_TASKS_DIR;
  const priorSessionsRoot = process.env.REXTORA_AGENT_SESSIONS_DIR;

  afterEach(() => {
    if (priorTasksRoot === undefined) delete process.env.REXTORA_AGENT_TASKS_DIR;
    else process.env.REXTORA_AGENT_TASKS_DIR = priorTasksRoot;
    if (priorSessionsRoot === undefined) delete process.env.REXTORA_AGENT_SESSIONS_DIR;
    else process.env.REXTORA_AGENT_SESSIONS_DIR = priorSessionsRoot;
  });

  it.each([
    ["malformed JSON", "{\"sessionId\":"],
    ["wrong session identity", JSON.stringify({ sessionId: "agent_someoneelse01", revision: 0, tasks: [] })],
    ["structurally invalid task", JSON.stringify({ sessionId: "agent_taskcorrupt01", revision: 0, tasks: [{ taskId: "partial" }] })],
  ])("does not replace a %s ledger with an empty ledger on mutation", (_label, contents) => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-task-corrupt-"));
    roots.push(root);
    const tasksRoot = path.join(root, "tasks");
    process.env.REXTORA_AGENT_TASKS_DIR = tasksRoot;
    process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "sessions");
    fs.mkdirSync(tasksRoot, { recursive: true });

    const sessionId = "agent_taskcorrupt01";
    const file = path.join(tasksRoot, `${sessionId}.json`);
    fs.writeFileSync(file, contents, "utf8");

    expect(() => readTaskLedger(sessionId)).toThrow("AGENT_TASK_LEDGER_CORRUPT");
    expect(() => mutateTaskLedger(sessionId, (ledger) => ledger)).toThrow("AGENT_TASK_LEDGER_CORRUPT");
    expect(fs.readFileSync(file, "utf8")).toBe(contents);
  });

  it("rejects a structurally invalid next ledger before replacing the valid stored ledger", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-task-invalid-write-"));
    roots.push(root);
    const tasksRoot = path.join(root, "tasks");
    process.env.REXTORA_AGENT_TASKS_DIR = tasksRoot;
    process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "sessions");
    const sessionId = "agent_taskinvalidwrite01";
    const initial = writeTaskLedger({ sessionId, revision: 0, tasks: [] }, 0);
    const file = path.join(tasksRoot, `${sessionId}.json`);
    const before = fs.readFileSync(file, "utf8");
    const invalid = {
      ...initial,
      tasks: [{ taskId: "partial", sessionId }],
    } as unknown as TaskLedger;

    expect(() => writeTaskLedger(invalid, initial.revision)).toThrow("AGENT_TASK_LEDGER_INVALID_WRITE");
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(readTaskLedger(sessionId)).toEqual(initial);
  });
});
