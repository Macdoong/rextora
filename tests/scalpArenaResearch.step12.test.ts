import { describe, expect, it } from "vitest";
import { ARENA_STALE_MS } from "../src/lib/rextora/scalpArena/constants";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import { pricePnl, roundMoney, tradeFee } from "../src/lib/rextora/scalpArena/money";
import {
  __pushArenaSocketMessageForTests,
  __resetArenaMarketHubForTests,
  __setArenaSocketFactoryForTests,
  arenaMarketHubDebug,
  ensureArenaMarketSockets,
  snapshotArenaMarkets,
} from "../src/lib/rextora/scalpArena/marketHub";
import {
  arenaEquity,
  closeArena,
  createArenaSession,
  enterArena,
  tickArena,
  unrealizedOf,
  updateProtection,
} from "../src/lib/rextora/scalpArena/sessionEngine";
import { assertPartitionAccess, createAccessAudit } from "../src/lib/rextora/scalpArenaResearch/access";
import { verifyAccounting } from "../src/lib/rextora/scalpArenaResearch/accountingAudit";
import { readFrozenBaseline } from "../src/lib/rextora/scalpArenaResearch/baseline";
import { chosenTimestampField, midpointClockOffset, preferLowRoundTrip, productionFreshnessRule } from "../src/lib/rextora/scalpArenaResearch/clockAudit";
import { eventFromWire, type ResearchEvent } from "../src/lib/rextora/scalpArenaResearch/events";
import { createResearchLifecycle } from "../src/lib/rextora/scalpArenaResearch/lifecycle";
import { idleAccountReport } from "../src/lib/rextora/scalpArenaResearch/metrics";
import {
  compareDecisionLog,
  createResearchCursor,
  eventHasDecisionBoundary,
  explainStep11Pairing,
  hashCanonicalInput,
  judgeCanonical,
  rebuildInputAtBoundary,
  sealDecision,
} from "../src/lib/rextora/scalpArenaResearch/parity";
import { startResearchSocketProbe, stopResearchSocketProbe } from "../src/lib/rextora/scalpArenaResearch/socketProbe";

function book(sequence: number, received: number, bid: string, ask: string, updateId: number): ResearchEvent {
  return eventFromWire({
    dataset: "synthetic",
    receivedTimestamp: received,
    ingestSequence: sequence,
    raw: JSON.stringify({
      stream: "btcusdt@bookTicker",
      data: { e: "bookTicker", u: updateId, s: "BTCUSDT", b: bid, B: "4", a: ask, A: "3", E: received - 20, T: received - 20 },
    }),
  });
}

function kline(sequence: number, received: number, time: number, close: number): ResearchEvent {
  return eventFromWire({
    dataset: "synthetic",
    receivedTimestamp: received,
    ingestSequence: sequence,
    raw: JSON.stringify({
      stream: "btcusdt@kline_1m",
      data: {
        e: "kline",
        E: received,
        s: "BTCUSDT",
        k: { t: time, T: time + 59_999, o: String(close - 0.1), h: String(close + 0.2), l: String(close - 0.2), c: String(close), v: "10", V: "6" },
      },
    }),
  });
}

function seed(sequence: number, received: number, time: number, close: number): ResearchEvent {
  return {
    schemaVersion: 1,
    dataset: "synthetic",
    symbol: "BTCUSDT",
    stream: "rest-kline",
    exchangeTimestamp: time,
    timestampUnit: "ms",
    receivedTimestamp: received,
    ingestSequence: sequence,
    exchangeUpdateId: null,
    tradeId: null,
    rawPayload: JSON.stringify({
      note: "parsed-rest-candle",
      candle: { time, open: close - 0.1, high: close + 0.2, low: close - 0.2, close, volume: 8, takerBuy: 5 },
    }),
    issues: ["not-wire-raw"],
  };
}

