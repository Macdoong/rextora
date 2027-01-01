import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  BacktestExecutionJobError,
  beginBacktestExecutionJobFinalization,
  claimBacktestExecutionJob,
  completeBacktestExecutionJob,
  createBacktestExecutionJob,
  failBacktestExecutionJob,
  finalizeBacktestExecutionJobCancellation,
  getBacktestExecutionJob,
  isBacktestExecutionWorkerAlive,
  loadBacktestExecutionSnapshots,
  saveBacktestExecutionSnapshot,
  requestBacktestExecutionJobCancellation,
} from "../src/lib/rextora/backtest/backtestExecutionJobStore";
import type { BacktestConfig } from "../src/lib/rextora/backtest/backtestTypes";
import type { BacktestCandleSnapshot } from "../src/lib/rextora/backtest/backtestRunner";

const priorRoot = process.env.REXTORA_BACKTESTS_DIR;
const priorPendingLimit = process.env.REXTORA_BACKTEST_MAX_PENDING_PER_OWNER;
const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-jobs-"));

beforeEach(() => {
  process.env.REXTORA_BACKTESTS_DIR = root;
});

afterAll(() => {
  // Keep each test's idempotency/ownership assertions isolated.
  fs.rmSync(path.join(root, "execution-jobs"), { recursive: true, force: true });
});

