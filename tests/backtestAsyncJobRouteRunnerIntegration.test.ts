import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GET, POST } from "../app/api/rextora/backtest/run/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import {
  claimBacktestExecutionJob,
  getBacktestExecutionJob,
} from "../src/lib/rextora/backtest/backtestExecutionJobStore";
import { listSavedBacktests } from "../src/lib/rextora/backtest/backtestStore";
import * as candleLoaderModule from "../src/lib/rextora/data/historicalCandleLoader";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";

let root = "";
let priorEnv: Record<string, string | undefined> = {};
const ownerUsername = "backtest-route-runner-owner";
let ownerUserId = "";
const fromOpenTime = Date.UTC(2026, 0, 1);
const intervalMs = 15 * 60_000;
const toOpenTime = fromOpenTime + 249 * intervalMs;
let candleLoader: ReturnType<typeof vi.spyOn> | undefined;

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-backtest-route-runner-"));
  for (const key of [
    "REXTORA_DATA_DIR",
    "REXTORA_STRATEGIES_DIR",
    "REXTORA_BACKTESTS_DIR",
    "REXTORA_BACKTEST_EXECUTION_MODE",
    "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT",
  ]) priorEnv[key] = process.env[key];
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  process.env.REXTORA_BACKTEST_EXECUTION_MODE = "external_worker";
  invalidateJsonStoreCache();
  ensureStrategyStore();

  const candles: OhlcvCandle[] = Array.from({ length: 250 }, (_, index) => {
    const openTime = fromOpenTime + index * intervalMs;
    const open = 100 + Math.sin(index / 7);
    const close = 100 + Math.sin((index + 1) / 7);
    return {
      openTime,
      closeTime: openTime + intervalMs - 1,
      open,
      high: Math.max(open, close) + 0.5,
      low: Math.min(open, close) - 0.5,
      close,
      volume: 100 + index,
    };
  });
  candleLoader = vi.spyOn(candleLoaderModule, "loadHistoricalCandles");
  candleLoader.mockResolvedValue({
    candles,
    intervalMs,
    dataSource: "binance",
    requestedFrom: new Date(fromOpenTime).toISOString(),
    requestedTo: new Date(toOpenTime).toISOString(),
    actualFirstCandleTime: new Date(candles[0]!.openTime).toISOString(),
    actualLastCandleTime: new Date(candles[candles.length - 1]!.openTime).toISOString(),
  });
});

afterEach(() => {
  candleLoader?.mockRestore();
  candleLoader = undefined;
  invalidateJsonStoreCache();
  for (const [key, value] of Object.entries(priorEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  priorEnv = {};
  fs.rmSync(root, { recursive: true, force: true });
});

async function ownerCookie() {
  const user = await createUser({
    username: ownerUsername,
    displayName: "Isolated Backtest route owner",
    role: "operator",
    password: "isolated-backtest-route-runner-password",
  });
  ownerUserId = user.userId;
  return `${AUTH_SESSION_COOKIE}=${createSession(user.userId).token}`;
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

describe("authenticated Backtest route to canonical runner recovery", () => {
  it("replays a process-lost job through the actual runner and reloads its one persisted result", async () => {
    const cookie = await ownerCookie();
    const forgedOwner = await createUser({
      username: "backtest-route-runner-forged-owner",
      displayName: "Unauthenticated claimed owner",
      role: "operator",
      password: "isolated-forged-owner-backtest-password",
    });
    const strategy = createStrategy({
      name: "route runner recovery fixture",
      strategyType: "condition_builder",
      timeframe: "15m",
      ownerUserId,
    });
    const body = {
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime,
      save: true,
      asyncJob: true,
      idempotencyKey: "route-runner-recovery-key",
      ownerUserId: forgedOwner.userId,
    };

    const first = await POST(request("/api/rextora/backtest/run", cookie, body));
    const firstBody = await first.json() as { data: { id: string; status: string; statusUrl: string } };
    expect(first.status).toBe(202);
    expect(firstBody.data.status).toBe("queued");
    expect(getBacktestExecutionJob(firstBody.data.id, ownerUserId)?.status).toBe("queued");

    const claimed = claimBacktestExecutionJob(firstBody.data.id, ownerUserId);
    expect(claimed?.status).toBe("running");
    const jobFile = path.join(root, "backtests", "execution-jobs", `${firstBody.data.id}.json`);
    const persisted = JSON.parse(fs.readFileSync(jobFile, "utf8")) as Record<string, unknown>;
    fs.writeFileSync(jobFile, JSON.stringify({
      ...persisted,
      workerPid: 2_000_000_000,
      workerHostId: os.hostname(),
    }));

    const projected = await GET(request(firstBody.data.statusUrl, cookie));
    const projectedBody = await projected.json() as { data: { id: string; status: string } };
    expect(projected.status).toBe(200);
    expect(projectedBody.data).toMatchObject({ id: firstBody.data.id, status: "interrupted" });
    expect(JSON.parse(fs.readFileSync(jobFile, "utf8"))).toMatchObject({
      id: firstBody.data.id,
      status: "running",
      workerPid: 2_000_000_000,
    });

    process.env.REXTORA_BACKTEST_EXECUTION_MODE = "inline";
    const replay = await POST(request("/api/rextora/backtest/run", cookie, body));
    const replayBody = await replay.json() as { data: { id: string; status: string; created: boolean } };
    expect(replay.status).toBe(202);
    expect(replayBody.data).toMatchObject({ id: firstBody.data.id, created: false });

    await vi.waitFor(() => {
      expect(getBacktestExecutionJob(firstBody.data.id, ownerUserId)?.status).toBe("completed");
    }, { timeout: 20_000, interval: 25 });

    const completed = getBacktestExecutionJob(firstBody.data.id, ownerUserId)!;
    expect(completed).toMatchObject({
      id: firstBody.data.id,
      ownerUserId,
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      status: "completed",
      savedRunId: expect.any(String),
      attemptCount: 2,
    });
    expect(getBacktestExecutionJob(firstBody.data.id, forgedOwner.userId)).toBeNull();
    expect(candleLoader).toHaveBeenCalledTimes(1);
    expect(listSavedBacktests(10)).toHaveLength(1);

    const savedResponse = await GET(request(
      `/api/rextora/backtest/run?runId=${encodeURIComponent(completed.savedRunId!)}`,
      cookie,
    ));
    const savedBody = await savedResponse.json() as { data: Record<string, unknown> };
    expect(savedResponse.status).toBe(200);
    expect(savedBody.data).toMatchObject({
      id: completed.savedRunId,
      ownerUserId,
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      status: "completed",
    });
    const forgedOwnerSavedResult = await GET(request(
      `/api/rextora/backtest/run?runId=${encodeURIComponent(completed.savedRunId!)}`,
      `${AUTH_SESSION_COOKIE}=${createSession(forgedOwner.userId).token}`,
    ));
    expect(forgedOwnerSavedResult.status).toBe(404);
  });
});
