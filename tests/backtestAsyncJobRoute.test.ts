import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ run: vi.fn(), cancel: vi.fn() }));
vi.mock("../src/lib/rextora/backtest/backtestExecutionJobRunner", () => ({
  runBacktestExecutionJob: mocks.run,
  requestBacktestJobCancellation: mocks.cancel,
}));

import { GET, POST } from "../app/api/rextora/backtest/run/route";
import { POST as cancelJob } from "../app/api/rextora/backtest/jobs/[jobId]/cancel/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { getBacktestExecutionJob } from "../src/lib/rextora/backtest/backtestExecutionJobStore";

let root = "";
let priorEnv: Record<string, string | undefined> = {};

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-async-route-"));
  for (const key of [
    "REXTORA_DATA_DIR",
    "REXTORA_STRATEGIES_DIR",
    "REXTORA_BACKTESTS_DIR",
    "REXTORA_BACKTEST_EXECUTION_MODE",
    "REXTORA_BACKTEST_MAX_PENDING_PER_OWNER",
    "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
  ]) priorEnv[key] = process.env[key];
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  invalidateJsonStoreCache();
  mocks.run.mockReset().mockResolvedValue(undefined);
  mocks.cancel.mockReset();
});

afterEach(() => {
  invalidateJsonStoreCache();
  for (const [key, value] of Object.entries(priorEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  priorEnv = {};
  fs.rmSync(root, { recursive: true, force: true });
});

async function actor(username: string) {
  const user = await createUser({
    username,
    displayName: username,
    role: "operator",
    password: `${username}-async-backtest-test-password`,
  });
  return {
    user,
    cookie: `${AUTH_SESSION_COOKIE}=${createSession(user.userId).token}`,
  };
}

function request(pathname: string, cookie: string, body?: unknown): Request {
  return new Request(`http://localhost${pathname}`, {
    method: body === undefined ? "GET" : "POST",
    headers: {
      Cookie: cookie,
      Origin: "http://localhost",
      ...(body === undefined ? {} : { "content-type": "application/json" }),
    },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
}

describe("durable Backtest job API", () => {
  it("persists exact millisecond bounds without running the worker", async () => {
    ensureStrategyStore();
    const owner = await actor("exact_bounds_owner");
    const stranger = await actor("exact_bounds_other");
    const strategy = createStrategy({ name: "exact bounds fixture", timeframe: "15m", ownerUserId: owner.user.userId });
    const fromOpenTime = Date.UTC(2025, 0, 1, 0, 0, 0, 123);
    const toOpenTime = Date.UTC(2025, 0, 3, 23, 59, 59, 456);
    const body = { strategyId: strategy.id, symbols: ["BTCUSDT"], timeframe: "15m", fromOpenTime, toOpenTime,
      save: true, asyncJob: true, idempotencyKey: "exact-bounds-fixture" };
    const denied = await POST(request("/api/rextora/backtest/run", stranger.cookie, body));
    expect(denied.status).toBe(404);
    const response = await POST(request("/api/rextora/backtest/run", owner.cookie, body));
    expect(response.status).toBe(202);
    const { data } = await response.json() as { data: { id: string } };
    expect(getBacktestExecutionJob(data.id, owner.user.userId)?.config).toMatchObject({ fromOpenTime, toOpenTime });
    expect(getBacktestExecutionJob(data.id, stranger.user.userId)).toBeNull();
    expect(mocks.run).toHaveBeenCalledTimes(1);
  });
  it("requires Backtest permission and forwards cancellation only for the authenticated owner", async () => {
    ensureStrategyStore();
    const owner = await actor("async_backtest_cancel_owner");
    const job = {
      id: "btx_test_0123456789ab",
      status: "cancel_requested",
      errorCode: null,
    };
    mocks.cancel.mockReturnValue(job);

    const response = await cancelJob(
      request(`/api/rextora/backtest/jobs/${job.id}/cancel`, owner.cookie, {}),
      { params: Promise.resolve({ jobId: job.id }) },
    );
    expect(response.status).toBe(202);
    expect(await response.json()).toMatchObject({ ok: true, data: job });
    expect(mocks.cancel).toHaveBeenCalledWith(job.id, owner.user.userId);

    const unauthorized = await cancelJob(
      new Request(`http://localhost/api/rextora/backtest/jobs/${job.id}/cancel`, { method: "POST" }),
      { params: Promise.resolve({ jobId: job.id }) },
    );
    expect(unauthorized.status).toBe(401);
    expect(mocks.cancel).toHaveBeenCalledTimes(1);
  });

  it("creates an owner-bound job, returns promptly, and supports idempotent reconnect/status reads", async () => {
    ensureStrategyStore();
    const owner = await actor("async_backtest_owner");
    const foreign = await actor("async_backtest_foreign");
    const strategy = createStrategy({ name: "async Backtest route fixture", timeframe: "15m", ownerUserId: owner.user.userId });
    const body = {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 0, 1),
      toOpenTime: Date.UTC(2026, 0, 2),
      save: true,
      asyncJob: true,
      idempotencyKey: "approved-ui-request-1",
    };

    const first = await POST(request("/api/rextora/backtest/run", owner.cookie, body));
    const firstBody = await first.json() as { data: { id: string; status: string; created: boolean; statusUrl: string } };
    expect(first.status).toBe(202);
    expect(firstBody.data).toMatchObject({ status: "queued", created: true });
    expect(firstBody.data.statusUrl).toContain(encodeURIComponent(firstBody.data.id));
    expect(JSON.stringify(firstBody)).not.toContain("approved-ui-request-1");
    expect(mocks.run).toHaveBeenCalledWith(firstBody.data.id, owner.user.userId);

    const reconnect = await POST(request("/api/rextora/backtest/run", owner.cookie, body));
    const reconnectBody = await reconnect.json() as { data: { id: string; created: boolean } };
    expect(reconnect.status).toBe(202);
    expect(reconnectBody.data).toMatchObject({ id: firstBody.data.id, created: false });

    const ownStatus = await GET(request(firstBody.data.statusUrl, owner.cookie));
    const ownBody = await ownStatus.json() as { data: Record<string, unknown> };
    expect(ownStatus.status).toBe(200);
    expect(ownBody.data).toMatchObject({ id: firstBody.data.id, status: "queued", symbols: ["BTCUSDT"] });
    expect(ownBody.data).not.toHaveProperty("ownerUserId");
    expect(ownBody.data).not.toHaveProperty("strategyHash");
    expect(ownBody.data).not.toHaveProperty("config");

    const foreignStatus = await GET(request(firstBody.data.statusUrl, foreign.cookie));
    expect(foreignStatus.status).toBe(404);
  });

  it("does not create an async job unless the caller explicitly requests a saved run", async () => {
    ensureStrategyStore();
    const owner = await actor("async_backtest_unsaved");
    const strategy = createStrategy({ name: "async unsaved fixture", timeframe: "15m", ownerUserId: owner.user.userId });
    const response = await POST(request("/api/rextora/backtest/run", owner.cookie, {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 0, 1),
      toOpenTime: Date.UTC(2026, 0, 2),
      asyncJob: true,
      idempotencyKey: "unsaved-request",
    }));
    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ code: "BACKTEST_JOB_SAVE_REQUIRED" });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("returns a bounded admission response when an owner's pending Backtest queue is full", async () => {
    ensureStrategyStore();
    const owner = await actor("async_backtest_queue_cap");
    const strategy = createStrategy({ name: "queue cap fixture", timeframe: "15m", ownerUserId: owner.user.userId });
    process.env.REXTORA_BACKTEST_EXECUTION_MODE = "external_worker";
    process.env.REXTORA_BACKTEST_MAX_PENDING_PER_OWNER = "1";
    const requestBody = (idempotencyKey: string) => ({
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 0, 1),
      toOpenTime: Date.UTC(2026, 0, 2),
      save: true,
      asyncJob: true,
      idempotencyKey,
    });

    const admitted = await POST(request("/api/rextora/backtest/run", owner.cookie, requestBody("queue-slot-1")));
    expect(admitted.status).toBe(202);
    const duplicate = await POST(request("/api/rextora/backtest/run", owner.cookie, requestBody("queue-slot-1")));
    expect(duplicate.status).toBe(202);
    expect((await duplicate.json()).data.created).toBe(false);

    const matching = await POST(request("/api/rextora/backtest/run", owner.cookie, requestBody("queue-slot-2")));
    expect(matching.status).toBe(409);
    expect(await matching.json()).toMatchObject({ ok: false, code: "UNRESOLVED_MATCHING_BACKTEST" });
    const rejected = await POST(request("/api/rextora/backtest/run", owner.cookie, {
      ...requestBody("queue-slot-3"), fromOpenTime: Date.UTC(2026, 0, 1, 0, 15),
    }));
    expect(rejected.status).toBe(429);
    expect(await rejected.json()).toMatchObject({ ok: false, code: "OWNER_PENDING_LIMIT" });
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("returns an empty history for a valid new store", async () => {
    ensureStrategyStore();
    const owner = await actor("async_backtest_empty_history");

    const response = await GET(request("/api/rextora/backtest/run", owner.cookie));

    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ ok: true, data: [] });
  });

  it("leaves accepted work queued for the dedicated worker in external-worker mode", async () => {
    ensureStrategyStore();
    const owner = await actor("async_backtest_external_worker");
    const strategy = createStrategy({ name: "external Backtest worker fixture", timeframe: "15m", ownerUserId: owner.user.userId });
    process.env.REXTORA_BACKTEST_EXECUTION_MODE = "external_worker";
    const response = await POST(request("/api/rextora/backtest/run", owner.cookie, {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 0, 1),
      toOpenTime: Date.UTC(2026, 0, 2),
      save: true,
      asyncJob: true,
      idempotencyKey: "external-worker-request",
    }));
    const body = await response.json() as { data: { id: string; status: string } };

    expect(response.status).toBe(202);
    expect(body.data.status).toBe("queued");
    expect(mocks.run).not.toHaveBeenCalled();
  });

  it("replays an authenticated process-lost Backtest through the same durable route job", async () => {
    ensureStrategyStore();
    const owner = await actor("async_backtest_interrupted");
    const foreign = await actor("async_backtest_interrupted_foreign");
    const strategy = createStrategy({ name: "async interrupted fixture", timeframe: "15m", ownerUserId: owner.user.userId });
    const body = {
      strategyId: strategy.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: Date.UTC(2026, 0, 1),
      toOpenTime: Date.UTC(2026, 0, 2),
      save: true,
      asyncJob: true,
      idempotencyKey: "interrupted-request",
    };
    const created = await POST(request("/api/rextora/backtest/run", owner.cookie, body));
    const createdBody = await created.json() as { data: { id: string; statusUrl: string } };
    const jobPath = path.join(root, "backtests", "execution-jobs", `${createdBody.data.id}.json`);
    const persisted = JSON.parse(fs.readFileSync(jobPath, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(jobPath, JSON.stringify({ ...persisted, status: "running", workerPid: 2_000_000_000, workerHostId: os.hostname() }));

    const response = await GET(request(createdBody.data.statusUrl, owner.cookie));
    const status = await response.json() as { data: { status: string } };

    expect(response.status).toBe(200);
    expect(status.data.status).toBe("interrupted");
    expect(JSON.parse(fs.readFileSync(jobPath, "utf8"))).toMatchObject({ status: "running", workerPid: 2_000_000_000 });

    const retried = await POST(request("/api/rextora/backtest/run", owner.cookie, body));
    const retryBody = await retried.json() as { data: { id: string; status: string; created: boolean } };
    expect(retried.status).toBe(202);
    expect(retryBody.data).toEqual({
      id: createdBody.data.id,
      status: "running",
      created: false,
      statusUrl: createdBody.data.statusUrl,
    });
    expect(mocks.run).toHaveBeenNthCalledWith(2, createdBody.data.id, owner.user.userId);
    expect(mocks.run).toHaveBeenCalledTimes(2);

    const persistedAfterRetry = JSON.parse(fs.readFileSync(jobPath, "utf8")) as Record<string, unknown>;
    expect(persistedAfterRetry).toMatchObject({
      id: createdBody.data.id,
      ownerUserId: owner.user.userId,
      strategyId: strategy.id,
      status: "running",
      idempotencyRef: expect.any(String),
      requestHash: expect.any(String),
    });
    expect(fs.readdirSync(path.dirname(jobPath)).filter((name) => name.endsWith(".json"))).toEqual([
      `${createdBody.data.id}.json`,
    ]);

    const foreignReplay = await POST(request("/api/rextora/backtest/run", foreign.cookie, body));
    expect(foreignReplay.status).toBe(404);
    expect(mocks.run).toHaveBeenCalledTimes(2);
  });

  it.each(["corrupt index", "missing indexed record", "malformed indexed record"] as const)(
    "reports Backtest history unavailable instead of empty for a %s",
    async (corruption) => {
      ensureStrategyStore();
      const owner = await actor(`async_backtest_${corruption.replaceAll(" ", "_")}`);
      const strategy = createStrategy({
        name: `${corruption} Backtest history fixture`,
        timeframe: "15m",
        ownerUserId: owner.user.userId,
      });
      const backtestsRoot = path.join(root, "backtests");
      fs.mkdirSync(backtestsRoot, { recursive: true });
      if (corruption === "corrupt index") {
        fs.writeFileSync(path.join(backtestsRoot, "index.json"), "{ corrupt index");
      } else {
        fs.writeFileSync(path.join(backtestsRoot, "index.json"), JSON.stringify([{ id: "bt_fixture" }]));
        if (corruption === "malformed indexed record") {
          fs.writeFileSync(path.join(backtestsRoot, "bt_fixture.json"), "{ malformed record");
        }
      }

      const globalHistory = await GET(request("/api/rextora/backtest/run", owner.cookie));
      const strategyHistory = await GET(
        request(`/api/rextora/backtest/run?strategyId=${encodeURIComponent(strategy.id)}`, owner.cookie),
      );
      const globalBody = await globalHistory.json() as Record<string, unknown>;
      const strategyBody = await strategyHistory.json() as Record<string, unknown>;

      expect(globalHistory.status).toBe(503);
      expect(strategyHistory.status).toBe(503);
      expect(globalBody).toMatchObject({
        ok: false,
        code: "BACKTEST_STORE_UNAVAILABLE",
      });
      expect(strategyBody).toMatchObject({
        ok: false,
        code: "BACKTEST_STORE_UNAVAILABLE",
      });
      expect(JSON.stringify([globalBody, strategyBody])).not.toContain("corrupt index");
    },
  );

  it("reports a malformed selected Backtest record as unavailable rather than leaking a parse error", async () => {
    const owner = await actor("async_backtest_malformed_detail");
    const backtestsRoot = path.join(root, "backtests");
    fs.mkdirSync(backtestsRoot, { recursive: true });
    fs.writeFileSync(path.join(backtestsRoot, "bt_malformed_detail.json"), "{ malformed record");

    const response = await GET(
      request("/api/rextora/backtest/run?runId=bt_malformed_detail", owner.cookie),
    );

    expect(response.status).toBe(503);
    expect(await response.json()).toMatchObject({
      ok: false,
      code: "BACKTEST_STORE_UNAVAILABLE",
    });
  });

  it("does not resolve a Backtest run id outside the configured Backtest store", async () => {
    const owner = await actor("async_backtest_path_traversal");
    const outsideRecordPath = path.join(root, "outside.json");
    fs.writeFileSync(outsideRecordPath, JSON.stringify({
      id: "../outside",
      ownerUserId: owner.user.userId,
      status: "completed",
      report: { strategyId: "isolated-owned-strategy" },
    }));

    const response = await GET(
      request("/api/rextora/backtest/run?runId=../outside", owner.cookie),
    );

    expect(response.status).toBe(404);
    expect(JSON.stringify(await response.json())).not.toContain("isolated-owned-strategy");
  });
});
