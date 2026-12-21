import { describe, expect, it } from "vitest";
import { buildStep17ArenaHistoricalSample, scoreStep17ArenaHistoricalCandidates } from "../src/lib/rextora/scalpArenaResearch/step17ArenaCandidateAdapter";
import { scoreCandidateBMomentum, scoreMarketShadowCandidates } from "../src/lib/rextora/scalpArenaResearch/marketShadowModels";
import { evaluateStep17ExternalCandidates } from "../src/lib/rextora/scalpArenaResearch/step17ForwardReturns";
import type { Step17ArenaTradeInput } from "../src/lib/rextora/scalpArenaResearch/step17ArenaCandidateAdapter";
import type { ArenaMarketIntegrityState, ArenaMarketResearchSnapshot, ArenaResearchHorizonSeconds } from "../src/lib/rextora/scalpArena/marketHub";

function makeSnapshot(): ArenaMarketResearchSnapshot {
  const returns = { 5: 0.0001, 15: 0.0002, 30: 0.0003, 60: 0.0004, 120: 0.0005 } as Record<ArenaResearchHorizonSeconds, number | null>;
  const returnIntegrity = { 5: "complete", 15: "complete", 30: "complete", 60: "complete", 120: "complete" } as Record<ArenaResearchHorizonSeconds, ArenaMarketIntegrityState>;
  return {
    symbol: "BTCUSDT", observedAt: 1_700_000_060_000, bid: 99.9, ask: 100.1, midpoint: 100,
    latestTrade: null,
    features: {
      orderBookImbalance: 0.2, tradeFlowImbalance3s: 0.3, previousTradeFlowImbalance3s: 0.1,
      logReturns: returns, vwap60s: 99.95, vwapDeviation: 0.0005, spreadBps: 20,
      realizedVolatility60s: 0.0004, visibleDepthNotional: 100_000, tradeCount3s: 12,
    },
    integrity: { overall: "complete", quote: "complete", orderBook: "complete", tradeFlow: "complete", returns: returnIntegrity, vwap: "complete", unresolvedGaps: [] },
    funding: { available: false, fetchedAt: null, oldestAt: null, settlements: [] }, prices: [], latencySummaries: [],
  };
}

function makeTrades(at: number, includeFuture = false): Step17ArenaTradeInput[] {
  const rows: Step17ArenaTradeInput[] = [];
  for (let time = at - 121_000; time <= at; time += 100) {
    const index = Math.round((time - (at - 121_000)) / 100);
    rows.push({ exchangeMs: time, price: 100 + index * 0.0001, qty: 1 + (index % 3), buyerIsMaker: index % 2 === 0 });
  }
  if (includeFuture) rows.push({ exchangeMs: at + 100, price: 500, qty: 1_000, buyerIsMaker: false });
  return rows;
}

