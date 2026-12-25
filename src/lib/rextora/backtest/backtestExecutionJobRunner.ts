import { findCompletedBacktestByAgentExecutionRef } from "./backtestStore";
import { runAndSaveBacktest } from "./backtestRunner";
import {
  beginBacktestExecutionJobFinalization,
  claimBacktestExecutionJob,
  completeBacktestExecutionJob,
  finalizeBacktestExecutionJobCancellation,
  failBacktestExecutionJob,
  isBacktestExecutionJobCancellationRequested,
  loadBacktestExecutionSnapshots,
  requestBacktestExecutionJobCancellation as requestPersistedCancellation,
  saveBacktestExecutionSnapshot,
  type BacktestExecutionJob,
} from "./backtestExecutionJobStore";
import type { SavedBacktestResult } from "./backtestTypes";
import { BacktestCancellationError, isBacktestCancellationError } from "./backtestCancellation";
import { registerRuntimeObservationReader } from "../runtimeObservability";
import { admitAndTrackExecution, MaintenanceGateBlockedError } from "../runtimeMaintenanceGate";

type BacktestRunnerGlobal = typeof globalThis & {
  __rextoraBacktestActiveControllers?: Map<string, AbortController>;
};

const backtestRunnerGlobal = globalThis as BacktestRunnerGlobal;
const activeBacktestControllers = (backtestRunnerGlobal.__rextoraBacktestActiveControllers ??= new Map<string, AbortController>());

registerRuntimeObservationReader(
  "backtest-runner",
  () => ({ activeControllerCount: backtestRunnerGlobal.__rextoraBacktestActiveControllers?.size ?? 0 }),
  { instanceKey: Symbol.for("rextora.owner.backtest-runner.global") },
);

export function requestBacktestJobCancellation(
  jobId: string,
  ownerUserId: string,
): BacktestExecutionJob {
  const job = requestPersistedCancellation(jobId, ownerUserId);
  if (job.status === "cancel_requested") activeBacktestControllers.get(jobId)?.abort();
  return job;
}

export interface BacktestExecutionJobResult {
  job: BacktestExecutionJob;
  run: SavedBacktestResult;
  recovered: boolean;
}

/** Execute/recover one owner-scoped job through the canonical Backtest engine. */
export async function runBacktestExecutionJob(
  jobId: string,
  ownerUserId: string,
): Promise<BacktestExecutionJobResult> {
  const admitted = admitAndTrackExecution("backtest-runner", jobId);
  if (!admitted.allowed) {
    throw new MaintenanceGateBlockedError(admitted.code, admitted.message);
  }
  let claimed;
  try {
    claimed = claimBacktestExecutionJob(jobId, ownerUserId);
  } catch (err) {
    admitted.finish();
    throw err;
  }
  const controller = new AbortController();
  activeBacktestControllers.set(jobId, controller);

  try {

  // Crash window: result + chart evidence persisted, job completion not yet written.
  const prior = findCompletedBacktestByAgentExecutionRef({
    agentExecutionRef: claimed.agentExecutionRef,
    ownerUserId,
  });
  if (prior) {
    const completed = completeBacktestExecutionJob({
      jobId,
      ownerUserId,
      savedRunId: prior.id,
    });
    return { job: completed, run: prior, recovered: true };
  }

  let saved: SavedBacktestResult;
  try {
    const snapshots = loadBacktestExecutionSnapshots(jobId, ownerUserId);
    const cooperativeCheckpoint = {
      barInterval: 128,
      onBarCheckpoint: async () => {
        await new Promise<void>((resolve) => setImmediate(resolve));
        if (controller.signal.aborted || isBacktestExecutionJobCancellationRequested(jobId, ownerUserId)) {
          throw new BacktestCancellationError();
        }
      },
    };
    const result = await runAndSaveBacktest(claimed.config, {
      ownerUserId,
      agentExecutionRef: claimed.agentExecutionRef,
      beforePersist: () => {
        beginBacktestExecutionJobFinalization(jobId, ownerUserId);
      },
      runnerOptions: {
        expectedStrategyHash: claimed.strategyHash,
        candleSnapshots: snapshots,
        cooperativeCheckpoint,
        signal: controller.signal,
        onCandleSnapshot: (snapshot) => {
          saveBacktestExecutionSnapshot({ jobId, ownerUserId, snapshot });
        },
      },
    });
    saved = result.saved;
  } catch (error) {
    if (isBacktestCancellationError(error)) {
      finalizeBacktestExecutionJobCancellation(jobId, ownerUserId);
      throw error;
    }
    // Preserve a result that completed just before a response/persistence error.
    const recovered = findCompletedBacktestByAgentExecutionRef({
      agentExecutionRef: claimed.agentExecutionRef,
      ownerUserId,
    });
    if (recovered) {
      const completed = completeBacktestExecutionJob({
        jobId,
        ownerUserId,
        savedRunId: recovered.id,
      });
      return { job: completed, run: recovered, recovered: true };
    }
    failBacktestExecutionJob({
      jobId,
      ownerUserId,
      errorCode: error instanceof Error && "code" in error ? String(error.code) : "BACKTEST_EXECUTION_FAILED",
      errorDetail: error instanceof Error ? error.message : String(error),
    });
    throw error;
  }

  // If this write fails, leave the job running: a later process can verify and
  // reconcile the exact saved run instead of executing a duplicate.
  const completed = completeBacktestExecutionJob({
    jobId,
    ownerUserId,
    savedRunId: saved.id,
  });
  return { job: completed, run: saved, recovered: false };
  } finally {
    if (activeBacktestControllers.get(jobId) === controller) activeBacktestControllers.delete(jobId);
    admitted.finish();
  }
}
