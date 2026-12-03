import { beforeEach, describe, expect, it, vi } from "vitest";

const { getAllMarketTickers, getAllPremiumIndexes } = vi.hoisted(() => ({
  getAllMarketTickers: vi.fn(),
  getAllPremiumIndexes: vi.fn(),
}));

vi.mock("../src/lib/rextora/config", () => ({
  getConfig: () => ({
    market: {
      cacheTtlMs: 30_000,
      staleAfterMs: 60_000,
      maxWatchedSymbols: 50,
      minWatchedSymbols: 30,
    },
  }),
}));

vi.mock("../src/lib/rextora/binance/binanceReadOnlyService", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/binance/binanceReadOnlyService")>();
  return { ...actual, getAllMarketTickers, getAllPremiumIndexes };
});

import { refreshMarketData } from "../src/lib/rextora/marketDataStore";

describe("market data provenance truthfulness", () => {
  beforeEach(() => {
    getAllMarketTickers.mockReset();
    getAllPremiumIndexes.mockReset();
    getAllMarketTickers.mockResolvedValue({
      ok: true,
      configured: false,
      serviceState: "read-only",
      source: "Binance public market data",
      message: "Binance public market data",
      data: [{
        symbol: "BTCUSDT",
        lastPrice: "64000",
        priceChangePercent: "1",
        volume: "10",
        quoteVolume: "640000",
        highPrice: "65000",
        lowPrice: "63000",
        openPrice: "63500",
        weightedAvgPrice: "64000",
      }],
    });
    getAllPremiumIndexes.mockResolvedValue({
      ok: true,
      configured: false,
      serviceState: "read-only",
      source: "Binance public market data",
      message: "Binance public market data",
      data: [],
    });
  });

  it("does not claim real provenance when it substitutes the full mock universe for an undersized Binance response", async () => {
    const snapshot = await refreshMarketData({ force: true });

    expect(snapshot.source).toBe("mock");
    expect(snapshot.symbolCount).toBe(snapshot.coins.length);
    expect(snapshot.coins.length).toBeGreaterThan(1);
    expect(snapshot.coins.every((coin) => coin.serviceState === "mock")).toBe(true);
  });
});
