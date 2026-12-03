import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { ARENA_ASSUMED_TAKER_FEE } from "../src/lib/rextora/scalpArena/constants";
import { sha256Hex } from "../src/lib/rextora/scalpArenaResearch/checksum";
import { requestStep13Access } from "../src/lib/rextora/scalpArenaResearch/step13Access";
import { chronologicalSplit } from "../src/lib/rextora/scalpArenaResearch/split";
import {
  EXPECTED_JUDGMENT_HASH,
  STEP14_REPORT_FIELDS,
  renderStep14Report,
} from "../src/lib/rextora/scalpArenaResearch/runStep14";
import {
  bookSnapshotEvent,
  judgeFrozen,
  parseBookSnapshotLine,
  aggTradeFromLine,
  withZeroBookContribution,
  historicalMarket,
  type HistoricalBook,
} from "../src/lib/rextora/scalpArenaResearch/historicalAdapter";
import {
  compareCompletedCandles,
  createCausalCandleBuilder,
  summarizeCandleDiscrepancies,
  type CausalCandle,
  type CausalTrade,
} from "../src/lib/rextora/scalpArenaResearch/historicalCandleBuilder";
import { quotesFromArray, simulateSignals } from "../src/lib/rextora/scalpArenaResearch/historicalExecution";
import { decisionHash, replayHistoricalBooks, rescoreDecisions } from "../src/lib/rextora/scalpArenaResearch/historicalReplay";
import type { SymbolMarket } from "../src/lib/rextora/scalpArena/types";

function levels(us: number, bid: number, ask: number, bidQty = 3, askQty = 2): string {
  const cells = ["binance-futures", "BTCUSDT", String(us), String(us + 2_000)];
  for (let level = 0; level < 10; level += 1) {
    cells.push(String(ask + level), String(askQty), String(bid - level), String(bidQty));
  }
  return cells.join(",");
}

function warmup(endMs: number): CausalCandle[] {
  const rows: CausalCandle[] = [];
  for (let index = 20; index >= 1; index -= 1) {
    const time = endMs - index * 60_000;
    rows.push({ time, open: 100, high: 101, low: 99, close: 100, volume: 10, takerBuy: 6 });
  }
  return rows;
}

async function* asBooks(rows: HistoricalBook[]): AsyncGenerator<HistoricalBook> {
  for (const row of rows) yield row;
}

