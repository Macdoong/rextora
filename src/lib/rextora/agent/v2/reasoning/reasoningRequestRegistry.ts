/**
 * In-flight reasoning attempt deduplication within an owner/session scope.
 */

import type { ReasoningEngineResult, ReasoningInput } from "./reasoningTypes";

export interface ReasoningRequestRecord {
  turnId: string;
  reasoningRequestId: string;
  providerAttempt: number;
  startedAt: string;
  completedAt: string | null;
  timeoutAt: string | null;
  fallbackReason: string | null;
}

const inflight = new Map<string, Promise<ReasoningEngineResult>>();
const completed = new Map<string, ReasoningEngineResult>();

export function createReasoningRequestId(): string {
  return `rr_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
}

export async function dedupeReasoningRun(input: {
  ownerUserId?: string | null;
  sessionId?: string | null;
  turnId: string | null;
  /** New for each explicit retry; billing and conversation attribution still use turnId. */
  requestAttemptId?: string | null;
  run: () => Promise<ReasoningEngineResult>;
}): Promise<ReasoningEngineResult> {
  const ownerUserId = input.ownerUserId?.trim();
  const sessionId = input.sessionId?.trim();
  const turnId = input.turnId?.trim();
  const requestAttemptId = input.requestAttemptId?.trim();
  // A client turn id is not globally unique or trusted without its
  // authenticated owner and persisted session scope. Fail closed by not
  // sharing cached results when any identity component is unavailable.
  if (!ownerUserId || !sessionId || (!turnId && !requestAttemptId)) {
    return input.run();
  }
  const key = JSON.stringify([ownerUserId, sessionId, requestAttemptId || turnId]);
  const done = completed.get(key);
  if (done) return done;

  const existing = inflight.get(key);
  if (existing) return existing;

  const promise = input.run()
    .then((result) => {
      completed.set(key, result);
      return result;
    })
    .finally(() => {
      inflight.delete(key);
    });

  inflight.set(key, promise);
  return promise;
}

export function clearReasoningRequestCache(): void {
  inflight.clear();
  completed.clear();
}

export function extractToolPlanFromPending(
  pending: ReasoningInput["pendingProposedAction"],
): unknown[] | null {
  const raw = pending?.parameters?.toolPlan;
  return Array.isArray(raw) ? raw : null;
}
