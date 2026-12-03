import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getFreshMarketPrices, readPaperMarkPrices } from "../src/lib/rextora/marketDataStore";
import { monitorSessionPaperPositions } from "../src/lib/rextora/paper/paperPositionMonitoring";
import type { Position } from "../src/lib/rextora/types";

    const prior = process.env.REXTORA_DATA_DIR;

afterEach(() => {
  if (prior === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = prior;
});

function position(patch: Partial<Position>): Position {
  return {
    id: "pos-1",
    symbol: "BTCUSDT",
    side: "Long",
    entryPrice: 0,
    currentPrice: 77.77,
    quantity: 1,
    leverage: 1,
    unrealizedPnl: 77.77,
    margin: 100,
    stopLoss: 90,
    takeProfit: 110,
    mode: "PAPER",
    serviceState: "paper",
    paperSessionId: "paper-a",
    paperStrategyId: "strategy-a",
    ...patch,
  };
}

describe("isolated market price fixture", () => {
  it("checks an invalid position against a labeled fixture and withholds the stored pnl", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-price-fixture-"));
    const fixture = path.join(root, "isolated-market-price-fixture.json");
    fs.writeFileSync(fixture, JSON.stringify({
      kind: "isolated-market-price-fixture-v1",
      symbols: [{ symbol: "BTCUSDT", price: 100 }],
    }));
    process.env.REXTORA_DATA_DIR = root;

    expect(getFreshMarketPrices().size).toBe(0);
    expect(readPaperMarkPrices()).toMatchObject({
      provenance: "isolated_price_fixture",
    });
    const monitoring = monitorSessionPaperPositions({
      sessionId: "paper-a",
      strategyId: "strategy-a",
      snapshot: { available: true, positions: [position({})] },
    });
    expect(monitoring.unrealizedPnlStatus).toBe("invalid_position_mark");
    expect(monitoring.unrealizedPnlUsdt).toBeNull();
    expect(monitoring.isolatedFixtureMarkNote).toBe(
      "격리된 시세 고정값(BTCUSDT 100)으로 포지션 가격을 검사했습니다. 실시간 거래소 체결가는 아닙니다.",
    );
    expect(JSON.stringify(monitoring)).not.toContain("77.77");
    fs.rmSync(root, { recursive: true, force: true });
  });

  it("ignores a fixture whose kind is not the isolated contract", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-price-fixture-"));
    fs.writeFileSync(path.join(root, "isolated-market-price-fixture.json"), JSON.stringify({
      kind: "live-market",
      symbols: [{ symbol: "BTCUSDT", price: 100 }],
    }));
    process.env.REXTORA_DATA_DIR = root;
    expect(readPaperMarkPrices().provenance).toBe("unavailable");
    expect(getFreshMarketPrices().size).toBe(0);
    fs.rmSync(root, { recursive: true, force: true });
  });
});