describe("Arena candidate evaluation through STEP 17", () => {
  it("shares Candidate B's fixed multi-horizon formula and fails closed for a missing window", () => {
    const snapshot = makeSnapshot();
    const shared = scoreCandidateBMomentum(snapshot.features.logReturns, snapshot.integrity.returns);
    expect(shared.status).toBe("scored");
    expect(scoreMarketShadowCandidates(snapshot)[1]).toEqual(shared);
    snapshot.integrity.returns[30] = "unknown";
    expect(scoreCandidateBMomentum(snapshot.features.logReturns, snapshot.integrity.returns)).toMatchObject({ status: "unavailable", score: null, direction: "wait" });
    expect(scoreMarketShadowCandidates(snapshot)[1]?.status).toBe("unavailable");
  });

  it("builds causal market features and excludes trades, books, and candles after the decision timestamp", () => {
    const at = 1_700_000_060_000;
    const book = { exchangeMs: at - 100, providerReceiptMs: at - 80, bids: [[99.9, 5], [99.8, 4]] as Array<[number, number]>, asks: [[100.1, 6], [100.2, 3]] as Array<[number, number]>, valid: true, issue: null };
    const candles = Array.from({ length: 62 }, (_, index) => ({ time: at - (62 - index) * 60_000, open: 100, high: 101, low: 99, close: 100 + index * 0.001, volume: 10, takerBuy: 5 }));
    const base = buildStep17ArenaHistoricalSample({ at, trades: makeTrades(at), book, candles, flowAcceleration3s: null });
    const withFuture = buildStep17ArenaHistoricalSample({ at, trades: makeTrades(at, true), book, candles: [...candles, { ...candles.at(-1)!, time: at, close: 500 }], flowAcceleration3s: null });
    expect(withFuture.snapshot.features.logReturns).toEqual(base.snapshot.features.logReturns);
    expect(withFuture.snapshot.features.tradeFlowImbalance3s).toBe(base.snapshot.features.tradeFlowImbalance3s);
    expect(withFuture.snapshot.features.vwapDeviation).toBe(base.snapshot.features.vwapDeviation);
    const futureBook = buildStep17ArenaHistoricalSample({ at, trades: makeTrades(at), book: { ...book, exchangeMs: at + 1, providerReceiptMs: at + 2 }, candles, flowAcceleration3s: null });
    expect(futureBook.snapshot.integrity.orderBook).toBe("stale");
    const scored = scoreStep17ArenaHistoricalCandidates([base], 0.0004);
    expect(scored.candidates.map((candidate) => candidate.id)).toHaveLength(11);
    expect(scored.candidates.find((candidate) => candidate.id === "candidate-b-momentum-v1")?.scores[0]).toEqual(expect.any(Number));
    expect(scored.modelAvailability.find((item) => item.id === "D-logistic")?.deferred).toBe(1);
  });

  it("keeps zero as explicit abstention and reports separate last-trade and crossed top-of-book outcomes", () => {
    const times = Float64Array.from([0, 60_000, 120_000, 180_000, 240_000]);
    const scores = Float64Array.from([1, 0, 1, 1, 1]);
    const longQuote = Float64Array.from([0.002, 0.2, 0.002, 0.002, 0.002]);
    const shortQuote = Float64Array.from([-0.003, 0.2, -0.003, -0.003, -0.003]);
    const outcomes = Object.fromEntries([5, 15, 30, 60, 120].map((horizon) => [horizon, Float64Array.from([0.001, 0.4, 0.001, 0.001, 0.001])])) as Record<5 | 15 | 30 | 60 | 120, Float64Array>;
    const quoteOutcomes = Object.fromEntries([5, 15, 30, 60, 120].map((horizon) => [horizon, { long: longQuote, short: shortQuote }])) as Record<5 | 15 | 30 | 60 | 120, { long: Float64Array; short: Float64Array }>;
    const result = evaluateStep17ExternalCandidates({
      candidates: [{ id: "fixed-test", version: "v1", family: "new-hypothesis", scores }],
      decisionTimesMs: times,
      outcomesByHorizon: outcomes,
      topOfBookReturnsByHorizon: quoteOutcomes,
    }).find((row) => row.horizonSeconds === 120)!;
    expect(result.scheduledNonOverlappingWindows).toBe(3);
    expect(result.overall.signalCount).toBe(3);
    expect(result.explicitAbstentions).toBe(0); // The non-overlap schedule selects slots 0, 2, 4; slot 1 is outside the scheduled windows.
    expect(result.overall.directionalAccuracy).toBe(1);
    expect(result.overall.topOfBookMark?.resolvedQuoteSignals).toBe(3);
    expect(result.overall.topOfBookMark?.grossMeanReturn).toBeCloseTo(0.002);
    expect(result.overall.topOfBookMark?.costSensitivity.find((row) => row.roundTripCostBps === 14)?.meanReturn).toBeCloseTo(0.0006);
    expect(result.resultType).toBe("directional-last-trade-price-research-not-executable-pnl");
    const withAbstention = evaluateStep17ExternalCandidates({
      candidates: [{ id: "abstain-test", version: "v1", family: "new-hypothesis", scores: Float64Array.from([0, 0, 0, 0, 0]) }],
      decisionTimesMs: times,
      outcomesByHorizon: Object.fromEntries([5, 15, 30, 60, 120].map((horizon) => [horizon, Float64Array.from([0.001, 0.001, 0.001, 0.001, 0.001])])) as Record<5 | 15 | 30 | 60 | 120, Float64Array>,
    }).find((row) => row.horizonSeconds === 120)!;
    expect(withAbstention.scheduledNonOverlappingWindows).toBe(3);
    expect(withAbstention.explicitAbstentions).toBe(3);
    expect(withAbstention.overall.signalCount).toBe(0);
  });
});
