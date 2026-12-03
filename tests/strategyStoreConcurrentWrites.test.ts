import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  computeStrategyRevision,
  createStrategy,
  getStrategyById,
  saveStrategy,
  StrategySaveConflictError,
} from "../src/lib/rextora/strategy/strategyStore";

const childMode = process.env.REXTORA_STRATEGY_STORE_CHILD === "1";
const tempRoots: string[] = [];

afterEach(() => {
  while (tempRoots.length) {
    const root = tempRoots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("cross-process strategy-store writes", () => {
  if (childMode) {
    it("child writer", async () => {
      const root = process.env.REXTORA_STRATEGIES_DIR;
      const barrier = process.env.REXTORA_STRATEGY_STORE_BARRIER;
      const worker = process.env.REXTORA_STRATEGY_STORE_WORKER;
      if (!root || !barrier || !worker) throw new Error("Concurrent-writer fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Concurrent-writer barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      for (let index = 0; index < 8; index += 1) {
        createStrategy({ name: `${worker}-${index}` });
      }
    });

    it("child collision writer", async () => {
      const barrier = process.env.REXTORA_STRATEGY_STORE_BARRIER;
      const worker = process.env.REXTORA_STRATEGY_STORE_WORKER;
      if (!barrier || !worker) throw new Error("Concurrent collision fixture is incomplete.");
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Concurrent collision barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }

      let result: { outcome: "created"; id: string; name: string } | { outcome: "duplicate" };
      try {
        const strategy = createStrategy({
          id: "demo_strategy_concurrent_collision",
          name: worker,
        });
        result = { outcome: "created", id: strategy.id, name: strategy.name };
      } catch (error) {
        if (!(error instanceof Error) || error.message !== "이미 존재하는 전략 ID입니다.") throw error;
        result = { outcome: "duplicate" };
      }
      fs.writeFileSync(path.join(barrier, `${worker}.result.json`), JSON.stringify(result), "utf8");
    });

    it("child stale save writer", async () => {
      const root = process.env.REXTORA_STRATEGIES_DIR;
      const barrier = process.env.REXTORA_STRATEGY_STORE_BARRIER;
      const worker = process.env.REXTORA_STRATEGY_STORE_WORKER;
      const strategyId = process.env.REXTORA_STRATEGY_STORE_STRATEGY_ID;
      const expectedRevision = process.env.REXTORA_STRATEGY_STORE_EXPECTED_REVISION;
      if (!root || !barrier || !worker || !strategyId || !expectedRevision) {
        throw new Error("Concurrent stale-save fixture is incomplete.");
      }
      const resultFile = path.join(barrier, `${worker}.result.json`);
      fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
      const deadline = Date.now() + 15_000;
      while (!fs.existsSync(path.join(barrier, "release"))) {
        if (Date.now() >= deadline) throw new Error("Concurrent stale-save barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 2));
      }
      try {
        const saved = saveStrategy(strategyId, { name: worker }, expectedRevision);
        fs.writeFileSync(resultFile, JSON.stringify({ outcome: "saved", name: saved.name }), "utf8");
      } catch (error) {
        if (!(error instanceof StrategySaveConflictError)) throw error;
        fs.writeFileSync(resultFile, JSON.stringify({ outcome: "conflict" }), "utf8");
      }
    });
  } else {
    it("retains every created record in the authoritative index under concurrent processes", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-concurrency-"));
      tempRoots.push(root);
      const storeRoot = path.join(root, "strategies");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(storeRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });
      const workerCount = 6;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `worker-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/strategyStoreConcurrentWrites.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child writer"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_STRATEGIES_DIR: storeRoot,
              REXTORA_STRATEGY_STORE_CHILD: "1",
              REXTORA_STRATEGY_STORE_BARRIER: barrier,
              REXTORA_STRATEGY_STORE_WORKER: worker,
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
          throw new Error(`Concurrent writers failed to reach the barrier. ${output.join("")}`);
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
        strategies: Array<{ id: string }>;
      };
      const recordIds = fs.readdirSync(storeRoot)
        .filter((name) => name.endsWith(".json") && name !== "index.json")
        .map((name) => name.replace(/\.json$/, ""))
        .sort();
      const indexIds = index.strategies.map((row) => row.id).sort();
      expect(recordIds).toHaveLength(workerCount * 8);
      expect(indexIds).toEqual(recordIds);
      expect(fs.existsSync(path.join(storeRoot, ".strategy-store.lock"))).toBe(false);
      expect(fs.existsSync(path.join(storeRoot, ".strategy-store.lock.recovery"))).toBe(false);
      for (const id of recordIds) {
        const record = JSON.parse(fs.readFileSync(path.join(storeRoot, `${id}.json`), "utf8")) as { id: string };
        expect(record.id).toBe(id);
      }
    }, 60_000);

    it("serializes concurrent requests for the same explicit strategy ID without overwriting", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-id-collision-"));
      tempRoots.push(root);
      const storeRoot = path.join(root, "strategies");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(storeRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });
      const workerCount = 2;
      const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
      const children = Array.from({ length: workerCount }, (_, workerIndex) => {
        const worker = `collision-${workerIndex}`;
        return spawn(
          process.execPath,
          [vitestBin, "run", "tests/strategyStoreConcurrentWrites.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child collision writer"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_STRATEGIES_DIR: storeRoot,
              REXTORA_STRATEGY_STORE_CHILD: "1",
              REXTORA_STRATEGY_STORE_BARRIER: barrier,
              REXTORA_STRATEGY_STORE_WORKER: worker,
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
          throw new Error(`Concurrent collision writers failed to reach the barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");

      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual([0, 0]);

      const results = ["collision-0", "collision-1"].map((worker) =>
        JSON.parse(fs.readFileSync(path.join(barrier, `${worker}.result.json`), "utf8")) as
          | { outcome: "created"; id: string; name: string }
          | { outcome: "duplicate" },
      );
      expect(results.filter((result) => result.outcome === "created")).toHaveLength(1);
      expect(results.filter((result) => result.outcome === "duplicate")).toHaveLength(1);

      const targetPath = path.join(storeRoot, "demo_strategy_concurrent_collision.json");
      const record = JSON.parse(fs.readFileSync(targetPath, "utf8")) as { id: string; name: string };
      const index = JSON.parse(fs.readFileSync(path.join(storeRoot, "index.json"), "utf8")) as {
        strategies: Array<{ id: string; name: string }>;
      };
      expect(record.id).toBe("demo_strategy_concurrent_collision");
      expect(index.strategies.filter((strategy) => strategy.id === record.id)).toEqual([
        expect.objectContaining({ id: record.id, name: record.name }),
      ]);
      expect(fs.readdirSync(storeRoot).filter((name) => name === `${record.id}.json`)).toHaveLength(1);
      expect(fs.existsSync(path.join(storeRoot, ".strategy-store.lock"))).toBe(false);
    }, 60_000);

    it("recovers a lock left by a process that no longer exists", () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-stale-lock-"));
      tempRoots.push(root);
      const storeRoot = path.join(root, "strategies");
      const lockPath = path.join(storeRoot, ".strategy-store.lock");
      fs.mkdirSync(lockPath, { recursive: true });
      fs.writeFileSync(
        path.join(lockPath, "owner.json"),
        JSON.stringify({ pid: 2_147_483_647, token: "stale-owner-fixture" }),
        "utf8",
      );
      const originalStrategiesRoot = process.env.REXTORA_STRATEGIES_DIR;
      process.env.REXTORA_STRATEGIES_DIR = storeRoot;
      try {
        const strategy = createStrategy({ name: "Recovered after stale writer" });
        const index = JSON.parse(fs.readFileSync(path.join(storeRoot, "index.json"), "utf8")) as {
          strategies: Array<{ id: string }>;
        };
        expect(index.strategies.map((row) => row.id)).toContain(strategy.id);
        expect(fs.existsSync(lockPath)).toBe(false);
      } finally {
        if (originalStrategiesRoot === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
        else process.env.REXTORA_STRATEGIES_DIR = originalStrategiesRoot;
      }
    });

    it("compares the expected full-record revision after acquiring the cross-process write lock", async () => {
      const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-strategy-stale-save-"));
      tempRoots.push(root);
      const storeRoot = path.join(root, "strategies");
      const barrier = path.join(root, "barrier");
      fs.mkdirSync(storeRoot, { recursive: true });
      fs.mkdirSync(barrier, { recursive: true });
      const previousRoot = process.env.REXTORA_STRATEGIES_DIR;
      const previousExplicit = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      process.env.REXTORA_STRATEGIES_DIR = storeRoot;
      process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
      try {
        const original = createStrategy({ id: "demo_strategy_stale_revision", name: "Base revision" });
        const expectedRevision = computeStrategyRevision(original);
        const workers = ["writer-a", "writer-b"];
        const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
        const children = workers.map((worker) => spawn(
          process.execPath,
          [vitestBin, "run", "tests/strategyStoreConcurrentWrites.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "child stale save writer"],
          {
            cwd: process.cwd(),
            env: {
              ...process.env,
              NODE_ENV: "test",
              VITEST: "true",
              REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
              REXTORA_STRATEGIES_DIR: storeRoot,
              REXTORA_STRATEGY_STORE_CHILD: "1",
              REXTORA_STRATEGY_STORE_BARRIER: barrier,
              REXTORA_STRATEGY_STORE_WORKER: worker,
              REXTORA_STRATEGY_STORE_STRATEGY_ID: original.id,
              REXTORA_STRATEGY_STORE_EXPECTED_REVISION: expectedRevision,
            },
            stdio: ["ignore", "pipe", "pipe"],
          },
        ));
        const output: string[] = [];
        for (const child of children) {
          child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
          child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
        }
        const readyDeadline = Date.now() + 30_000;
        while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workers.length) {
          if (Date.now() >= readyDeadline) {
            for (const child of children) child.kill();
            throw new Error(`Stale-save workers failed to reach the barrier. ${output.join("")}`);
          }
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
        const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
          child.once("error", reject);
          child.once("close", (code) => resolve(code ?? -1));
        })));
        expect(exits, output.join("")).toEqual([0, 0]);
        const outcomes = workers.map((worker) => JSON.parse(
          fs.readFileSync(path.join(barrier, `${worker}.result.json`), "utf8"),
        ) as { outcome: string; name?: string });
        expect(outcomes.filter((result) => result.outcome === "saved")).toHaveLength(1);
        expect(outcomes.filter((result) => result.outcome === "conflict")).toHaveLength(1);
        const current = getStrategyById(original.id)!;
        expect(current.name).toBe(outcomes.find((result) => result.outcome === "saved")?.name);
        expect(computeStrategyRevision(current)).not.toBe(expectedRevision);
      } finally {
        if (previousRoot === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
        else process.env.REXTORA_STRATEGIES_DIR = previousRoot;
        if (previousExplicit === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
        else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicit;
      }
    }, 60_000);
  }
});
