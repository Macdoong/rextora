import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("../src/lib/rextora/data/candleLoader", () => ({
  loadOhlcvCandles: vi.fn(),
}));

import { GET as previewGet } from "../app/api/rextora/strategies/preview/route";
import { loadOhlcvCandles } from "../src/lib/rextora/data/candleLoader";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

describe("Strategy Builder preview evidence", () => {
  let root: string;
  let previousDataDir: string | undefined;
  let isolatedStrategyStore: ReturnType<typeof installIsolatedStrategyStore>;
  let token: string;
  let strategyId: string;

  beforeEach(async () => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-builder-preview-"));
    previousDataDir = process.env.REXTORA_DATA_DIR;
    process.env.REXTORA_DATA_DIR = path.join(root, "data");
    isolatedStrategyStore = installIsolatedStrategyStore();
    const user = await createUser({
      username: `builder_preview_${Math.random().toString(36).slice(2, 9)}`,
      displayName: "Preview Test",
      role: "viewer",
      password: "test-only-preview-password",
    });
    token = createSession(user.userId).token;
    strategyId = createStrategy({
      id: "demo_strategy_builder_preview_01",
      ownerUserId: user.userId,
      name: "Preview evidence fixture",
      strategyType: "condition_builder",
      timeframe: "15m",
    }).id;
  });

  afterEach(() => {
    vi.useRealTimers();
    isolatedStrategyStore.cleanup();
    if (previousDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataDir;
    fs.rmSync(root, { recursive: true, force: true });
    vi.clearAllMocks();
  });

  it("does not substitute synthetic candles when real market data is unavailable", async () => {
    vi.mocked(loadOhlcvCandles).mockResolvedValue({
      candles: [],
      source: "synthetic",
      error: "offline fixture",
    });
    const request = new Request(
      `http://localhost/api/rextora/strategies/preview?id=${strategyId}&symbol=BTCUSDT&interval=15m`,
      { headers: { Cookie: `${AUTH_SESSION_COOKIE}=${token}` } },
    );

    const response = await previewGet(request);
    expect(response.status).toBe(200);
    expect(loadOhlcvCandles).toHaveBeenCalledWith("BTCUSDT", {
      interval: "15m",
      limit: 180,
      allowSynthetic: false,
    });
    const body = (await response.json()) as {
      ok: boolean;
      data: {
        empty: boolean;
        source: string;
        candles: unknown[];
        emptyLabel: string;
      };
    };
    expect(body.data.empty).toBe(true);
    expect(body.data.source).toBe("synthetic");
    expect(body.data.candles).toEqual([]);
    expect(body.data.emptyLabel).toContain("모의 캔들로 대체하지 않습니다");
  });

  it("excludes the still-forming Binance candle from visual condition authoring", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-10-14T00:30:00.000Z"));
    const intervalMs = 15 * 60_000;
    const start = Date.UTC(2026, 9, 14, 0, 0);
    vi.mocked(loadOhlcvCandles).mockResolvedValue({
      source: "binance",
      candles: [0, 1, 2].map((index) => ({
        openTime: start + index * intervalMs,
        closeTime: start + (index + 1) * intervalMs - 1,
        open: 100 + index,
        high: 102 + index,
        low: 99 + index,
        close: 101 + index,
        volume: 10,
      })),
    });
    const request = new Request(
      `http://localhost/api/rextora/strategies/preview?id=${strategyId}&symbol=BTCUSDT&interval=15m`,
      { headers: { Cookie: `${AUTH_SESSION_COOKIE}=${token}` } },
    );

    const response = await previewGet(request);
    const body = (await response.json()) as {
      data: { empty: boolean; candles: Array<{ time: number }> };
    };
    expect(body.data.empty).not.toBe(true);
    expect(body.data.candles.map((candle) => candle.time)).toEqual([
      start,
      start + intervalMs,
    ]);
  });
});
