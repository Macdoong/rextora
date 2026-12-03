import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  createSearchJob,
  ensureSearchJob,
  getSearchJob,
  listSearchJobs,
  markSearchJobRunning,
  requestCancelSearchJob,
  updateSearchCheckpoint,
} from "../src/lib/rextora/strategySearch/jobStore";
import type { StrategySearchConfig } from "../src/lib/rextora/strategySearch/types";

const childMode = process.env.REXTORA_SEARCH_JOB_STORE_CHILD === "1";
const roots: string[] = [];

function config(seed: number): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "search-index-concurrency-fixture",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "fixture-v1",
    seed,
    generatorType: "random",
    maxIterations: 1,
    parameterRanges: [],
    evaluationWindows: [{
      id: "training",
      label: "training",
      fromOpenTime: Date.UTC(2026, 0, 1),
      toOpenTime: Date.UTC(2026, 0, 2),
      requiredForPass: true,
    }],
    passCriteria: {
      minTradeCount: 1,
      maxMdd: -1,
      minTotalReturn: -1,
      requireAllWindowsPass: true,
    },
    costStress: { enabled: false, multipliers: [] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
}

afterEach(() => {
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("cross-process Strategy Search job-index writes", () => {
  if (childMode) {
    it("child writer", async () => {
      const root = process.env.REXTORA_STRATEGY_SEARCH_DIR;
      const barrier = process.env.REXTORA_SEARCH_JOB_STORE_BARRIER;
      const worker = process.env.REXTORA_SEARCH_JOB_STORE_WORKER;
      if (!root || !barrier || !worker) throw new Error("Search writer fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Search writer barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      for (let index = 0; index < 5; index += 1) {
        createSearchJob(config(Number(worker.slice(-1)) * 10 + index));
      }
    });
    it("child idempotent writer", async () => {
      const root = process.env.REXTORA_STRATEGY_SEARCH_DIR;
      const barrier = process.env.REXTORA_SEARCH_JOB_STORE_BARRIER;
      const worker = process.env.REXTORA_SEARCH_JOB_STORE_WORKER;
      if (!root || !barrier || !worker) throw new Error("Idempotent writer fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Idempotent writer barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      ensureSearchJob("search_22222222-2222-4222-8222-222222222222", config(77), {
        ownerUserId: "shared-idempotent-owner",
      });
    });
    it("child cancellation writer", async () => {
      const root = process.env.REXTORA_STRATEGY_SEARCH_DIR;
      const barrier = process.env.REXTORA_SEARCH_JOB_STORE_BARRIER;
      const jobId = process.env.REXTORA_SEARCH_JOB_ID;
      if (!root || !barrier || !jobId) throw new Error("Search cancellation fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, "cancel.ready"), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "cancel.release"))) {
        if (Date.now() >= deadline) throw new Error("Search cancellation barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      fs.writeFileSync(path.join(barrier, "cancel.started"), "started", "utf8");
      requestCancelSearchJob(jobId, { rootDir: root });
      fs.writeFileSync(path.join(barrier, "cancel.done"), "done", "utf8");
    });
    it("child admission writer", () => {
      const root = process.env.REXTORA_STRATEGY_SEARCH_DIR;
      const worker = process.env.REXTORA_SEARCH_JOB_STORE_WORKER;
      const ownerUserId = process.env.REXTORA_SEARCH_JOB_STORE_OWNER;
      const results = process.env.REXTORA_SEARCH_JOB_STORE_RESULTS;
      if (!root || !worker || !ownerUserId || !results) throw new Error("Search admission fixture is incomplete.");
      let created = 0;
      let rejected = 0;
      for (let index = 0; index < 3; index += 1) {
        try {
          createSearchJob(config(Number(worker.slice(-1)) * 10 + index), { rootDir: root, ownerUserId });
          created += 1;
        } catch (error) {
          if ((error as { code?: string }).code !== "OWNER_PENDING_LIMIT") throw error;
          rejected += 1;
        }
      }
      fs.writeFileSync(path.join(results, `${worker}.json`), JSON.stringify({ created, rejected }));
    });
  } else {
    it("retains every created Search job in the authoritative index across processes", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-index-concurrency-"));
      roots.push(root);
      const storeRoot = path.join(root, "search");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(storeRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });

      const workerCount = 4;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `worker-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/strategySearchJobStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child writer"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_DATA_DIR: path.join(root, `${worker}-data`),
              REXTORA_STRATEGY_SEARCH_DIR: storeRoot,
              REXTORA_SEARCH_JOB_STORE_CHILD: "1",
              REXTORA_SEARCH_JOB_STORE_BARRIER: barrier,
              REXTORA_SEARCH_JOB_STORE_WORKER: worker,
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
          throw new Error(`Search writers failed to reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");

      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

      const indexPath = path.join(storeRoot, "index.json");
      expect(fs.existsSync(indexPath), output.join("")).toBe(true);
      const index = JSON.parse(fs.readFileSync(indexPath, "utf8")) as {
        jobs: Array<{ id: string }>;
      };
      const recordIds = fs.readdirSync(path.join(storeRoot, "jobs"))
        .filter((name) => /^search_[0-9a-f-]+\.json$/i.test(name))
        .map((name) => name.replace(/\.json$/, ""))
        .sort();
      const indexIds = index.jobs.map((row) => row.id).sort();
      expect(recordIds).toHaveLength(workerCount * 5);
      expect(indexIds).toEqual(recordIds);
      expect(fs.existsSync(`${indexPath}.lock`)).toBe(false);
      expect(fs.existsSync(`${indexPath}.lock.recovery`)).toBe(false);
    }, 60_000);

    it("deduplicates concurrent requests for one deterministic Search job identity", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-idempotency-race-"));
      roots.push(root);
      const storeRoot = path.join(root, "search");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(storeRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });
      const workerCount = 4;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `worker-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/strategySearchJobStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child idempotent writer"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_DATA_DIR: path.join(root, `${worker}-data`),
              REXTORA_STRATEGY_SEARCH_DIR: storeRoot,
              REXTORA_SEARCH_JOB_STORE_CHILD: "1",
              REXTORA_SEARCH_JOB_STORE_BARRIER: barrier,
              REXTORA_SEARCH_JOB_STORE_WORKER: worker,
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
          throw new Error(`Idempotent writers failed to reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

      const index = JSON.parse(fs.readFileSync(path.join(storeRoot, "index.json"), "utf8")) as {
        jobs: Array<{ id: string }>;
      };
      const recordIds = fs.readdirSync(path.join(storeRoot, "jobs"))
        .filter((name) => /^search_[0-9a-f-]+\.json$/i.test(name));
      expect(recordIds).toEqual(["search_22222222-2222-4222-8222-222222222222.json"]);
      expect(index.jobs.map((row) => row.id)).toEqual(["search_22222222-2222-4222-8222-222222222222"]);
    }, 60_000);

    it("enforces the per-owner pending-job cap across concurrent processes", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-pending-admission-"));
      roots.push(root);
      const storeRoot = path.join(root, "search");
      const results = path.join(root, "results");
      fs.mkdirSync(storeRoot, { recursive: true });
      fs.mkdirSync(results, { recursive: true });
      const workerCount = 4;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `worker-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/strategySearchJobStoreConcurrency.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child admission writer"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_DATA_DIR: path.join(root, `${worker}-data`),
              REXTORA_STRATEGY_SEARCH_DIR: storeRoot,
              REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER: "3",
              REXTORA_SEARCH_JOB_STORE_CHILD: "1",
              REXTORA_SEARCH_JOB_STORE_WORKER: worker,
              REXTORA_SEARCH_JOB_STORE_OWNER: "shared-pending-admission-owner",
              REXTORA_SEARCH_JOB_STORE_RESULTS: results,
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
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));
      const outcomes = fs.readdirSync(results).map((name) => JSON.parse(
        fs.readFileSync(path.join(results, name), "utf8"),
      ) as { created: number; rejected: number });
      expect(outcomes.reduce((sum, item) => sum + item.created, 0)).toBe(3);
      expect(outcomes.reduce((sum, item) => sum + item.rejected, 0)).toBe(workerCount * 3 - 3);
      const ownerJobs = listSearchJobs({ rootDir: storeRoot }).filter(
        (job) => job.ownerUserId === "shared-pending-admission-owner",
      );
      expect(ownerJobs).toHaveLength(3);
      expect(ownerJobs.every((job) => job.status === "queued")).toBe(true);
    }, 60_000);

    it("preserves a cross-process cancellation that overlaps a stale checkpoint write", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-job-update-race-"));
      roots.push(root);
      const storeRoot = path.join(root, "search");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(storeRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });
      const job = createSearchJob(config(91), { rootDir: storeRoot });
      markSearchJobRunning(job.id, { rootDir: storeRoot });
      const target = path.join(storeRoot, "jobs", `${job.id}.json`);
      const backup = `${target}.bak`;
      const child = spawn(
        process.execPath,
        [
          path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
          "run",
          "tests/strategySearchJobStoreConcurrency.test.ts",
          "--maxWorkers=1",
          "--no-file-parallelism",
          "-t",
          "child cancellation writer",
        ],
        {
          cwd: process.cwd(),
          env: {
            ...process.env,
            NODE_ENV: "test",
            VITEST: "true",
            REXTORA_DATA_DIR: path.join(root, "child-data"),
            REXTORA_STRATEGY_SEARCH_DIR: storeRoot,
            REXTORA_SEARCH_JOB_STORE_CHILD: "1",
            REXTORA_SEARCH_JOB_STORE_BARRIER: barrier,
            REXTORA_SEARCH_JOB_ID: job.id,
          },
          stdio: ["ignore", "pipe", "pipe"],
        },
      );
      const output: string[] = [];
      child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
      const childExit = new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      });
      const readyDeadline = Date.now() + 30_000;
      while (!fs.existsSync(path.join(barrier, "cancel.ready"))) {
        if (Date.now() >= readyDeadline) {
          child.kill();
          throw new Error(`Search cancellation writer did not reach barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      const originalRename = fs.renameSync.bind(fs);
      let overlapped = false;
      let cancelCompletedBeforeWorker = false;
      const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((...args) => {
        const [from, to] = args;
        if (!overlapped && String(from) === target && String(to) === backup) {
          overlapped = true;
          fs.writeFileSync(path.join(barrier, "cancel.release"), "go", "utf8");
          const cancelDeadline = Date.now() + 300;
          while (!fs.existsSync(path.join(barrier, "cancel.started"))) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
          }
          while (!fs.existsSync(path.join(barrier, "cancel.done")) && Date.now() < cancelDeadline) {
            Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 2);
          }
          cancelCompletedBeforeWorker = fs.existsSync(path.join(barrier, "cancel.done"));
        }
        return originalRename(...args);
      });

      let checkpointError: unknown;
      try {
        const staleCheckpoint = getSearchJob(job.id, { rootDir: storeRoot })!.checkpoint;
        updateSearchCheckpoint(
          job.id,
          { ...staleCheckpoint, completedIterations: staleCheckpoint.completedIterations + 1 },
          { rootDir: storeRoot },
        );
      } catch (error) {
        checkpointError = error;
      } finally {
        renameSpy.mockRestore();
      }
      const exitCode = await childExit;
      expect(exitCode, output.join("")).toBe(0);
      expect(overlapped).toBe(true);
      expect(cancelCompletedBeforeWorker).toBe(false);
      expect(checkpointError).toBeUndefined();
      const persisted = getSearchJob(job.id, { rootDir: storeRoot });
      expect(persisted?.status).toBe("cancel_requested");
      expect(persisted?.cancelRequestedAt).toBeTruthy();
      expect(persisted?.checkpoint.completedIterations).toBe(1);
      expect(fs.existsSync(`${target}.lock`)).toBe(false);
      expect(fs.existsSync(`${path.join(storeRoot, "index.json")}.lock`)).toBe(false);
    }, 60_000);
  }
});
