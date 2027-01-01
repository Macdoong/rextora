import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  claimBacktestExecutionJob,
  createBacktestExecutionJob,
  getBacktestExecutionJob,
} from "../src/lib/rextora/backtest/backtestExecutionJobStore";
import { recoverBacktestExecutionJobsAtStartup } from "../src/lib/rextora/backtest/backtestExecutionJobRecovery";

let root = "";
let previousRoot: string | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-recovery-"));
  previousRoot = process.env.REXTORA_BACKTESTS_DIR;
  process.env.REXTORA_BACKTESTS_DIR = root;
});

afterEach(() => {
  if (previousRoot === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
  else process.env.REXTORA_BACKTESTS_DIR = previousRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

function createJob(idempotencyKey: string, offset = 0) {
  return createBacktestExecutionJob({
    ownerUserId: "recovery-owner",
    idempotencyKey,
    strategyHash: "a".repeat(64),
    config: {
      strategyId: "strategy-recovery-fixture",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 0, 1) + offset * 900_000,
      toOpenTime: Date.UTC(2026, 0, 2) + offset * 900_000,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0,
      costStressMultipliers: [1],
      costGuardK: 3,
      dataMode: "synthetic-test",
    },
  }).job;
}

describe("Backtest startup job recovery", () => {
  it("resumes oldest persisted work within the configured per-boot cap", async () => {
    const first = createJob("startup-first");
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = createJob("startup-second", 1);
    const execute = vi.fn(async () => ({ job: first, run: {} as never, recovered: false }));

    const result = await recoverBacktestExecutionJobsAtStartup({ maxResumes: 1, execute });

    expect(execute).toHaveBeenCalledTimes(1);
    expect(execute).toHaveBeenCalledWith(first.id, first.ownerUserId);
    expect(result).toMatchObject({ scanned: 2, resumed: [first.id], completed: [first.id], skipped: [second.id] });
  });

  it("does not steal an active worker and records unreadable job files without stopping the sweep", async () => {
    const active = createJob("startup-active");
    const queued = createJob("startup-queued", 1);
    claimBacktestExecutionJob(active.id, active.ownerUserId);
    const invalidPath = path.join(root, "execution-jobs", "btx_invalid_000000000000.json");
    fs.writeFileSync(invalidPath, "not-json");

    const result = await recoverBacktestExecutionJobsAtStartup({
      maxResumes: 2,
      execute: async (jobId, ownerUserId) => {
        // Exercise the real persisted ownership claim for the active row.
        if (jobId === active.id) {
          const { runBacktestExecutionJob } = await import("../src/lib/rextora/backtest/backtestExecutionJobRunner");
          return runBacktestExecutionJob(jobId, ownerUserId);
        }
        return { job: queued, run: {} as never, recovered: false };
      },
    });

    expect(result.skipped).toContain(active.id);
    expect(result.resumed).toContain(queued.id);
    expect(result.unreadableCount).toBeGreaterThanOrEqual(1);
    expect(getBacktestExecutionJob(active.id, active.ownerUserId)?.status).toBe("running");
  });
});
