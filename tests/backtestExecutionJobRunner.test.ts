import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runAndSaveBacktest } from "../src/lib/rextora/backtest/backtestRunner";
import * as chartEvidenceStore from "../src/lib/rextora/backtest/chartEvidenceStore";
import {
  requestBacktestJobCancellation,
  runBacktestExecutionJob,
} from "../src/lib/rextora/backtest/backtestExecutionJobRunner";
import {
  beginBacktestExecutionJobFinalization,
  claimBacktestExecutionJob,
  createBacktestExecutionJob,
  getBacktestExecutionJob,
  saveBacktestExecutionSnapshot,
} from "../src/lib/rextora/backtest/backtestExecutionJobStore";
import { listSavedBacktests } from "../src/lib/rextora/backtest/backtestStore";
import { createStrategy, ensureStrategyStore, getStrategyById } from "../src/lib/rextora/strategy/strategyStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";

let root = "";
let priorDataRoot: string | undefined;
let priorStrategiesRoot: string | undefined;
let priorBacktestsRoot: string | undefined;
let strategyId = "";
const ownerUserId = "job-runner-owner";
const from = Date.UTC(2026, 0, 1);
const to = from + 249 * 15 * 60_000;

const config = () => ({
  strategyId,
  symbols: ["BTCUSDT"],
  timeframe: "15m",
  fromOpenTime: from,
  toOpenTime: to,
  balance: 10_000,
  feeRate: 0.0004,
  slippageRate: 0.0002,
  fundingRate: 0,
  applyFunding: false,
  applySpread: false,
  spreadRate: 0,
  costStressMultipliers: [1],
  costGuardK: 3,
  dataMode: "synthetic-test" as const,
});

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-job-runner-"));
  priorDataRoot = process.env.REXTORA_DATA_DIR;
  priorStrategiesRoot = process.env.REXTORA_STRATEGIES_DIR;
  priorBacktestsRoot = process.env.REXTORA_BACKTESTS_DIR;
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
  invalidateJsonStoreCache();
  ensureStrategyStore();
  strategyId = createStrategy({ name: "durable-job-runner-fixture", timeframe: "15m", ownerUserId }).id;
});

