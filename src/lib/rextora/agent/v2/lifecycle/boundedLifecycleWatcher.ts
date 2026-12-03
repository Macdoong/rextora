import { reconcileAuthoritativeLifecycle } from "./lifecycleService";

export interface SearchLifecycleSnapshot {
  status: string;
  progress: number | null;
}

export function startBoundedSearchLifecycleWatcher(input: {
  sessionId: string;
  jobId: string;
  readStatus: () => SearchLifecycleSnapshot | Promise<SearchLifecycleSnapshot>;
  /** Resolve when this process's authoritative Search worker settles. */
  waitForCompletion?: Promise<unknown>;
  intervalMs?: number;
  maxPolls?: number;
}): { stop: () => void; done: Promise<void> } {
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let polls = 0;
  let pollingLimitReached = false;
  let lastSignature = "";
  let resolveDone!: () => void;
  const done = new Promise<void>((resolve) => { resolveDone = resolve; });
  const finish = () => {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    resolveDone();
  };
  const recordSnapshot = async () => {
    const snapshot = await input.readStatus();
    const signature = `${snapshot.status}:${snapshot.progress ?? ""}`;
    if (signature !== lastSignature) {
      lastSignature = signature;
      reconcileAuthoritativeLifecycle({
        sessionId: input.sessionId,
        source: "engine_store",
        search: [{ id: input.jobId, status: snapshot.status, progress: snapshot.progress ?? undefined }],
      });
    }
    return snapshot;
  };
  const recordFinalSnapshot = async () => {
    try {
      const snapshot = await recordSnapshot();
      if (["completed", "failed", "cancelled", "interrupted"].includes(snapshot.status)) {
        finish();
      }
    } catch {
      // A final read failure is recovered from the authoritative engine store on session reload.
    }
  };
  const poll = async () => {
    if (stopped) return;
    polls += 1;
    try {
      const snapshot = await recordSnapshot();
      if (["completed", "failed", "cancelled", "interrupted"].includes(snapshot.status)) return finish();
    } catch {
      // A transient store read does not create a false failed event.
    }
    if (polls >= (input.maxPolls ?? 180)) {
      pollingLimitReached = true;
      return finish();
    }
    timer = setTimeout(poll, input.intervalMs ?? 1_000);
    timer.unref?.();
  };
  void poll();
  // Polling is the cross-process recovery path, but an in-process worker can
  // settle between polls. Re-read its terminal state immediately so the
  // persisted AI Desk lifecycle does not depend on an unrelated later read.
  // If bounded polling already ended, retain this one terminal observation;
  // otherwise a long-running in-process Search could settle without a final event.
  void input.waitForCompletion?.then(() => {
    if (stopped) {
      if (pollingLimitReached) void recordFinalSnapshot();
      return;
    }
    if (timer) clearTimeout(timer);
    timer = null;
    void poll();
  }).catch(() => undefined);
  return { stop: finish, done };
}
