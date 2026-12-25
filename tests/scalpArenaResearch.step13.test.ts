import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import {
  __setArenaSocketFactoryForTests,
  arenaFeedClaims,
  ensureArenaMarketSockets,
  retainResearchMarketFeed,
} from "../src/lib/rextora/scalpArena/marketHub";
import { accountNet } from "../src/lib/rextora/scalpArena/journal";
import { roundMoney } from "../src/lib/rextora/scalpArena/money";
import {
  closeArena,
  createArenaSession,
  enterArena,
  tickArena,
  updateProtection,
} from "../src/lib/rextora/scalpArena/sessionEngine";
import type { SymbolMarket } from "../src/lib/rextora/scalpArena/types";
import { createCompressedEventWriter } from "../src/lib/rextora/scalpArenaResearch/compressedWriter";
import { readCompressedEvents } from "../src/lib/rextora/scalpArenaResearch/compressedRead";
import { collectionStopReason, createDecisionCoverage } from "../src/lib/rextora/scalpArenaResearch/decisionSchedule";
import { createResearchLifecycle } from "../src/lib/rextora/scalpArenaResearch/lifecycle";
import { labelMarketCondition } from "../src/lib/rextora/scalpArenaResearch/marketConditions";
import { recordStep12 } from "../src/lib/rextora/scalpArenaResearch/step12Record";
import { requestStep13Access } from "../src/lib/rextora/scalpArenaResearch/step13Access";
import { chronologicalSplit, segmentOf } from "../src/lib/rextora/scalpArenaResearch/split";
import { STEP13_LIMITS, STEP13_REPORT_FIELDS, freezePlannedSplit, renderStep13EngineeringReport } from "../src/lib/rextora/scalpArenaResearch/runStep13";

const dirs: string[] = [];

afterEach(() => {
  __setArenaSocketFactoryForTests(null);
  for (const dir of dirs.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

function tempDir(): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "step13-"));
  dirs.push(dir);
  return dir;
}

function pair(now: number, symbols: string[], patch?: { trailGapPct?: number | null; protect?: { tpPrice?: number; slPrice?: number; trailGapPct?: number | null; breakevenTriggerPct?: number } }) {
  const engine = createArenaSession({ ownerUserId: "scalp-research", mode: "virtual", now, symbols });
  if (patch?.trailGapPct !== undefined) engine.trailGapPct = patch.trailGapPct;
  const research = createResearchLifecycle({
    symbols,
    now,
    segment: { start: now, end: now + 60_000 },
    trailGapPct: patch?.trailGapPct,
    protect: patch?.protect,
  });
  return { engine, research };
}

function feed(
  now: number,
  market: SymbolMarket,
  side: "long" | "short" | null,
  both: ReturnType<typeof pair>,
  protect?: { tpPrice?: number; slPrice?: number; trailGapPct?: number | null; breakevenTriggerPct?: number },
): void {
  const fresh = { ...market, receivedAt: now };
  tickArena(both.engine, now, [fresh], null);
  both.research.onMarket(fresh, now);
  if (!side) return;
  const opened = enterArena(both.engine, { side, actionId: `engine-${market.symbol}-${now}`, now, symbol: market.symbol });
  both.research.onDecision(fresh, now, side);
  if (opened.ok && protect) {
    const position = both.engine.positions.find((item) => item.symbol === market.symbol);
    if (position) updateProtection(both.engine, { positionId: position.id, ...protect });
  }
}

function sameClose(both: ReturnType<typeof pair>, reason: string): void {
  const report = both.research.report();
  expect(report.exitReasons[reason]).toBe(1);
  expect(both.engine.closed).toHaveLength(1);
  expect(both.engine.closed[0]?.reason).toBe(reason);
  expect(report.realizedNet).toBe(roundMoney(both.engine.closed.reduce((sum, trade) => sum + accountNet(trade), 0)));
}

