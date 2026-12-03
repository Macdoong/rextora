import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { ARENA_ASSUMED_TAKER_FEE } from "../src/lib/rextora/scalpArena/constants";
import { judgeSymbol } from "../src/lib/rextora/scalpArena/judgment";
import { readFrozenBaseline } from "../src/lib/rextora/scalpArenaResearch/baseline";
import { checksumMatches, sha256Hex } from "../src/lib/rextora/scalpArenaResearch/checksum";
import { costScenarios, marketableRoundTrip, passiveLimitResearch, stopIsNotTrigger } from "../src/lib/rextora/scalpArenaResearch/execution";
import { eventFromWire, parseAggTradeCsv, parseKlineCsv } from "../src/lib/rextora/scalpArenaResearch/events";
import { diskFreeBytes, importBtcDay } from "../src/lib/rextora/scalpArenaResearch/historicalImport";
import { createIntegrityCursor, depthSemantics } from "../src/lib/rextora/scalpArenaResearch/integrity";
import { readManifest, writeManifest } from "../src/lib/rextora/scalpArenaResearch/manifest";
import { maxDrawdown, summarizePerformance } from "../src/lib/rextora/scalpArenaResearch/metrics";
import { compareBaselines, runBaseline } from "../src/lib/rextora/scalpArenaResearch/evaluate";
import { decideAt, marketAt, streamDecisions, type ResearchMode } from "../src/lib/rextora/scalpArenaResearch/replay";
import { createBoundedWriter } from "../src/lib/rextora/scalpArenaResearch/writer";
import type { ResearchEvent } from "../src/lib/rextora/scalpArenaResearch/events";

const repoRoot = path.resolve(__dirname, "..");

function wire(input: { stream: string; data: Record<string, unknown>; at: number; sequence: number }): ResearchEvent {
  return eventFromWire({
    raw: JSON.stringify({ stream: input.stream, data: input.data }),
    dataset: "synthetic",
    receivedTimestamp: input.at,
    ingestSequence: input.sequence,
  });
}

function candles(start: number): ResearchEvent[] {
  return Array.from({ length: 25 }, (_, index) => {
    const time = start + index * 60_000;
    const close = 100 + index * 0.1;
    return {
      schemaVersion: 1 as const,
      dataset: "synthetic" as const,
      symbol: "BTCUSDT",
      stream: "rest-kline",
      exchangeTimestamp: time,
      timestampUnit: "ms" as const,
      receivedTimestamp: start,
      ingestSequence: index + 1,
      exchangeUpdateId: null,
      tradeId: null,
      rawPayload: JSON.stringify({
        candle: { time, open: close - 0.05, high: close + 0.1, low: close - 0.1, close, volume: 10, takerBuy: 8 },
      }),
      issues: [],
    };
  });
}

