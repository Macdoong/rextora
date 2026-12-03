import { describe, expect, it } from "vitest";
import type { Position } from "../src/lib/rextora/types";
import { projectPaperPositionMonitoring } from "../src/lib/rextora/paper/paperPositionMonitoring";

function position(overrides: Partial<Position> = {}): Position {
  return {
    id: "position-1",
    symbol: "BTCUSDT",
    side: "Long",
    entryPrice: 100,
    currentPrice: 101,
    quantity: 1,
    leverage: 1,
    unrealizedPnl: 1,
    margin: 100,
    stopLoss: 90,
    takeProfit: 110,
    mode: "PAPER",
    serviceState: "running",
    paperSessionId: "paper-a",
    paperStrategyId: "strategy-a",
    ...overrides,
  } as Position;
}

describe("Paper position monitoring projection", () => {
  it("recomputes only open positions linked to the exact session and strategy", () => {
    const result = projectPaperPositionMonitoring({
      sessionId: "paper-a",
      strategyId: "strategy-a",
      freshMarketPrices: new Map([["BTCUSDT", 101]]),
      snapshot: {
        available: true,
        positions: [
          position({ id: "a1", unrealizedPnl: 1.125 }),
          position({ id: "a2", side: "Short", unrealizedPnl: -0.25 }),
          position({ id: "other-session", paperSessionId: "paper-b", unrealizedPnl: 99 }),
          position({ id: "other-strategy", paperStrategyId: "strategy-b", unrealizedPnl: 99 }),
          position({ id: "live", mode: "LIVE", unrealizedPnl: 99 }),
          position({ id: "flat", side: "Flat", unrealizedPnl: 99 }),
          position({ id: "closed", quantity: 0, unrealizedPnl: 99 }),
          null as unknown as Position,
        ],
      },
    });

    expect(result).toEqual({
      unrealizedPnlAvailable: true,
      unrealizedPnlUsdt: 0,
      unrealizedPnlStatus: "available",
      openPositionCount: 2,
    });
  });

  it("does not invent a zero when no persisted position snapshot is available", () => {
    expect(projectPaperPositionMonitoring({
      sessionId: "paper-a",
      strategyId: "strategy-a",
      freshMarketPrices: new Map([["BTCUSDT", 101]]),
      snapshot: { available: false, positions: [] },
    })).toEqual({
      unrealizedPnlAvailable: false,
      unrealizedPnlUsdt: null,
      unrealizedPnlStatus: "position_data_unavailable",
      openPositionCount: null,
    });
  });

  it("keeps the position count but withholds PnL if any owned position basis is invalid", () => {
    expect(projectPaperPositionMonitoring({
      sessionId: "paper-a",
      strategyId: "strategy-a",
      freshMarketPrices: new Map([["BTCUSDT", 101]]),
      snapshot: {
        available: true,
        positions: [position({ unrealizedPnl: 1 }), position({ id: "invalid", entryPrice: Number.NaN })],
      },
    })).toEqual({
      unrealizedPnlAvailable: false,
      unrealizedPnlUsdt: null,
      unrealizedPnlStatus: "invalid_position_mark",
      openPositionCount: 2,
    });
  });

  it("withholds unrealized PnL when open-position marks are stale while retaining the position count", () => {
    expect(projectPaperPositionMonitoring({
      sessionId: "paper-a",
      strategyId: "strategy-a",
      freshMarketPrices: new Map(),
      snapshot: {
        available: true,
        positions: [position({ unrealizedPnl: 7.5 })],
      },
    })).toEqual({
      unrealizedPnlAvailable: false,
      unrealizedPnlUsdt: null,
      unrealizedPnlStatus: "market_data_unavailable",
      openPositionCount: 1,
    });
  });

  it("withholds PnL for a position whose symbol is absent even if other symbols are fresh", () => {
    expect(projectPaperPositionMonitoring({
      sessionId: "paper-a",
      strategyId: "strategy-a",
      freshMarketPrices: new Map([["ETHUSDT", 100]]),
      snapshot: {
        available: true,
        positions: [position({ symbol: "BTCUSDT", unrealizedPnl: 7.5 })],
      },
    })).toEqual({
      unrealizedPnlAvailable: false,
      unrealizedPnlUsdt: null,
      unrealizedPnlStatus: "market_data_unavailable",
      openPositionCount: 1,
    });
  });

  it("recomputes Paper unrealized PnL from the latest fresh market quote", () => {
    expect(projectPaperPositionMonitoring({
      sessionId: "paper-a",
      strategyId: "strategy-a",
      freshMarketPrices: new Map([["BTCUSDT", 110]]),
      freshMarketPrices: new Map([["BTCUSDT", 110]]),
      snapshot: {
        available: true,
        positions: [position({ currentPrice: 101, unrealizedPnl: 1 })],
      },
    })).toMatchObject({
      unrealizedPnlAvailable: true,
      unrealizedPnlUsdt: 10,
      unrealizedPnlStatus: "available",
      openPositionCount: 1,
    });
  });
});
