/**
 * Persist customer-safe activity events onto the job checkpoint.
 * Isolated from the pure telemetry module so UI copy helpers stay filesystem-free.
 */

import {
  appendSearchActivityEvents,
  sanitizeRecentActivityEvents,
  type StrategySearchActivityEvent,
} from "./activityTelemetry";
import {
  getSearchJob,
  patchSearchCheckpoint,
  type StrategySearchStoreOptions,
} from "./jobStore";

export function appendPersistedSearchActivityEvents(
  jobId: string,
  incoming: readonly StrategySearchActivityEvent[],
  store?: StrategySearchStoreOptions,
): void {
  if (incoming.length === 0) return;
  if (!getSearchJob(jobId, store)) return;
  patchSearchCheckpoint(
    jobId,
    (checkpoint) => ({
      recentActivityEvents: appendSearchActivityEvents(
        sanitizeRecentActivityEvents(checkpoint.recentActivityEvents),
        incoming,
      ),
    }),
    store,
  );
}
