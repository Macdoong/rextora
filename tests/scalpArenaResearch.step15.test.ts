import { describe, expect, it } from "vitest";
import { ARENA_ASSUMED_TAKER_FEE } from "../src/lib/rextora/scalpArena/constants";
import { judgeSymbol } from "../src/lib/rextora/scalpArena/judgment";
import type { CandleBar, SymbolMarket } from "../src/lib/rextora/scalpArena/types";
import { withZeroBookContribution } from "../src/lib/rextora/scalpArenaResearch/historicalAdapter";
import { STEP14_ACCOUNT_EXAMPLE, endingEquity } from "../src/lib/rextora/scalpArenaResearch/step15Account";
import { aggregateCandidate, buildStrategyRegistry, QUALIFICATION } from "../src/lib/rextora/scalpArenaResearch/step15Candidates";
import { latestAtOrBefore, signalFor, type Observation } from "../src/lib/rextora/scalpArenaResearch/step15Day";
import { ablatedDecision, featureParts, snapshotImbalanceChange } from "../src/lib/rextora/scalpArenaResearch/step15Features";
import { fundingForHold, parseFundingCsv } from "../src/lib/rextora/scalpArenaResearch/step15Funding";
import { simulateEntries, type Tape } from "../src/lib/rextora/scalpArenaResearch/step15Simulate";
import { step15CanEvaluate, step15Segment } from "../src/lib/rextora/scalpArenaResearch/step15Dataset";

function candle(index: number, close: number, volume = 2, takerBuy = 1): CandleBar {
  return { time: index * 60_000, open: close, high: close + 1, low: close - 1, close, volume, takerBuy };
}

function market(): SymbolMarket {
  const candles = Array.from({ length: 25 }, (_, index) => candle(index, 100 + index * 0.1, 2, index % 2 === 0 ? 1.4 : 0.6));
  return {
    symbol: "BTCUSDT",
    bid: 102,
    ask: 102.1,
    bidQty: 8,
    askQty: 2,
    last: 102.05,
    candles,
    fundingRate: null,
    markPrice: null,
    indexPrice: null,
    openInterest: null,
    bookValid: true,
    bookIssue: null,
    receivedAt: 1_000_000,
    source: "binance-public",
    depthBidQty: 30,
    depthAskQty: 10,
    tradeBuyQty: 4,
    tradeSellQty: 1,
    previousTradeImbalance: 0.1,
    eventAgeMs: 10,
  };
}

function tape(quotes: Array<[number, number, number, number, number]>): Tape {
  return {
    t: quotes.map((row) => row[0]),
    bid: quotes.map((row) => row[1]),
    ask: quotes.map((row) => row[2]),
    bidQty: quotes.map((row) => row[3]),
    askQty: quotes.map((row) => row[4]),
  };
}

function observation(partial: Partial<Observation>): Observation {
  return {
    t: 0,
    bid: 100,
    ask: 100.1,
    bidQty: 5,
    askQty: 1,
    pressure: 0.4,
    taker: 0.3,
    ret1: 0.001,
    ret5: 0.002,
    volatility: 0.0001,
    flowNow: 0.2,
    flowPrev: 0,
    vwapGap: 0.001,
    spreadBps: 1,
    depthNotional: 1_000,
    direction: "long",
    eligible: true,
    blocked: false,
    condition: "up/low/tight/deep",
    imbalanceChange1s: null,
    grid: null,
    ...partial,
  };
}

