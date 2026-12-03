import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { buildMarketRegimeEvidence } from "../src/lib/rextora/strategySearch/marketRegimeEvidence";
import { hashCandleInput } from "../src/lib/rextora/strategySearch/jobDataEvidence";

const HOUR_MS = 60 * 60_000;
const DAY_MS = 24 * HOUR_MS;
const START = Date.UTC(2025, 0, 1);

function makeDailyCandles(closes: number[], omitDay?: number): OhlcvCandle[] {
  return closes.flatMap((close, day) => {
    if (day === omitDay) return [];
    return Array.from({ length: 24 }, (_, hour) => {
      const openTime = START + day * DAY_MS + hour * HOUR_MS;
      const rowClose = hour === 23 ? close : closes[day - 1] ?? close;
      return {
        openTime,
        closeTime: openTime + HOUR_MS - 1,
        open: rowClose,
        high: rowClose * 1.001,
        low: rowClose * 0.999,
        close: rowClose,
        volume: 1,
      };
    });
  });
}

function entryAtDay(day: number): number {
  return START + day * DAY_MS + 12 * HOUR_MS;
}

describe("Strategy Search market regime evidence", () => {
  it("classifies from completed UTC days before entry and reuses canonical Backtest PnL", () => {
    const closes = Array.from({ length: 40 }, (_, day) => 100 * 1.005 ** day);
    const evidence = buildMarketRegimeEvidence({
      candles: makeDailyCandles(closes),
      trades: [
        { entryTime: entryAtDay(35), netPnlUsdt: 12.3456789 },
        { entryTime: entryAtDay(36), netPnlUsdt: -2.5 },
      ],
    });

    expect(evidence).toMatchObject({
      version: "entry_market_regime_v2",
      asOfRule: "last_completed_utc_day_before_entry",
      tradeCount: 2,
      classifiedTradeCount: 2,
      unclassifiedTradeCount: 0,
      missingOutcomeCount: 0,
    });
    expect(evidence.regimes).toEqual([{
      key: "up_normal",
      trend: "up",
      volatility: "normal",
      tradeCount: 2,
      outcomeCount: 2,
      entryMonthCount: 1,
      netPnlUsdt: 9.845679,
      profitableTradeCount: 1,
    }]);
  });

  it("does not let candles after entry alter the assigned entry regime", () => {
    const closes = Array.from({ length: 45 }, (_, day) => 100 * 1.004 ** day);
    const candles = makeDailyCandles(closes);
    const entryTime = entryAtDay(35);
    const mutatedFuture = candles.map((candle) => candle.openTime >= entryAtDay(35)
      ? { ...candle, open: candle.open * 5, high: candle.high * 5, low: candle.low * 5, close: candle.close * 5 }
      : candle,
    );
    const trades = [{ entryTime, netPnlUsdt: 4 }];

    const before = buildMarketRegimeEvidence({ candles, trades });
    const after = buildMarketRegimeEvidence({ candles: mutatedFuture, trades });

    expect(after.regimes).toEqual(before.regimes);
    expect(after.classifiedTradeCount).toBe(before.classifiedTradeCount);
    expect(after.candleSha256).not.toBe(before.candleSha256);
  });

  it("uses separately hashed pre-window daily context without changing the evaluation-window hash", () => {
    const closes = Array.from({ length: 40 }, (_, day) => 100 * 1.005 ** day);
    const allCandles = makeDailyCandles(closes);
    const contextCandles = allCandles.filter((candle) => candle.openTime < START + 31 * DAY_MS);
    const evaluationCandles = allCandles.filter((candle) => candle.openTime >= START + 31 * DAY_MS);
    const contextEvidence = {
      status: "captured" as const,
      source: "preloaded_fixture" as const,
      timeframe: "1h" as const,
      requestedFromUtc: new Date(START).toISOString(),
      requestedToUtc: new Date(START + 30 * DAY_MS).toISOString(),
      actualFirstCandleUtc: new Date(contextCandles[0]!.openTime).toISOString(),
      actualLastCandleUtc: new Date(contextCandles.at(-1)!.openTime).toISOString(),
      candleCount: contextCandles.length,
      candleSha256: hashCandleInput(contextCandles),
    };
    const trade = { entryTime: entryAtDay(35), netPnlUsdt: 12 };

    const withoutContext = buildMarketRegimeEvidence({ candles: evaluationCandles, trades: [trade] });
    const withContext = buildMarketRegimeEvidence({
      candles: evaluationCandles,
      regimeContextCandles: contextCandles,
      regimeContextEvidence: contextEvidence,
      trades: [trade],
    });

    expect(withoutContext.unclassifiedTradeCount).toBe(1);
    expect(withContext.classifiedTradeCount).toBe(1);
    expect(withContext.unclassifiedTradeCount).toBe(0);
    expect(withContext.candleSha256).toBe(hashCandleInput(evaluationCandles));
    expect(withContext.candleSha256).not.toBe(contextEvidence.candleSha256);
    expect(withContext.regimeContextEvidence?.candleSha256).toBe(hashCandleInput(contextCandles));
  });

  it("leaves trades unclassified when the required trailing daily history has a gap", () => {
    const closes = Array.from({ length: 40 }, (_, day) => 100 * 1.003 ** day);
    const evidence = buildMarketRegimeEvidence({
      candles: makeDailyCandles(closes, 20),
      trades: [{ entryTime: entryAtDay(35), netPnlUsdt: 1 }],
    });

    expect(evidence.classifiedTradeCount).toBe(0);
    expect(evidence.unclassifiedTradeCount).toBe(1);
    expect(evidence.regimes).toEqual([]);
  });

  it("does not use a future candle with a forged closeTime to fill a prior daily-history gap", () => {
    const closes = Array.from({ length: 45 }, (_, day) => 100 * 1.003 ** day);
    const candles = makeDailyCandles(closes, 20);
    candles.push({
      openTime: START + 40 * DAY_MS,
      closeTime: START + 20 * DAY_MS + 12 * HOUR_MS,
      open: 1_000_000,
      high: 1_000_000,
      low: 1_000_000,
      close: 1_000_000,
      volume: 1,
    });

    const evidence = buildMarketRegimeEvidence({
      candles,
      trades: [{ entryTime: entryAtDay(35), netPnlUsdt: 1 }],
    });

    expect(evidence.classifiedTradeCount).toBe(0);
    expect(evidence.unclassifiedTradeCount).toBe(1);
    expect(evidence.regimes).toEqual([]);
  });

  it("marks high volatility from the fixed annualized threshold and missing outcomes explicitly", () => {
    const closes = [100];
    for (let day = 1; day < 40; day += 1) {
      closes.push(closes[day - 1]! * (day % 2 === 0 ? 1.08 : 0.92));
    }
    const evidence = buildMarketRegimeEvidence({
      candles: makeDailyCandles(closes),
      trades: [{ entryTime: entryAtDay(35) }, { entryTime: entryAtDay(36), netPnlUsdt: 3 }],
    });

    expect(evidence.regimes).toHaveLength(1);
    expect(evidence.regimes[0]).toMatchObject({
      volatility: "high",
      tradeCount: 2,
      outcomeCount: 1,
      netPnlUsdt: 3,
    });
    expect(evidence.missingOutcomeCount).toBe(1);
  });
});