describe("scalp arena research infrastructure", () => {
  it("keeps the frozen baseline markers and fee", () => {
    const baseline = readFrozenBaseline(repoRoot);
    expect(baseline.markersMissing).toEqual([]);
    expect(baseline.assumedTakerFee).toBe(0.0004);
    expect(baseline.validated).toBe(false);
    expect(baseline.v40nPlusD).toBe("unavailable-not-reconstructed");
    expect(ARENA_ASSUMED_TAKER_FEE).toBe(0.0004);
  });

  it("parses official csv rows without changing the original timestamp", () => {
    const kline = parseKlineCsv("1499040000000,10,11,9,10.5,4,1499040059999,1,2,3,1,0");
    expect(kline.exchangeTimestamp).toBe(1499040000000);
    expect(kline.timestampUnit).toBe("ms");
    expect(kline.candle?.time).toBe(1499040000000);
    expect(parseKlineCsv("not,a,candle").issues).toContain("malformed-kline");
    const trade = parseAggTradeCsv("15,100,2,1,2,1499040001111,true");
    expect(trade.tradeId).toBe(15);
    expect(trade.buyerIsMaker).toBe(true);
    expect(trade.exchangeTimestamp).toBe(1499040001111);
    expect(parseAggTradeCsv("9,0,-1,1,2,1499040001111,false").issues).toEqual(expect.arrayContaining(["invalid-price", "negative-quantity"]));
  });

  it("checks checksum text and rejects a mismatch", () => {
    const bytes = Buffer.from("rextora-research");
    const hash = sha256Hex(bytes);
    expect(checksumMatches(bytes, `${hash}  BTCUSDT-1m.zip`).ok).toBe(true);
    expect(checksumMatches(bytes, "not-a-checksum").ok).toBe(false);
  });

  it("flags duplicates, crossed books, and does not apply diff-depth rules", () => {
    const cursor = createIntegrityCursor();
    const first = wire({
      stream: "btcusdt@aggTrade",
      data: { e: "aggTrade", E: 1_700_000_000_000, T: 1_700_000_000_000, s: "BTCUSDT", a: 7, p: "100", q: "1", m: false },
      at: 1_700_000_000_000,
      sequence: 1,
    });
    const duplicate = { ...first, ingestSequence: 2 };
    expect(cursor.observe(first)).not.toContain("duplicate-trade");
    expect(cursor.observe(duplicate)).toContain("duplicate-trade");
    const crossed = wire({
      stream: "btcusdt@bookTicker",
      data: { e: "bookTicker", E: 1_700_000_000_100, s: "BTCUSDT", u: 2, b: "101", B: "1", a: "100", A: "1" },
      at: 1_700_000_000_100,
      sequence: 3,
    });
    expect(crossed.issues).toContain("crossed-book");
    const depth = wire({
      stream: "btcusdt@depth10@500ms",
      data: { e: "depthUpdate", E: 1_700_000_000_200, s: "BTCUSDT", b: [["100", "2"]], a: [["101", "1"]] },
      at: 1_700_000_000_200,
      sequence: 4,
    });
    expect(depthSemantics(depth.stream)).toBe("partial-snapshot");
    expect(cursor.observe(depth)).not.toContain("reversed-update-id");
    expect(depth.issues).not.toContain("missing-sequence");
  });

  it("stops a bounded writer and keeps the accepted line", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-research-"));
    const file = path.join(root, "events.jsonl");
    const writer = createBoundedWriter(file, 20);
    expect(writer.enqueue("ok")).toBe(true);
    expect(writer.enqueue("this-line-is-too-long")).toBe(false);
    const stats = await writer.shutdown();
    expect(stats.dropped).toBe(1);
    expect(stats.stopped).toBe(true);
    expect(fs.readFileSync(file, "utf8")).toContain("ok");
    expect(writer.enqueue("after-shutdown")).toBe(false);
  });

  it("replays the frozen engine without a second formula and ignores future events", () => {
    const start = 1_700_000_000_000;
    const events = [
      ...candles(start),
      wire({
        stream: "btcusdt@bookTicker",
        data: { e: "bookTicker", E: start + 25 * 60_000, s: "BTCUSDT", u: 10, b: "102.4", B: "9", a: "102.42", A: "1" },
        at: start + 25 * 60_000,
        sequence: 30,
      }),
    ];
    const viewed = marketAt(events, events.length - 1);
    expect(viewed.market).not.toBeNull();
    expect(viewed.now).not.toBeNull();
    const direct = judgeSymbol(viewed.market!, viewed.now!, ARENA_ASSUMED_TAKER_FEE);
    const decision = decideAt(events, events.length - 1, "synthetic");
    expect(decision?.score).toBe(direct.score);
    expect(decision?.direction).toBe(direct.direction);
    expect(decision?.validated).toBe(false);
    expect(direct.validated).toBe(false);
    const future = wire({
      stream: "btcusdt@bookTicker",
      data: { e: "bookTicker", E: start + 26 * 60_000, s: "BTCUSDT", u: 11, b: "1", B: "1", a: "1.1", A: "9" },
      at: start + 26 * 60_000,
      sequence: 31,
    });
    const withFuture = [...events, future];
    expect(JSON.stringify(decideAt(events, events.length - 1, "full-feature"))).toBe(
      JSON.stringify(decideAt(withFuture, events.length - 1, "full-feature")),
    );
    expect(streamDecisions(events, "synthetic")).toEqual(streamDecisions(events, "synthetic"));
  });

  it("does not run the frozen score when the book is absent", () => {
    const events = candles(1_700_000_000_000);
    const reduced = compareBaselines(events, "reduced-feature" satisfies ResearchMode);
    expect(reduced.map((item) => item.baseline)).toEqual(["one-minute", "always-wait"]);
    expect(runBaseline({ events, mode: "reduced-feature", baseline: "frozen" }).decisions).toEqual([]);
    expect(reduced[0]?.performance.trades).toBe(0);
    expect(reduced[0]?.performance.net).toBeNull();
    expect(reduced[1]?.performance.net).toBeNull();
  });

  it("charges the spread once, then fee, delay, and extra slippage separately", () => {
    const scenario = costScenarios()[0];
    expect(scenario?.feeRate).toBe(0.0004);
    const flat = marketableRoundTrip({
      side: "long",
      entryBid: 100,
      entryAsk: 100.1,
      exitBid: 100.1,
      exitAsk: 100.2,
      scenario: scenario!,
    });
    expect(flat.spreadSubtractedAgain).toBe(false);
    expect(flat.net).toBeCloseTo(flat.gross - flat.fees - flat.funding, 8);
    expect(flat.fees).toBeGreaterThan(0);
    const slipped = marketableRoundTrip({
      side: "long",
      entryBid: 100,
      entryAsk: 100.1,
      exitBid: 100.1,
      exitAsk: 100.2,
      scenario: { ...scenario!, extraSlippageBps: 2 },
    });
    expect(slipped.net).toBeLessThan(flat.net);
    const stop = stopIsNotTrigger({ side: "long", trigger: 99, bid: 98, ask: 98.1 });
    expect(stop.fill).toBe(98);
    expect(stop.sameAsTrigger).toBe(false);
    expect(passiveLimitResearch().filled).toBeNull();
    const delayed = costScenarios().find((item) => item.delayMs === 500);
    expect(delayed?.measuredExchangeQuality).toBe(false);
  });

  it("reports drawdown and leaves empty results unavailable", () => {
    expect(maxDrawdown([0, 10, 4, 8])).toBe(6);
    const empty = summarizePerformance({ decisions: 4, eligible: 0, trades: [], markEquity: null });
    expect(empty.trades).toBe(0);
    expect(empty.net).toBeNull();
    expect(empty.winRate).toBeNull();
    expect(empty.profitFactor).toBeNull();
    expect(empty.maxDrawdown).toBeNull();
    expect(empty.expectedNetPerTrade).toBeNull();
  });

  it("persists a manifest without opening a holdout", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-manifest-"));
    const file = path.join(root, "manifest.json");
    writeManifest(file, {
      experimentId: "unit",
      createdAt: "2026-11-28T00:00:00.000Z",
      datasets: [],
      sourceHashes: [],
      symbols: ["BTCUSDT"],
      dateRange: { from: null, to: null },
      features: ["book-imbalance"],
      configuration: {},
      tradingAssumptions: [],
      costAssumptions: [],
      attempted: [],
      split: {
        order: "chronological",
        development: "가장 이른 60%",
        validation: "그다음 20%",
        holdout: "마지막 20%. 이번 단계에서는 열지 않습니다.",
        leakageRule: "결과 창이 구간 경계를 넘으면 앞 구간에만 두고 뒤 구간에서는 빼니다.",
        holdoutAccessed: false,
      },
      holdoutAccessed: false,
      profitabilityClaim: false,
    });
    expect(readManifest(file).holdoutAccessed).toBe(false);
  });

  it("refuses an oversized historical probe without downloading a body", async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-import-"));
    let bodies = 0;
    const result = await importBtcDay({
      root,
      now: new Date("2026-11-30T00:00:00.000Z"),
      maxBytes: 1024,
      fetchImpl: (async (url: string | URL | Request, init?: RequestInit) => {
        if (init?.method !== "HEAD") bodies += 1;
        return new Response(null, { status: 200, headers: { "content-length": "5000000" } });
      }) as typeof fetch,
    });
    expect(result.error).toContain("256MiB");
    expect(result.downloadedBytes).toBe(0);
    expect(bodies).toBe(0);
    expect(result.fullBaseline).toBe(false);
  });

  it("checks free space even when the research folder is not created yet", () => {
    const free = diskFreeBytes(path.join(os.tmpdir(), "rextora-research-not-created"));
    expect(free).not.toBeNull();
    expect(free ?? 0).toBeGreaterThan(1024 * 1024);
  });
});