afterEach(() => {
  if (priorRoot === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
  else process.env.REXTORA_BACKTESTS_DIR = priorRoot;
  if (priorPendingLimit === undefined) delete process.env.REXTORA_BACKTEST_MAX_PENDING_PER_OWNER;
  else process.env.REXTORA_BACKTEST_MAX_PENDING_PER_OWNER = priorPendingLimit;
  fs.rmSync(root, { recursive: true, force: true });
});

const baseConfig = (): BacktestConfig => ({
  strategyId: "strategy_owner_a",
  symbols: ["BTCUSDT"],
  timeframe: "15m",
  fromOpenTime: Date.UTC(2026, 0, 1),
  toOpenTime: Date.UTC(2026, 0, 1) + 15 * 60_000,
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
});

function create(key = "request-1", config = baseConfig()) {
  return createBacktestExecutionJob({
    ownerUserId: "user_owner_a",
    idempotencyKey: key,
    strategyHash: "a".repeat(64),
    config,
  });
}

const snapshot = (): BacktestCandleSnapshot => {
  const first = baseConfig().fromOpenTime!;
  return {
    symbol: "BTCUSDT",
    timeframe: "15m",
    dataSource: "synthetic-test",
    requestedFrom: new Date(first).toISOString(),
    requestedTo: new Date(first + 15 * 60_000).toISOString(),
    actualFirstCandleTime: new Date(first).toISOString(),
    actualLastCandleTime: new Date(first).toISOString(),
    intervalMs: 15 * 60_000,
    candles: [{ openTime: first, open: 100, high: 102, low: 99, close: 101, volume: 4 }],
  };
};

describe("durable owner-scoped Backtest execution jobs", () => {
  it("creates a frozen, owner-scoped queued job and deduplicates the same request", () => {
    const first = create();
    const duplicate = create();

    expect(first.created).toBe(true);
    expect(first.job).toMatchObject({ status: "queued", ownerUserId: "user_owner_a", attemptCount: 0 });
    expect(first.job.idempotencyRef).not.toContain("request-1");
    expect(duplicate.created).toBe(false);
    expect(duplicate.job.id).toBe(first.job.id);
    expect(duplicate.job.config).toEqual(baseConfig());
  });

  it("rejects reusing an idempotency key for different execution inputs", () => {
    create();
    expect(() => create("request-1", { ...baseConfig(), balance: 12_000 })).toThrowError(
      expect.objectContaining({ code: "IDEMPOTENCY_CONFLICT" }),
    );
  });

  it("bounds each owner's queued Backtest admission while preserving idempotent retries", () => {
    process.env.REXTORA_BACKTEST_MAX_PENDING_PER_OWNER = "2";
    const first = create("queue-cap-1");
    const second = create("queue-cap-2", { ...baseConfig(), balance: 11_000 });

    expect(first.created).toBe(true);
    expect(second.created).toBe(true);
    expect(create("queue-cap-1").created).toBe(false);
    expect(() => create("queue-cap-3", { ...baseConfig(), balance: 12_000 })).toThrowError(
      expect.objectContaining({ code: "OWNER_PENDING_LIMIT" }),
    );

    const otherOwner = createBacktestExecutionJob({
      ownerUserId: "user_owner_b",
      idempotencyKey: "queue-cap-other-owner",
      strategyHash: "b".repeat(64),
      config: baseConfig(),
    });
    expect(otherOwner.created).toBe(true);
  });

  it("requires owner access and returns no cross-owner job detail", () => {
    const job = create().job;
    expect(getBacktestExecutionJob(job.id, "user_other")).toBeNull();
    expect(() => claimBacktestExecutionJob(job.id, "user_other")).toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
  });

  it("requires explicit immutable date bounds and unique symbols", () => {
    expect(() => create("missing-range", { ...baseConfig(), toOpenTime: undefined })).toThrowError(
      expect.objectContaining({ code: "UNFROZEN_BACKTEST_CONFIG" }),
    );
    expect(() => create("duplicate-symbols", { ...baseConfig(), symbols: ["BTCUSDT", "BTCUSDT"] })).toThrowError(
      expect.objectContaining({ code: "INVALID_SYMBOLS" }),
    );
  });

  it("claims queued work once and prevents a second live-worker claim", () => {
    const job = create().job;
    const claimed = claimBacktestExecutionJob(job.id, job.ownerUserId);
    expect(claimed).toMatchObject({ status: "running", attemptCount: 1, workerPid: process.pid });
    expect(() => claimBacktestExecutionJob(job.id, job.ownerUserId)).toThrowError(
      expect.objectContaining({ code: "ALREADY_RUNNING" }),
    );
  });

  it("cancels queued work without claiming a worker or creating a result", () => {
    const job = create("cancel-before-start").job;
    const cancelled = requestBacktestExecutionJobCancellation(job.id, job.ownerUserId);
    expect(cancelled).toMatchObject({ status: "cancelled", attemptCount: 0, savedRunId: null, errorCode: "CANCELLED_BY_OWNER" });
    expect(getBacktestExecutionJob(job.id, job.ownerUserId)?.status).toBe("cancelled");
    expect(() => claimBacktestExecutionJob(job.id, job.ownerUserId)).toThrowError(
      expect.objectContaining({ code: "INVALID_TRANSITION" }),
    );
  });

  it("serializes a running cancellation before result finalization", () => {
    const job = create("cancel-before-finalize").job;
    claimBacktestExecutionJob(job.id, job.ownerUserId);
    expect(requestBacktestExecutionJobCancellation(job.id, job.ownerUserId).status).toBe("cancel_requested");
    expect(() => beginBacktestExecutionJobFinalization(job.id, job.ownerUserId)).toThrowError(
      expect.objectContaining({ code: "BACKTEST_CANCELLED" }),
    );
    expect(finalizeBacktestExecutionJobCancellation(job.id, job.ownerUserId)).toMatchObject({
      status: "cancelled",
      savedRunId: null,
      errorCode: "CANCELLED_BY_OWNER",
    });
    expect(() => completeBacktestExecutionJob({
      jobId: job.id,
      ownerUserId: job.ownerUserId,
      savedRunId: "bt_not_saved",
    })).toThrowError(expect.objectContaining({ code: "INVALID_TRANSITION" }));
  });

  it("persists cancellation when the original worker process is already gone", () => {
    const job = create("cancel-after-worker-loss").job;
    const claimed = claimBacktestExecutionJob(job.id, job.ownerUserId);
    expect(requestBacktestExecutionJobCancellation(job.id, job.ownerUserId).status).toBe("cancel_requested");
    const file = path.join(root, "execution-jobs", `${job.id}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...claimed, status: "cancel_requested", workerPid: 2_000_000_000 }));

    expect(() => claimBacktestExecutionJob(job.id, job.ownerUserId)).toThrowError(
      expect.objectContaining({ code: "BACKTEST_CANCELLED" }),
    );
    expect(getBacktestExecutionJob(job.id, job.ownerUserId)).toMatchObject({
      status: "cancelled",
      savedRunId: null,
      workerPid: null,
      errorCode: "CANCELLED_BY_OWNER",
    });
  });

  it("rejects cancellation after the finalization lease wins the store lock", () => {
    const job = create("cancel-after-finalize").job;
    claimBacktestExecutionJob(job.id, job.ownerUserId);
    expect(beginBacktestExecutionJobFinalization(job.id, job.ownerUserId).status).toBe("finalizing");
    expect(() => requestBacktestExecutionJobCancellation(job.id, job.ownerUserId)).toThrowError(
      expect.objectContaining({ code: "CANCELLATION_TOO_LATE" }),
    );
    expect(getBacktestExecutionJob(job.id, job.ownerUserId)?.status).toBe("finalizing");
  });

  it("records a failed finalization instead of leaving the job active forever", () => {
    const job = create("failed-after-finalization").job;
    claimBacktestExecutionJob(job.id, job.ownerUserId);
    beginBacktestExecutionJobFinalization(job.id, job.ownerUserId);

    expect(failBacktestExecutionJob({
      jobId: job.id,
      ownerUserId: job.ownerUserId,
      errorCode: "RESULT_PERSISTENCE_FAILED",
      errorDetail: "isolated persistence failure",
    })).toMatchObject({ status: "failed", errorCode: "RESULT_PERSISTENCE_FAILED" });
  });

  it("does not allow another owner to request job cancellation", () => {
    const job = create("cancel-owner-check").job;
    expect(() => requestBacktestExecutionJobCancellation(job.id, "user_other")).toThrowError(
      expect.objectContaining({ code: "NOT_FOUND" }),
    );
    expect(getBacktestExecutionJob(job.id, job.ownerUserId)?.status).toBe("queued");
  });

  it("bounds owner concurrency and records process-loss interruption before retry", () => {
    const first = create("concurrency-first").job;
    const second = create("concurrency-second", { ...baseConfig(), balance: 11_000 }).job;
    claimBacktestExecutionJob(first.id, first.ownerUserId);
    expect(() => claimBacktestExecutionJob(second.id, second.ownerUserId)).toThrowError(
      expect.objectContaining({ code: "OWNER_CONCURRENCY_LIMIT" }),
    );

    const firstFile = path.join(root, "execution-jobs", `${first.id}.json`);
    const running = JSON.parse(fs.readFileSync(firstFile, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(firstFile, JSON.stringify({ ...running, workerPid: 2_000_000_000 }));
    const resumed = claimBacktestExecutionJob(first.id, first.ownerUserId);
    expect(resumed).toMatchObject({ status: "running", attemptCount: 2, errorCode: null });
    expect(getBacktestExecutionJob(first.id, first.ownerUserId)?.attemptCount).toBe(2);
  });

  it.each(["cancel_requested", "finalizing"] as const)(
    "keeps the owner concurrency slot occupied while the first job is %s",
    (activePhase) => {
      const first = create(`active-phase-${activePhase}-first`).job;
      const second = create(`active-phase-${activePhase}-second`, { ...baseConfig(), balance: 11_000 }).job;
      claimBacktestExecutionJob(first.id, first.ownerUserId);

      if (activePhase === "cancel_requested") {
        requestBacktestExecutionJobCancellation(first.id, first.ownerUserId);
      } else {
        beginBacktestExecutionJobFinalization(first.id, first.ownerUserId);
      }

      expect(() => claimBacktestExecutionJob(second.id, second.ownerUserId)).toThrowError(
        expect.objectContaining({ code: "OWNER_CONCURRENCY_LIMIT" }),
      );
      expect(getBacktestExecutionJob(second.id, second.ownerUserId)?.status).toBe("queued");
    },
  );

  it("does not exceed the bounded recovery attempt count", () => {
    const job = create("attempt-limit").job;
    const file = path.join(root, "execution-jobs", `${job.id}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...job, status: "running", workerPid: 2_000_000_000, workerHostId: os.hostname(), attemptCount: 3 }));
    expect(() => claimBacktestExecutionJob(job.id, job.ownerUserId)).toThrowError(
      expect.objectContaining({ code: "ATTEMPT_LIMIT" }),
    );
    expect(getBacktestExecutionJob(job.id, job.ownerUserId)?.status).toBe("interrupted");
  });

  it("persists immutable per-symbol candles and reloads only checksum-matching inputs", () => {
    const job = create().job;
    claimBacktestExecutionJob(job.id, job.ownerUserId);
    const saved = saveBacktestExecutionSnapshot({ jobId: job.id, ownerUserId: job.ownerUserId, snapshot: snapshot() });
    expect(saved.snapshots.BTCUSDT?.candleCount).toBe(1);
    expect(loadBacktestExecutionSnapshots(job.id, job.ownerUserId)).toEqual({ BTCUSDT: snapshot() });
    expect(() => saveBacktestExecutionSnapshot({
      jobId: job.id,
      ownerUserId: job.ownerUserId,
      snapshot: { ...snapshot(), candles: [{ ...snapshot().candles[0]!, close: 100.5 }] },
    })).toThrowError(expect.objectContaining({ code: "SNAPSHOT_IMMUTABLE" }));
    expect(loadBacktestExecutionSnapshots(job.id, job.ownerUserId)).toEqual({ BTCUSDT: snapshot() });
  });

  it("reclaims a job only after the recorded worker process is gone", () => {
    const job = create().job;
    const claimed = claimBacktestExecutionJob(job.id, job.ownerUserId);
    const file = path.join(root, "execution-jobs", `${job.id}.json`);
    fs.writeFileSync(file, JSON.stringify({ ...claimed, workerPid: 2_000_000_000 }));

    const reclaimed = claimBacktestExecutionJob(job.id, job.ownerUserId);
    expect(reclaimed).toMatchObject({ status: "running", attemptCount: 2, workerPid: process.pid });
  });

  it("never treats a different worker host as a dead local process", () => {
    const job = create("remote-worker").job;
    const file = path.join(root, "execution-jobs", `${job.id}.json`);
    fs.writeFileSync(file, JSON.stringify({
      ...job,
      status: "running",
      workerPid: 2_000_000_000,
      workerHostId: "another-host",
    }));

    expect(isBacktestExecutionWorkerAlive(2_000_000_000, "another-host")).toBeNull();
    expect(() => claimBacktestExecutionJob(job.id, job.ownerUserId)).toThrowError(
      expect.objectContaining({ code: "RECOVERY_AMBIGUOUS" }),
    );
    expect(getBacktestExecutionJob(job.id, job.ownerUserId)?.status).toBe("running");
  });

  it("uses typed persistence errors for invalid transition attempts", () => {
    const job = create().job;
    expect(() => saveBacktestExecutionSnapshot({ jobId: job.id, ownerUserId: job.ownerUserId, snapshot: snapshot() }))
      .toThrowError(expect.objectContaining({ code: "INVALID_TRANSITION" }));
    try {
      saveBacktestExecutionSnapshot({ jobId: job.id, ownerUserId: job.ownerUserId, snapshot: snapshot() });
    } catch (error) {
      expect(error).toBeInstanceOf(BacktestExecutionJobError);
    }
  });
});
