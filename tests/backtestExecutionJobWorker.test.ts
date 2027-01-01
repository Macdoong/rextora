import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { runBacktestExecutionJobWorkerTick } from "../src/lib/rextora/backtest/backtestExecutionJobWorker";
import {
  claimBacktestExecutionJob,
  createBacktestExecutionJob,
  getBacktestExecutionJob,
} from "../src/lib/rextora/backtest/backtestExecutionJobStore";
import { listSavedBacktests } from "../src/lib/rextora/backtest/backtestStore";
import { createStrategy, ensureStrategyStore, getStrategyById } from "../src/lib/rextora/strategy/strategyStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";

let root = "";
let previous: Record<string, string | undefined> = {};
let strategyId = "";
const ownerUserId = "backtest-dedicated-worker-owner";
const fromOpenTime = Date.UTC(2026, 0, 1);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-worker-"));
  for (const key of ["REXTORA_DATA_DIR", "REXTORA_STRATEGIES_DIR", "REXTORA_BACKTESTS_DIR"]) {
    previous[key] = process.env[key];
  }
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
  invalidateJsonStoreCache();
  ensureStrategyStore();
  strategyId = createStrategy({ name: "dedicated-worker-fixture", timeframe: "15m", ownerUserId }).id;
});

afterEach(() => {
  invalidateJsonStoreCache();
  for (const [key, value] of Object.entries(previous)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previous = {};
  fs.rmSync(root, { recursive: true, force: true });
});

function enqueue(key: string, offset = 0) {
  const strategy = getStrategyById(strategyId)!;
  return createBacktestExecutionJob({
    ownerUserId,
    idempotencyKey: key,
    strategyHash: strategy.strategyHash!,
    config: {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: fromOpenTime + offset * 900_000,
      toOpenTime: fromOpenTime + (249 + offset) * 15 * 60_000,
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

describe("dedicated Backtest worker queue tick", () => {
  it("claims queued work and persists the canonical saved result", async () => {
    const job = enqueue("worker-tick-real-run");

    const result = await runBacktestExecutionJobWorkerTick();

    expect(result).toMatchObject({ scanned: 1, attempted: [job.id], completed: [job.id], failed: [], skipped: [] });
    expect(getBacktestExecutionJob(job.id, ownerUserId)).toMatchObject({ status: "completed" });
    expect(listSavedBacktests(10)).toMatchObject([
      { ownerUserId, strategyId, strategyHash: job.strategyHash, status: "completed", hasChartEvidence: true },
    ]);
  });

  it("bounds claims per tick and uses oldest-first persisted ordering", async () => {
    const first = enqueue("worker-tick-first");
    await new Promise((resolve) => setTimeout(resolve, 2));
    const second = enqueue("worker-tick-second", 1);
    const executed: string[] = [];

    const result = await runBacktestExecutionJobWorkerTick({
      maxJobs: 1,
      execute: async (jobId, owner) => {
        executed.push(jobId);
        return { job: getBacktestExecutionJob(jobId, owner)!, run: {} as never, recovered: false };
      },
    });

    expect(executed).toEqual([first.id]);
    expect(result.completed).toEqual([first.id]);
    expect(getBacktestExecutionJob(second.id, ownerUserId)?.status).toBe("queued");
  });

  it("does not let a provably live job crowd the bounded queued-work scan", async () => {
    const active = enqueue("worker-tick-live-first");
    claimBacktestExecutionJob(active.id, ownerUserId);
    const queued = enqueue("worker-tick-queued-next", 1);
    const executed: string[] = [];

    const result = await runBacktestExecutionJobWorkerTick({
      execute: async (jobId, owner) => {
        executed.push(jobId);
        return { job: getBacktestExecutionJob(jobId, owner)!, run: {} as never, recovered: false };
      },
    });

    expect(executed).toEqual([queued.id]);
    expect(result.completed).toEqual([queued.id]);
    expect(getBacktestExecutionJob(active.id, ownerUserId)?.status).toBe("running");
  });
});
