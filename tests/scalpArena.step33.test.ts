import { afterEach, describe, expect, it, vi } from "vitest";
import { arenaTradeMarkerSize } from "../components/rextora/scalpArena/arenaChartPresentation";
import { ArenaCandleAccumulator, arenaCandleContinuityMessage } from "../src/lib/rextora/scalpArena/arenaCandleAggregation";
import {
  __pushArenaSocketMessageForTests,
  __priceDiagnosticForTests,
  __resetArenaMarketHubForTests,
  __setArenaReconnectDelayForTests,
  __setAggregateTradeRecoveryForTests,
  __setArenaSocketFactoryForTests,
  arenaMarketHubDebug,
  ensureArenaMarketSockets,
  snapshotArenaMarkets,
  snapshotArenaPublicCandles,
  subscribeArenaTradeEvents,
} from "../src/lib/rextora/scalpArena/marketHub";

const now = Date.UTC(2026, 11, 6, 3, 0, 0);

afterEach(() => {
  __resetArenaMarketHubForTests();
  __setArenaSocketFactoryForTests(null);
  vi.useRealTimers();
});

function startFeed(symbol = "BTCUSDT") {
  __setArenaSocketFactoryForTests(() => ({ send() {}, close() {}, onmessage: null, onopen: null, onclose: null, onerror: null }));
  ensureArenaMarketSockets([symbol]);
}

function emitTrade(id: number, time: number, price = 100 + id / 100, quantity = 1, maker = false, symbol = "BTCUSDT") {
  __pushArenaSocketMessageForTests(JSON.stringify({ data: {
    e: "aggTrade", s: symbol, a: id, p: String(price), q: String(quantity), m: maker, T: time,
  } }));
}

