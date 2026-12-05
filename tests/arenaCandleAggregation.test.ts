import { describe, expect, it } from "vitest";
import { ARENA_CHART_INTERVALS, ArenaCandleAccumulator, type ArenaTradeEvent } from "../src/lib/rextora/scalpArena/arenaCandleAggregation";

function trade(id: string, eventTime: number, price: number, quantity = 1, aggressor: "buy" | "sell" = "buy", symbol = "BTCUSDT", generation = "g1"): ArenaTradeEvent {
  return { id, symbol, eventTime, receivedAt: eventTime + 3, price, quantity, aggressor, source: "virtual", generation };
}

describe("Arena event-time chart candles", () => {
  it("exposes the five supported intervals and starts new preferences at five seconds", async () => {
    const { ARENA_CHART_INTERVAL_LABELS, arenaIntervalFromValue } = await import("../src/lib/rextora/scalpArena/arenaCandleAggregation");
    expect(ARENA_CHART_INTERVALS).toEqual([1000, 5000, 15000, 30000, 60000]);
    expect(Object.values(ARENA_CHART_INTERVAL_LABELS)).toEqual(["1초", "5초", "15초", "30초", "1분"]);
    expect(arenaIntervalFromValue(null)).toBe(5000);
    expect(arenaIntervalFromValue("15000")).toBe(15000);
    expect(arenaIntervalFromValue("bogus")).toBe(5000);
  });

  it("aggregates exact event-time OHLCV without filling missing buckets", () => {
    const acc = new ArenaCandleAccumulator();
    for (const event of [trade("1", 100, 10), trade("2", 499, 12, 3), trade("3", 1100, 11, 2, "sell")]) acc.add(event);
    expect(acc.snapshot(1000)).toEqual([
      { time: 0, open: 10, high: 12, low: 10, close: 12, volume: 4, takerBuy: 4 },
      { time: 1000, open: 11, high: 11, low: 11, close: 11, volume: 2, takerBuy: 0 },
    ]);
    expect(acc.snapshot(5000)).toHaveLength(1);
  });

  it("ignores duplicate events and repairs out-of-order and late updates", () => {
    const acc = new ArenaCandleAccumulator();
    acc.add(trade("2", 900, 12, 1, "sell"));
    expect(acc.add(trade("2", 900, 12, 1, "sell"))).toBe(false);
    acc.add(trade("1", 100, 10));
    expect(acc.snapshot(1000)[0]).toMatchObject({ open: 10, high: 12, low: 10, close: 12, volume: 2, takerBuy: 1 });
  });

  it("uses numeric exchange sequence when trades share an event millisecond", () => {
    const acc = new ArenaCandleAccumulator();
    acc.add({ ...trade("binance:BTCUSDT:10", 1_000, 10), sequence: 10, source: "binance-public" });
    acc.add({ ...trade("binance:BTCUSDT:2", 1_000, 2), sequence: 2, source: "binance-public" });
    expect(acc.snapshot(1_000)[0]).toMatchObject({ open: 2, high: 10, low: 2, close: 10, volume: 2 });
  });

  it("bounds candles, rejects older events, and resets across symbol or generation", () => {
    const acc = new ArenaCandleAccumulator({ maxCandles: 30, maxSeen: 30 });
    for (let i = 0; i < 80; i++) acc.add(trade(String(i), i * 1000, 100 + i));
    expect(acc.snapshot(1000)).toHaveLength(30);
    expect(acc.add(trade("old", 0, 1))).toBe(false);
    expect(acc.add(trade("other", 81_000, 1, 1, "buy", "ETHUSDT"))).toBe(true);
    expect(acc.snapshot(1000)).toHaveLength(1);
    expect(acc.snapshot(1000)[0]?.open).toBe(1);
  });

  it("preserves generation identity and rejects invalid trade amounts", () => {
    const acc = new ArenaCandleAccumulator();
    expect(acc.add(trade("bad", 1, 0, 2))).toBe(false);
    expect(acc.add(trade("infinite", 2, Number.POSITIVE_INFINITY))).toBe(false);
    expect(acc.add(trade("nan", 3, Number.NaN))).toBe(false);
    acc.add(trade("1", 1, 10));
    expect(acc.add(trade("2", 2, 11, -1))).toBe(false);
    acc.add(trade("3", 3, 12, 2, "sell", "BTCUSDT", "g2"));
    expect(acc.snapshot(1000)[0]).toMatchObject({ open: 12, close: 12, volume: 2, takerBuy: 0 });
  });
});
