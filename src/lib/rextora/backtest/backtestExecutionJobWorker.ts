import { runBacktestExecutionJob } from "./backtestExecutionJobRunner";
import { admitAndTrackExecution } from "../runtimeMaintenanceGate";
import {
  registerRuntimeObservationReader,
  type BacktestInitializationStatus,
} from "../runtimeObservability";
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

type StoredBacktestInitializationStatus = Exclude<BacktestInitializationStatus, "UNKNOWN">;

type BacktestWorkerRuntimeState = {
  timer: ReturnType<typeof setInterval> | null;
  initialTickTimer: ReturnType<typeof setTimeout> | null;
  initializationStatus: StoredBacktestInitializationStatus;
  workerInitialized: boolean;
  inlineRecoveryCompleted: boolean;
  tickInProgress: boolean;
  initializationFailureReason: string | null;
};

type WorkerGlobal = typeof globalThis & {
  __rextoraBacktestWorkerStarted?: boolean;
  __rextoraBacktestWorkerState?: BacktestWorkerRuntimeState;
};

function sanitizeBacktestInitializationReason(reason: unknown): string {
  if (reason instanceof Error && "code" in reason) {
    const code = String((reason as { code?: unknown }).code ?? "").trim();
    if (/^[A-Za-z0-9_:-]{1,64}$/.test(code)) return code;
  }
  const raw =
    reason instanceof Error
      ? reason.message
      : typeof reason === "string"
        ? reason
        : "";
  const cleaned = raw
    .replace(/https?:\/\/\S+/gi, "[url]")
    .replace(/(?:[A-Za-z]:\\|\/)[^\s'"]+/g, "[path]")
    .replace(/(?:token|secret|key|password|authorization)\s*[=:]\s*\S+/gi, "[redacted]")
    .replace(/[\r\n\t\x00-\x1f\x7f]+/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 120);
  return cleaned || "initialization_error";
}

function ensureWorkerState(): BacktestWorkerRuntimeState {
  const workerGlobal = globalThis as WorkerGlobal;
  if (!workerGlobal.__rextoraBacktestWorkerState) {
    workerGlobal.__rextoraBacktestWorkerState = {
      timer: null,
      initialTickTimer: null,
      initializationStatus: "NOT_STARTED",
      workerInitialized: false,
      inlineRecoveryCompleted: false,
      tickInProgress: false,
      initializationFailureReason: null,
    };
  }
  return workerGlobal.__rextoraBacktestWorkerState;
}

registerRuntimeObservationReader("backtest-worker", () => {
  const state = (globalThis as WorkerGlobal).__rextoraBacktestWorkerState;
  return {
    moduleLoaded: true,
    workerInitialized: state ? state.workerInitialized : false,
    initializationStatus: state ? state.initializationStatus : "NOT_STARTED",
    pollingTimerActive: state?.timer != null,
    tickInProgress: state ? state.tickInProgress : false,
    inlineRecoveryCompleted: state ? state.inlineRecoveryCompleted : false,
    initializationFailureReason: state ? state.initializationFailureReason : null,
  };
}, { instanceKey: Symbol.for("rextora.owner.backtest-worker.global") });

export function markBacktestInlineInitializationStarted(): void {
  const state = ensureWorkerState();
  state.initializationStatus = "STARTED";
  state.inlineRecoveryCompleted = false;
  state.initializationFailureReason = null;
}

export function markBacktestInlineInitializationCompleted(): void {
  const state = ensureWorkerState();
  state.inlineRecoveryCompleted = true;
  state.initializationStatus = "COMPLETED";
  state.initializationFailureReason = null;
}

export function markBacktestInitializationSkipped(reason: string): void {
  const state = ensureWorkerState();
  if (state.timer != null) return;
  state.initializationStatus = "SKIPPED";
  state.workerInitialized = false;
  state.initializationFailureReason = sanitizeBacktestInitializationReason(reason);
}

export function markBacktestInitializationFailed(error: unknown): void {
  const state = ensureWorkerState();
  state.workerInitialized = false;
  state.inlineRecoveryCompleted = false;
  state.initializationStatus = "FAILED";
  state.initializationFailureReason = sanitizeBacktestInitializationReason(error);
}

export function stopBacktestExecutionJobWorker(): void {
  const workerGlobal = globalThis as WorkerGlobal;
  const state = workerGlobal.__rextoraBacktestWorkerState;
  if (state) {
    if (state.initialTickTimer != null) {
      clearTimeout(state.initialTickTimer);
      state.initialTickTimer = null;
    }
    if (state.timer != null) {
      clearInterval(state.timer);
      state.timer = null;
    }
    state.workerInitialized = false;
    state.tickInProgress = false;
    state.initializationStatus = "STOPPED";
  }
  workerGlobal.__rextoraBacktestWorkerStarted = false;
}

/** Start the optional single-process poller; repeated instrumentation calls are idempotent. */
export function startBacktestExecutionJobWorker(options: {
  pollIntervalMs?: number;
  tick?: typeof runBacktestExecutionJobWorkerTick;
} = {}): boolean {
  const workerGlobal = globalThis as WorkerGlobal;
  if (workerGlobal.__rextoraBacktestWorkerState?.timer != null) {
    return false;
  }
  if (process.env.NODE_ENV === "test") {
    markBacktestInitializationSkipped("blocked_in_test_env");
    return false;
  }
  if (
    process.env.NEXT_PHASE === "phase-production-build" ||
    process.env.npm_lifecycle_event === "build"
  ) {
    markBacktestInitializationSkipped("blocked_in_build_phase");
    return false;
  }
  if (process.env.REXTORA_BACKTEST_WORKER_ENABLED !== "1") {
    markBacktestInitializationSkipped("worker_disabled_by_env");
    return false;
  }
  const state = ensureWorkerState();
  if (workerGlobal.__rextoraBacktestWorkerStarted && state.timer != null) return false;

  state.initializationStatus = "STARTED";
  state.workerInitialized = false;
  state.initializationFailureReason = null;

  const intervalMs = Math.max(500, Math.min(60_000, Math.floor(options.pollIntervalMs ?? 2_000)));
  const tick = options.tick ?? runBacktestExecutionJobWorkerTick;
  const runTick = () => {
    if (state.tickInProgress) return;
    state.tickInProgress = true;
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
      state.tickInProgress = false;
    });
  };

  let timer: ReturnType<typeof setInterval> | null = null;
  let initialTickTimer: ReturnType<typeof setTimeout> | null = null;
  try {
    timer = setInterval(runTick, intervalMs);
    timer.unref?.();
    initialTickTimer = setTimeout(() => {
      state.initialTickTimer = null;
      runTick();
    }, 0);
    initialTickTimer.unref?.();
    state.timer = timer;
    state.initialTickTimer = initialTickTimer;
    state.workerInitialized = true;
    state.initializationStatus = "COMPLETED";
    state.initializationFailureReason = null;
    workerGlobal.__rextoraBacktestWorkerStarted = true;
    return true;
  } catch (error) {
    if (initialTickTimer != null) clearTimeout(initialTickTimer);
    if (timer != null) clearInterval(timer);
    state.initialTickTimer = null;
    state.timer = null;
    workerGlobal.__rextoraBacktestWorkerStarted = false;
    markBacktestInitializationFailed(error);
    return false;
  }
}
