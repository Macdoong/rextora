import { describe, expect, it, vi } from "vitest";
import {
  getBacktestJobStatus,
  isBacktestJobHandle,
  submitOrResumeBacktestJob,
  waitForBacktestJob,
  type BacktestJobHandle,
  type BacktestJobRequest,
} from "../src/lib/rextora/backtest/backtestJobClient";

function handle(): BacktestJobHandle {
  const request: BacktestJobRequest = {
    strategyId: "strategy-owner",
    strategyHash: "a".repeat(64),
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    fromOpenTime: Date.UTC(2026, 0, 1),
    toOpenTime: Date.UTC(2026, 0, 2),
    feeRate: 0.0004,
    slippageRate: 0.0002,
    save: true,
    asyncJob: true,
    idempotencyKey: "same-idempotency-key",
  };
  return { version: 1, jobId: "btx_mtest_123456789abc", idempotencyKey: request.idempotencyKey, request, savedAt: Date.now() };
}

function jsonResponse(data: unknown, status = 200): Response {
  return new Response(JSON.stringify({ ok: true, data }), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("owner-scoped Backtest job client", () => {
  it("validates persisted handles and submits only the same idempotency-bound request", async () => {
    const pending = handle();
    expect(isBacktestJobHandle(pending)).toBe(true);
    expect(isBacktestJobHandle({ ...pending, request: { ...pending.request, idempotencyKey: "other" } })).toBe(false);
    const fetcher = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual(pending.request);
      return jsonResponse({ id: pending.jobId, status: "queued", created: false }, 202);
    });

    await expect(submitOrResumeBacktestJob(pending, fetcher)).resolves.toBe(pending.jobId);
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("nudges the exact idempotent request after process-loss status and returns persisted completion", async () => {
    const pending = handle();
    const fetcher = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (init?.method === "POST") {
        expect(JSON.parse(String(init.body))).toEqual(pending.request);
        return jsonResponse({ id: pending.jobId, status: "running", created: false }, 202);
      }
      if (url.includes("jobId=")) {
        const count = fetcher.mock.calls.filter(([callInput, callInit]) => callInit?.method !== "POST" && String(callInput).includes("jobId=")).length;
        if (count === 1) return jsonResponse({ id: pending.jobId, status: "interrupted", attemptCount: 1, savedRunId: null, errorCode: "WORKER_PROCESS_LOST" });
        if (count === 2) return jsonResponse({ id: pending.jobId, status: "running", attemptCount: 2, savedRunId: null, errorCode: null });
        return jsonResponse({ id: pending.jobId, status: "completed", attemptCount: 2, savedRunId: "bt_saved_123456", errorCode: null });
      }
      throw new Error(`Unexpected request ${url}`);
    });
    const updates: string[] = [];

    const result = await waitForBacktestJob(pending, pending.jobId!, {
      fetcher,
      intervalMs: 250,
      onStatus: (status) => updates.push(status.status),
    });

    expect(result).toMatchObject({ status: "completed", savedRunId: "bt_saved_123456" });
    expect(updates).toEqual(["interrupted", "running", "completed"]);
    expect(fetcher.mock.calls.filter(([, init]) => init?.method === "POST")).toHaveLength(1);
  });

  it("treats failed jobs as terminal and does not submit them again", async () => {
    const pending = handle();
    const fetcher = vi.fn(async () => jsonResponse({
      id: pending.jobId,
      status: "failed",
      attemptCount: 1,
      savedRunId: null,
      errorCode: "BACKTEST_EXECUTION_FAILED",
    }));

    await expect(waitForBacktestJob(pending, pending.jobId!, { fetcher })).resolves.toMatchObject({ status: "failed" });
    expect(fetcher).toHaveBeenCalledTimes(1);
  });

  it("stops polling when the page aborts", async () => {
    const pending = handle();
    const controller = new AbortController();
    controller.abort();
    const fetcher = vi.fn();

    await expect(waitForBacktestJob(pending, pending.jobId!, { signal: controller.signal, fetcher }))
      .rejects.toMatchObject({ name: "AbortError" });
    expect(fetcher).not.toHaveBeenCalled();
  });

  it("rejects owner-mismatched or malformed status payloads", async () => {
    const pending = handle();
    const fetcher = vi.fn(async () => jsonResponse({
      id: "btx_other_abcdef123456",
      status: "running",
      attemptCount: 1,
      savedRunId: null,
      errorCode: null,
    }));

    await expect(getBacktestJobStatus(pending.jobId!, fetcher)).rejects.toMatchObject({ code: "BACKTEST_JOB_STATUS_INVALID" });
  });
});
