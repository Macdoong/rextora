/**
 * Next.js server instrumentation — recover orphaned strategy-search jobs,
 * then restore an eligible Paper executor after process death.
 * Never auto-starts Live. Never touches SAFE strategy files.
 */
import { EXECUTION_OWNERSHIP_STALE_MS } from "@/src/lib/rextora/strategySearch/executionOwnershipTiming";

const STALE_OWNER_RECHECK_DELAY_MS = EXECUTION_OWNERSHIP_STALE_MS + 2_000;

export function scheduleStaleSearchRecoveryRecheck(
  recheck: () => void | Promise<void>,
): void {
  const timer = setTimeout(() => {
    void Promise.resolve()
      .then(recheck)
      .catch((err: unknown) => {
        console.warn(
          "[rextora] stale search ownership recheck skipped",
          err instanceof Error ? err.message : String(err),
        );
      });
  }, STALE_OWNER_RECHECK_DELAY_MS);
  timer.unref?.();
}

export async function register() {
  if (process.env.NEXT_RUNTIME === "edge") return;
  // Unit tests must never schedule recovery against the default runtime store.
  if (process.env.NODE_ENV === "test") return;
  if (
    process.env.NEXT_PHASE === "phase-production-build" ||
    process.env.npm_lifecycle_event === "build"
  ) {
    return;
  }
  // Explicit local UI verification mode: do not scan or recover operating
  // stores on startup. The default production behavior is unchanged.
  if (process.env.REXTORA_SKIP_STARTUP_RECOVERY === "1") return;
  const { checkNewExecutionAdmission } = await import("@/src/lib/rextora/runtimeMaintenanceGate");
  if (!checkNewExecutionAdmission("instrumentation:boot-recovery").allowed) return;
  // A dedicated Backtest worker must not also recover Search jobs or Paper
  // runtimes when it starts its private Next server instance.
  if (process.env.REXTORA_BACKTEST_WORKER_ONLY === "1") {
    if (process.env.NODE_ENV !== "production") return;
    setTimeout(() => {
      void (async () => {
        let workerModule: typeof import("@/src/lib/rextora/backtest/backtestExecutionJobWorker") | null = null;
        try {
          workerModule = await import("@/src/lib/rextora/backtest/backtestExecutionJobWorker");
          workerModule.startBacktestExecutionJobWorker();
        } catch (err: unknown) {
          workerModule?.markBacktestInitializationFailed(err);
          console.warn("[rextora] Backtest worker startup skipped", err instanceof Error ? err.message : String(err));
        }
      })();
    }, 1_000).unref?.();
    return;
  }
  // next-dev + Turbopack cannot compile Settings/Agent routes while boot-time
  // orphan recovery walks multi-thousand job/trial trees on a shared disk.
  // Production still recovers; development opts in via REXTORA_ORPHAN_RECOVERY=1.
  if (
    process.env.NODE_ENV === "development" &&
    process.env.REXTORA_ORPHAN_RECOVERY !== "1"
  ) {
    return;
  }

  setTimeout(() => {
    void (async () => {
      try {
        const { recoverOrphanSearchJobs } = await import(
          "@/src/lib/rextora/strategySearch/orphanJobRecovery"
        );
        const result = recoverOrphanSearchJobs();
        if ((result.resumed?.length ?? 0) > 0 || (result.errors?.length ?? 0) > 0) {
          console.info("[rextora] orphan search recovery", result);
        }
      } catch (err) {
        console.warn(
          "[rextora] orphan search recovery skipped",
          err instanceof Error ? err.message : err,
        );
      }
      // A process can die shortly before restart while its last persisted
      // heartbeat is still fresh. The first boot sweep must not steal that
      // lease, so schedule one bounded recheck after the lease is stale.
      // The recheck may reconcile interruption only; it cannot auto-resume
      // jobs or reset the configured per-boot resume budget.
      scheduleStaleSearchRecoveryRecheck(async () => {
        const { recoverOrphanSearchJobs } = await import(
          "@/src/lib/rextora/strategySearch/orphanJobRecovery"
        );
        const result = recoverOrphanSearchJobs(undefined, { allowAutoResume: false });
        if ((result.interrupted?.length ?? 0) > 0 || (result.errors?.length ?? 0) > 0) {
          console.info("[rextora] stale search ownership recheck", result);
        }
      });
      try {
        const { recoverPaperRuntimeAfterBoot } = await import(
          "@/src/lib/rextora/paper/paperRuntimeRecovery"
        );
        await recoverPaperRuntimeAfterBoot();
      } catch (err) {
        console.warn(
          "[PAPER RECOVERY] failed reason=" +
            (err instanceof Error ? err.message : String(err)),
        );
      }
      // Keep recovery in the web process only in the backwards-compatible
      // inline mode. An external-worker deployment delegates both new work
      // and restart recovery to its dedicated worker-only Next process.
      if (process.env.REXTORA_BACKTEST_EXECUTION_MODE !== "external_worker") {
        setTimeout(() => {
          void (async () => {
            const workerModule = await import(
              "@/src/lib/rextora/backtest/backtestExecutionJobWorker"
            ).catch(() => null);
            workerModule?.markBacktestInlineInitializationStarted();
            try {
              const { recoverBacktestExecutionJobsAtStartup } = await import(
                "@/src/lib/rextora/backtest/backtestExecutionJobRecovery"
              );
              const result = await recoverBacktestExecutionJobsAtStartup();
              if (result.resumed.length || result.failed.length || result.unreadableCount) {
                console.info("[rextora] Backtest job recovery", {
                  scanned: result.scanned,
                  resumedCount: result.resumed.length,
                  completedCount: result.completed.length,
                  failedCount: result.failed.length,
                  skippedCount: result.skipped.length,
                  unreadableCount: result.unreadableCount,
                });
              }
              workerModule?.markBacktestInlineInitializationCompleted();
            } catch (err) {
              workerModule?.markBacktestInitializationFailed(err);
              console.warn(
                "[rextora] Backtest job recovery skipped",
                err instanceof Error ? err.message : String(err),
              );
            }
            if (
              process.env.NODE_ENV === "production" &&
              process.env.REXTORA_BACKTEST_WORKER_ENABLED === "1"
            ) {
              try {
                const { startBacktestExecutionJobWorker } = workerModule ?? await import(
                  "@/src/lib/rextora/backtest/backtestExecutionJobWorker"
                );
                startBacktestExecutionJobWorker();
              } catch (err) {
                workerModule?.markBacktestInitializationFailed(err);
                console.warn(
                  "[rextora] Backtest worker startup skipped",
                  err instanceof Error ? err.message : String(err),
                );
              }
            }
          })();
        }, 4_000);
      }
    })();
  }, 1500);
}