describe("STEP 14 historical adapter", () => {
  it("keeps the frozen judgment hash and report fields", () => {
    const hash = sha256Hex(fs.readFileSync("src/lib/rextora/scalpArena/judgment.ts"));
    expect(hash).toBe(EXPECTED_JUDGMENT_HASH);
    const fields = Object.fromEntries(STEP14_REPORT_FIELDS.map((key) => [key, "확인"]));
    expect(renderStep14Report(fields)).toContain("FINAL_STATUS=");
  });

  it("parses microsecond snapshots and keeps top ten levels", () => {
    const line = levels(1_793_491_200_000_000, 100, 101);
    const book = parseBookSnapshotLine(line);
    expect(book?.bids).toHaveLength(10);
    expect(book?.asks).toHaveLength(10);
    expect(book?.bids[0]).toEqual([100, 3]);
    expect(book?.asks[9]).toEqual([110, 2]);
    expect(book?.exchangeMs).toBe(1_793_491_200_000);
    expect(book?.valid).toBe(true);
    const event = bookSnapshotEvent(line, 1);
    expect(event.exchangeUpdateId).toBeNull();
    expect(event.receivedTimestamp).toBeNull();
    expect(event.timestampUnit).toBe("us");
  });

  it("rejects crossed and unsorted books and missing receipt time", () => {
    const crossed = levels(1_000_000_000_000_000, 105, 100);
    expect(parseBookSnapshotLine(crossed)?.valid).toBe(false);
    const cells = levels(1_000_000_000_000_000, 100, 101).split(",");
    cells[6] = "90";
    cells[10] = "110";
    expect(parseBookSnapshotLine(cells.join(","))?.valid).toBe(false);
    const missing = levels(1_000_000_000_000_000, 100, 101).split(",");
    missing[3] = "";
    expect(parseBookSnapshotLine(missing.join(","))?.issue).toContain("수신 시각");
  });

  it("reads aggressive trade direction and ignores duplicate aggregate ids", () => {
    const buy = aggTradeFromLine("10,100,1,1,1,1700000000000,false");
    const sell = aggTradeFromLine("11,100,2,2,2,1700000001000,true");
    expect(buy.trade?.takerBuy).toBe(true);
    expect(sell.trade?.takerBuy).toBe(false);
    const builder = createCausalCandleBuilder([]);
    builder.add(buy.trade as CausalTrade);
    builder.add({ ...(buy.trade as CausalTrade) });
    expect(builder.stats().duplicateIds).toBe(1);
    expect(builder.view(1_700_000_060_000)[0]?.takerBuy).toBe(1);
    expect(builder.view(1_700_000_060_000)[0]?.volume).toBe(1);
  });

  it("keeps the forming candle incomplete and does not copy a future close", () => {
    const builder = createCausalCandleBuilder([]);
    builder.add({ id: 1, exchangeMs: 1_000, price: 10, qty: 1, takerBuy: true });
    const early = builder.view(30_000);
    builder.add({ id: 2, exchangeMs: 50_000, price: 99, qty: 1, takerBuy: false });
    expect(early[0]?.close).toBe(10);
    expect(early[0]?.time).toBe(0);
    expect(builder.view(120_000).some((candle) => candle.close === 99)).toBe(true);
  });

  it("reports official candle differences instead of filling them", () => {
    const trades = [{ id: 1, exchangeMs: 1_000, price: 10, qty: 2, takerBuy: true }];
    const official = [
      { time: 0, open: 10, high: 10, low: 10, close: 10, volume: 2, takerBuy: 1 },
      { time: 60_000, open: 11, high: 12, low: 10, close: 12, volume: 5, takerBuy: 5 },
    ];
    const compared = compareCompletedCandles(trades, official);
    expect(compared.matched).toBe(0);
    expect(compared.discrepancies.some((row) => row.field === "takerBuy")).toBe(true);
    expect(compared.missingOfficial).toBe(1);
  });

  it("compares every completed minute instead of the latest 180", () => {
    const trades: CausalTrade[] = [];
    const official: CausalCandle[] = [];
    for (let index = 0; index < 200; index += 1) {
      const time = index * 60_000;
      trades.push({ id: index + 1, exchangeMs: time + 1_000, price: 10, qty: 0.1 + 0.2, takerBuy: true });
      official.push({ time, open: 10, high: 10, low: 10, close: 10, volume: 0.3, takerBuy: 0.3 });
    }
    const compared = compareCompletedCandles(trades, official);
    expect(compared.compared).toBe(200);
    expect(compared.matched).toBe(200);
    expect(compared.missingOfficial).toBe(0);
    expect(compared.quantityFloatResidue).toBeGreaterThan(0);
  });

  it("counts adjacent volume differences that cancel", () => {
    const summary = summarizeCandleDiscrepancies([
      { time: 0, field: "volume", reconstructed: 1.5, official: 1 },
      { time: 60_000, field: "volume", reconstructed: 0.5, official: 1 },
      { time: 120_000, field: "open", reconstructed: 10.1, official: 10 },
    ]);
    expect(summary.volumeAdjacentPairs).toBe(1);
    expect(summary.volumeLeftover).toBe(0);
    expect(summary.openTick).toBe(1);
  });

  it("blocks a stale historical book without treating a missing receipt as fresh", () => {
    const start = 1_700_000_000_000;
    const split = chronologicalSplit(start, start + 10_000);
    const book = parseBookSnapshotLine(levels(start * 1_000, 100, 101));
    expect(book).toBeTruthy();
    return replayHistoricalBooks({
      trades: [],
      books: asBooks([book as HistoricalBook]),
      warmup: warmup(start),
      split,
    }).then((result) => {
      const later = result.decisions.find((row) => row.t === start + 5_000);
      expect(later?.blocked).toContain("오래되어");
      expect(result.access.find((item) => item.segment === "validation")?.allowed).toBe(false);
      expect(result.access.find((item) => item.segment === "holdout")?.allowed).toBe(false);
    });
  });

  it("replays the same prefix twice and does not let a future trade change the earlier score", async () => {
    const start = 1_700_000_000_000;
    const split = chronologicalSplit(start, start + 10_000);
    const trades = [
      { id: 1, exchangeMs: start + 10, price: 100, qty: 1, takerBuy: true },
      { id: 2, exchangeMs: start + 4_000, price: 130, qty: 4, takerBuy: false },
    ];
    const book = parseBookSnapshotLine(levels((start + 10) * 1_000, 100, 100.1)) as HistoricalBook;
    const first = await replayHistoricalBooks({ trades, books: asBooks([book]), warmup: warmup(start), split });
    const second = rescoreDecisions({ rows: first.decisions, trades, warmup: warmup(start), tie: "include-equal-ms" });
    const third = rescoreDecisions({ rows: first.decisions, trades, warmup: warmup(start), tie: "include-equal-ms" });
    expect(decisionHash(second)).toBe(decisionHash(third));
    const prefix = rescoreDecisions({ rows: first.decisions.slice(0, 2), trades, warmup: warmup(start), tie: "include-equal-ms" });
    expect(prefix.map((row) => row.score)).toEqual(second.slice(0, 2).map((row) => row.score));
    expect(first.decisions[0]?.bid).toBe(100);
    const early = first.decisions.find((row) => row.t === start + 1_000);
    const afterFutureTrade = first.decisions.find((row) => row.t === start + 5_000);
    expect(early?.taker).not.toBe(afterFutureTrade?.taker);
    expect(afterFutureTrade?.t).toBeLessThan(start + 6_000);
  });

  it("matches the frozen judgment and zeroes only the book contribution", () => {
    const candles = warmup(60_000).map((candle) => ({ ...candle, close: candle.time / 60_000 }));
    const market: SymbolMarket = {
      symbol: "BTCUSDT",
      bid: 100,
      ask: 100.1,
      bidQty: 8,
      askQty: 2,
      last: 100.05,
      candles,
      fundingRate: null,
      markPrice: null,
      indexPrice: null,
      openInterest: null,
      bookValid: true,
      bookIssue: null,
      receivedAt: 60_000,
      source: "binance-public",
      depthBidQty: 8,
      depthAskQty: 2,
      tradeBuyQty: 1,
      tradeSellQty: 1,
      previousTradeImbalance: 0,
    };
    const full = judgeFrozen(market, 60_000);
    const ablated = judgeFrozen(withZeroBookContribution(market), 60_000);
    expect(full.score).not.toBeNull();
    expect(ablated.pressure).toBe(0);
    expect(full.pressure).not.toBe(0);
    expect(ablated.score).not.toBe(full.score);
    expect(withZeroBookContribution(market).bid).toBe(market.bid);
    expect(withZeroBookContribution(market).ask).toBe(market.ask);
    expect(historicalMarket({
      book: parseBookSnapshotLine(levels(60_000 * 1_000, 100, 100.1, 8, 2)) as HistoricalBook,
      candles,
      now: 60_000,
      tradeBuyQty: 1,
      tradeSellQty: 1,
      previousTradeImbalance: 0,
    }).bid).toBe(100);
  });

  it("charges entry and exit fees once on a round trip", () => {
    const result = simulateSignals({
      quotes: quotesFromArray([{ t: 2_000, bid: 90, ask: 91, bidQty: 10, askQty: 10 }]),
      signals: [{ t: 1_000, side: "long", bid: 100, ask: 101, bidQty: 10, askQty: 10 }],
      segmentEnd: 5_000,
    });
    expect(result.trades).toHaveLength(1);
    const trade = result.trades[0];
    expect(trade?.entryFee).toBeCloseTo(200 * ARENA_ASSUMED_TAKER_FEE);
    expect(trade?.exitFee).toBeCloseTo(200 * ARENA_ASSUMED_TAKER_FEE);
    expect(trade?.net).toBeCloseTo((trade?.gross ?? 0) - (trade?.entryFee ?? 0) - (trade?.exitFee ?? 0));
  });

  it("refuses validation and holdout evaluation through the existing gate", () => {
    const attempts: Parameters<typeof requestStep13Access>[0] = [];
    expect(requestStep13Access(attempts, "development", "evaluate").allowed).toBe(true);
    expect(requestStep13Access(attempts, "validation", "evaluate").allowed).toBe(false);
    expect(requestStep13Access(attempts, "holdout", "evaluate").allowed).toBe(false);
  });
});
