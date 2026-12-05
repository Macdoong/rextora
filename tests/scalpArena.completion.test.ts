import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { cueAllowed, effectsForLevel } from "../components/rextora/scalpArena/arenaEffects";
import { explainArena } from "../src/lib/rextora/scalpArena/arenaExplain";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import {
  __pushArenaSocketMessageForTests,
  __resetArenaMarketHubForTests,
  __setArenaReconnectDelayForTests,
  __setArenaSocketFactoryForTests,
  arenaMarketHubDebug,
  ensureArenaMarketSockets,
  snapshotArenaMarkets,
} from "../src/lib/rextora/scalpArena/marketHub";
import { pricePnl, roundMoney } from "../src/lib/rextora/scalpArena/money";
import {
  closeArena,
  createArenaSession,
  enterArena,
  tickArena,
  updateProtection,
} from "../src/lib/rextora/scalpArena/sessionEngine";
import { readArenaSession, writeArenaSession } from "../src/lib/rextora/scalpArena/store";
import { runArenaMaintenanceOnce } from "../src/lib/rextora/scalpArena/supervisor";
import type { SymbolMarket } from "../src/lib/rextora/scalpArena/types";

const previousData = process.env.REXTORA_DATA_DIR;

afterEach(() => {
  __resetArenaMarketHubForTests();
  __setArenaSocketFactoryForTests(null);
  if (previousData === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = previousData;
});

function readySession(now: number) {
  const session = createArenaSession({ ownerUserId: "arena-user", mode: "virtual", now, symbols: ["BTCUSDT"] });
  session.orderMargin = 100;
  session.leverage = 2;
  session.trailGapPct = null;
  session.maxHoldMs = null;
  session.risk.maxLossPerTradeUsdt = 100;
  session.selectedSymbol = "BTCUSDT";
  return session;
}

describe("scalp arena completion", () => {
  it("accounts a known long round trip without assuming the stop price", () => {
    const now = 1_700_000_400_000;
    const session = readySession(now);
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    tickArena(session, now, [entry], null);
    expect(enterArena(session, { side: "long", actionId: "open", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const position = session.positions[0]!;
    expect(position.entryPrice).toBe(100.02);
    expect(position.entryFee).toBe(0.08);
    expect(session.cash).toBe(9899.92);
    updateProtection(session, { positionId: position.id, tpPrice: 1000, slPrice: 1 });
    const exit = { ...entry, bid: 101, ask: 101.02, last: 101.01, receivedAt: now + 1000 };
    tickArena(session, now + 1000, [exit], null);
    expect(closeArena(session, { positionId: position.id, actionId: "close", now: now + 1000 }).ok).toBe(true);
    const trade = session.closed[0]!;
    expect(trade.exitPrice).toBe(101);
    expect(trade.exitFee).toBe(0.08078384);
    expect(trade.funding).toBe(0);
    expect(trade.grossPnl).toBe(1.95960808);
    expect(trade.grossPnl).toBe(pricePnl("long", 100.02, 101, 200));
    expect(trade.netPnl).toBe(roundMoney(1.95960808 - 0.08 - 0.08078384));
    expect(session.cash).toBe(roundMoney(10000 - 0.08 + 1.95960808 - 0.08078384));
    expect(session.positions).toHaveLength(0);
  });

  it("accounts a known short and does not add a second close", () => {
    const now = 1_700_000_500_000;
    const session = readySession(now);
    session.fixture = "short";
    tickArena(session, now, null, null);
    expect(enterArena(session, { side: "short", actionId: "short", now, symbol: "BTCUSDT" }).ok).toBe(true);
    expect(session.positions[0]?.entryPrice).toBe(100);
    updateProtection(session, { positionId: session.positions[0]!.id, tpPrice: 1, slPrice: 1000 });
    const exit = buildFixtureMarkets("short", ["BTCUSDT"], now + 1000)[0]!;
    exit.bid = 98.9;
    exit.ask = 99;
    exit.receivedAt = now + 1000;
    tickArena(session, now + 1000, [exit], null);
    const closed = closeArena(session, { positionId: session.positions[0]!.id, actionId: "close-short", now: now + 1000 });
    expect(closed.ok).toBe(true);
    expect(session.closed[0]?.grossPnl).toBe(2);
    expect(session.closed[0]?.exitFee).toBe(0.0792);
    expect(session.cash).toBe(10001.8408);
    const again = closeArena(session, { positionId: "arena_pos_1", actionId: "close-short-2", now: now + 1000 });
    expect(again.ok).toBe(false);
    expect(session.closed).toHaveLength(1);
  });

  it("takes profit, stops, protects breakeven, and trails at the touch price", () => {
    const now = 1_700_000_600_000;
    const session = readySession(now);
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    tickArena(session, now, [entry], null);
    expect(enterArena(session, { side: "long", actionId: "tp-open", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const tp = buildFixtureMarkets("take_profit", ["BTCUSDT"], now + 1000)[0]!;
    tickArena(session, now + 1000, [tp], null);
    expect(session.closed[0]?.reason).toBe("take_profit");
    expect(session.closed[0]?.exitPrice).toBe(110);
    expect(session.closed[0]?.exitPrice).not.toBe(session.closed[0]?.entryPrice);

    const stopSession = readySession(now + 10);
    tickArena(stopSession, now + 10, [entry], null);
    expect(enterArena(stopSession, { side: "long", actionId: "sl-open", now: now + 10, symbol: "BTCUSDT" }).ok).toBe(true);
    updateProtection(stopSession, { positionId: stopSession.positions[0]!.id, slPrice: 99.5, tpPrice: 130 });
    const crashed = { ...entry, bid: 99, ask: 99.04, last: 99.02, receivedAt: now + 20 };
    tickArena(stopSession, now + 20, [crashed], null);
    expect(stopSession.closed[0]?.reason).toBe("stop_loss");
    expect(stopSession.closed[0]?.exitPrice).toBe(99);

    const be = readySession(now + 30);
    tickArena(be, now + 30, [entry], null);
    expect(enterArena(be, { side: "long", actionId: "be-open", now: now + 30, symbol: "BTCUSDT" }).ok).toBe(true);
    const armed = buildFixtureMarkets("breakeven", ["BTCUSDT"], now + 40)[0]!;
    tickArena(be, now + 40, [armed], null);
    expect(be.positions[0]?.breakevenArmed).toBe(true);
    expect(be.positions[0]?.slPrice).toBe(be.positions[0]?.entryPrice);
    const back = { ...armed, bid: 100, ask: 100.02, last: 100.01, receivedAt: now + 50 };
    tickArena(be, now + 50, [back], null);
    expect(be.closed[0]?.reason).toBe("breakeven");
    expect(be.closed[0]?.exitPrice).toBe(100);

    const trail = readySession(now + 60);
    trail.trailGapPct = 0.35;
    tickArena(trail, now + 60, [entry], null);
    expect(enterArena(trail, { side: "long", actionId: "trail-open", now: now + 60, symbol: "BTCUSDT" }).ok).toBe(true);
    updateProtection(trail, { positionId: trail.positions[0]!.id, tpPrice: 1000 });
    const ran = buildFixtureMarkets("trail", ["BTCUSDT"], now + 70)[0]!;
    tickArena(trail, now + 70, [ran], null);
    expect(trail.positions[0]?.trailArmed).toBe(true);
    const pulled = { ...ran, bid: 101.8, ask: 101.84, last: 101.82, receivedAt: now + 80 };
    tickArena(trail, now + 80, [pulled], null);
    expect(trail.closed[0]?.reason).toBe("trail");
    expect(trail.closed[0]?.exitPrice).toBe(101.8);
  });

  it("does not force a holding limit and does not exit on a stale book", () => {
    const now = 1_700_000_700_000;
    const session = readySession(now);
    expect(session.maxHoldMs).toBeNull();
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    tickArena(session, now, [entry], null);
    expect(enterArena(session, { side: "long", actionId: "hold", now, symbol: "BTCUSDT" }).ok).toBe(true);
    tickArena(session, now + 20 * 60_000, [{ ...entry, receivedAt: now + 20 * 60_000 }], null);
    expect(session.positions).toHaveLength(1);
    updateProtection(session, { positionId: session.positions[0]!.id, maxHoldMs: 1_000 });
    tickArena(session, now + 20 * 60_000 + 1_001, [{ ...entry, receivedAt: now + 20 * 60_000 + 1_001 }], null);
    expect(session.closed[0]?.reason).toBe("max_hold");

    const stale = readySession(now + 5);
    tickArena(stale, now + 5, [entry], null);
    expect(enterArena(stale, { side: "long", actionId: "stale", now: now + 5, symbol: "BTCUSDT" }).ok).toBe(true);
    const old = { ...entry, bid: 90, ask: 90.04, receivedAt: now + 5 - 10_000 };
    tickArena(stale, now + 6, [old], null);
    expect(stale.positions).toHaveLength(1);
    expect(stale.protectionNote).toContain("자동 청산을 실행하지 않았습니다");
  });

  it("uses price movement without treating it as a leveraged account return", () => {
    const now = 1_700_000_800_000;
    const session = readySession(now);
    session.tpBasis = "price";
    session.tpReturnPct = 1;
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    tickArena(session, now, [entry], null);
    expect(enterArena(session, { side: "long", actionId: "basis", now, symbol: "BTCUSDT" }).ok).toBe(true);
    expect(session.positions[0]?.tpPrice).toBe(roundMoney(100.02 * 1.01));
    expect(session.positions[0]?.tpPrice).not.toBeCloseTo(100.02 * (1 + 0.01 / 2), 4);
  });

  it("shares one virtual balance across two positions", () => {
    const now = 1_700_000_900_000;
    const session = readySession(now);
    session.symbols = ["BTCUSDT", "ETHUSDT"];
    session.risk.maxPositions = 2;
    session.risk.maxExposureUsdt = 500;
    const btc = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    const eth: SymbolMarket = { ...btc, symbol: "ETHUSDT" };
    tickArena(session, now, [btc, eth], null);
    expect(enterArena(session, { side: "long", actionId: "one", now, symbol: "BTCUSDT" }).ok).toBe(true);
    expect(enterArena(session, { side: "long", actionId: "two", now, symbol: "ETHUSDT" }).ok).toBe(true);
    expect(session.positions).toHaveLength(2);
    expect(session.cash).toBe(roundMoney(10000 - 2 * 100.08));
    expect(enterArena(session, { side: "long", actionId: "three", now, symbol: "BTCUSDT" }).ok).toBe(false);
    expect(session.positions).toHaveLength(2);
  });

  it("closes once from the server when the browser is not calling", async () => {
    const now = 1_701_000_000_000;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-supervisor-"));
    process.env.REXTORA_DATA_DIR = root;
    const session = readySession(now);
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    tickArena(session, now, [entry], null);
    expect(enterArena(session, { side: "long", actionId: "bg", now, symbol: "BTCUSDT" }).ok).toBe(true);
    session.fixture = "stop";
    writeArenaSession(session);
    const first = await runArenaMaintenanceOnce(now + 1000);
    expect(first.closed).toBe(1);
    const stored = readArenaSession("arena-user", "virtual");
    expect(stored?.positions).toHaveLength(0);
    expect(stored?.closed).toHaveLength(1);
    expect(stored?.closed[0]?.exitPrice).toBe(90);
    expect(stored?.closed[0]?.reason).toBe("stop_loss");
    const second = await runArenaMaintenanceOnce(now + 2000);
    expect(second.closed).toBe(0);
    expect(readArenaSession("arena-user", "virtual")?.closed).toHaveLength(1);
  });

  it("keeps one reconnect and ignores a duplicate trade", async () => {
    const sockets: Array<{ onclose: (() => void) | null; close: () => void }> = [];
    __setArenaReconnectDelayForTests(0);
    __setArenaSocketFactoryForTests(() => {
      const socket = {
        onmessage: null,
        onopen: null,
        onclose: null as (() => void) | null,
        onerror: null,
        send() {},
        close() { this.onclose?.(); },
      };
      sockets.push(socket);
      return socket;
    });
    ensureArenaMarketSockets(["BTCUSDT"]);
    expect(arenaMarketHubDebug().openedPublic).toBe(1);
    sockets[0]?.close();
    sockets[0]?.close();
    await new Promise((resolve) => setTimeout(resolve, 20));
    expect(arenaMarketHubDebug().openedPublic).toBe(2);
    __pushArenaSocketMessageForTests(JSON.stringify({
      stream: "btcusdt@bookTicker",
      data: { e: "bookTicker", u: 1, E: Date.now(), s: "BTCUSDT", b: "100", B: "2", a: "100.1", A: "2" },
    }));
    __pushArenaSocketMessageForTests(JSON.stringify({
      data: { e: "aggTrade", E: Date.now(), s: "BTCUSDT", a: 7, p: "100", q: "3", m: false },
    }));
    __pushArenaSocketMessageForTests(JSON.stringify({
      data: { e: "aggTrade", E: Date.now(), s: "BTCUSDT", a: 7, p: "100", q: "3", m: false },
    }));
    const [market] = snapshotArenaMarkets(["BTCUSDT"], Date.now());
    expect(market?.tradeBuyQty).toBe(3);
    expect(market?.source).toBe("binance-public");
  });

  it("explains from local facts unless a test injects a paid caller", async () => {
    const now = 1_701_000_100_000;
    const session = readySession(now);
    const local = await explainArena(session, "세션");
    expect(local.paidCall).toBe(false);
    expect(local.provider).toBe("local");
    expect(local.text).not.toMatch(/\d+\s*%/);
    const mocked = await explainArena(session, "세션", async () => ({
      text: "모형 응답",
      model: "mock-model",
      estimatedCostUsd: 0.01,
    }));
    expect(mocked.paidCall).toBe(true);
    expect(mocked.model).toBe("mock-model");
    expect(mocked.text).toBe("모형 응답");
  });

  it("does not play a cue when sound is off and collapses repeats", () => {
    expect(cueAllowed(effectsForLevel("off"), "tap", 5_000)).toBe(false);
    const on = effectsForLevel("normal");
    expect(cueAllowed(on, "long", 6_000)).toBe(true);
    expect(cueAllowed(on, "long", 6_100)).toBe(false);
    expect(cueAllowed(on, "short", 6_100)).toBe(true);
  });
});