afterEach(() => {
  invalidateJsonStoreCache();
  if (priorDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = priorDataRoot;
  if (priorStrategiesRoot === undefined) delete process.env.REXTORA_STRATEGIES_DIR;
  else process.env.REXTORA_STRATEGIES_DIR = priorStrategiesRoot;
  if (priorBacktestsRoot === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
  else process.env.REXTORA_BACKTESTS_DIR = priorBacktestsRoot;
  fs.rmSync(root, { recursive: true, force: true });
});

function createJob(key: string, jobConfig = config()) {
  const strategy = getStrategyById(strategyId)!;
  if (!strategy.strategyHash || !/^[a-f0-9]{64}$/.test(strategy.strategyHash)) {
    throw new Error("Fixture strategy must have a canonical full strategy hash");
  }
  return createBacktestExecutionJob({
    ownerUserId,
    idempotencyKey: key,
    strategyHash: strategy.strategyHash,
    config: jobConfig,
  }).job;
}

describe("durable canonical Backtest job execution", () => {
  it("runs the canonical engine and persists owner-bound result, chart, and job completion", async () => {
    const job = createJob("complete-once");
    const result = await runBacktestExecutionJob(job.id, ownerUserId);

    expect(result.recovered).toBe(false);
    expect(result.job).toMatchObject({ status: "completed", savedRunId: result.run.id, attemptCount: 1 });
    expect(result.run).toMatchObject({
      id: result.job.savedRunId,
      ownerUserId,
      status: "completed",
      strategyId,
      strategyHash: job.strategyHash,
      agentExecutionRef: job.agentExecutionRef,
      hasChartEvidence: true,
    });
    expect(result.job.snapshots.BTCUSDT?.candleCount).toBeGreaterThan(0);
    expect(listSavedBacktests(10)).toHaveLength(1);
  });

  it("reconciles a completed persisted result after process loss without rerunning or duplicating it", async () => {
    const job = createJob("crash-after-save");
    const claimed = claimBacktestExecutionJob(job.id, ownerUserId);
    const strategy = getStrategyById(strategyId)!;
    const saved = await runAndSaveBacktest(claimed.config, {
      ownerUserId,
      agentExecutionRef: claimed.agentExecutionRef,
      runnerOptions: {
        expectedStrategyHash: claimed.strategyHash,
        onCandleSnapshot: (snapshot) => saveBacktestExecutionSnapshot({
          jobId: job.id,
          ownerUserId,
          snapshot,
        }),
      },
    });
    expect(saved.saved.strategyHash).toBe(strategy.strategyHash);
    expect(getBacktestExecutionJob(job.id, ownerUserId)?.status).toBe("running");

    const jobFile = path.join(root, "backtests", "execution-jobs", `${job.id}.json`);
    const running = JSON.parse(fs.readFileSync(jobFile, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(jobFile, JSON.stringify({ ...running, workerPid: 2_000_000_000 }));

    const recovered = await runBacktestExecutionJob(job.id, ownerUserId);
    expect(recovered.recovered).toBe(true);
    expect(recovered.run.id).toBe(saved.saved.id);
    expect(recovered.job).toMatchObject({ status: "completed", attemptCount: 2, savedRunId: saved.saved.id });
    expect(listSavedBacktests(10)).toHaveLength(1);
  });

  it("repairs a result saved before chart evidence without creating a duplicate saved run", async () => {
    const job = createJob("crash-before-chart-evidence");
    const claimed = claimBacktestExecutionJob(job.id, ownerUserId);
    const chartWrite = vi.spyOn(chartEvidenceStore, "saveChartEvidence").mockImplementation(() => {
      throw new Error("simulated process loss before chart sidecar write");
    });

    try {
      await expect(runAndSaveBacktest(claimed.config, {
        ownerUserId,
        agentExecutionRef: claimed.agentExecutionRef,
        beforePersist: () => beginBacktestExecutionJobFinalization(job.id, ownerUserId),
        runnerOptions: {
          expectedStrategyHash: claimed.strategyHash,
          onCandleSnapshot: (snapshot) => saveBacktestExecutionSnapshot({
            jobId: job.id,
            ownerUserId,
            snapshot,
          }),
        },
      })).rejects.toThrow("simulated process loss before chart sidecar write");
    } finally {
      chartWrite.mockRestore();
    }

    expect(getBacktestExecutionJob(job.id, ownerUserId)?.status).toBe("finalizing");
    const incompleteRun = listSavedBacktests(10)[0];
    expect(incompleteRun?.agentExecutionRef).toBe(job.agentExecutionRef);
    expect(incompleteRun?.hasChartEvidence).toBe(true);

    const jobPath = path.join(root, "backtests", "execution-jobs", `${job.id}.json`);
    const finalizing = JSON.parse(fs.readFileSync(jobPath, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(jobPath, JSON.stringify({ ...finalizing, workerPid: 2_000_000_000 }));

    const recovered = await runBacktestExecutionJob(job.id, ownerUserId);
    expect(recovered.job).toMatchObject({ status: "completed", savedRunId: incompleteRun?.id });
    expect(recovered.run.id).toBe(incompleteRun?.id);
    expect(listSavedBacktests(10)).toHaveLength(1);
    expect(recovered.run.hasChartEvidence).toBe(true);
  });

  it("cancels a long isolated canonical simulation before finalization and saves no partial result", async () => {
    const longConfig = {
      ...config(),
      toOpenTime: from + 50_000 * 15 * 60_000,
    };
    const job = createJob("cancel-cooperative-run", longConfig);
    const running = runBacktestExecutionJob(job.id, ownerUserId);
    expect(requestBacktestJobCancellation(job.id, ownerUserId).status).toBe("cancel_requested");

    await expect(running).rejects.toMatchObject({ code: "BACKTEST_CANCELLED" });
    expect(getBacktestExecutionJob(job.id, ownerUserId)).toMatchObject({
      status: "cancelled",
      savedRunId: null,
      errorCode: "CANCELLED_BY_OWNER",
    });
    expect(listSavedBacktests(10)).toHaveLength(0);
  });
});
