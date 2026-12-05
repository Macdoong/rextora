import { afterEach, describe, expect, it } from "vitest";
import { arenaIsolationId, arenaRequestOwner, canStartArenaSyntheticSession } from "../src/lib/rextora/scalpArena/requestScope";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import { ARENA_WARMUP_FIT_CANDLE_LIMIT, arenaEventDurationMs, arenaMergeCandleHistory, arenaPlaceTradeMarkers, arenaShouldFitWarmup } from "../components/rextora/scalpArena/arenaChartPresentation";
import { __pushArenaSocketMessageForTests, __resetArenaMarketHubForTests, __setArenaSocketFactoryForTests, ensureArenaMarketSockets, snapshotArenaPublicCandles } from "../src/lib/rextora/scalpArena/marketHub";
import { createArenaSession } from "../src/lib/rextora/scalpArena/sessionEngine";

describe("STEP 28-A-FINAL market and visual boundaries", () => {
  afterEach(() => {
    __resetArenaMarketHubForTests();
    __setArenaSocketFactoryForTests(null);
  });
  it("defaults newly prepared customer sessions to the public-market Paper source", () => {
    expect(newPracticeContext("live_paper")).toEqual({
      marketSource: "live_paper",
      gameplayMode: "condition_based",
      syntheticScenario: null,
    });
  });

  it("keeps each isolated store separate for both paper and historical synthetic modes", () => {
    expect(arenaRequestOwner("user-1", "final/paper 42")).toBe("user-1__finalpaper42");
    expect(arenaRequestOwner("user-1", "final/paper 42")).toBe(arenaRequestOwner("user-1", "final/paper 42"));
    expect(arenaRequestOwner("user-1", null)).toBe("user-1");
    expect(arenaIsolationId("../bad key")).toBe("badkey");
  });

  it("allows new synthetic sessions only in fixture-enabled isolated tests", () => {
    expect(canStartArenaSyntheticSession(false, "test-a")).toBe(false);
    expect(canStartArenaSyntheticSession(true, undefined)).toBe(false);
    expect(canStartArenaSyntheticSession(true, "test-a")).toBe(true);
  });

  it("fits only real warm-up bars and stops changing the view after user scaling or warm-up", () => {
    expect(arenaShouldFitWarmup(1, false)).toBe(true);
    expect(arenaShouldFitWarmup(ARENA_WARMUP_FIT_CANDLE_LIMIT - 1, false)).toBe(true);
    expect(arenaShouldFitWarmup(ARENA_WARMUP_FIT_CANDLE_LIMIT, false)).toBe(false);
    expect(arenaShouldFitWarmup(2, true)).toBe(false);
    expect(arenaShouldFitWarmup(0, false)).toBe(false);
  });

  it("keeps decorative feedback in its time budget and avoids colliding or off-pane execution icons", () => {
    expect(arenaEventDurationMs("long")).toBe(700);
    expect(arenaEventDurationMs("short")).toBe(700);
    expect(arenaEventDurationMs("close")).toBe(740);
    const hits = Array.from({ length: 5 }, (_, i) => ({
      key: String(i), x: 70, y: 8, time: 100 + i, price: 50 + i, kind: "entry-long" as const, label: "롱 진입",
    }));
    const placements = arenaPlaceTradeMarkers(hits, 16, 55);
    const centers = placements.map((p) => p.y + p.offsetY).sort((a, b) => a - b);
    expect(centers).toEqual([8, 24, 40]);
    expect(placements.map((p) => [p.time, p.price])).toEqual([[100, 50], [101, 51], [102, 52]]);
  });

  it("retains bounded public sub-minute candles independently of paper-session creation", () => {
    __setArenaSocketFactoryForTests(() => ({ send() {}, close() {}, onmessage: null, onopen: null, onclose: null, onerror: null }));
    ensureArenaMarketSockets(["BTCUSDT"]);
    const start = Date.UTC(2026, 11, 4, 0, 0, 0);
    const trade = (id: number, at: number, price: number, quantity: number, maker: boolean) =>
      __pushArenaSocketMessageForTests(JSON.stringify({ data: { e: "aggTrade", s: "BTCUSDT", a: id, p: String(price), q: String(quantity), m: maker, T: at } }));
    trade(1, start + 1_000, 100, 2, false);
    trade(2, start + 3_000, 103, 1, true);
    expect(snapshotArenaPublicCandles("BTCUSDT", 5_000)).toEqual([{
      time: start,
      open: 100,
      high: 103,
      low: 100,
      close: 103,
      volume: 3,
      takerBuy: 2,
    }]);
    const before = snapshotArenaPublicCandles("BTCUSDT", 5_000);
    createArenaSession({ ownerUserId: "history-session-a", mode: "live_paper", now: start + 4_000 });
    expect(snapshotArenaPublicCandles("BTCUSDT", 5_000)).toEqual(before);
  });

  it("merges post-subscription events with real history without losing OHLCV", () => {
    const history = [{ time: 5_000, open: 100, high: 105, low: 98, close: 102, volume: 10, takerBuy: 6 }];
    const live = [{ time: 5_000, open: 103, high: 107, low: 101, close: 106, volume: 2, takerBuy: 1 }];
    expect(arenaMergeCandleHistory(history, live)).toEqual([{
      time: 5_000, open: 100, high: 107, low: 98, close: 106, volume: 12, takerBuy: 7,
    }]);
  });

  it("keeps empty event-time intervals empty instead of synthesizing bars", () => {
    __setArenaSocketFactoryForTests(() => ({ send() {}, close() {}, onmessage: null, onopen: null, onclose: null, onerror: null }));
    ensureArenaMarketSockets(["BTCUSDT"]);
    const start = Date.UTC(2026, 11, 4, 0, 1, 0);
    __pushArenaSocketMessageForTests(JSON.stringify({ data: { e: "aggTrade", s: "BTCUSDT", a: 11, p: "100", q: "1", m: false, T: start + 1_000 } }));
    __pushArenaSocketMessageForTests(JSON.stringify({ data: { e: "aggTrade", s: "BTCUSDT", a: 12, p: "101", q: "1", m: true, T: start + 11_000 } }));
    expect(snapshotArenaPublicCandles("BTCUSDT", 5_000).map((bar) => bar.time)).toEqual([start, start + 10_000]);
  });
});
