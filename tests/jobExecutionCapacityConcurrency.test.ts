import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import { acquireJobExecutionOwnership } from "../src/lib/rextora/strategySearch/jobExecutionOwnership";

const childMode = process.env.REXTORA_EXECUTION_CAPACITY_CHILD === "1";

it.skipIf(!childMode)("cross-process capacity claimant", async () => {
  const rootDir = process.env.REXTORA_EXECUTION_CAPACITY_ROOT;
  const barrier = process.env.REXTORA_EXECUTION_CAPACITY_BARRIER;
  const worker = process.env.REXTORA_EXECUTION_CAPACITY_WORKER;
  const sharedJobId = process.env.REXTORA_EXECUTION_CAPACITY_JOB_ID;
  if (!rootDir || !barrier || !worker) throw new Error("Capacity worker fixture is incomplete.");
  fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
  const deadline = Date.now() + 20_000;
  while (!fs.existsSync(path.join(barrier, "release"))) {
    if (Date.now() >= deadline) throw new Error("Capacity worker barrier timed out.");
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  try {
    acquireJobExecutionOwnership(sharedJobId ?? `search_capacity_${worker}`, `owner_${worker}`, { rootDir });
    fs.writeFileSync(path.join(barrier, `${worker}.acquired`), "acquired", "utf8");
  } catch (error) {
    const code = (error as { code?: string }).code;
    if (code === "CAPACITY_REACHED") {
      fs.writeFileSync(path.join(barrier, `${worker}.rejected`), "capacity", "utf8");
    } else if (code === "ALREADY_OWNED") {
      fs.writeFileSync(path.join(barrier, `${worker}.duplicate`), "duplicate", "utf8");
    } else {
      throw error;
    }
  }
});

it.skipIf(childMode)("enforces one shared execution capacity across simultaneous processes", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-capacity-"));
  const rootDir = path.join(root, "store");
  const barrier = path.join(root, "barrier");
  fs.mkdirSync(rootDir, { recursive: true });
  fs.mkdirSync(barrier, { recursive: true });
  const workerCount = 8;
  const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
  const children = Array.from({ length: workerCount }, (_, index) => {
    const worker = `worker-${index}`;
    return spawn(process.execPath, [
      vitestBin,
      "run",
      "tests/jobExecutionCapacityConcurrency.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "cross-process capacity claimant",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY: "2",
        REXTORA_EXECUTION_CAPACITY_CHILD: "1",
        REXTORA_EXECUTION_CAPACITY_ROOT: rootDir,
        REXTORA_EXECUTION_CAPACITY_BARRIER: barrier,
        REXTORA_EXECUTION_CAPACITY_WORKER: worker,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
  });
  const output: string[] = [];
  for (const child of children) {
    child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  }
  try {
    const readyDeadline = Date.now() + 60_000;
    while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
      if (Date.now() >= readyDeadline) throw new Error(`Capacity workers did not reach barrier. ${output.join("")}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
    const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? -1));
    })));
    expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));
    const acquired = fs.readdirSync(barrier).filter((name) => name.endsWith(".acquired"));
    const rejected = fs.readdirSync(barrier).filter((name) => name.endsWith(".rejected"));
    expect(acquired).toHaveLength(2);
    expect(rejected).toHaveLength(workerCount - 2);
    const activeOwners = fs.readdirSync(path.join(rootDir, "owners")).filter((name) => name.endsWith(".owner.json"));
    expect(activeOwners).toHaveLength(2);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 90_000);

it.skipIf(childMode)("atomically rejects simultaneous cross-process claims for the same job", async () => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-duplicate-owner-"));
  const rootDir = path.join(root, "store");
  const barrier = path.join(root, "barrier");
  fs.mkdirSync(rootDir, { recursive: true });
  fs.mkdirSync(barrier, { recursive: true });
  const workerCount = 6;
  const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
  const children = Array.from({ length: workerCount }, (_, index) => {
    const worker = `worker-${index}`;
    return spawn(process.execPath, [
      vitestBin,
      "run",
      "tests/jobExecutionCapacityConcurrency.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "cross-process capacity claimant",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_STRATEGY_SEARCH_MAX_CONCURRENCY: "4",
        REXTORA_EXECUTION_CAPACITY_CHILD: "1",
        REXTORA_EXECUTION_CAPACITY_ROOT: rootDir,
        REXTORA_EXECUTION_CAPACITY_BARRIER: barrier,
        REXTORA_EXECUTION_CAPACITY_WORKER: worker,
        REXTORA_EXECUTION_CAPACITY_JOB_ID: "search_shared_duplicate_job",
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
  });
  const output: string[] = [];
  for (const child of children) {
    child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
  }
  try {
    const readyDeadline = Date.now() + 60_000;
    while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
      if (Date.now() >= readyDeadline) throw new Error(`Duplicate workers did not reach barrier. ${output.join("")}`);
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
    const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", (code) => resolve(code ?? -1));
    })));
    expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));
    expect(fs.readdirSync(barrier).filter((name) => name.endsWith(".acquired"))).toHaveLength(1);
    expect(fs.readdirSync(barrier).filter((name) => name.endsWith(".duplicate"))).toHaveLength(workerCount - 1);
    expect(fs.readdirSync(path.join(rootDir, "owners")).filter((name) => name.endsWith(".owner.json"))).toEqual([
      "search_shared_duplicate_job.owner.json",
    ]);
  } finally {
    for (const child of children) if (child.exitCode === null) child.kill();
    fs.rmSync(root, { recursive: true, force: true });
  }
}, 90_000);
