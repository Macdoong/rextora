import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { analyzeBehavior } from "../src/lib/rextora/scalpArena/behavior";
import { ARENA_DEFAULT_SYMBOLS } from "../src/lib/rextora/scalpArena/constants";
import { accountNet, flatAccountMatches, positionNotional, textOrMissing } from "../src/lib/rextora/scalpArena/journal";
import { arenaPerformance } from "../src/lib/rextora/scalpArena/performance";
import { ARENA_RESEARCH_STATUS, UNVALIDATED_SIGNAL_NOTE } from "../src/lib/rextora/scalpArena/researchStatus";
import { arenaEquity, closeArena, createArenaSession, enterArena, tickArena, viewArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import type { ClosedTrade } from "../src/lib/rextora/scalpArena/types";

function legacyTrade(patch: Partial<ClosedTrade> = {}): ClosedTrade {
  return {
    id: "old",
    symbol: "BTCUSDT",
    side: "long",
    entryPrice: 100,
    exitPrice: 101,
    margin: 100,
    leverage: 2,
    entryFee: 0.08,
    exitFee: 0.08,
    grossPnl: 2,
    funding: 0,
    netPnl: 1.92,
    openedAt: 1_000,
    closedAt: 2_000,
    reason: "manual",
    entryReasons: [],
    fillNote: "직접 청산",
    experimental: true,
    ...patch,
  };
}

describe("step 18 arena completion", () => {
  it("keeps the frozen judgment file and unvalidated research label", () => {
    const hash = createHash("sha256").update(readFileSync("src/lib/rextora/scalpArena/judgment.ts")).digest("hex");
    expect(hash).toBe("3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e");
    expect(ARENA_RESEARCH_STATUS.profitabilityValidated).toBe(false);
    expect(ARENA_RESEARCH_STATUS.researchStatus).toBe("STOPPED");
    expect(ARENA_RESEARCH_STATUS.qualifiedHypotheses).toBe(0);
    expect(ARENA_RESEARCH_STATUS.qualifiedStrategies).toBe(0);
    expect(UNVALIDATED_SIGNAL_NOTE).toContain("수익 추천이 아닙니다");
    expect(UNVALIDATED_SIGNAL_NOTE).toContain("자동 진입은 하지 않습니다");
    expect(UNVALIDATED_SIGNAL_NOTE).not.toMatch(/\d+(\.\d+)?%/);
  });

  it("reads an old trade without inventing missing journal fields", () => {
    const trade = legacyTrade();
    expect(trade.entryObservation).toBeUndefined();
    expect(trade.favorableExcursionBps).toBeUndefined();
    expect(textOrMissing(trade.entryObservation?.score)).toBe("기록 없음");
    expect(positionNotional(trade)).toBe(200);
    expect(accountNet(trade)).toBeCloseTo(1.84, 8);
  });

  it("charges the entry fee once in the flat account identity", () => {
    const now = 1_700_000_120_000;
    const session = createArenaSession({ ownerUserId: "step18", mode: "virtual", now });
    session.fixture = "long";
    tickArena(session, now, null, null);
    const symbol = Object.values(session.quotes).find((quote) => quote.direction === "long")?.symbol;
    expect(symbol).toBeTruthy();
    enterArena(session, { side: "long", actionId: "enter", now, symbol });
    const openEquity = arenaEquity(session, now);
    expect(openEquity).toBeLessThan(session.startingBalance);
    closeArena(session, { positionId: session.positions[0]?.id, actionId: "close", now });
    const identity = flatAccountMatches({
      startingBalance: session.startingBalance,
      cash: session.cash,
      openCount: session.positions.length,
      closed: session.closed,
    });
    expect(identity.applicable).toBe(true);
    expect(identity.matches).toBe(true);
    expect(viewArena(session, now).ordersSent).toBe(0);
    expect(session.closed[0]?.entryObservation?.score).not.toBeUndefined();
    const restored = JSON.parse(JSON.stringify(session)) as typeof session;
    expect(restored.closed[0]?.notional).toBe(session.closed[0]?.notional);
    expect(restored.closed).toHaveLength(1);
  });

  it("leaves win rate and profit factor unavailable when the sample cannot define them", () => {
    const empty = arenaPerformance({ startingBalance: 10_000, equity: 10_000, unrealized: 0, maxDrawdownPct: 0, closed: [] });
    expect(empty.winRate).toBeNull();
    expect(empty.expectancy).toBeNull();
    expect(empty.profitFactor).toBeNull();
    expect(empty.averageWin).toBeNull();
    const winsOnly = arenaPerformance({
      startingBalance: 10_000,
      closed: [legacyTrade({ id: "a", netPnl: 1, entryFee: 0.1 }), legacyTrade({ id: "b", netPnl: 2, entryFee: 0.1, closedAt: 3_000 })],
    });
    expect(winsOnly.profitFactor).toBeNull();
    expect(winsOnly.profitFactorState).toBe("no_losses");
    expect(winsOnly.winRate).toBe(1);
    expect(winsOnly.averageLoss).toBeNull();
  });

  it("counts repeated loss behavior without calling the trades good or bad", () => {
    const trades = [0, 1, 2, 3].map((index) => legacyTrade({
      id: `t${index}`,
      netPnl: -1,
      entryFee: 0.08,
      grossPnl: -0.8,
      openedAt: index * 30_000,
      closedAt: index * 30_000 + 5_000,
      margin: 100 + index * 10,
      reason: "manual",
    }));
    const findings = analyzeBehavior(trades);
    expect(findings.some((item) => item.id === "consecutive-losses")).toBe(true);
    expect(findings.some((item) => item.id === "reentry-after-loss")).toBe(true);
    expect(findings.some((item) => item.id === "larger-after-loss")).toBe(true);
    expect(findings.some((item) => item.id === "short-manual-exit")).toBe(true);
    expect(JSON.stringify(findings)).not.toMatch(/나쁜 결정|좋은 결정|감정/);
    expect(ARENA_DEFAULT_SYMBOLS).toHaveLength(5);
  });
});
