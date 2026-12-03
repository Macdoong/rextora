import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { JobExecutionOwnershipError, acquireJobExecutionOwnership } from "../src/lib/rextora/strategySearch/jobExecutionOwnership";

const childMode = process.env.REXTORA_SEARCH_CAPACITY_CHILD === "1";

describe("Search execution capacity across processes", () => {
  if (childMode) {
    it("attempts one synchronized capacity acquisition", async () => {
      const root = process.env.REXTORA_SEARCH_CAPACITY_ROOT;
      const barrier = process.env.REXTORA_SEARCH_CAPACITY_BARRIER;
      const worker = process.env.REXTORA_SEARCH_CAPACITY_WORKER;
      if (!root || !barrier || !worker) throw new Error("Search capacity fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 30_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Search capacity barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      const suffix = Number(worker.split("_").at(-1));
      const jobId = `search_00000000-0000-4000-8000-${String(suffix + 1).padStart(12, "0")}`;
      let outcome: string;
      try {
        acquireJobExecutionOwnership(jobId, `capacity-worker-${worker}`, { rootDir: root });
        outcome = "acquired";
      } catch (error) {
        if (error instanceof JobExecutionOwnershipError && error.code === "CAPACITY_REACHED") {
          outcome = "capacity_reached";
        } else {
          throw error;
        }
      }
      fs.writeFileSync(path.join(barrier, `${worker}.result`), outcome, "utf8");
    });
  } else {
    it("never exceeds the global cap during simultaneous cross-process acquisition", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-capacity-"));
      const barrier = path.join(root, "barrier");
      const storeRoot = path.join(root, "search-store");
      fs.mkdirSync(barrier, { recursive: true });
      fs.mkdirSync(storeRoot, { recursive: true });
      const workerCount = 6;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, index) => {
        const worker = `worker_${index}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/jobExecutionConcurrencyAcrossProcesses.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "attempts one synchronized capacity acquisition"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY: "1",
              REXTORA_SEARCH_CAPACITY_CHILD: "1",
              REXTORA_SEARCH_CAPACITY_ROOT: storeRoot,
              REXTORA_SEARCH_CAPACITY_BARRIER: barrier,
              REXTORA_SEARCH_CAPACITY_WORKER: worker,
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

      try {
        const readyDeadline = Date.now() + 60_000;
        while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
          if (Date.now() >= readyDeadline) {
            for (const child of children) child.kill();
            throw new Error(`Search capacity workers did not reach barrier. ${output.join("")}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
        const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? -1));
        })));
        expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

        const outcomes = fs.readdirSync(barrier)
          .filter((name) => name.endsWith(".result"))
          .map((name) => fs.readFileSync(path.join(barrier, name), "utf8"));
        expect(outcomes).toHaveLength(workerCount);
        expect(outcomes.filter((outcome) => outcome === "acquired")).toHaveLength(1);
        expect(outcomes.filter((outcome) => outcome === "capacity_reached")).toHaveLength(workerCount - 1);

        const ownerFiles = fs.readdirSync(path.join(storeRoot, "owners"))
          .filter((name) => name.endsWith(".owner.json"));
        expect(ownerFiles).toHaveLength(1);
        const capacityLockRoot = path.join(storeRoot, "agent-sessions");
        const capacityLockPath = path.join(capacityLockRoot, "agent_strategy_search_execution_capacity.write-lock");
        expect(fs.existsSync(capacityLockPath)).toBe(false);
        expect(fs.existsSync(`${capacityLockPath}.recovery`)).toBe(false);
      } finally {
        for (const child of children) {
          if (child.exitCode === null) child.kill();
        }
        fs.rmSync(root, { recursive: true, force: true });
      }
    }, 90_000);
  }
});