describe("STEP 33 bounded aggregate-trade recovery and marker presentation", () => {
  it("does not misreport exchange source age when the server and local clocks may differ", () => {
    const diagnostic = __priceDiagnosticForTests("aggregate_trade", 101, now + 2_000, now - 50, 100, now);
    expect(diagnostic).toMatchObject({
      sourceTimestamp: now + 2_000,
      receivedAt: now - 50,
      processedAt: now,
      sourceAgeMs: null,
      receiveAgeMs: 50,
      sourceToReceiveMs: null,
      clockSkewUncertain: true,
    });
  });

  it("keeps plotted markers visibly distinct within the intended density-adjusted 14–18px geometry", () => {
    expect(arenaTradeMarkerSize(360, 4)).toBe(14);
    expect(arenaTradeMarkerSize(390, 8)).toBe(15);
    expect(arenaTradeMarkerSize(800, 14)).toBe(18);
    expect(arenaTradeMarkerSize(Number.NaN, Number.NaN)).toBe(14);
  });

  it("distinguishes reconnect interruption from observed aggregate-trade ID gaps", () => {
    expect(arenaCandleContinuityMessage({ sequenceGaps: 0, sequenceGapRanges: [], emptyBuckets: 0, interrupted: true, state: "incomplete" }))
      .toContain("피드 재연결 감지");
    expect(arenaCandleContinuityMessage({ sequenceGaps: 3, sequenceGapRanges: [{ from: 12, to: 14 }], emptyBuckets: 0, interrupted: false, state: "incomplete" }))
      .toContain("ID 12–14 (3 ID)");
    expect(arenaCandleContinuityMessage({ sequenceGaps: 0, sequenceGapRanges: [], emptyBuckets: 0, interrupted: false, state: "continuous" })).toBeNull();
  });

  it("recovers an exact small gap once and repairs candle and recent trade-flow data without double counting", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    startFeed();
    const recovery = vi.fn(async (symbol: string, fromId: number, limit: number) => Array.from({ length: limit }, (_, index) => ({
      a: fromId + index,
      p: String(100 + (fromId + index) / 100),
      q: String(index + 2),
      m: index === 0,
      T: now + (fromId + index - 100) * 100,
      s: symbol,
    })));
    __setAggregateTradeRecoveryForTests(recovery);
    const clientCandles = new ArenaCandleAccumulator();
    const events: number[] = [];
    const unsubscribe = subscribeArenaTradeEvents((event) => {
      events.push(event.sequence ?? 0);
      clientCandles.add(event);
    });
    __pushArenaSocketMessageForTests(JSON.stringify({ data: { e: "bookTicker", s: "BTCUSDT", E: now, u: 1, b: "100", B: "2", a: "100.1", A: "3" } }));
    emitTrade(100, now + 100, 101, 1, false);
    emitTrade(103, now + 400, 104, 4, false);

    await vi.waitFor(() => expect(arenaMarketHubDebug().aggregateRecoverySuccesses).toBe(1));
    emitTrade(103, now + 400, 104, 4, false); // duplicate socket delivery
    emitTrade(101, now + 200, 102, 2, true); // late delivery after exact recovery
    unsubscribe();

    expect(recovery).toHaveBeenCalledTimes(1);
    expect(recovery).toHaveBeenCalledWith("BTCUSDT", 101, 2, expect.any(AbortSignal));
    expect(events.sort((a, b) => a - b)).toEqual([100, 101, 102, 103]);
    expect(clientCandles.diagnostics(5_000)).toMatchObject({ sequenceGaps: 0, state: "continuous" });
    expect(snapshotArenaPublicCandles("BTCUSDT", 5_000)).toEqual([{
      time: now,
      open: 101,
      high: 104,
      low: 101,
      close: 104,
      volume: 10,
      takerBuy: 8,
    }]);
    expect(snapshotArenaMarkets(["BTCUSDT"], now + 500)[0]).toMatchObject({ tradeBuyQty: 8, tradeSellQty: 2 });
    expect(arenaMarketHubDebug()).toMatchObject({ aggregateRecoveredTrades: 2, aggregateRecoveryFailures: 0 });
    expect(arenaMarketHubDebug().aggregateRecoveryRanges).toContainEqual(expect.objectContaining({ fromId: 101, toId: 102, status: "recovered", attempts: 1 }));
  });

  it("leaves a gap unresolved when REST does not return every requested ID", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    startFeed();
    const recovery = vi.fn(async (symbol: string, fromId: number) => [{
      a: fromId, p: "101", q: "1", m: false, T: now + 200, s: symbol,
    }]);
    __setAggregateTradeRecoveryForTests(recovery);
    const accumulator = new ArenaCandleAccumulator();
    const unsubscribe = subscribeArenaTradeEvents((event) => accumulator.add(event));
    emitTrade(100, now + 100);
    emitTrade(103, now + 400);
    await vi.waitFor(() => expect(arenaMarketHubDebug().aggregateRecoveryFailures).toBe(2));
    unsubscribe();
    expect(accumulator.diagnostics(5_000)).toMatchObject({ sequenceGaps: 2, state: "incomplete" });
    expect(arenaMarketHubDebug().aggregateRecoveredTrades).toBe(0);
    expect(arenaMarketHubDebug().aggregateRecoveryRanges).toContainEqual(expect.objectContaining({ symbol: "BTCUSDT", fromId: 101, toId: 102, status: "skipped", attempts: 2, reason: "recovery_attempts_exhausted" }));
    emitTrade(104, now + 500);
    await Promise.resolve();
    expect(recovery).toHaveBeenCalledTimes(2);
    expect(recovery).toHaveBeenCalledTimes(2);
  });

  it("bounds recovery size, per-symbol rate, and event age instead of issuing unbounded historical queries", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    startFeed();
    const recovery = vi.fn(async () => []);
    __setAggregateTradeRecoveryForTests(recovery);
    emitTrade(100, now + 100);
    emitTrade(102, now + 200);
    await vi.waitFor(() => expect(arenaMarketHubDebug().aggregateRecoveryFailures).toBe(2));
    emitTrade(104, now + 300); // one missing ID, but within symbol cooldown
    emitTrade(200, now + 400); // gap exceeds the 64-ID request cap
    emitTrade(202, now - 16_000); // older than the bounded near-live recovery horizon
    expect(recovery).toHaveBeenCalledTimes(2);
    expect(arenaMarketHubDebug().aggregateRecoverySkipped).toBeGreaterThanOrEqual(3);
  });

  it("respects a conservative aggregate-trade endpoint weight budget across symbols", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    __setArenaSocketFactoryForTests(() => ({ send() {}, close() {}, onmessage: null, onopen: null, onclose: null, onerror: null }));
    ensureArenaMarketSockets(["BTCUSDT", "ETHUSDT", "SOLUSDT"]);
    const recovery = vi.fn(async () => []);
    __setAggregateTradeRecoveryForTests(recovery);
    for (const symbol of ["BTCUSDT", "ETHUSDT", "SOLUSDT"]) {
      emitTrade(100, now + 100, 100, 1, false, symbol);
      emitTrade(102, now + 200, 102, 1, false, symbol);
    }
    await vi.waitFor(() => expect(arenaMarketHubDebug().aggregateRecoveryRequests).toBe(5));
    const debug = arenaMarketHubDebug();
    expect(recovery).toHaveBeenCalledTimes(5);
    expect(debug.aggregateRecoveryWeightLastMinute).toBe(100);
    expect(debug.aggregateRecoveryRanges).toContainEqual(expect.objectContaining({
      symbol: "SOLUSDT", fromId: 101, toId: 101, status: "unresolved", reason: "recovery_weight_budget_exhausted",
    }));
  });

  it("does not apply an in-flight response after the market feed generation changes", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const sockets: Array<{ send(data: string): void; close(): void; onmessage: ((event: { data: unknown }) => void) | null; onopen: (() => void) | null; onclose: (() => void) | null; onerror: (() => void) | null }> = [];
    __setArenaSocketFactoryForTests(() => {
      const socket = { send() {}, close() {}, onmessage: null, onopen: null, onclose: null, onerror: null };
      sockets.push(socket);
      return socket;
    });
    ensureArenaMarketSockets(["BTCUSDT"]);
    let resolveRecovery!: (rows: Array<{ a: number; p: string; q: string; m: boolean; T: number; s: string }>) => void;
    __setAggregateTradeRecoveryForTests(() => new Promise((resolve) => { resolveRecovery = resolve; }));
    const received: number[] = [];
    const unsubscribe = subscribeArenaTradeEvents((event) => { if (event.sequence) received.push(event.sequence); });
    emitTrade(100, now + 100);
    emitTrade(102, now + 300);
    await vi.waitFor(() => expect(resolveRecovery).toBeTypeOf("function"));
    __setArenaReconnectDelayForTests(0);
    sockets[1]?.onclose?.();
    await vi.advanceTimersByTimeAsync(0);
    resolveRecovery([{ a: 101, p: "101", q: "1", m: false, T: now + 200, s: "BTCUSDT" }]);
    await Promise.resolve();
    await Promise.resolve();
    unsubscribe();
    expect(received).toEqual([100, 102]);
    expect(arenaMarketHubDebug().aggregateRecoverySkipped).toBeGreaterThan(0);
  });

  it("recovers a fresh bounded ID gap across a feed reconnect without resetting candle history", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(now);
    const sockets: Array<{ send(data: string): void; close(): void; onmessage: ((event: { data: unknown }) => void) | null; onopen: (() => void) | null; onclose: (() => void) | null; onerror: (() => void) | null }> = [];
    __setArenaSocketFactoryForTests(() => {
      const socket = { send() {}, close() {}, onmessage: null, onopen: null, onclose: null, onerror: null };
      sockets.push(socket);
      return socket;
    });
    __setArenaReconnectDelayForTests(0);
    ensureArenaMarketSockets(["BTCUSDT"]);
    const recovery = vi.fn(async (symbol: string, fromId: number, limit: number) => Array.from({ length: limit }, (_, index) => ({
      a: fromId + index, p: String(fromId + index), q: "1", m: false, T: now + 200 + index * 100, s: symbol,
    })));
    __setAggregateTradeRecoveryForTests(recovery);
    const client = new ArenaCandleAccumulator({ allowGenerationContinuity: true });
    const unsubscribe = subscribeArenaTradeEvents((event) => client.add(event));
    emitTrade(100, now + 100, 100, 1);
    sockets[1]?.onclose?.();
    await vi.advanceTimersByTimeAsync(0);
    emitTrade(103, now + 400, 103, 1);
    await vi.waitFor(() => expect(arenaMarketHubDebug().aggregateRecoverySuccesses).toBe(1));
    unsubscribe();
    expect(recovery).toHaveBeenCalledWith("BTCUSDT", 101, 2, expect.any(AbortSignal));
    expect(client.diagnostics(5_000)).toMatchObject({ sequenceGaps: 0, state: "continuous" });
    expect(client.snapshot(5_000)).toEqual([{
      time: now,
      open: 100,
      high: 103,
      low: 100,
      close: 103,
      volume: 4,
      takerBuy: 4,
    }]);
  });
});
