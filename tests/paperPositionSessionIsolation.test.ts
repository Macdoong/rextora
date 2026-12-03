import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Position } from "../src/lib/rextora/types";

const { getOpenPositions, upsertPosition, getMarketDataSnapshot, recordPaperExit } = vi.hoisted(() => ({
  getOpenPositions: vi.fn<() => Position[]>(),
  upsertPosition: vi.fn<(position: Position) => Position[]>(),
  getMarketDataSnapshot: vi.fn(),
  recordPaperExit: vi.fn(),
}));

vi.mock("../src/lib/rextora/positionManager", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/positionManager")>();
  return { ...actual, getOpenPositions, upsertPosition };
});

vi.mock("../src/lib/rextora/marketDataStore", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/marketDataStore")>();
  return {
    ...actual,
    getMarketDataSnapshot,
    getFreshMarketPrices: () => {
      const snapshot = getMarketDataSnapshot();
      return snapshot.source === "real" && !snapshot.stale
        ? new Map(snapshot.coins.map((coin: { symbol: string; price: number }) => [coin.symbol, coin.price]))
        : new Map();
    },
    getStoredMarketCoins: () => getMarketDataSnapshot().coins,
  };
});

vi.mock("../src/lib/rextora/tradeLifecycle", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/tradeLifecycle")>();
  return { ...actual, recordPaperExit };
});

import { managePaperPositions } from "../src/lib/rextora/paperExecutionEngine";

function openPosition(input: Partial<Position> & Pick<Position, "id">): Position {
  return {
    symbol: "BTCUSDT",
    side: "Long",
    entryPrice: 100,
    currentPrice: 100,
    quantity: 1,
    leverage: 1,
    unrealizedPnl: 0,
    margin: 100,
    stopLoss: 80,
    takeProfit: 120,
    mode: "PAPER",
    serviceState: "paper",
    ...input,
  };
}

describe("Paper session position isolation", () => {
  beforeEach(() => {
    getOpenPositions.mockReset();
    upsertPosition.mockReset();
    getMarketDataSnapshot.mockReset();
    recordPaperExit.mockReset();
    getMarketDataSnapshot.mockReturnValue({
      source: "real",
      stale: false,
      coins: [{ symbol: "BTCUSDT", price: 100 }],
    });
  });

  it("manages only positions owned by the active persisted Paper session", async () => {
    const orphan = openPosition({ id: "seeded-orphan-position" });
    const current = openPosition({
      id: "current-session-position",
      paperSessionId: "paper-session-current",
    });
    getOpenPositions.mockReturnValue([orphan, current]);
    upsertPosition.mockImplementation((position) => [position]);

    const result = await managePaperPositions({
      paperSessionId: "paper-session-current",
    });

    expect(result).toMatchObject({ checked: 1, closed: 0 });
    expect(upsertPosition).toHaveBeenCalledTimes(1);
    expect(upsertPosition).toHaveBeenCalledWith(
      expect.objectContaining({ id: current.id, paperSessionId: current.paperSessionId }),
    );
    expect(upsertPosition.mock.calls.flat().map((position) => position.id)).not.toContain(
      orphan.id,
    );
  });

  it.each([
    { source: "mock", stale: false },
    { source: "stale", stale: true },
  ])("does not mark or close a Paper position from a $source market snapshot", async ({ source, stale }) => {
    const position = openPosition({
      id: `${source}-snapshot-position`,
      paperSessionId: "paper-session-current",
      currentPrice: 100,
      takeProfit: 150,
    });
    getOpenPositions.mockReturnValue([position]);
    getMarketDataSnapshot.mockReturnValue({
      source,
      stale,
      coins: [{ symbol: "BTCUSDT", price: 200 }],
    });

    const result = await managePaperPositions({
      paperSessionId: "paper-session-current",
    });

    expect(result).toMatchObject({ checked: 1, closed: 0 });
    expect(upsertPosition).not.toHaveBeenCalled();
    expect(recordPaperExit).not.toHaveBeenCalled();
  });
});
