import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import {
  __pushArenaSocketMessageForTests,
  __resetArenaMarketHubForTests,
  __setArenaSocketFactoryForTests,
  arenaFeedClaims,
  ensureArenaMarketSockets,
  retainResearchMarketFeed,
  snapshotArenaMarkets,
} from "../src/lib/rextora/scalpArena/marketHub";
import { createArenaSession } from "../src/lib/rextora/scalpArena/sessionEngine";
import { assertPartitionAccess, createAccessAudit } from "../src/lib/rextora/scalpArenaResearch/access";
import { measureLosslessGzip } from "../src/lib/rextora/scalpArenaResearch/compressionMeasure";
import { createCompressedEventWriter } from "../src/lib/rextora/scalpArenaResearch/compressedWriter";
import { readCompressedEvents } from "../src/lib/rextora/scalpArenaResearch/compressedRead";
import { compareFrozenDecisions, evaluateDevelopmentEvents } from "../src/lib/rextora/scalpArenaResearch/developmentEval";
import { createFreshnessTracker } from "../src/lib/rextora/scalpArenaResearch/freshness";
import { summarizeDurations } from "../src/lib/rextora/scalpArenaResearch/latencyStats";
import { createResearchLifecycle } from "../src/lib/rextora/scalpArenaResearch/lifecycle";
import { eventFromWire, type ResearchEvent } from "../src/lib/rextora/scalpArenaResearch/events";
import { auditStep10Leakage } from "../src/lib/rextora/scalpArenaResearch/step10Audit";
import { chronologicalSplit, evaluationWindowAllowed } from "../src/lib/rextora/scalpArenaResearch/split";
import { marketableRoundTrip, costScenarios } from "../src/lib/rextora/scalpArenaResearch/execution";

afterEach(() => {
  __resetArenaMarketHubForTests();
  __setArenaSocketFactoryForTests(null);
});

function book(symbol: string, at: number, bid: string, ask: string, sequence: number): ResearchEvent {
  return eventFromWire({
    raw: JSON.stringify({
      stream: `${symbol.toLowerCase()}@bookTicker`,
      data: { e: "bookTicker", E: at, s: symbol, u: sequence, b: bid, B: "3", a: ask, A: "2" },
    }),
    dataset: "synthetic",
    receivedTimestamp: at,
    ingestSequence: sequence,
  });
}

