import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { protectionChartLines } from "../components/rextora/scalpArena/arenaChartLevels";
import { eligibilityChecks, entryBlockKind, JUDGMENT_LONG_THRESHOLD, JUDGMENT_SHORT_THRESHOLD } from "../components/rextora/scalpArena/arenaEligibility";
import { arenaPerformance, profitFactorText } from "../src/lib/rextora/scalpArena/performance";
import type { ClosedTrade, WatchQuote } from "../src/lib/rextora/scalpArena/types";

function quote(patch: Partial<WatchQuote> = {}): WatchQuote {
  return {
    symbol: "BTCUSDT",
    price: 100,
    changePct: 0.1,
    flow: "up",
    pressure: 0.2,
    volatility: 0.001,
    costBps: 8,
    connection: "virtual",
    readiness: "wait",
    direction: "wait",
    reasonsMet: ["예상 움직임이 왕복 거래 비용보다 큽니다."],
    reasonsMissing: [],
    updatedAt: 1,
    experimental: true,
    validated: false,
    statusLabel: "관망 권장",
    preferenceLabel: "관망 권장",
    score: 0.1,
    expectedMoveBps: 12,
    ...patch,
  };
}

function trade(net: number, entryFee = 0): ClosedTrade {
  return {
    id: `t-${net}`,
    symbol: "BTCUSDT",
    side: "long",
    entryPrice: 100,
    exitPrice: 101,
    margin: 100,
    leverage: 2,
    entryFee,
    exitFee: 0,
    grossPnl: net + entryFee,
    funding: 0,
    netPnl: net + entryFee,
    openedAt: 0,
    closedAt: 1000,
    reason: "manual",
    entryReasons: [],
    fillNote: "",
    experimental: true,
  };
}

describe("arena presentation step 21b", () => {
  it("keeps judgment thresholds aligned with the frozen judgment file", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "src/lib/rextora/scalpArena/judgment.ts"), "utf8");
    expect(source).toContain(`adjusted >= ${JUDGMENT_LONG_THRESHOLD}`);
    expect(source).toContain(`adjusted <= ${JUDGMENT_SHORT_THRESHOLD}`);
    const hash = fs.readFileSync(path.join(process.cwd(), "src/lib/rextora/scalpArena/judgment.ts"));
    expect(hash.length).toBeGreaterThan(0);
  });

  it("removes chart protection lines when the position is gone", () => {
    const open = protectionChartLines({
      entryPrice: 100,
      tpPrice: 101,
      slPrice: 99,
      breakevenArmed: false,
      trailArmed: false,
    });
    expect(open.map((line) => line.label)).toEqual(["진입", "익절", "손절"]);
    expect(protectionChartLines({
      entryPrice: 100,
      tpPrice: 101,
      slPrice: 100,
      breakevenArmed: true,
      trailArmed: false,
    }).map((line) => line.label)).toEqual(["진입", "익절", "본전"]);
    expect(protectionChartLines({
      entryPrice: 100,
      tpPrice: 101,
      slPrice: 100.2,
      breakevenArmed: true,
      trailArmed: true,
    }).map((line) => line.label)).toEqual(["진입", "익절", "추적 손절"]);
    expect(protectionChartLines(null)).toEqual([]);
  });

  it("explains disabled entry controls from the actual block", () => {
    expect(entryBlockKind("이미 포지션이 열려 있습니다.")).toBe("position");
    expect(entryBlockKind("신규 진입이 일시 중지되었습니다.")).toBe("account");
    expect(entryBlockKind("주문을 처리하는 중입니다.")).toBe("execution");
    expect(entryBlockKind("상승 진입 조건이 아직 충족되지 않았습니다.")).toBe("market");
    const checks = eligibilityChecks({
      quote: quote({ score: null, costBps: null, reasonsMet: [], reasonsMissing: ["시세가 없습니다."], connection: "error" }),
      available: 10,
      orderMargin: 100,
      hasPosition: true,
      entriesPaused: true,
    });
    expect(checks.find((row) => row.id === "score")?.state).toBe("확인 불가");
    expect(checks.find((row) => row.id === "balance")?.state).toBe("미충족");
    expect(checks.find((row) => row.id === "position")?.state).toBe("미충족");
    expect(checks.find((row) => row.id === "data")?.state).toBe("미충족");
  });

  it("keeps empty, all-win, and all-loss statistics", () => {
    const empty = arenaPerformance({ startingBalance: 10000, equity: 10000, unrealized: 0, maxDrawdownPct: 0, closed: [] });
    expect(empty.winRate).toBeNull();
    expect(empty.expectancy).toBeNull();
    expect(profitFactorText(empty)).toBe("계산 불가");
    const wins = arenaPerformance({ startingBalance: 10000, equity: 10020, unrealized: 0, maxDrawdownPct: 0, closed: [trade(10), trade(10)] });
    expect(wins.winRate).toBe(1);
    expect(wins.expectancy).toBeGreaterThan(0);
    expect(profitFactorText(wins)).toBe("손실 거래 없음");
    const losses = arenaPerformance({ startingBalance: 10000, equity: 9980, unrealized: 0, maxDrawdownPct: 1, closed: [trade(-10)] });
    expect(losses.profitFactor).toBe(0);
  });

  it("keeps the arena shell separate from the operator shell", () => {
    const shell = fs.readFileSync(path.join(process.cwd(), "components/rextora/shell/AuthenticatedShell.tsx"), "utf8");
    const trade = fs.readFileSync(path.join(process.cwd(), "components/rextora/scalpArenaV2/ArenaV2TradeView.tsx"), "utf8");
    const header = fs.readFileSync(path.join(process.cwd(), "components/rextora/scalpArenaV2/ArenaV2Header.tsx"), "utf8");
    const app = fs.readFileSync(path.join(process.cwd(), "components/rextora/scalpArenaV2/ArenaV2App.tsx"), "utf8");
    expect(shell).toContain('pathname === "/scalp-arena"');
    expect(shell).toContain("<GlobalShell user={user}>");
    expect(trade).not.toContain("ArenaNavRail");
    expect(header).toContain("운영센터로 돌아가기");
    expect(header).toContain('href="/dashboard"');
    expect(header).toContain('className="arena-v2-return"');
    expect(app).toContain('<ArenaV2TradeView');
    expect(app).toContain("window.setInterval");
  });
});
