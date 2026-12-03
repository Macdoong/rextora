export type PaperHeartbeatFreshness = {
  state: "fresh" | "delayed" | "missing" | "invalid";
  ageMs: number | null;
  expectedIntervalMs: number;
  delayedAfterMs: number;
};

/**
 * Read-only executor-liveness hint. Three configured scan periods are allowed
 * before reporting a delay; this is advisory and never changes session state.
 */
export function classifyPaperHeartbeatFreshness(input: {
  heartbeatAt: string | null | undefined;
  expectedIntervalMs: number;
  nowMs?: number;
}): PaperHeartbeatFreshness {
  const interval = Number.isFinite(input.expectedIntervalMs) && input.expectedIntervalMs > 0
    ? input.expectedIntervalMs
    : 15_000;
  const delayedAfterMs = interval * 3;
  if (!input.heartbeatAt) {
    return { state: "missing", ageMs: null, expectedIntervalMs: interval, delayedAfterMs };
  }
  const timestamp = Date.parse(input.heartbeatAt);
  const now = input.nowMs ?? Date.now();
  if (!Number.isFinite(timestamp) || !Number.isFinite(now) || timestamp > now) {
    return { state: "invalid", ageMs: null, expectedIntervalMs: interval, delayedAfterMs };
  }
  const ageMs = now - timestamp;
  return {
    state: ageMs > delayedAfterMs ? "delayed" : "fresh",
    ageMs,
    expectedIntervalMs: interval,
    delayedAfterMs,
  };
}
