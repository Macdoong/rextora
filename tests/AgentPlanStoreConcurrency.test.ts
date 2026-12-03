import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import type { PlanV2 } from "../src/lib/rextora/agent/v2/planner/planTypes";

const childMode = process.env.REXTORA_AGENT_PLAN_CHILD === "1";
const roots: string[] = [];

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

function makePlan(sessionId: string, planId: string): PlanV2 {
  const now = new Date().toISOString();
  return {
    schemaVersion: 2,
    planId,
    sessionId,
    revision: 1,
    status: "awaiting_approval",
    goal: `goal ${planId}`,
    parameters: {},
    display: {},
    steps: [],
    meaningfulHash: `hash-${planId}`,
    approvalId: `approval-${planId}`,
    supersedesPlanId: null,
    supersededByPlanId: null,
    createdAt: now,
    updatedAt: now,
  };
}

describe("cross-process Agent plan-ledger writes", () => {
  if (childMode) {
    it("child plan writer", async () => {
      const sessionId = process.env.REXTORA_AGENT_PLAN_SESSION;
      const barrier = process.env.REXTORA_AGENT_PLAN_BARRIER;
      const worker = process.env.REXTORA_AGENT_PLAN_WORKER;
      if (!sessionId || !barrier || !worker) throw new Error("Agent plan worker fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Agent plan write barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      const { savePlanV2 } = await import("../src/lib/rextora/agent/v2/planner/planStore");
      for (let index = 0; index < 6; index += 1) {
        savePlanV2(makePlan(sessionId, `${worker}-${index}`));
      }
    });
  } else {
    it("retains every plan added by concurrent worker processes", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-plan-concurrency-"));
      roots.push(root);
      const plansRoot = path.join(root, "plans");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(plansRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });
      const sessionId = "agent_planrace0001";
      const workerCount = 8;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, index) => {
        const worker = `worker-${index}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/AgentPlanStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child plan writer"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_AGENT_PLANS_DIR: plansRoot,
              REXTORA_AGENT_PLAN_CHILD: "1",
              REXTORA_AGENT_PLAN_SESSION: sessionId,
              REXTORA_AGENT_PLAN_BARRIER: barrier,
              REXTORA_AGENT_PLAN_WORKER: worker,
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
          throw new Error(`Agent plan workers did not reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));
      const ledger = JSON.parse(
        fs.readFileSync(path.join(plansRoot, `${sessionId}.json`), "utf8"),
      ) as { sessionId: string; plans: PlanV2[] };
      expect(ledger.plans).toHaveLength(workerCount * 6);
      expect(new Set(ledger.plans.map((plan) => plan.planId)).size).toBe(workerCount * 6);
      expect(fs.existsSync(path.join(plansRoot, `${sessionId}.write-lock`))).toBe(false);
    }, 60_000);
  }
});
