import { describe, expect, it } from "vitest";
import {
  arePaperPositionMarksFresh,
  projectPaperPositionMark,
} from "../src/lib/rextora/paper/paperPositionMark";

describe("Paper position market mark projection", () => {
  it("reports aggregate marks unavailable if any open position lacks a fresh symbol quote", () => {
    expect(arePaperPositionMarksFresh(
      [{ symbol: "BTCUSDT" }, { symbol: "ETHUSDT" }],
      new Set(["BTCUSDT"]),
    )).toBe(false);
  });

  it("treats an empty Paper position set as an available zero exposure", () => {
    expect(arePaperPositionMarksFresh([], new Set())).toBe(true);
  });

  it("recomputes the displayed mark and unrealized PnL from a fresh symbol quote", () => {
    expect(projectPaperPositionMark({
      side: "Long",
      entryPrice: 100,
      storedCurrentPrice: 110,
      storedUnrealizedPnl: 10,
      quantity: 2,
      freshPrice: 105,
    })).toEqual({
      currentPrice: 105,
      unrealizedPnl: 10,
      unrealizedPct: 5,
      markFresh: true,
    });
  });

  it("retains stale stored values only as hidden audit data when a fresh quote is unavailable", () => {
    expect(projectPaperPositionMark({
      side: "Short",
      entryPrice: 100,
      storedCurrentPrice: 80,
      storedUnrealizedPnl: 20,
      quantity: 1,
      freshPrice: null,
    })).toEqual({
      currentPrice: 80,
      unrealizedPnl: 20,
      unrealizedPct: 0,
      markFresh: false,
    });
  });

  it("rejects invalid fresh prices instead of marking them current", () => {
    for (const freshPrice of [0, -1, Number.NaN, Number.POSITIVE_INFINITY]) {
      expect(projectPaperPositionMark({
        side: "Long",
        entryPrice: 100,
        storedCurrentPrice: 99,
        storedUnrealizedPnl: -1,
        quantity: 1,
        freshPrice,
      }).markFresh).toBe(false);
    }
  });
});