describe("step 13 research", () => {
  it("uses the current session defaults and does not invent a holding limit", () => {
    const now = 1_700_001_000_000;
    const research = createResearchLifecycle({ symbols: ["BTCUSDT"], now, segment: { start: now, end: now + 1_000 } });
    expect(research.settings()).toEqual({
      orderMargin: 100,
      leverage: 2,
      tpReturnPct: 1.5,
      slReturnPct: 1,
      breakevenTriggerPct: 0.6,
      trailGapPct: 0.35,
      trailActivationPct: 0.6,
      maxHoldMs: null,
      maxPositions: 1,
      feeRate: 0.0004,
      basis: "margin/margin",
    });
    expect(research.report().settings.maxHoldMs).toBeNull();
  });

  it("matches the engine for long and short take profit and stop loss", () => {
    const now = 1_700_001_100_000;
    const longTake = pair(now, ["BTCUSDT"]);
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    feed(now, entry, "long", longTake);
    feed(now + 1_000, buildFixtureMarkets("take_profit", ["BTCUSDT"], now + 1_000)[0]!, null, longTake);
    sameClose(longTake, "take_profit");

    const shortTake = pair(now + 10_000, ["BTCUSDT"]);
    const short = buildFixtureMarkets("short", ["BTCUSDT"], now + 10_000)[0]!;
    feed(now + 10_000, short, "short", shortTake);
    feed(now + 11_000, { ...short, bid: 98.9, ask: 99, last: 98.95, receivedAt: now + 11_000 }, null, shortTake);
    sameClose(shortTake, "take_profit");

    const longStop = pair(now + 20_000, ["BTCUSDT"]);
    feed(now + 20_000, entry, "long", longStop);
    feed(now + 21_000, { ...entry, bid: 90, ask: 90.04, last: 90.02, receivedAt: now + 21_000 }, null, longStop);
    sameClose(longStop, "stop_loss");

    const shortStop = pair(now + 30_000, ["BTCUSDT"]);
    feed(now + 30_000, short, "short", shortStop);
    feed(now + 31_000, { ...short, bid: 101.9, ask: 102, last: 101.95, receivedAt: now + 31_000 }, null, shortStop);
    sameClose(shortStop, "stop_loss");
  });

  it("matches breakeven and trailing protection for both sides", () => {
    const now = 1_700_001_200_000;
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    const short = buildFixtureMarkets("short", ["BTCUSDT"], now)[0]!;

    const longBreak = pair(now, ["BTCUSDT"], { trailGapPct: null });
    feed(now, entry, "long", longBreak);
    feed(now + 1_000, buildFixtureMarkets("breakeven", ["BTCUSDT"], now + 1_000)[0]!, null, longBreak);
    feed(now + 2_000, { ...entry, bid: 100, ask: 100.02, last: 100.01, receivedAt: now + 2_000 }, null, longBreak);
    sameClose(longBreak, "breakeven");

    const shortBreak = pair(now + 10_000, ["BTCUSDT"], { trailGapPct: null });
    feed(now + 10_000, short, "short", shortBreak);
    feed(now + 11_000, { ...short, bid: 99.48, ask: 99.5, last: 99.49, receivedAt: now + 11_000 }, null, shortBreak);
    feed(now + 12_000, { ...short, bid: 99.98, ask: 100, last: 99.99, receivedAt: now + 12_000 }, null, shortBreak);
    sameClose(shortBreak, "breakeven");

    const longTrail = pair(now + 20_000, ["BTCUSDT"], { protect: { tpPrice: 1_000 } });
    feed(now + 20_000, entry, "long", longTrail, { tpPrice: 1_000 });
    feed(now + 21_000, buildFixtureMarkets("trail", ["BTCUSDT"], now + 21_000)[0]!, null, longTrail);
    feed(now + 22_000, { ...entry, bid: 101.8, ask: 101.84, last: 101.82, receivedAt: now + 22_000 }, null, longTrail);
    sameClose(longTrail, "trail");

    const shortTrail = pair(now + 30_000, ["BTCUSDT"], { protect: { tpPrice: 1 } });
    feed(now + 30_000, short, "short", shortTrail, { tpPrice: 1 });
    feed(now + 31_000, { ...short, bid: 96.96, ask: 97, last: 96.98, receivedAt: now + 31_000 }, null, shortTrail);
    feed(now + 32_000, { ...short, bid: 97.48, ask: 97.5, last: 97.49, receivedAt: now + 32_000 }, null, shortTrail);
    sameClose(shortTrail, "trail");
  });

  it("keeps simultaneous exits, duplicate closes, position limits, and unfinished positions aligned", () => {
    const now = 1_700_001_300_000;
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    const simultaneous = { tpPrice: entry.ask + 1, slPrice: entry.ask + 5, breakevenTriggerPct: 1_000, trailGapPct: null as number | null };
    const both = pair(now, ["BTCUSDT"], { trailGapPct: null, protect: simultaneous });
    feed(now, entry, "long", both, simultaneous);
    feed(now + 1_000, { ...entry, bid: entry.ask + 3, ask: entry.ask + 3.02, last: entry.ask + 3.01, receivedAt: now + 1_000 }, null, both);
    sameClose(both, "stop_loss");
    expect(closeArena(both.engine, { positionId: both.engine.closed[0]!.id, actionId: "again", now: now + 1_100 }).ok).toBe(false);
    feed(now + 1_200, { ...entry, bid: 80, ask: 80.04, last: 80, receivedAt: now + 1_200 }, null, both);
    expect(both.engine.closed).toHaveLength(1);
    expect(both.research.report().exitReasons.stop_loss).toBe(1);

    const limited = pair(now + 10_000, ["BTCUSDT", "ETHUSDT"]);
    feed(now + 10_000, entry, "long", limited);
    const other = buildFixtureMarkets("long", ["ETHUSDT"], now + 10_010)[0]!;
    const second = enterArena(limited.engine, { side: "long", actionId: "second", now: now + 10_010, symbol: "ETHUSDT" });
    limited.research.onDecision(other, now + 10_010, "long");
    expect(second.ok).toBe(false);
    expect(limited.research.report().executed).toBe(1);
    expect(limited.research.report().unexecuted).toBe(1);
    expect(limited.engine.positions).toHaveLength(1);

    const open = pair(now + 20_000, ["BTCUSDT"]);
    feed(now + 20_000, entry, "long", open);
    feed(now + 21_000, { ...entry, bid: 100.1, ask: 100.12, last: 100.11, receivedAt: now + 21_000 }, null, open);
    open.research.onMarket({ ...entry, bid: 90, ask: 90.04, last: 90, receivedAt: now + 80_000 }, now + 80_000);
    expect(open.engine.positions).toHaveLength(1);
    expect(open.engine.closed).toHaveLength(0);
    expect(open.research.report().openPositions).toBe(1);
    expect(open.research.report().realizedNet).toBeNull();
    expect(open.research.report().censored).toBe(1);
  });

  it("accounts every scheduled book without treating quiet gaps as missed timers", () => {
    const coverage = createDecisionCoverage(1_000);
    const nextAt = new Map<string, number>();
    const books = [
      { symbol: "BTCUSDT", at: 1_000, book: true },
      { symbol: "BTCUSDT", at: 1_400, book: true },
      { symbol: "BTCUSDT", at: 2_000, book: false },
      { symbol: "BTCUSDT", at: 2_100, book: true },
      { symbol: "ETHUSDT", at: 1_500, book: true },
    ];
    for (const book of books) {
      coverage.noteBook(book.symbol, book.at);
      const due = nextAt.get(book.symbol) ?? book.at;
      if (book.at < due) {
        coverage.noteNotDue();
        continue;
      }
      if (!book.book) {
        coverage.noteSkip(book.symbol, "no-book");
        continue;
      }
      coverage.noteCompleted(book.symbol);
      nextAt.set(book.symbol, book.at + 1_000);
    }
    const report = coverage.coverage();
    expect(report.missedTimerCallbacks).toBe(0);
    expect(report.notYetDue).toBe(1);
    expect(report.skippedNoBook).toBe(1);
    expect(report.completed).toBe(3);
    expect(report.scheduledAttempts).toBe(4);
    expect(report.invariantHolds).toBe(true);
    expect(report.scheduledAttempts).toBeLessThan(report.bookEvents);
    expect(report.completed + report.notYetDue + report.skippedNoBook).toBe(books.length);
  });

  it("freezes the planned UTC split when collection ends early", () => {
    const start = Date.parse("2026-11-30T12:00:00.000Z");
    const planned = freezePlannedSplit(start, 86_400_000);
    const early = start + 30 * 60_000;
    expect(planned.development.end - planned.start).toBe(86_400_000 * 0.6);
    expect(planned.validation.start).toBe(planned.development.end);
    expect(planned.holdout.start).toBe(planned.validation.end);
    expect(planned.end).toBe(start + 86_400_000);
    expect(segmentOf(planned, early)).toBe("development");
    expect(segmentOf(planned, planned.holdout.start)).toBe("holdout");
    expect(chronologicalSplit(start, early).end).not.toBe(planned.end);
    expect(planned.end).toBe(start + 86_400_000);
  });

  it("stops at the first configured limit and can be interrupted before connecting", async () => {
    expect(STEP13_LIMITS.durationMs).toBe(86_400_000);
    expect(STEP13_LIMITS.maxStoredBytes).toBe(6 * 1024 * 1024 * 1024);
    expect(STEP13_LIMITS.minFreeBytes).toBe(20 * 1024 * 1024 * 1024);
    expect(collectionStopReason({
      elapsedMs: 10,
      durationMs: 86_400_000,
      storedBytes: STEP13_LIMITS.maxStoredBytes,
      maxStoredBytes: STEP13_LIMITS.maxStoredBytes,
      freeBytes: STEP13_LIMITS.minFreeBytes + 1,
      minFreeBytes: STEP13_LIMITS.minFreeBytes,
      aborted: false,
    })).toBe("저장 용량 한도에 도달했습니다.");
    expect(collectionStopReason({
      elapsedMs: 10,
      durationMs: 120_000,
      storedBytes: 1,
      maxStoredBytes: STEP13_LIMITS.maxStoredBytes,
      freeBytes: 1,
      minFreeBytes: STEP13_LIMITS.minFreeBytes,
      aborted: false,
    })).toBe("남은 디스크가 설정한 하한보다 작습니다.");
    const directory = tempDir();
    const aborted = new AbortController();
    aborted.abort();
    const stopped = await recordStep12({
      directory,
      symbols: ["BTCUSDT"],
      durationMs: 120_000,
      maxStoredBytes: 1024,
      minFreeBytes: 1,
      judgmentSourceHash: "test",
      datasetId: "step13-abort",
      signal: aborted.signal,
      retainDecisions: false,
    });
    expect(stopped.stopReason).toBe("운영자가 멈췄습니다.");
    expect(stopped.events).toBe(0);
  });

  it("rotates compressed parts without deleting earlier parts", async () => {
    const directory = tempDir();
    const writer = createCompressedEventWriter(directory, { maxStoredBytes: 10_000, rotateBytes: 1, reserveBytes: 0 });
    expect(writer.enqueue("{\"n\":1}")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(writer.enqueue("{\"n\":2}")).toBe(true);
    await new Promise((resolve) => setTimeout(resolve, 40));
    expect(writer.enqueue("{\"n\":3}")).toBe(true);
    const stats = await writer.shutdown();
    expect(stats.files.length).toBeGreaterThan(1);
    const restored = [];
    for (const file of stats.files) restored.push(...await readCompressedEvents(file.path));
    expect(restored).toHaveLength(3);
    expect(fs.existsSync(stats.files[0]!.path)).toBe(true);
  });

  it("rejects validation and holdout result reads while still allowing writes", () => {
    const attempts: Parameters<typeof requestStep13Access>[0] = [];
    expect(requestStep13Access(attempts, "development", "evaluate").allowed).toBe(true);
    expect(requestStep13Access(attempts, "validation", "evaluate").allowed).toBe(false);
    expect(requestStep13Access(attempts, "holdout", "replay").allowed).toBe(false);
    expect(requestStep13Access(attempts, "holdout", "materialize").allowed).toBe(true);
    expect(attempts.filter((attempt) => !attempt.allowed)).toHaveLength(2);
  });

  it("keeps research retain from closing a socket the arena still owns", () => {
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
    ensureArenaMarketSockets([]);
    expect(closed.length).toBe(2);
  });

  it("writes every engineering report field in Korean", () => {
    const fields = Object.fromEntries(STEP13_REPORT_FIELDS.map((field) => [field, "확인"])) as Record<(typeof STEP13_REPORT_FIELDS)[number], string>;
    const report = renderStep13EngineeringReport(fields);
    for (const field of STEP13_REPORT_FIELDS) expect(report).toContain(`${field}=확인`);
    expect(report).toContain("24시간 시장 수집은 아직 끝나지 않았고");
    expect(() => renderStep13EngineeringReport({ ...fields, FINAL_STATUS: "" })).toThrow();
  });

  it("labels market conditions from the decision itself", () => {
    const labeled = labelMarketCondition({
      schemaVersion: 1,
      symbol: "BTCUSDT",
      decisionTimestamp: 1,
      feeRate: 0.0004,
      bid: 100,
      ask: 100.01,
      bidQty: 10,
      askQty: 10,
      last: 100,
      receivedAt: 1,
      bookValid: true,
      bookIssue: null,
      depthBidQty: 2,
      depthAskQty: 2,
      tradeBuyQty: 1,
      tradeSellQty: 1,
      previousTradeImbalance: 0,
      markPrice: 100,
      indexPrice: 100,
      fundingRate: 0,
      candles: Array.from({ length: 6 }, (_, index) => ({ time: index, open: 100, high: 100, low: 100, close: 100, volume: 1, takerBuy: 0.5 })),
    }, 0.0001);
    expect(labeled.usesFuturePrices).toBe(false);
    expect(labeled.experimental).toBe(true);
    expect(labeled.spread).toBe("tight");
    expect(labeled.directionContext).toBe("sideways");
  });
});
