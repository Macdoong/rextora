import { describe, expect, it } from "vitest";
import {
  applyLiveKlineToCandles,
  applyLiveTradeToCandles,
  formatInstrumentPrice,
  intervalToMs,
} from "../src/lib/rextora/market/liveCandleUpdater";
import {
  getCryptoIconManifestCount,
  resolveCryptoIcon,
} from "../src/lib/rextora/market/cryptoIconRegistry";

describe("workspace live candle updater & dynamic crypto icons", () => {
  const baseCandles = [
    { time: 60_000, open: 100, high: 102, low: 99, close: 101, volume: 10 },
    { time: 120_000, open: 101, high: 103, low: 100, close: 102, volume: 15 },
  ];

  it("updates active candle OHLCV in-place chronologically", () => {
    const res1 = applyLiveTradeToCandles(baseCandles, "1m", {
      price: 105,
      qty: 2,
      eventTime: 125_500,
    });
    expect(res1.updated).toBe(true);
    expect(res1.rolledOver).toBe(false);
    expect(res1.candles).toHaveLength(2);
    expect(res1.candles[1]).toEqual({
      time: 120_000,
      open: 101,
      high: 105,
      low: 100,
      close: 105,
      volume: 17,
    });

    const res2 = applyLiveTradeToCandles(res1.candles, "1m", {
      price: 98.5,
      qty: 3,
      eventTime: 145_000,
    });
    expect(res2.candles[1]).toEqual({
      time: 120_000,
      open: 101,
      high: 105,
      low: 98.5,
      close: 98.5,
      volume: 20,
    });
  });

  it("finalizes previous candle and appends new candle on timeframe rollover", () => {
    const res = applyLiveTradeToCandles(baseCandles, "1m", {
      price: 103.5,
      qty: 4,
      eventTime: 180_250,
    });
    expect(res.rolledOver).toBe(true);
    expect(res.gapDetected).toBe(false);
    expect(res.candles).toHaveLength(3);
    expect(res.candles[2]).toEqual({
      time: 180_000,
      open: 103.5,
      high: 103.5,
      low: 103.5,
      close: 103.5,
      volume: 4,
    });
  });

  it("rejects out-of-order older trades and flags missing candle gaps", () => {
    const outOfOrder = applyLiveTradeToCandles(baseCandles, "1m", {
      price: 99,
      qty: 1,
      eventTime: 90_000,
    });
    expect(outOfOrder.updated).toBe(false);
    expect(outOfOrder.candles).toHaveLength(2);

    const gapped = applyLiveTradeToCandles(baseCandles, "1m", {
      price: 104,
      qty: 1,
      eventTime: 300_500,
    });
    expect(gapped.rolledOver).toBe(true);
    expect(gapped.gapDetected).toBe(true);
  });

  it("reconciles 1m kline updates without duplicating timestamps", () => {
    const res = applyLiveKlineToCandles(baseCandles, "1m", {
      openTime: 120_000,
      open: 101,
      high: 104,
      low: 99.5,
      close: 103.2,
      volume: 24,
    });
    expect(res.updated).toBe(true);
    expect(res.candles).toHaveLength(2);
    expect(res.candles[1]?.high).toBe(104);
    expect(res.candles[1]?.low).toBe(99.5);
    expect(res.candles[1]?.volume).toBe(24);
    expect(intervalToMs("15m")).toBe(900_000);
  });

  it("formats large and micro prices with instrument precision", () => {
    expect(formatInstrumentPrice(88420.5, { pricePrecision: 1 })).toBe("88,420.5");
    expect(formatInstrumentPrice(0.14285, { tickSize: 0.00001 })).toBe("0.14285");
    expect(formatInstrumentPrice(0.0000245, {})).toBe("0.000025");
  });

  it("resolves verified CC0 icons dynamically and falls back safely for unknown or colliding assets", () => {
    expect(getCryptoIconManifestCount()).toBeGreaterThan(400);
    const link = resolveCryptoIcon({
      symbol: "LINKUSDT",
      baseAsset: "LINK",
      quoteAsset: "USDT",
      marketType: "USDT_M_PERPETUAL",
    });
    expect(link?.src).toBe("/crypto-icons/link.svg");

    const avax = resolveCryptoIcon({
      symbol: "AVAXUSDT",
      baseAsset: "AVAX",
      quoteAsset: "USDT",
      marketType: "USDT_M_PERPETUAL",
    });
    expect(avax?.src).toBe("/crypto-icons/avax.svg");

    // Colliding ticker ACT or newer un-bundled token SUI / 1000PEPE falls back cleanly to null
    expect(
      resolveCryptoIcon({ symbol: "ACTUSDT", baseAsset: "ACT", quoteAsset: "USDT" }),
    ).toBeNull();
    expect(
      resolveCryptoIcon({ symbol: "1000PEPEUSDT", baseAsset: "1000PEPE", quoteAsset: "USDT" }),
    ).toBeNull();
    expect(
      resolveCryptoIcon({ symbol: "UNKNOWNNFTUSDT", baseAsset: "UNKNOWNNFT", quoteAsset: "USDT" }),
    ).toBeNull();
  });
});
