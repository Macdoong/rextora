import { afterEach, describe, expect, it, vi } from "vitest";
import {
  __pushArenaSocketMessageForTests,
  __resetArenaMarketHubForTests,
  __setArenaSocketFactoryForTests,
  ensureArenaMarketSockets,
  subscribeArenaTradeEvents,
} from "../src/lib/rextora/scalpArena/marketHub";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import { createArenaSession } from "../src/lib/rextora/scalpArena/sessionEngine";
import { startArenaSupervisor, subscribeArenaVirtualTradeEvents } from "../src/lib/rextora/scalpArena/supervisor";
import { buildScenarioMarkets, buildScenarioTradeEvent } from "../src/lib/rextora/scalpArena/virtualMarket";

const base = Date.UTC(2026, 11, 4, 0, 0, 0);

afterEach(() => {
  __resetArenaMarketHubForTests();
  __setArenaSocketFactoryForTests(null);
  vi.useRealTimers();
  vi.unstubAllEnvs();
});

describe("Arena independent synthetic and public market clocks", () => {
  it("reconnects the shared public socket after one bounded backoff step", () => {
    type FakeSocket = {
      send: (data: string) => void;
      close: () => void;
      onmessage: ((event: { data: unknown }) => void) | null;
      onopen: (() => void) | null;
      onclose: (() => void) | null;
      onerror: (() => void) | null;
    };
    const sockets: FakeSocket[] = [];
    __setArenaSocketFactoryForTests(() => {
      const socket: FakeSocket = { send() {}, close() {}, onmessage: null, onopen: null, onclose: null, onerror: null };
      sockets.push(socket);
      return socket;
    });
    vi.useFakeTimers();
    ensureArenaMarketSockets(["BTCUSDT"]);
    expect(sockets).toHaveLength(2);
    sockets[0]!.onclose?.();
    vi.advanceTimersByTime(999);
    expect(sockets).toHaveLength(2);
    vi.advanceTimersByTime(1);
    expect(sockets).toHaveLength(3);
    expect(sockets[2]!.onmessage).toBeTypeOf("function");
    ensureArenaMarketSockets([]);
  });

  it("creates deterministic 200ms trades on the same session price path", () => {
    const event = buildScenarioTradeEvent("BTCUSDT", base + 1_234, 72, "mixed", base);
    const repeated = buildScenarioTradeEvent("BTCUSDT", base + 1_399, 72, "mixed", base);
    expect(event.eventTime).toBe(base + 1_200);
    expect(repeated).toMatchObject({ id: event.id, eventTime: event.eventTime, price: event.price, quantity: event.quantity });
    expect(event).toMatchObject({ source: "virtual", symbol: "BTCUSDT", generation: "scenario-v2:72:mixed:" + base });
    expect(event.price).toBeGreaterThan(0);
    expect(event.quantity).toBeGreaterThan(0);
    expect(buildScenarioTradeEvent("BTCUSDT", base + 1_400, 72, "mixed", base).eventTime - event.eventTime).toBe(200);
    const aligned = buildScenarioTradeEvent("BTCUSDT", base + 2_000, 72, "mixed", base);
    const v1 = buildScenarioMarkets(["BTCUSDT"], base + 2_000, 72, "mixed", base, 1)[0]!;
    const v2 = buildScenarioMarkets(["BTCUSDT"], base + 2_000, 72, "mixed", base, 2)[0]!;
    expect(v2.candles).toEqual(v1.candles);
    expect(v2.last).toBe(aligned.price);
    expect(v1.syntheticGeneration).not.toBe(v2.syntheticGeneration);
  });

  it("publishes actual aggTrade price, quantity, exchange time and deduplicates IDs", () => {
    __setArenaSocketFactoryForTests(() => ({
      send() {}, close() {}, onmessage: null, onopen: null, onclose: null, onerror: null,
    }));
    ensureArenaMarketSockets(["BTCUSDT"]);
    const received: unknown[] = [];
    const unsubscribe = subscribeArenaTradeEvents((event) => received.push(event));
    const raw = JSON.stringify({ data: { e: "aggTrade", E: base + 120, T: base + 111, s: "BTCUSDT", a: 45, p: "60123.5", q: "0.02", m: true } });
    __pushArenaSocketMessageForTests(raw);
    __pushArenaSocketMessageForTests(raw);
    unsubscribe();
    expect(received).toHaveLength(1);
    expect(received[0]).toMatchObject({
      id: "binance:BTCUSDT:45", eventTime: base + 111, symbol: "BTCUSDT",
      price: 60123.5, quantity: 0.02, aggressor: "sell", source: "binance-public",
    });
  });

  it("uses the single supervisor timer for 200ms events and one-second maintenance", async () => {
    const scope = globalThis as typeof globalThis & { __rextoraArenaSupervisor?: Record<string, unknown> };
    const previous = scope.__rextoraArenaSupervisor;
    delete scope.__rextoraArenaSupervisor;
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("VITEST", undefined);
    vi.stubEnv("REXTORA_ARENA_SUPERVISOR", "1");
    vi.useFakeTimers();
    vi.setSystemTime(base);
    try {
      const session = createArenaSession({ ownerUserId: "market-clock-test", mode: "virtual", now: base, symbols: ["BTCUSDT"], practice: newPracticeContext("virtual") });
      const legacyTimer = setInterval(() => undefined, 1_000);
      scope.__rextoraArenaSupervisor = { timer: legacyTimer, run: vi.fn(), busy: false };
      startArenaSupervisor();
      const state = scope.__rextoraArenaSupervisor as { run: ReturnType<typeof vi.fn> };
      const run = vi.fn(async () => ({ scanned: 0, closed: 0 }));
      state.run = run;
      const events: unknown[] = [];
      const unsubscribe = subscribeArenaVirtualTradeEvents(session, "BTCUSDT", (event) => events.push(event));
      expect(vi.getTimerCount()).toBe(1);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(events).toHaveLength(5);
      expect(run).toHaveBeenCalledTimes(1);
      expect(events.map((event) => (event as { eventTime: number }).eventTime)).toEqual([base + 200, base + 400, base + 600, base + 800, base + 1_000]);
      unsubscribe();
    } finally {
      vi.clearAllTimers();
      vi.unstubAllEnvs();
      if (previous === undefined) delete scope.__rextoraArenaSupervisor;
      else scope.__rextoraArenaSupervisor = previous;
    }
  });
});
