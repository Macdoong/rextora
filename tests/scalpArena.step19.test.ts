import { createHash } from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { effectsForLevel, parseEffectSettings } from "../components/rextora/scalpArena/arenaEffects";
import {
  __resetArenaMarketHubForTests,
  __setArenaSocketFactoryForTests,
  arenaMarketHubDebug,
  dropArenaMarketSocketsForLab,
  ensureArenaMarketSockets,
} from "../src/lib/rextora/scalpArena/marketHub";
import { flatAccountMatches } from "../src/lib/rextora/scalpArena/journal";
import { arenaPerformance, profitFactorText } from "../src/lib/rextora/scalpArena/performance";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import { ARENA_RESEARCH_STATUS } from "../src/lib/rextora/scalpArena/researchStatus";
import {
  closeArena,
  configureArena,
  createArenaSession,
  enterArena,
  tickArena,
  updateProtection,
} from "../src/lib/rextora/scalpArena/sessionEngine";
import { readArenaSession, writeArenaSession } from "../src/lib/rextora/scalpArena/store";
import type { ArenaFixture, ArenaSession, ClosedTrade } from "../src/lib/rextora/scalpArena/types";

const previousData = process.env.REXTORA_DATA_DIR;

afterEach(() => {
  __resetArenaMarketHubForTests();
  __setArenaSocketFactoryForTests(null);
  if (previousData === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = previousData;
});

function trade(net: number, fee = 0): ClosedTrade {
  return {
    id: `t-${net}-${Math.random()}`,
    symbol: "BTCUSDT",
    side: "long",
    entryPrice: 100,
    exitPrice: 100,
    margin: 100,
    leverage: 2,
    entryFee: fee,
    exitFee: fee,
    grossPnl: net,
    funding: 0,
    netPnl: net + fee,
    openedAt: 1_000,
    closedAt: 2_000,
    reason: "manual",
    entryReasons: [],
    fillNote: "직접 청산",
    experimental: true,
  };
}

function session(now: number, trail: number | null = 0.35): ArenaSession {
  const next = createArenaSession({ ownerUserId: "step19", mode: "virtual", now, symbols: ["BTCUSDT"] });
  next.trailGapPct = trail;
  next.selectedSymbol = "BTCUSDT";
  return next;
}

function run(now: number, side: "long" | "short", steps: ArenaFixture[], trail: number | null = 0.35): ArenaSession {
  const next = session(now, trail);
  for (const [index, fixture] of steps.entries()) {
    next.fixture = fixture;
    const at = now + index * 1_000;
    tickArena(next, at, null, null);
    if (index === 0) {
      expect(enterArena(next, { side, actionId: `${side}-${fixture}`, now: at, symbol: "BTCUSDT" }).ok).toBe(true);
    }
  }
  return next;
}

describe("step 19 arena acceptance", () => {
  it("keeps the frozen judgment and separates the two gross-edge labels", () => {
    const hash = createHash("sha256").update(readFileSyncHash()).digest("hex");
    expect(hash).toBe("3f9e28d5e2bc7b909e7180b536059950725973b0fd19d3d4baa43a126eeb6b5e");
    expect(ARENA_RESEARCH_STATUS.stoppingRule).toBe("GROSS_EDGE_ONLY");
    expect(ARENA_RESEARCH_STATUS.researchStatus).toBe("STOPPED");
    expect(ARENA_RESEARCH_STATUS.qualifiedStrategies).toBe(0);
    expect(ARENA_RESEARCH_STATUS.qualifiedHypotheses).toBe(0);
    expect(ARENA_RESEARCH_STATUS.profitabilityValidated).toBe(false);
    expect(ARENA_RESEARCH_STATUS.largestGrossPointEstimate.grossEdgeBps).toBe(1.6892);
    expect(ARENA_RESEARCH_STATUS.largestGrossPointEstimate.sampleCount).toBe(186);
    expect(ARENA_RESEARCH_STATUS.largestGrossPointEstimate.confidenceIntervalBps).toBeNull();
    expect(ARENA_RESEARCH_STATUS.supportedPositiveGrossEdge.grossEdgeBps).toBe(0.4021);
    expect(ARENA_RESEARCH_STATUS.supportedPositiveGrossEdge.intervalLowBps).toBe(0.2222);
    expect(ARENA_RESEARCH_STATUS.supportedPositiveGrossEdge.intervalHighBps).toBe(0.5999);
    expect(ARENA_RESEARCH_STATUS.supportedPositiveGrossEdge.afterModeledRoundTrip14Bps).toBe(-13.5979);
    expect(JSON.stringify(ARENA_RESEARCH_STATUS)).not.toContain("Infinity");
  });

  it("defines empty, winning, losing, break-even, and mixed statistics without Infinity", () => {
    const empty = arenaPerformance({ startingBalance: 10_000, equity: 10_000, unrealized: 0, maxDrawdownPct: 0, closed: [] });
    expect(empty.winRate).toBeNull();
    expect(empty.expectancy).toBeNull();
    expect(empty.profitFactorState).toBe("unavailable");
    expect(profitFactorText(empty)).toBe("계산 불가");

    const wins = arenaPerformance({ startingBalance: 10_000, closed: [trade(1, 0.1), trade(3, 0.1)] });
    expect(wins.winRate).toBe(1);
    expect(wins.expectancy).toBeGreaterThan(0);
    expect(wins.profitFactor).toBeNull();
    expect(wins.profitFactorState).toBe("no_losses");
    expect(profitFactorText(wins)).toBe("손실 거래 없음");

    const losses = arenaPerformance({ startingBalance: 10_000, closed: [trade(-2, 0.1), trade(-4, 0.1)] });
    expect(losses.winRate).toBe(0);
    expect(losses.expectancy).toBeLessThan(0);
    expect(losses.profitFactor).toBe(0);
    expect(losses.profitFactorState).toBe("value");

    const flats = arenaPerformance({ startingBalance: 10_000, closed: [trade(0, 0.1), trade(0, 0.1)] });
    expect(flats.winRate).toBe(0);
    expect(flats.expectancy).toBe(0);
    expect(flats.profitFactorState).toBe("unavailable");
    expect(flats.completed).toBe(2);

    const mixed = arenaPerformance({ startingBalance: 10_000, closed: [trade(2, 0), trade(-1, 0)] });
    expect(mixed.winRate).toBe(0.5);
    expect(mixed.expectancy).toBe(0.5);
    expect(mixed.profitFactor).toBe(2);
    expect(JSON.stringify(mixed)).not.toContain("Infinity");
    expect(JSON.stringify(wins)).not.toContain("Infinity");
  });

  it("closes each protection scenario once at the fixture price", () => {
    const longTake = run(1_800_000_000_000, "long", ["long", "take_profit"]);
    expect(longTake.closed.map((item) => item.reason)).toEqual(["take_profit"]);
    expect(longTake.closed[0]?.exitPrice).toBe(110);

    const longStop = run(1_800_000_100_000, "long", ["long", "stop"]);
    expect(longStop.closed[0]?.reason).toBe("stop_loss");
    expect(longStop.closed[0]?.exitPrice).toBe(90);

    const longBreak = run(1_800_000_200_000, "long", ["long", "breakeven", "breakeven_exit"], null);
    expect(longBreak.closed[0]?.reason).toBe("breakeven");
    expect(longBreak.closed[0]?.exitPrice).toBe(100);

    const longTrail = run(1_800_000_300_000, "long", ["long", "trail_arm", "trail_exit"]);
    expect(longTrail.positions).toHaveLength(0);
    expect(longTrail.closed[0]?.reason).toBe("trail");
    expect(longTrail.closed[0]?.exitPrice).toBe(100.2);

    const shortTake = run(1_800_000_400_000, "short", ["short", "stop"]);
    expect(shortTake.closed[0]?.reason).toBe("take_profit");
    expect(shortTake.closed[0]?.exitPrice).toBe(90.04);

    const shortStop = run(1_800_000_500_000, "short", ["short", "take_profit"]);
    expect(shortStop.closed[0]?.reason).toBe("stop_loss");
    expect(shortStop.closed[0]?.exitPrice).toBe(110.04);

    const shortBreak = run(1_800_000_600_000, "short", ["short", "short_arm", "short_be_exit"], null);
    expect(shortBreak.closed[0]?.reason).toBe("breakeven");
    expect(shortBreak.closed[0]?.exitPrice).toBe(100);

    const shortTrail = run(1_800_000_700_000, "short", ["short", "short_arm", "short_trail_exit"]);
    expect(shortTrail.closed[0]?.reason).toBe("trail");
    expect(shortTrail.closed[0]?.exitPrice).toBe(99.9);

    for (const done of [longTake, longStop, longBreak, longTrail, shortTake, shortStop, shortBreak, shortTrail]) {
      expect(done.closed).toHaveLength(1);
      const t = done.closed[0]!;
      const expectedExitFee = Math.round(((t.notional ?? t.margin * t.leverage) / t.entryPrice) * t.exitPrice * 0.0004 * 1e8) / 1e8;
      expect(t.entryFee).toBe(0.08);
      expect(t.exitFee).toBe(expectedExitFee);
      expect(flatAccountMatches({
        startingBalance: done.startingBalance,
        cash: done.cash,
        openCount: done.positions.length,
        closed: done.closed,
      }).matches).toBe(true);
    }
  });

  it("prefers the stop when take profit and stop are reached together", () => {
    const now = 1_800_000_800_000;
    const next = run(now, "long", ["long"]);
    const position = next.positions[0]!;
    updateProtection(next, {
      positionId: position.id,
      tpPrice: 101.02,
      slPrice: 105.02,
      breakevenTriggerPct: 1_000,
      trailGapPct: null,
    });
    next.fixture = "overlap";
    tickArena(next, now + 1_000, null, null);
    expect(next.closed).toHaveLength(1);
    expect(next.closed[0]?.reason).toBe("stop_loss");
    expect(next.closed[0]?.exitPrice).toBe(103.02);
    expect(closeArena(next, { positionId: position.id, actionId: "again", now: now + 1_100 }).ok).toBe(false);
    expect(next.closed).toHaveLength(1);
  });

  it("reloads an armed position without a second entry fee", () => {
    const now = 1_800_000_900_000;
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "arena-step19-"));
    process.env.REXTORA_DATA_DIR = root;
    const next = run(now, "long", ["long", "trail_arm"]);
    expect(next.positions[0]?.trailArmed).toBe(true);
    expect(next.positions[0]?.breakevenArmed).toBe(true);
    const beforeCash = next.cash;
    const beforeFee = next.positions[0]?.entryFee;
    writeArenaSession(next);
    const loaded = readArenaSession("step19", "virtual");
    expect(loaded?.positions).toHaveLength(1);
    expect(loaded?.positions[0]?.id).toBe(next.positions[0]?.id);
    expect(loaded?.positions[0]?.entryPrice).toBe(next.positions[0]?.entryPrice);
    expect(loaded?.positions[0]?.margin).toBe(100);
    expect(loaded?.positions[0]?.leverage).toBe(2);
    expect(loaded?.positions[0]?.entryFee).toBe(beforeFee);
    expect(loaded?.positions[0]?.trailArmed).toBe(true);
    expect(loaded?.positions[0]?.breakevenArmed).toBe(true);
    expect(loaded?.cash).toBe(beforeCash);
    expect(loaded?.closed).toHaveLength(0);
    loaded!.fixture = "trail_exit";
    tickArena(loaded!, now + 5_000, null, null);
    expect(loaded?.closed).toHaveLength(1);
    expect(loaded?.closed[0]?.entryFee).toBe(beforeFee);
    expect(flatAccountMatches({
      startingBalance: loaded!.startingBalance,
      cash: loaded!.cash,
      openCount: loaded!.positions.length,
      closed: loaded!.closed,
    }).matches).toBe(true);
  });

  it("does not close a position when the saved quote is stale", () => {
    const now = 1_800_001_000_000;
    const next = run(now, "long", ["long"]);
    const market = next.markets.BTCUSDT!;
    tickArena(next, now + 10_000, [{ ...market, bid: 1, ask: 1.01, receivedAt: now - 10_000 }], null);
    expect(next.positions).toHaveLength(1);
    expect(next.closed).toHaveLength(0);
    expect(next.protectionNote).toContain("자동 청산을 실행하지 않았습니다");
    expect(next.quotes.BTCUSDT?.connection).toBe("virtual");
    const live = createArenaSession({ ownerUserId: "step19", mode: "live_paper", now: now + 20_000, symbols: ["BTCUSDT"], practice: newPracticeContext("live_paper") });
    const liveMarket = { ...market, source: "binance-public" as const, receivedAt: now + 20_000 };
    tickArena(live, now + 20_000, [liveMarket], null);
    expect(enterArena(live, { side: "long", now: now + 20_000, actionId: "public-entry" }).ok).toBe(true);
    tickArena(live, now + 30_000, [{ ...liveMarket, source: "binance-public", bid: 1, ask: 1.01, receivedAt: now + 30_000 - 10_000 }], null);
    expect(live.positions).toHaveLength(1);
    expect(live.closed).toHaveLength(0);
    expect(live.quotes.BTCUSDT?.connection).toBe("stale");
  });

  it("schedules one reconnect after the lab socket drop", () => {
    const sockets: Array<{ onclose: (() => void) | null; close: () => void }> = [];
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
    const before = arenaMarketHubDebug();
    dropArenaMarketSocketsForLab();
    dropArenaMarketSocketsForLab();
    expect(arenaMarketHubDebug().openedPublic).toBe(before.openedPublic);
    expect(arenaMarketHubDebug().openedMarket).toBe(before.openedMarket);
    expect(arenaMarketHubDebug().publicTimer).toBe(true);
    expect(sockets.length).toBe(2);
  });

  it("keeps the four effect levels in stored settings", () => {
    for (const level of ["off", "minimal", "normal", "rich"] as const) {
      const settings = effectsForLevel(level, 0.4);
      const restored = parseEffectSettings(JSON.stringify(settings));
      expect(restored.level).toBe(level);
      expect(restored.sound).toBe(settings.sound);
      expect(restored.haptic).toBe(settings.haptic);
    }
    const changed = configureArena(session(1), { trailGapPct: 0.35, leverage: 2 });
    expect(changed.ok).toBe(true);
  });
});

function readFileSyncHash(): Buffer {
  return fs.readFileSync("src/lib/rextora/scalpArena/judgment.ts");
}
