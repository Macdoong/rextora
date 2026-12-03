import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it } from "vitest";
import {
  loadRiskState,
  recordTradeOutcome,
  saveRiskState,
} from "../src/lib/rextora/riskStateStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";

const childMode = process.env.REXTORA_RISK_UPDATE_CHILD === "1";

if (childMode) {
  it("cross-process child risk outcome writer", async () => {
    const barrier = process.env.REXTORA_RISK_UPDATE_BARRIER;
    const worker = process.env.REXTORA_RISK_UPDATE_WORKER;
    if (!barrier || !worker) throw new Error("Risk update child fixture is incomplete.");

    loadRiskState();
    fs.writeFileSync(path.join(barrier, `${worker}.ready`), "ready", "utf8");
    const deadline = Date.now() + 30_000;
    while (!fs.existsSync(path.join(barrier, "release"))) {
      if (Date.now() >= deadline) throw new Error("Risk update child barrier timed out.");
      await new Promise((resolve) => setTimeout(resolve, 2));
    }

    recordTradeOutcome(-1);
    fs.writeFileSync(path.join(barrier, `${worker}.done`), "done", "utf8");
  });
} else {
  it("applies every concurrent loss to the latest persisted risk state", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-risk-cross-process-"));
    const barrier = path.join(root, "barrier");
    fs.mkdirSync(barrier, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    invalidateJsonStoreCache();

    const workerCount = 2;
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const children: ChildProcess[] = Array.from({ length: workerCount }, (_, index) => {
      const worker = `risk_${index}`;
      return spawn(process.execPath, [
        vitestBin,
        "run",
        "tests/riskStateCrossProcessUpdates.test.ts",
        "--maxWorkers=1",
        "--no-file-parallelism",
        "-t",
        "cross-process child risk outcome writer",
      ], {
        cwd: process.cwd(),
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_DATA_DIR: root,
          REXTORA_RISK_UPDATE_CHILD: "1",
          REXTORA_RISK_UPDATE_BARRIER: barrier,
          REXTORA_RISK_UPDATE_WORKER: worker,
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
      saveRiskState({
        ...loadRiskState(),
        dailyLossPct: 0,
        totalLossPct: 0,
        dailyTrades: 0,
        consecutiveLosses: 0,
      });

      const readyDeadline = Date.now() + 60_000;
      while (fs.readdirSync(barrier).filter((name) => name.endsWith(".ready")).length < workerCount) {
        if (Date.now() >= readyDeadline) {
          for (const child of children) child.kill();
          throw new Error(`Risk update processes did not reach barrier. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      fs.writeFileSync(path.join(barrier, "release"), "go", "utf8");
      const exits = await Promise.all(children.map((child) => new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      })));
      expect(exits, output.join("")).toEqual(Array.from({ length: workerCount }, () => 0));

      invalidateJsonStoreCache();
      const current = loadRiskState();
      expect(current.dailyTrades).toBe(workerCount);
      expect(current.consecutiveLosses).toBe(workerCount);
      expect(current.dailyLossPct).toBe(-workerCount);
      expect(current.totalLossPct).toBe(-workerCount);
      expect(fs.readdirSync(path.join(root, ".risk-state-locks"))).toEqual([]);
    } finally {
      for (const child of children) {
        if (child.exitCode === null) child.kill();
      }
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      invalidateJsonStoreCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
}
