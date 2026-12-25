import { runBacktestExecutionJob } from "./backtestExecutionJobRunner";
import { admitAndTrackExecution } from "../runtimeMaintenanceGate";
import { listBacktestExecutionJobsForWorker } from "./backtestExecutionJobStore";

export interface BacktestExecutionJobWorkerTickResult {
  scanned: number;
  attempted: string[];
  completed: string[];
  skipped: string[];
  failed: string[];
  unreadableCount: number;
}

/**
 * Claim the oldest queued/recoverable jobs through the same durable lease used
 * by inline execution. One tick is intentionally sequential and bounded.
 */
export async function runBacktestExecutionJobWorkerTick(options: {
  maxJobs?: number;
  execute?: typeof runBacktestExecutionJob;
} = {}): Promise<BacktestExecutionJobWorkerTickResult & { skippedForMaintenance?: boolean; gateCode?: string }> {
  const admitted = admitAndTrackExecution("backtest-worker", "tick");
  if (!admitted.allowed) {
    return { scanned: 0, attempted: [], completed: [], skipped: [], failed: [], unreadableCount: 0, skippedForMaintenance: true, gateCode: admitted.code };
  }
  try {
  const maxJobs = Math.max(1, Math.min(2, Math.floor(options.maxJobs ?? 1)));
  const inventory = listBacktestExecutionJobsForWorker(100);
  const result: BacktestExecutionJobWorkerTickResult = {
    scanned: inventory.jobs.length,
    attempted: [],
    completed: [],
    skipped: [],
    failed: [],
    unreadableCount: inventory.unreadableCount,
  };
  const execute = options.execute ?? runBacktestExecutionJob;

  for (const job of inventory.jobs) {
    if (result.completed.length + result.failed.length >= maxJobs) break;
    try {
      result.attempted.push(job.id);
      await execute(job.id, job.ownerUserId);
      result.completed.push(job.id);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      if (
        code === "ALREADY_RUNNING" || code === "RECOVERY_AMBIGUOUS" ||
        code === "OWNER_CONCURRENCY_LIMIT" || code === "BACKTEST_CANCELLED"
      ) {
        result.attempted = result.attempted.filter((id) => id !== job.id);
        result.skipped.push(job.id);
      } else {
        result.failed.push(job.id);
      }
    }
  }
  return result;
  } finally {
    admitted.finish();
  }
}

type WorkerGlobal = typeof globalThis & {
  __rextoraBacktestWorkerStarted?: boolean;
};

/** Start the optional single-process poller; repeated instrumentation calls are idempotent. */
export function startBacktestExecutionJobWorker(options: {
  pollIntervalMs?: number;
  tick?: typeof runBacktestExecutionJobWorkerTick;
} = {}): boolean {
  if (
    process.env.NODE_ENV === "test" ||
    process.env.NEXT_PHASE === "phase-production-build" ||
    process.env.npm_lifecycle_event === "build" ||
    process.env.REXTORA_BACKTEST_WORKER_ENABLED !== "1"
  ) {
    return false;
  }
  const workerGlobal = globalThis as WorkerGlobal;
  if (workerGlobal.__rextoraBacktestWorkerStarted) return false;
  workerGlobal.__rextoraBacktestWorkerStarted = true;

  const intervalMs = Math.max(500, Math.min(60_000, Math.floor(options.pollIntervalMs ?? 2_000)));
  const tick = options.tick ?? runBacktestExecutionJobWorkerTick;
  let active = false;
  const runTick = () => {
    if (active) return;
    active = true;
    void tick().then((result) => {
      if (result.completed.length || result.failed.length || result.unreadableCount) {
        console.info("[rextora] Backtest worker tick", {
          scanned: result.scanned,
          completedCount: result.completed.length,
          failedCount: result.failed.length,
          skippedCount: result.skipped.length,
          unreadableCount: result.unreadableCount,
        });
      }
    }).catch((error: unknown) => {
      console.warn("[rextora] Backtest worker tick skipped", error instanceof Error ? error.message : String(error));
    }).finally(() => {
      active = false;
    });
  };
  const timer = setInterval(runTick, intervalMs);
  timer.unref?.();
  setTimeout(runTick, 0).unref?.();
  return true;
}
