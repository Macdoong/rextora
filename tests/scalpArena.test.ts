import { describe, expect, it } from "vitest";
import { assessBook } from "../src/lib/rextora/scalpArena/book";
import { ARENA_DEFAULT_SYMBOLS } from "../src/lib/rextora/scalpArena/constants";
import { gradeArena } from "../src/lib/rextora/scalpArena/grade";
import { judgeSymbol } from "../src/lib/rextora/scalpArena/judgment";
import {
  arenaEquity,
  closeArena,
  createArenaSession,
  enterArena,
  skipArena,
  tickArena,
  updateProtection,
} from "../src/lib/rextora/scalpArena/sessionEngine";
import { buildVirtualMarkets } from "../src/lib/rextora/scalpArena/virtualMarket";
import type { SymbolMarket } from "../src/lib/rextora/scalpArena/types";

describe("scalp arena", () => {
  it("rejects crossed or unordered books", () => {
    expect(assessBook([[100, 1], [101, 1]], [[102, 1]]).ok).toBe(false);
    expect(assessBook([[101, 1], [100, 1]], [[102, 1], [103, 1]]).ok).toBe(true);
  });

  it("does not report a win rate and keeps the judgment experimental", () => {
    const now = 1_700_000_000_000;
    const [market] = buildVirtualMarkets([...ARENA_DEFAULT_SYMBOLS], now, 1);
    const judgment = judgeSymbol(market!, now, 0.0004);
    expect(judgment.experimental).toBe(true);
    expect(judgment.validated).toBe(false);
    expect(JSON.stringify(judgment)).not.toMatch(/승률|80%|90%|95%/);
  });

  it("does not schedule a practice opportunity", () => {
    const now = 1_700_000_120_000;
    const session = createArenaSession({ ownerUserId: "arena-user", mode: "virtual", now });
    tickArena(session, now, null, null);
    expect(session.opportunities).toHaveLength(0);
    expect(Object.values(session.quotes).every((quote) => quote.direction === "wait")).toBe(true);
    expect(session.notice).toContain("거래소 시세가 아닙니다");
  });

  it("plays a labeled fixture long, blocks a duplicate, skips without a penalty, and closes once", () => {
    const now = 1_700_000_120_000;
    const session = createArenaSession({ ownerUserId: "arena-user", mode: "virtual", now });
    session.fixture = "long";
    tickArena(session, now, null, null);
    const ready = Object.values(session.quotes).find((quote) => quote.direction === "long");
    expect(ready).toBeTruthy();
    expect(session.notice).toContain("시험용");
    expect(session.markets[ready!.symbol]?.source).toBe("fixture");
    session.selectedSymbol = ready!.symbol;
    const first = enterArena(session, { side: "long", actionId: "enter-1", now, symbol: ready!.symbol });
    expect(first.ok).toBe(true);
    const duplicate = enterArena(session, { side: "long", actionId: "enter-1", now, symbol: ready!.symbol });
    expect(duplicate).toEqual(first);
    expect(session.positions).toHaveLength(1);
    const second = enterArena(session, { side: "long", actionId: "enter-2", now, symbol: ready!.symbol });
    expect(second.ok).toBe(false);
    expect(session.positions).toHaveLength(1);
    const opportunity = session.opportunities[0];
    if (opportunity) {
      skipArena(session, { opportunityId: opportunity.id, actionId: "skip-1", now });
      expect(session.skips).toHaveLength(1);
    }
    const equityBefore = arenaEquity(session, now);
    expect(equityBefore).toBeLessThan(session.startingBalance);
    expect(session.fee.source).toBe("assumed");
    const closed = closeArena(session, { positionId: session.positions[0]!.id, actionId: "close-1", now });
    expect(closed.ok).toBe(true);
    expect(session.positions).toHaveLength(0);
    expect(session.closed).toHaveLength(1);
    expect(session.closed[0]?.entryFee).toBeGreaterThan(0);
    expect(session.closed[0]?.exitFee).toBeGreaterThan(0);
    const again = closeArena(session, { positionId: session.closed[0]!.id, actionId: "close-1", now });
    expect(again).toEqual(closed);
    expect(session.closed).toHaveLength(1);
    const grade = gradeArena(session, now);
    expect(grade.disclaimer).toContain("인증이 아니");
    expect(grade.criteria.some((line) => line.includes("거래 횟수는 점수를 올리지"))).toBe(true);
  });

  it("auto-closes at the live bid instead of assuming the stop price fills", () => {
    const now = 1_700_000_200_000;
    const session = createArenaSession({ ownerUserId: "arena-user", mode: "virtual", now });
    const market: SymbolMarket = {
      symbol: "BTCUSDT",
      bid: 100,
      ask: 100.05,
      bidQty: 90,
      askQty: 10,
      last: 100.02,
      candles: Array.from({ length: 8 }, (_, index) => ({
        time: now - (8 - index) * 60_000,
        open: 99 + index * 0.2,
        high: 99.3 + index * 0.2,
        low: 98.8 + index * 0.2,
        close: 99.2 + index * 0.2,
        volume: 100,
        takerBuy: 80,
      })),
      fundingRate: 0.0001,
      markPrice: 100.02,
      indexPrice: 100,
      openInterest: 10,
      bookValid: true,
      bookIssue: null,
      receivedAt: now,
      source: "virtual",
    };
    session.symbols = ["BTCUSDT"];
    session.selectedSymbol = "BTCUSDT";
    session.orderMargin = 100;
    session.leverage = 2;
    session.trailGapPct = null;
    session.risk.maxLossPerTradeUsdt = 100;
    tickArena(session, now, [market], null);
    const opened = enterArena(session, { side: "long", actionId: "open", now, symbol: "BTCUSDT" });
    expect(opened.ok, opened.message).toBe(true);
    const position = session.positions[0]!;
    updateProtection(session, { positionId: position.id, slPrice: 99.5, tpPrice: 130 });
    const crashed = { ...market, bid: 99, ask: 99.04, last: 99.02, receivedAt: now + 1000 };
    tickArena(session, now + 1000, [crashed], null);
    expect(session.positions).toHaveLength(0);
    expect(session.closed[0]?.exitPrice).toBe(99);
    expect(session.closed[0]?.exitPrice).not.toBe(99.5);
    expect(session.closed[0]?.reason).toBe("stop_loss");
  });

  it("does not invent a live price when the feed is missing", () => {
    const now = 1_700_000_300_000;
    const session = createArenaSession({ ownerUserId: "arena-user", mode: "live_paper", now, symbols: ["BTCUSDT"] });
    tickArena(session, now, [], "연결 오류");
    expect(session.quotes.BTCUSDT?.price).toBeNull();
    expect(session.quotes.BTCUSDT?.connection).toBe("error");
    const entered = enterArena(session, { side: "long", actionId: "no-price", now, symbol: "BTCUSDT" });
    expect(entered.ok).toBe(false);
    expect(session.positions).toHaveLength(0);
  });

  it("keeps virtual and the order path separate from live execution imports", async () => {
    const source = await import("node:fs/promises");
    const live = await source.readFile(new URL("../src/lib/rextora/scalpArena/liveMarket.ts", import.meta.url), "utf8");
    const engine = await source.readFile(new URL("../src/lib/rextora/scalpArena/sessionEngine.ts", import.meta.url), "utf8");
    expect(live).not.toContain("signedRequest");
    expect(live).not.toContain("placeFuturesOrder");
    expect(engine).not.toContain("placeFuturesOrder");
    expect(engine).not.toContain("paperSession");
  });
});
