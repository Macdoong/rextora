import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  clearReasoningRequestCache,
  dedupeReasoningRun,
} from "../src/lib/rextora/agent/v2/reasoning/reasoningRequestRegistry";

describe("reasoningRequestRegistry", () => {
  beforeEach(() => {
    clearReasoningRequestCache();
  });

  it("reuses in-flight result for the same turnId", async () => {
    const run = vi.fn(async () => ({
      artifact: { reasoningId: "r1" },
      validation: { ok: true, artifact: null, issues: [], blocked: false, blockedReason: null },
      usedFallback: false,
      providerErrorKo: null,
      providerLatencyMs: 10,
    }));

    const scope = { ownerUserId: "owner-1", sessionId: "session-1", turnId: "turn-1" };
    const p1 = dedupeReasoningRun({ ...scope, run });
    const p2 = dedupeReasoningRun({ ...scope, run });
    const [a, b] = await Promise.all([p1, p2]);
    expect(run).toHaveBeenCalledTimes(1);
    expect(a).toBe(b);
  });

  it("runs separately for different turnIds", async () => {
    let n = 0;
    const run = vi.fn(async () => {
      n += 1;
      return {
        artifact: { reasoningId: `r${n}` },
        validation: { ok: true, artifact: null, issues: [], blocked: false, blockedReason: null },
        usedFallback: false,
        providerErrorKo: null,
        providerLatencyMs: 10,
      };
    });

    const scope = { ownerUserId: "owner-1", sessionId: "session-1" };
    await dedupeReasoningRun({ ...scope, turnId: "turn-a", run });
    await dedupeReasoningRun({ ...scope, turnId: "turn-b", run });
    expect(run).toHaveBeenCalledTimes(2);
  });

  it("runs a fresh retry attempt for the same persisted conversation turn", async () => {
    const run = vi.fn(async () => ({
      artifact: { reasoningId: `r${run.mock.calls.length}` },
      validation: { ok: true, artifact: null, issues: [], blocked: false, blockedReason: null },
      usedFallback: false,
      providerErrorKo: null,
      providerLatencyMs: 10,
    }));

    const scope = { ownerUserId: "owner-1", sessionId: "session-1", turnId: "stable-turn" };
    await dedupeReasoningRun({ ...scope, requestAttemptId: "attempt-1", run });
    await dedupeReasoningRun({ ...scope, requestAttemptId: "attempt-2", run });
    await dedupeReasoningRun({ ...scope, requestAttemptId: "attempt-2", run });

    expect(run).toHaveBeenCalledTimes(2);
  });

  it("does not cache when authenticated owner or session scope is missing", async () => {
    const run = vi.fn(async () => ({
      artifact: { reasoningId: `r${run.mock.calls.length}` },
      validation: { ok: true, artifact: null, issues: [], blocked: false, blockedReason: null },
      usedFallback: false,
      providerErrorKo: null,
      providerLatencyMs: 10,
    }));

    await dedupeReasoningRun({ turnId: "turn-unscoped", run });
    await dedupeReasoningRun({ turnId: "turn-unscoped", run });
    await dedupeReasoningRun({ ownerUserId: "owner-1", turnId: "turn-owner-only", run });
    await dedupeReasoningRun({ ownerUserId: "owner-1", turnId: "turn-owner-only", run });

    expect(run).toHaveBeenCalledTimes(4);
  });
});
