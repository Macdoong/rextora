import { spawn, type ChildProcess } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { expect, it, vi } from "vitest";
import { sanitizePersistedRiskState } from "../src/lib/rextora/metrics/riskService";
import { upsertPosition } from "../src/lib/rextora/positionManager";
import {
  loadRiskState,
  recordTradeOutcome,
  saveRiskState,
} from "../src/lib/rextora/riskStateStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { setRuntimeState } from "../src/lib/rextora/runtimeState";
import type { Position } from "../src/lib/rextora/types";

const childMode = process.env.REXTORA_RISK_SANITIZE_CHILD === "1";

if (childMode) {
  it("child pauses between risk-state read and sanitize write", () => {
    const root = process.env.REXTORA_DATA_DIR;
    const barrier = process.env.REXTORA_RISK_SANITIZE_BARRIER;
    if (!root || !barrier) throw new Error("Risk sanitize child fixture is incomplete.");

    setRuntimeState({ mode: "PAPER" });
    upsertPosition({
      id: "risk-sanitize-open-position",
      symbol: "BTCUSDT",
      side: "Long",
      entryPrice: 100,
      currentPrice: 100,
      quantity: 1,
      leverage: 1,
      unrealizedPnl: 0,
      margin: 100,
      stopLoss: 90,
      takeProfit: 110,
      mode: "PAPER",
      serviceState: "simulated",
      paperSessionId: "paper_risk_sanitize",
      paperStrategyId: "strategy_risk_sanitize",
    } as Position);

    const lockPath = path.join(root, ".risk-state-locks", "risk-state.write-lock");
    const originalRmSync = fs.rmSync.bind(fs);
    let paused = false;
    vi.spyOn(fs, "rmSync").mockImplementation((target, options) => {
      const result = originalRmSync(target, options);
      if (!paused && path.resolve(String(target)) === lockPath) {
        paused = true;
        fs.writeFileSync(path.join(barrier, "sanitize-read-released"), "ready", "utf8");
        const deadline = Date.now() + 60_000;
        const waitCell = new Int32Array(new SharedArrayBuffer(4));
        while (!fs.existsSync(path.join(barrier, "resume-sanitize"))) {
          if (Date.now() >= deadline) throw new Error("Risk sanitize child pause timed out.");
          Atomics.wait(waitCell, 0, 0, 2);
        }
      }
      return result;
    });

    sanitizePersistedRiskState();
  });
} else {
  it("does not let risk-state sanitation erase a concurrent trade update", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-risk-sanitize-race-"));
    const barrier = path.join(root, "barrier");
    fs.mkdirSync(barrier, { recursive: true });
    const previousDataRoot = process.env.REXTORA_DATA_DIR;
    const previousExplicitRoot = process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
    invalidateJsonStoreCache();
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const child: ChildProcess = spawn(process.execPath, [
      vitestBin,
      "run",
      "tests/riskSanitizeCrossProcessRace.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child pauses between risk-state read and sanitize write",
    ], {
      cwd: process.cwd(),
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
        REXTORA_DATA_DIR: root,
        REXTORA_RISK_SANITIZE_CHILD: "1",
        REXTORA_RISK_SANITIZE_BARRIER: barrier,
      },
      stdio: ["ignore", "pipe", "pipe"],
    });
    const output: string[] = [];
    child.stdout?.on("data", (chunk: Buffer) => output.push(chunk.toString()));
    child.stderr?.on("data", (chunk: Buffer) => output.push(chunk.toString()));

    try {
      saveRiskState({
        ...loadRiskState(),
        dailyLossPct: 0,
        totalLossPct: 0,
        dailyTrades: 0,
        consecutiveLosses: 0,
        openPositions: 0,
      });
      const readyDeadline = Date.now() + 60_000;
      while (!fs.existsSync(path.join(barrier, "sanitize-read-released"))) {
        if (Date.now() >= readyDeadline) {
          child.kill();
          throw new Error(`Risk sanitize child did not pause. ${output.join("")}`);
        }
        await new Promise((resolve) => setTimeout(resolve, 5));
      }

      recordTradeOutcome(-1);
      fs.writeFileSync(path.join(barrier, "resume-sanitize"), "go", "utf8");
      const exit = await new Promise<number>((resolve, reject) => {
        child.once("error", reject);
        child.once("close", (code) => resolve(code ?? -1));
      });
      expect(exit, output.join("")).toBe(0);

      invalidateJsonStoreCache();
      const persisted = loadRiskState();
      expect(persisted.openPositions).toBe(1);
      expect(persisted.dailyTrades).toBe(1);
      expect(persisted.consecutiveLosses).toBe(1);
      expect(persisted.dailyLossPct).toBe(-1);
      expect(persisted.totalLossPct).toBe(-1);
    } finally {
      if (child.exitCode === null) child.kill();
      if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = previousDataRoot;
      if (previousExplicitRoot === undefined) delete process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT;
      else process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = previousExplicitRoot;
      invalidateJsonStoreCache();
      fs.rmSync(root, { recursive: true, force: true });
    }
  }, 90_000);
}