function decide(events: ResearchEvent[], sequence: number, at: number) {
  const cursor = createResearchCursor();
  for (const event of events) cursor.apply(event);
  const market = cursor.market("BTCUSDT", at);
  if (!market) throw new Error("호가가 없습니다.");
  const sealed = sealDecision({
    datasetId: "step12-test",
    symbol: "BTCUSDT",
    decisionTimestamp: at,
    decisionSequence: 1,
    lastEventSequence: sequence,
    judgmentSourceHash: "test",
    market,
  }, new Set());
  if (!sealed.ok) throw new Error(sealed.reason);
  return sealed.record;
}

describe("scalp arena research step 12", () => {
  it("keeps the frozen judgment file hash", () => {
    const baseline = readFrozenBaseline(process.cwd());
    const judgment = baseline.files.find((file) => file.path.endsWith("judgment.ts"));
    expect(judgment?.sha256).toBe("3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e");
    expect(baseline.markersMissing).toEqual([]);
    expect(baseline.validated).toBe(false);
  });

  it("does not turn the old nearest-neighbor count into a parity rate", () => {
    const explained = explainStep11Pairing({ liveCount: 5405, replayCount: 5080, matched: 1845, mismatched: 3560 });
    expect(explained.method).toBe("nearest-same-symbol-within-1500ms");
    expect(explained.parityPercent).toBeNull();
    expect(explained.confirmedSameDecisionScoreMismatches).toBeNull();
    expect(explained.comparable).toBe(false);
    expect(eventHasDecisionBoundary(book(1, 1_000, "100", "100.1", 1))).toBe(false);
  });

  it("rejects a duplicate decision id and reproduces the sealed input", () => {
    const events = [book(1, 1_000, "100", "100.1", 1)];
    const record = decide(events, 1, 1_000);
    const comparison = compareDecisionLog(events, [record, { ...record }]);
    expect(comparison.duplicateDecisions).toBe(1);
    expect(comparison.pass).toBe(false);
    const once = compareDecisionLog(events, [record]);
    expect(once.pass).toBe(true);
    expect(once.missingDecisions).toBe(0);
    expect(once.extraDecisions).toBe(0);
    expect(once.inputHashMismatches).toBe(0);
    expect(once.scoreMismatches).toBe(0);
    expect(once.directionMismatches).toBe(0);
    expect(once.eligibilityMismatches).toBe(0);
    expect(once.checkAFailures).toBe(0);
    expect(once.checkBFailures).toBe(0);
    expect(once.numericTolerance).toBeNull();
  });

  it("does not treat a changed snapshot as the reconstructed market", () => {
    const events = [book(1, 1_000, "100", "100.1", 1), book(2, 2_000, "101", "101.1", 2)];
    const early = decide(events.filter((event) => event.ingestSequence <= 1), 1, 1_000);
    const tampered = {
      ...early,
      input: { ...early.input, bid: 50 },
    };
    const comparison = compareDecisionLog(events, [tampered]);
    expect(comparison.checkAFailures).toBe(1);
    expect(comparison.checkBFailures).toBe(0);
    expect(comparison.pass).toBe(false);
    const rebuilt = rebuildInputAtBoundary(events, tampered);
    expect(rebuilt.ok).toBe(true);
    if (rebuilt.ok) {
      expect(rebuilt.input.bid).not.toBe(50);
      expect(hashCanonicalInput(rebuilt.input)).toBe(early.inputHash);
    }
  });

  it("keeps an earlier decision stable after a later book update", () => {
    const first = book(1, 1_000, "100", "100.1", 1);
    const second = book(2, 2_000, "110", "110.1", 2);
    const early = decide([first], 1, 1_000);
    const later = decide([first, second], 2, 2_000);
    expect(early.inputHash).not.toBe(later.inputHash);
    expect(compareDecisionLog([first, second], [early]).pass).toBe(true);
  });

  it("replaces a candle in place and ignores a repeated book update", () => {
    const events = [
      seed(1, 1_000, 0, 100),
      kline(2, 1_100, 0, 101),
      book(3, 1_200, "101", "101.1", 7),
      book(4, 1_300, "109", "109.1", 7),
    ];
    const record = decide(events, 4, 1_300);
    expect(record.input.candles).toHaveLength(1);
    expect(record.input.candles[0]?.close).toBe(101);
    expect(record.input.bid).toBe(101);
    expect(compareDecisionLog(events, [record]).pass).toBe(true);
  });

  it("does not use a future candle or invent a missing seed", () => {
    const events = [
      book(1, 5_000, "100", "100.1", 1),
      kline(2, 5_100, 9_000_000, 140),
    ];
    const record = decide(events, 2, 5_100);
    expect(record.input.candles).toEqual([]);
    expect(compareDecisionLog(events, [record]).pass).toBe(true);
  });

  it("marks a gap as unrecoverable instead of a score mismatch", () => {
    const events = [book(1, 1_000, "100", "100.1", 1), book(3, 3_000, "101", "101.1", 3)];
    const cursor = createResearchCursor();
    for (const event of events) cursor.apply(event);
    const market = cursor.market("BTCUSDT", 3_000)!;
    const sealed = sealDecision({
      datasetId: "step12-test",
      symbol: "BTCUSDT",
      decisionTimestamp: 3_000,
      decisionSequence: 4,
      lastEventSequence: 3,
      judgmentSourceHash: "test",
      market,
    }, new Set());
    if (!sealed.ok) throw new Error(sealed.reason);
    const comparison = compareDecisionLog(events, [sealed.record]);
    expect(comparison.unrecoverable).toBe(1);
    expect(comparison.scoreMismatches).toBe(0);
    expect(comparison.pass).toBe(false);
  });

  it("uses the recorded decision clock for staleness", () => {
    const record = decide([book(1, 10_000, "100", "100.1", 1)], 1, 10_000);
    const fresh = judgeCanonical(record.input);
    const stale = judgeCanonical({ ...record.input, decisionTimestamp: record.input.receivedAt + ARENA_STALE_MS + 1 });
    expect(fresh.blockedReason).not.toBe("시세가 오래되어 신규 진입을 막았습니다.");
    expect(stale.blockedReason).toBe("시세가 오래되어 신규 진입을 막았습니다.");
    expect(productionFreshnessRule().thresholdMs).toBe(4_000);
    expect(productionFreshnessRule().usesLocalReceipt).toBe(true);
    expect(productionFreshnessRule().usesExchangeTimestamp).toBe(false);
  });

  it("reads exchange event time and not the candle close", () => {
    const raw = JSON.stringify({
      stream: "btcusdt@kline_1m",
      data: {
        e: "kline",
        E: 5_000,
        s: "BTCUSDT",
        k: { t: 0, T: 59_999, o: "1", h: "1", l: "1", c: "1", v: "1", V: "1" },
      },
    });
    expect(chosenTimestampField(raw)).toBe("event-time-E");
    const trade = JSON.stringify({
      stream: "ethusdt@aggTrade",
      data: { e: "aggTrade", E: 2_000, T: 1_999, s: "ETHUSDT", p: "10", q: "1", m: false, a: 1 },
    });
    expect(chosenTimestampField(trade)).toBe("trade-time-T");
    const offset = midpointClockOffset(1_000, 1_100, 1_300);
    expect(offset.estimatedOffsetMs).toBe(250);
    expect(offset.uncertaintyMs).toBe(50);
    const preferred = preferLowRoundTrip([
      { localRequestStartMs: 0, localResponseReceiptMs: 80, exchangeServerTimeMs: 40, roundTripMs: 80, estimatedOffsetMs: 0, uncertaintyMs: 40 },
      { localRequestStartMs: 0, localResponseReceiptMs: 10, exchangeServerTimeMs: 20, roundTripMs: 10, estimatedOffsetMs: 15, uncertaintyMs: 5 },
    ]);
    expect(preferred?.roundTripMs).toBe(10);
  });

  it("does not open a second socket while Arena already holds the feed", () => {
    __resetArenaMarketHubForTests();
    __setArenaSocketFactoryForTests(() => ({
      send() {},
      close() {},
      onmessage: null,
      onopen: null,
      onclose: null,
      onerror: null,
    }));
    ensureArenaMarketSockets(["BTCUSDT"]);
    const before = arenaMarketHubDebug().openedPublic;
    startResearchSocketProbe(["BTCUSDT"]);
    expect(arenaMarketHubDebug().openedPublic).toBe(before);
    stopResearchSocketProbe();
    __pushArenaSocketMessageForTests(JSON.stringify({
      stream: "btcusdt@bookTicker",
      data: { e: "bookTicker", E: Date.now(), s: "BTCUSDT", u: 1, b: "101", B: "2", a: "101.1", A: "2" },
    }));
    expect(snapshotArenaMarkets(["BTCUSDT"], Date.now())[0]?.bid).toBe(101);
    startResearchSocketProbe(["BTCUSDT"]);
    expect(arenaMarketHubDebug().openedPublic).toBe(before);
    stopResearchSocketProbe();
    __resetArenaMarketHubForTests();
    __setArenaSocketFactoryForTests(null);
  });

  it("accounts entry and exit fees once for long and short", () => {
    const audit = verifyAccounting();
    expect(audit.long.ok).toBe(true);
    expect(audit.short.ok).toBe(true);
    expect(audit.long.entryFee).toBe(0.08);
    expect(audit.short.entryFee).toBe(0.08);
    expect(audit.long.marginDoubleCounted).toBe(false);
    expect(audit.short.marginDoubleCounted).toBe(false);
    expect(audit.long.engineCashAfterClose).toBe(audit.long.independentEquityAfterClose);
    expect(audit.short.engineCashAfterClose).toBe(audit.short.independentEquityAfterClose);
    expect(audit.long.accountRealizedPnl).toBe(roundMoney((audit.long.gross ?? 0) - (audit.long.entryFee ?? 0) - (audit.long.exitFee ?? 0)));
    expect(audit.previousIncomplete.gap).toBe(0.08040105);
    expect(audit.drawdown.ratioKind).toBe("fraction");
    expect(audit.drawdown.fraction).toBeCloseTo(20 / 10_010);
    expect(audit.drawdown.percentPoints).toBeCloseTo((20 / 10_010) * 100);
  });

  it("follows the session engine through exits, limits, and censored positions", () => {
    const now = 1_700_000_900_000;
    const lifecycle = createResearchLifecycle({
      symbols: ["BTCUSDT", "ETHUSDT"],
      now,
      segment: { start: now, end: now + 30_000 },
    });
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    lifecycle.onMarket(entry, now);
    lifecycle.onDecision(entry, now, "long");
    const other = buildFixtureMarkets("long", ["ETHUSDT"], now)[0]!;
    lifecycle.onDecision(other, now + 10, "long");
    const takeProfit = { ...entry, bid: 102, ask: 102.02, last: 102.01, receivedAt: now + 2_000 };
    lifecycle.onMarket(takeProfit, now + 2_000);
    const taken = lifecycle.report();
    expect(taken.executed).toBe(1);
    expect(taken.unexecuted).toBe(1);
    expect(taken.exitReasons.take_profit).toBe(1);
    expect(taken.openPositions).toBe(0);

    const engine = createArenaSession({ ownerUserId: "research-audit", mode: "virtual", now, symbols: ["BTCUSDT"] });
    engine.risk.maxLossPerTradeUsdt = 100;
    tickArena(engine, now, [entry], null);
    expect(enterArena(engine, { side: "long", actionId: "e", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const position = engine.positions[0]!;
    updateProtection(engine, {
      positionId: position.id,
      tpPrice: position.entryPrice + 1,
      slPrice: position.entryPrice + 5,
      breakevenTriggerPct: 1_000,
      trailGapPct: null,
    });
    const both = { ...entry, bid: position.entryPrice + 3, ask: position.entryPrice + 3.02, last: position.entryPrice + 3.01, receivedAt: now + 1_000 };
    tickArena(engine, now + 1_000, [both], null);
    expect(engine.closed[0]?.reason).toBe("stop_loss");
    expect(closeArena(engine, { positionId: position.id, actionId: "again", now: now + 1_100 }).ok).toBe(false);
    expect(engine.closed).toHaveLength(1);

    const stopSession = createArenaSession({ ownerUserId: "research-audit", mode: "virtual", now, symbols: ["BTCUSDT"] });
    stopSession.risk.maxLossPerTradeUsdt = 100;
    stopSession.trailGapPct = null;
    const short = buildFixtureMarkets("short", ["BTCUSDT"], now)[0]!;
    tickArena(stopSession, now, [short], null);
    expect(enterArena(stopSession, { side: "short", actionId: "s", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const shortPosition = stopSession.positions[0]!;
    const loss = { ...short, bid: shortPosition.entryPrice + 2, ask: shortPosition.entryPrice + 2.02, last: shortPosition.entryPrice + 2.01, receivedAt: now + 1_000 };
    tickArena(stopSession, now + 1_000, [loss], null);
    expect(stopSession.closed[0]?.reason).toBe("stop_loss");
    expect(stopSession.closed[0]?.grossPnl).toBe(pricePnl("short", shortPosition.entryPrice, loss.ask, shortPosition.notional));

    const openLife = createResearchLifecycle({
      symbols: ["BTCUSDT"],
      now,
      segment: { start: now, end: now + 10_000 },
    });
    openLife.onMarket(entry, now);
    openLife.onDecision(entry, now, "long");
    const marked = { ...entry, bid: 100.2, ask: 100.22, last: 100.21, receivedAt: now + 100 };
    openLife.onMarket(marked, now + 100);
    const recovered = { ...entry, bid: 100.3, ask: 100.32, last: 100.31, receivedAt: now + 5_000 };
    openLife.onMarket(recovered, now + 5_000);
    const censored = openLife.report();
    expect(censored.realizedNet).toBeNull();
    expect(censored.unrealized).not.toBeNull();
    expect(censored.artificialEndLiquidation?.entryFeeIncludedInNet).toBe(false);
    expect(censored.artificialEndLiquidation?.net).toBe(censored.unrealized);
    expect(censored.markToMarketEquity.length).toBeLessThan(4);
    expect(censored.markToMarketDrawdownFraction).toBe(censored.markToMarketPercentDrawdown);
    const missed = arenaEquity(
      (() => {
        const probe = createArenaSession({ ownerUserId: "research-audit", mode: "virtual", now, symbols: ["BTCUSDT"] });
        probe.risk.maxLossPerTradeUsdt = 100;
        tickArena(probe, now, [entry], null);
        enterArena(probe, { side: "long", actionId: "p", now, symbol: "BTCUSDT" });
        tickArena(probe, now + 100, [marked], null);
        return probe;
      })(),
      now + 100,
    );
    expect(censored.markToMarketEquity).not.toContain(missed);
    expect(tradeFee(200, 0.0004)).toBe(0.08);
    expect(unrealizedOf).toBeTypeOf("function");
  });

  it("reports an idle account without inventing trade ratios", () => {
    const idle = idleAccountReport(10_000);
    expect(idle.tradeCount).toBe(0);
    expect(idle.tradingFees).toBe(0);
    expect(idle.tradingPnl).toBe(0);
    expect(idle.accountEquity).toBe(10_000);
    expect(idle.drawdownAbsolute).toBe(0);
    expect(idle.winRate).toBeNull();
    expect(idle.profitFactor).toBeNull();
    expect(idle.averageHoldingMs).toBeNull();
  });

  it("records and denies holdout evaluation", () => {
    const audit = createAccessAudit();
    expect(() => assertPartitionAccess(audit, "holdout", "evaluate")).toThrow();
    expect(audit.holdoutEvaluationCount).toBe(0);
    expect(audit.attempts).toHaveLength(1);
    expect(audit.attempts[0]?.allowed).toBe(false);
  });
});
