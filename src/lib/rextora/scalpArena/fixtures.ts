import { assessBook } from "./book";
import type { ArenaFixture, CandleBar, SymbolMarket } from "./types";

const FIXTURE_LABEL = "시험용 시세입니다. 실제 시장 데이터가 아닙니다.";

export function fixtureLabel(): string {
  return FIXTURE_LABEL;
}

function candles(now: number, start: number, end: number, takerShare: number): CandleBar[] {
  const bars: CandleBar[] = [];
  for (let i = 29; i >= 0; i -= 1) {
    const progress = (29 - i) / 29;
    const close = start + (end - start) * progress;
    const open = start + (end - start) * Math.max(0, progress - 1 / 29);
    bars.push({
      time: (Math.floor(now / 60_000) * 60_000) - i * 60_000,
      open,
      high: Math.max(open, close) * 1.0002,
      low: Math.min(open, close) * 0.9998,
      close,
      volume: 100,
      takerBuy: 100 * takerShare,
    });
  }
  return bars;
}

function market(
  symbol: string,
  now: number,
  bid: number,
  ask: number,
  bidQty: number,
  askQty: number,
  bars: CandleBar[],
  buy: number,
  sell: number,
  previous: number,
): SymbolMarket {
  const book = assessBook([[bid, bidQty], [bid * 0.999, bidQty / 2]], [[ask, askQty], [ask * 1.001, askQty / 2]]);
  return {
    symbol,
    bid,
    ask,
    bidQty,
    askQty,
    last: (bid + ask) / 2,
    candles: bars,
    fundingRate: null,
    markPrice: (bid + ask) / 2,
    indexPrice: (bid + ask) / 2,
    openInterest: null,
    bookValid: book.ok,
    bookIssue: book.issue,
    receivedAt: now,
    source: "fixture",
    depthBidQty: bidQty * 1.5,
    depthAskQty: askQty * 1.5,
    tradeBuyQty: buy,
    tradeSellQty: sell,
    previousTradeImbalance: previous,
    eventAgeMs: 0,
  };
}

/** Explicit test prices. Practice mode never calls this. */
export function buildFixtureMarkets(fixture: ArenaFixture, symbols: string[], now: number): SymbolMarket[] {
  const focus = symbols[0] ?? "BTCUSDT";
  return symbols.map((symbol, index) => {
    if (symbol !== focus) {
      return market(symbol, now, 100, 100.04, 40, 40, candles(now, 100, 100.02, 0.5), 50, 50, 0);
    }
    if (fixture === "short") {
      return market(symbol, now, 100, 100.02, 12, 90, candles(now, 103.2, 100.1, 0.16), 16, 84, 0.05);
    }
    if (fixture === "stop") {
      return market(symbol, now, 90, 90.04, 40, 40, candles(now, 100, 90.2, 0.4), 40, 60, 0);
    }
    if (fixture === "take_profit") {
      return market(symbol, now, 110, 110.04, 40, 40, candles(now, 100, 109.5, 0.7), 70, 30, 0.1);
    }
    if (fixture === "breakeven") {
      return market(symbol, now, 100.4, 100.42, 50, 40, candles(now, 100, 100.35, 0.6), 60, 40, 0);
    }
    if (fixture === "trail") {
      return market(symbol, now, 102.2, 102.24, 55, 35, candles(now, 100, 102, 0.7), 70, 30, 0.1);
    }
    if (fixture === "breakeven_exit") {
      return market(symbol, now, 100, 100.02, 40, 40, candles(now, 100.4, 100.01, 0.5), 50, 50, 0);
    }
    if (fixture === "short_arm") {
      return market(symbol, now, 99.48, 99.5, 40, 40, candles(now, 100, 99.6, 0.4), 40, 60, 0);
    }
    if (fixture === "short_be_exit") {
      return market(symbol, now, 99.98, 100, 40, 40, candles(now, 99.5, 99.99, 0.5), 50, 50, 0);
    }
    if (fixture === "trail_arm") {
      return market(symbol, now, 100.6, 100.62, 55, 35, candles(now, 100, 100.5, 0.62), 62, 38, 0);
    }
    if (fixture === "trail_exit") {
      return market(symbol, now, 100.2, 100.22, 40, 40, candles(now, 100.6, 100.25, 0.5), 50, 50, 0);
    }
    if (fixture === "short_trail_exit") {
      return market(symbol, now, 99.88, 99.9, 40, 40, candles(now, 99.5, 99.88, 0.5), 50, 50, 0);
    }
    if (fixture === "overlap") {
      return market(symbol, now, 103.02, 103.04, 40, 40, candles(now, 100, 103, 0.6), 60, 40, 0);
    }
    void index;
    return market(symbol, now, 100, 100.02, 90, 12, candles(now, 96.8, 99.9, 0.84), 84, 16, 0.05);
  });
}