describe("step 11 research integrity", () => {
  it("classifies the already evaluated STEP 10 sample as exploratory", () => {
    const findings = auditStep10Leakage();
    expect(findings.splitCodePresent).toBe(false);
    expect(findings.thatAssignmentWasExecuted).toBe(false);
    expect(findings.fullSampleWasEvaluated).toBe(true);
    expect(findings.holdoutFlagSource).toBe("hardcoded-false");
    expect(findings.futureValidationPricesEnteredDevelopmentResults).toBe(false);
    expect(findings.classification).toBe("exploratory");
  });

  it("rejects an outcome that crosses a segment boundary", () => {
    const split = chronologicalSplit(0, 100);
    expect(split.development).toEqual({ start: 0, end: 60 });
    expect(split.validation).toEqual({ start: 60, end: 80 });
    expect(split.holdout).toEqual({ start: 80, end: 100 });
    const crossed = evaluationWindowAllowed({
      segment: split.development,
      decisionTime: 58,
      entryTime: 58,
      exitTime: 60,
    });
    expect(crossed.ok).toBe(false);
    const inside = evaluationWindowAllowed({
      segment: split.development,
      decisionTime: 10,
      entryTime: 11,
      exitTime: 20,
    });
    expect(inside.ok).toBe(true);
    const delayed = evaluationWindowAllowed({
      segment: split.development,
      decisionTime: 55,
      entryTime: 56,
      exitTime: 61,
    });
    expect(delayed.ok).toBe(false);
  });

  it("rejects holdout evaluation and records the attempt", () => {
    const audit = createAccessAudit();
    expect(() => assertPartitionAccess(audit, "holdout", "evaluate")).toThrow(/거부/);
    expect(audit.holdoutEvaluationCount).toBe(0);
    expect(audit.attempts.some((item) => item.segment === "holdout" && item.allowed === false)).toBe(true);
    expect(audit.request("holdout", "materialize").allowed).toBe(true);
    expect(audit.holdoutEvaluationCount).toBe(0);
  });

  it("round-trips gzip without changing events or frozen decisions", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-gzip-"));
    const source = path.join(root, "events.jsonl");
    const lines = [book("BTCUSDT", 1_700_000_000_000, "100", "100.1", 1), book("BTCUSDT", 1_700_000_001_000, "100.2", "100.3", 2)];
    fs.writeFileSync(source, `${lines.map((line) => JSON.stringify(line)).join("\n")}\n`);
    const measured = await measureLosslessGzip(source, path.join(root, "events.jsonl.gz"));
    expect(measured.mismatches).toBe(0);
    expect(measured.events).toBe(2);
    expect(measured.decisionsMatch).toBe(true);
    expect(measured.compressedBytes).toBeLessThan(measured.originalBytes);
    expect(measured.ratio).toBeGreaterThan(1);
    const restored = await readCompressedEvents(measured.compressedPath);
    expect(restored).toEqual(lines);
  });

  it("stops a compressed writer at the storage limit and keeps earlier lines", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-cap-"));
    const writer = createCompressedEventWriter(root, { maxStoredBytes: 80, reserveBytes: 0, rotateBytes: 1_000_000 });
    expect(writer.enqueue("{\"ok\":1}")).toBe(true);
    const oversized = "x".repeat(200);
    expect(writer.enqueue(oversized)).toBe(false);
    const stats = await writer.shutdown();
    expect(stats.dropped).toBeGreaterThan(0);
    expect(stats.events).toBe(1);
    const restored = await readCompressedEvents(stats.files[0]!.path);
    expect(restored).toHaveLength(1);
  });

  it("keeps Arena sockets open after research releases its retain", () => {
    const closed: string[] = [];
    __setArenaSocketFactoryForTests((url) => ({
      send() {},
      close() {
        closed.push(url);
      },
      onmessage: null,
      onopen: null,
      onclose: null,
      onerror: null,
    }));
    ensureArenaMarketSockets(["BTCUSDT"]);
    const release = retainResearchMarketFeed(["BTCUSDT"]);
    expect(arenaFeedClaims()).toEqual({ production: 1, research: 1 });
    release();
    expect(closed).toEqual([]);
    expect(arenaFeedClaims().production).toBe(1);
    __pushArenaSocketMessageForTests(JSON.stringify({
      stream: "btcusdt@bookTicker",
      data: { e: "bookTicker", E: Date.now(), s: "BTCUSDT", u: 1, b: "101", B: "2", a: "101.1", A: "2" },
    }));
    expect(snapshotArenaMarkets(["BTCUSDT"], Date.now())[0]?.bid).toBe(101);
    const session = createArenaSession({ ownerUserId: "arena-user", mode: "live_paper", now: 1, symbols: ["BTCUSDT"] });
    session.positions.push({
      id: "kept",
      symbol: "BTCUSDT",
      side: "long",
      entryPrice: 100,
      margin: 100,
      leverage: 2,
      notional: 200,
      entryFee: 0.08,
      openedAt: 1,
      tpPrice: 110,
      slPrice: 90,
      tpReturnPct: 1.5,
      slReturnPct: 1,
      tpBasis: "margin",
      slBasis: "margin",
      breakevenArmed: false,
      trailArmed: false,
      trailActivationArmed: false,
      breakevenTriggerPct: 0.6,
      trailGapPct: 0.35,
      trailActivationPct: 0.6,
      initialSlPrice: 90,
      bestPrice: 100,
      maxHoldMs: null,
      entryReasons: [],
      status: "open",
    });
    ensureArenaMarketSockets([]);
    expect(closed.length).toBe(2);
    expect(session.positions).toHaveLength(1);
    expect(session.positions[0]?.id).toBe("kept");
  });

  it("separates clock age from local processing delays", () => {
    const age = summarizeDurations({
      values: [10, 30, 20],
      missing: 2,
      negative: 1,
      clockDependent: true,
      noteKo: "시계",
    });
    const local = summarizeDurations({
      values: [1, 2, 4],
      missing: 0,
      clockDependent: false,
      noteKo: "처리",
    });
    expect(age.clockDependent).toBe(true);
    expect(age.negative).toBe(1);
    expect(age.missing).toBe(2);
    expect(age.median).not.toBe(local.median);
    expect(local.clockDependent).toBe(false);
    expect(local.p95).toBe(4);
  });

  it("does not call a quiet trade interval a connection loss", () => {
    const tracker = createFreshnessTracker();
    const base = 1_700_000_000_000;
    tracker.observe(book("BTCUSDT", base, "100", "100.1", 1));
    tracker.observe(book("BTCUSDT", base + 4_500, "100", "100.1", 2));
    const quiet = eventFromWire({
      raw: JSON.stringify({ stream: "btcusdt@aggTrade", data: { e: "aggTrade", E: base + 4_500, s: "BTCUSDT", a: 9, p: "100", q: "1", m: false, T: base + 4_500 } }),
      dataset: "synthetic",
      receivedTimestamp: base + 4_500,
      ingestSequence: 3,
    });
    tracker.observe(eventFromWire({
      raw: JSON.stringify({ stream: "btcusdt@aggTrade", data: { e: "aggTrade", E: base, s: "BTCUSDT", a: 8, p: "100", q: "1", m: false, T: base } }),
      dataset: "synthetic",
      receivedTimestamp: base,
      ingestSequence: 4,
    }));
    tracker.observe(quiet);
    tracker.observe({
      schemaVersion: 1,
      dataset: "synthetic",
      symbol: null,
      stream: "feed-status",
      exchangeTimestamp: null,
      timestampUnit: null,
      receivedTimestamp: base + 5_000,
      ingestSequence: 5,
      exchangeUpdateId: null,
      tradeId: null,
      rawPayload: JSON.stringify({ kind: "close", socket: "market" }),
      issues: [],
    });
    const report = tracker.report();
    expect(report.connectionInterruptions).toBe(1);
    expect(report.quietAggregateTradesWhileBookContinued).toBe(1);
    expect(report.streams.find((stream) => stream.stream === "bookTicker")?.events).toBe(2);
  });

  it("rejects a fixed-horizon trade whose exit leaves the development segment", async () => {
    const start = 1_700_000_000_000;
    const candle = (index: number, close: number): ResearchEvent => ({
      schemaVersion: 1,
      dataset: "synthetic",
      symbol: "BTCUSDT",
      stream: "rest-kline",
      exchangeTimestamp: start - (30 - index) * 60_000,
      timestampUnit: "ms",
      receivedTimestamp: start,
      ingestSequence: index,
      exchangeUpdateId: null,
      tradeId: null,
      rawPayload: JSON.stringify({
        candle: { time: start - (30 - index) * 60_000, open: close - 0.2, high: close + 0.2, low: close - 0.3, close, volume: 10, takerBuy: 7 },
      }),
      issues: [],
    });
    const events = [
      candle(1, 100),
      candle(2, 101),
      book("BTCUSDT", start, "101", "101.1", 3),
      book("BTCUSDT", start + 6_000, "102", "102.1", 4),
    ];
    const result = await evaluateDevelopmentEvents({
      events,
      segment: { start, end: start + 5_000 },
      symbols: ["BTCUSDT"],
    });
    expect(result.boundaryRejectedTrades).toBeGreaterThan(0);
    expect(result.fixedTrades["one-minute"] ?? 0).toBe(0);
    expect(result.horizons["one-minute"]?.[0]?.boundaryRejected).toBeGreaterThan(0);
  });

  it("keeps an unfinished position out of normal exits and accounts mark-to-market equity", () => {
    const now = 1_700_000_800_000;
    const lifecycle = createResearchLifecycle({
      symbols: ["BTCUSDT"],
      now,
      segment: { start: now, end: now + 60_000 },
    });
    expect(lifecycle.settings().maxHoldMs).toBeNull();
    expect(lifecycle.settings().maxPositions).toBe(1);
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    lifecycle.onMarket(entry, now);
    lifecycle.onDecision(entry, now, "long");
    const up = { ...entry, bid: 100.4, ask: 100.42, last: 100.41, receivedAt: now + 1_000 };
    lifecycle.onMarket(up, now + 1_000);
    const dip = { ...entry, bid: 100.2, ask: 100.22, last: 100.21, receivedAt: now + 2_000 };
    lifecycle.onMarket(dip, now + 2_000);
    const report = lifecycle.report();
    expect(report.executed).toBe(1);
    expect(report.openPositions).toBe(1);
    expect(report.censored).toBe(1);
    expect(report.realizedNet).toBeNull();
    expect(report.unrealized).not.toBeNull();
    expect(report.markToMarketAbsoluteDrawdown).toBeGreaterThan(0);
    expect(report.artificialEndLiquidation?.labelKo).toContain("민감도");
    expect(report.exitReasons).toEqual({});
    const flat = marketableRoundTrip({
      side: "long",
      entryBid: 100,
      entryAsk: 100.1,
      exitBid: 100.1,
      exitAsk: 100.2,
      scenario: costScenarios()[0]!,
    });
    expect(flat.spreadSubtractedAgain).toBe(false);
    expect(flat.entryPrice).toBeGreaterThan(flat.exitPrice - 1);
  });

  it("matches identical live and replay decisions and counts a real mismatch", () => {
    const left = {
      baseline: "frozen" as const,
      mode: "full-feature" as const,
      decisionTimestamp: 1_000,
      symbol: "BTCUSDT",
      direction: "wait" as const,
      entryEligible: false,
      indicators: { pressure: null, taker: null, ret1: null, ret5: null, vwapGap: null, spreadBps: null },
      score: 0.1,
      rejected: ["호가 잔량 차이가 작습니다."],
      estimatedCostBps: 1,
      freshnessMs: 10,
      validated: false as const,
      bookAvailable: true,
    };
    const same = compareFrozenDecisions([left], [left]);
    expect(same.matched).toBe(1);
    expect(same.mismatched).toBe(0);
    const changed = compareFrozenDecisions([left], [{ ...left, score: 0.2, direction: "long", entryEligible: true }]);
    expect(changed.mismatched).toBe(1);
  });
});