describe("step 15 research boundaries", () => {
  it("keeps the frozen split and refuses reserved dates", () => {
    expect(step15Segment("2025-12-01")).toBe("development");
    expect(step15Segment("2026-06-01")).toBe("development");
    expect(step15Segment("2026-09-01")).toBe("validation");
    expect(step15Segment("2026-07-01")).toBe("holdout");
    expect(step15Segment("2026-08-01")).toBe("holdout");
    expect(step15Segment("2026-11-01")).toBe("quarantine");
    expect(step15CanEvaluate("2026-07-01", "candidate").allowed).toBe(false);
    expect(step15CanEvaluate("2026-09-01", "candidate").allowed).toBe(false);
    expect(step15CanEvaluate("2026-11-01", "candidate").allowed).toBe(false);
    expect(step15CanEvaluate("2026-03-01", "candidate").allowed).toBe(true);
    expect(step15CanEvaluate("2026-11-01", "engineering").allowed).toBe(true);
  });

  it("separates STEP 14 ending equity from closed-trade profit", () => {
    expect(endingEquity(STEP14_ACCOUNT_EXAMPLE)).toBe(STEP14_ACCOUNT_EXAMPLE.endingEquity);
    expect(STEP14_ACCOUNT_EXAMPLE.endingEquity).not.toBe(10_000 + STEP14_ACCOUNT_EXAMPLE.closedAccountNet);
  });

  it("pays funding only when a position crosses a file timestamp", () => {
    const events = parseFundingCsv("calc_time,funding_interval_hours,last_funding_rate\n1700000000000,8,0.0001\n1700028800000,8,0.0002\n");
    expect(events).toHaveLength(2);
    const crossed = fundingForHold({ side: "long", notional: 200, openedAt: 1_699_999_000_000, closedAt: 1_700_000_100_000, events });
    expect(crossed.crossings).toBe(1);
    expect(crossed.paid).toBeCloseTo(0.02, 8);
    const missed = fundingForHold({ side: "long", notional: 200, openedAt: 1_700_000_000_000, closedAt: 1_700_000_100_000, events });
    expect(missed.crossings).toBe(0);
    expect(missed.paid).toBe(0);
    expect(fundingForHold({ side: "short", notional: 200, openedAt: 1, closedAt: 2, events: null }).complete).toBe(false);
  });

  it("matches the frozen judgment and removes one weight without rescaling", () => {
    const now = 1_000_000;
    const full = judgeSymbol(market(), now, ARENA_ASSUMED_TAKER_FEE);
    const same = ablatedDecision(market(), now, null);
    expect(same.score).toBe(full.score);
    expect(same.direction).toBe(full.direction);
    const bookOff = ablatedDecision(withZeroBookContribution(market()), now, null);
    const removed = ablatedDecision(market(), now, "book");
    expect(bookOff.official.pressure).toBe(0);
    expect(removed.score).not.toBe(full.score);
    const parts = featureParts(market());
    expect(parts.pressure).toBeCloseTo(0.5, 8);
    expect(snapshotImbalanceChange(0.2, 0.5)).toBeCloseTo(-0.3, 8);
    expect(snapshotImbalanceChange(0.2, null)).toBeNull();
  });

  it("does not use a snapshot after the observation boundary", () => {
    const books = [{ exchangeMs: 900 }, { exchangeMs: 1_100 }, { exchangeMs: 1_600 }];
    expect(latestAtOrBefore(books, 1_000)?.exchangeMs).toBe(900);
    expect(latestAtOrBefore(books, 1_500)?.exchangeMs).toBe(1_100);
    expect(latestAtOrBefore(books, 800)).toBeNull();
  });

  it("limits the candidate registry and reproduces a signal", () => {
    const configs = buildStrategyRegistry();
    expect(configs.length).toBeLessThanOrEqual(100);
    expect(new Set(configs.map((config) => config.id)).size).toBe(configs.length);
    expect(configs.every((config) => config.thresholds <= QUALIFICATION.maxThresholds)).toBe(true);
    const row = observation({});
    const book = configs.find((config) => config.id === "book:protection:native");
    expect(book).toBeTruthy();
    expect(signalFor(row, book!)).toBe(signalFor(row, book!));
    expect(signalFor(row, book!)).toBe("long");
    const wait = configs.find((config) => config.signal === "wait");
    expect(signalFor(row, wait!)).toBeNull();
  });

  it("exits at the registered time and rejects thin depth", () => {
    const quotes = tape([
      [1_000, 100, 100.1, 10, 10],
      [61_000, 101, 101.1, 10, 10],
      [121_000, 99, 99.1, 10, 10],
    ]);
    const timed = simulateEntries({
      tape: quotes,
      signals: [{ t: 1_000, side: "long", bid: 100, ask: 100.1, bidQty: 10, askQty: 10, condition: "up/low/tight/deep" }],
      segmentEnd: 200_000,
      exit: "fixed-60",
      fundingEvents: [],
    });
    expect(timed.trades[0]?.reason).toBe("max_hold");
    expect(timed.trades[0]?.holdMs).toBe(60_000);
    expect(timed.trades[0]?.entryFee).toBeCloseTo(200 * ARENA_ASSUMED_TAKER_FEE, 8);
    expect(timed.trades[0]?.exitFee).toBeCloseTo(200 * ARENA_ASSUMED_TAKER_FEE, 8);
    const thin = simulateEntries({
      tape: quotes,
      signals: [{ t: 1_000, side: "long", bid: 100, ask: 100.1, bidQty: 0.001, askQty: 0.001, condition: "up/low/tight/deep" }],
      segmentEnd: 200_000,
      exit: "fixed-60",
      requireDepth: true,
      fundingEvents: [],
    });
    expect(thin.trades).toHaveLength(0);
    expect(thin.unexecuted).toBe(1);
    expect(thin.endingEquity).toBe(10_000);
  });

  it("stops on the observed quote and does not carry into another sample", () => {
    const quotes = tape([
      [1_000, 100, 100.2, 10, 10],
      [2_000, 90, 90.2, 10, 10],
    ]);
    const stopped = simulateEntries({
      tape: quotes,
      signals: [{ t: 1_000, side: "long", bid: 100, ask: 100.2, bidQty: 10, askQty: 10, condition: "down/high/wide/shallow" }],
      segmentEnd: 10_000,
      exit: "protection",
      fundingEvents: [],
    });
    expect(stopped.trades[0]?.reason).toBe("stop_loss");
    expect(stopped.incomplete).toBe(0);
    const nextDay = simulateEntries({
      tape: tape([[1_000, 100, 100.1, 10, 10]]),
      signals: [],
      segmentEnd: 2_000,
      exit: "protection",
      fundingEvents: [],
    });
    expect(nextDay.incomplete).toBe(0);
    expect(nextDay.endingEquity).toBe(10_000);
  });

  it("keeps always-wait at zero and rejects an incomplete funding result", () => {
    const wait = aggregateCandidate(
      { id: "wait", family: "J-wait", signal: "wait", exit: "protection", observationMs: null, reasonKo: "대기", thresholds: 0 },
      [],
      { baselineNet: 0, doubleFeeNet: 0, slippageNet: 0, delayNet: 0, combinedNet: 0 },
    );
    expect(wait.totalAccountProfit).toBe(0);
    expect(wait.qualified).toBe(false);
    const incomplete = aggregateCandidate(
      { id: "book:protection:native", family: "B-book", signal: "book", exit: "protection", observationMs: null, reasonKo: "호가", thresholds: 1 },
      [{
        configId: "book:protection:native",
        symbol: "BTCUSDT",
        day: "2026-01-01",
        decisions: 1,
        eligible: 1,
        closedTrades: 40,
        incomplete: 0,
        startingEquity: 10_000,
        endingEquity: 10_010,
        closedNet: 10,
        openUnrealized: 0,
        openEntryFees: 0,
        entryFees: 1,
        exitFees: 1,
        funding: 0,
        fundingComplete: false,
        maxMarkDrawdown: 1,
        maxRealizedDrawdown: 1,
        longestLosingStreak: 0,
        averageHoldMs: 1_000,
        maxHoldMs: 1_000,
        exitReasons: { max_hold: 40 },
        wins: 40,
        losses: 0,
        grossWin: 10,
        grossLoss: 0,
        trades: Array.from({ length: 40 }, () => ({ side: "long" as const, net: 0.25, gross: 0.4, entryFee: 0.08, exitFee: 0.08, funding: 0, openedAt: 0, closedAt: 1_000, reason: "max_hold", holdMs: 1_000, condition: "up/low/tight/deep" })),
      }],
      { baselineNet: 10, doubleFeeNet: 8, slippageNet: 8, delayNet: 8, combinedNet: 8 },
    );
    expect(incomplete.qualified).toBe(false);
    expect(incomplete.rejectReasons.some((reason) => reason.includes("펀딩"))).toBe(true);
  });
});
