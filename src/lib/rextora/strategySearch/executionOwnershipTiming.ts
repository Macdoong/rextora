/**
 * Cross-runtime timing constants for strategy-search execution ownership.
 * Kept Node-free so Next.js instrumentation and Edge bundles can import safely.
 */

/** Heartbeat interval while a job is actively running in this process. */
export const EXECUTION_OWNERSHIP_HEARTBEAT_MS = 15_000;

/** No heartbeat within this window → owner is stale and may be recovered. */
export const EXECUTION_OWNERSHIP_STALE_MS = 90_000;