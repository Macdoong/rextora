import { runBacktestExecutionJob } from "./backtestExecutionJobRunner";
import { listBacktestExecutionJobsForRecovery } from "./backtestExecutionJobStore";

export interface BacktestExecutionJobRecoveryResult {
  scanned: number;
  resumed: string[];
  completed: string[];
  failed: string[];
  skipped: string[];
  unreadableCount: number;
}

const MAX_STARTUP_RESUMES = 2;

/**
 * Recover only a small, oldest-first slice of persisted simulation jobs.
 * The job runner's process lease prevents stealing work from a live worker.
 */
export async function recoverBacktestExecutionJobsAtStartup(
  options: {
    maxResumes?: number;
    execute?: typeof runBacktestExecutionJob;
  } = {},
): Promise<BacktestExecutionJobRecoveryResult> {
  const maxResumes = Math.max(0, Math.min(MAX_STARTUP_RESUMES, Math.floor(options.maxResumes ?? MAX_STARTUP_RESUMES)));
  const inventory = listBacktestExecutionJobsForRecovery(100);
  const result: BacktestExecutionJobRecoveryResult = {
    scanned: inventory.jobs.length,
    resumed: [],
    completed: [],
    failed: [],
    skipped: [],
    unreadableCount: inventory.unreadableCount,
  };
  const execute = options.execute ?? runBacktestExecutionJob;
  let started = 0;

  for (const job of inventory.jobs) {
    if (started >= maxResumes) {
      result.skipped.push(job.id);
      continue;
    }
    started += 1;
    try {
      result.resumed.push(job.id);
      await execute(job.id, job.ownerUserId);
      result.completed.push(job.id);
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      if (code === "ALREADY_RUNNING" || code === "RECOVERY_AMBIGUOUS" || code === "OWNER_CONCURRENCY_LIMIT") {
        result.resumed = result.resumed.filter((id) => id !== job.id);
        result.skipped.push(job.id);
      } else {
        result.failed.push(job.id);
      }
    }
  }
  return result;
}
