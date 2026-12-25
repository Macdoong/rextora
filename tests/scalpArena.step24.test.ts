import { describe, expect, it } from "vitest";
import { ARENA_STALE_MS } from "../src/lib/rextora/scalpArena/constants";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import { judgeSymbol } from "../src/lib/rextora/scalpArena/judgment";
import { ALL_ARENA_PRACTICE, matchesArenaPractice, newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import { assessArenaEntry, closeArena, createArenaSession, endArena, enterArena, skipArena, tickArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import type { ArenaFixture, ArenaGameplayMode, ArenaMode, ArenaSession, ArenaSyntheticScenario, CloseReason, SymbolMarket } from "../src/lib/rextora/scalpArena/types";
import { arenaSyntheticRegime, buildScenarioMarkets, buildVirtualMarkets } from "../src/lib/rextora/scalpArena/virtualMarket";

const now = Date.UTC(2026, 10, 30, 11, 19);
const symbol = "BTCUSDT";
const regimes: ArenaSyntheticScenario[] = ["mixed", "uptrend", "downtrend", "range", "expansion", "reversal"];
const newSession = (mode: ArenaMode, gameplayMode?: ArenaGameplayMode) => createArenaSession({
  ownerUserId: "step24-unit", mode, now, symbols: [symbol], practice: newPracticeContext(mode, gameplayMode),
});
const neutral = (mode: ArenaMode): SymbolMarket => ({
  ...buildVirtualMarkets([symbol], now, 23)[0]!,
  source: mode === "live_paper" ? "binance-public" : "fixture",
});
const allow = (session: ArenaSession, at = now) => assessArenaEntry(session, { side: "long", now: at });

describe("STEP 24 Arena gameplay policy", () => {
  it.each(["virtual", "live_paper"] as const)("keeps manual choice independent of observation on %s", (mode) => {
    const market = neutral(mode);
    for (const side of ["long", "short"] as const) {
      const manual = newSession(mode, "free_manual");
      const conditioned = newSession(mode, "condition_based");
      expect(judgeSymbol(market, now, manual.fee.rate).direction).toBe("wait");
      tickArena(manual, now, [market], null);
      tickArena(conditioned, now, [market], null);
      expect(enterArena(manual, { side, actionId: "manual", now }).ok).toBe(true);
      expect(manual.positions[0]?.entryPrice).toBe(side === "long" ? market.ask : market.bid);
      expect(manual.positions[0]?.entryObservation?.direction).toBe("wait");
      expect(enterArena(conditioned, { side, actionId: "condition", now }).ok).toBe(false);
      expect(conditioned.positions).toHaveLength(0);
    }
  });

  it("defaults only new synthetic practice to free manual and preserves byte-level legacy classification", () => {
    expect(newPracticeContext("virtual")).toEqual({ marketSource: "virtual", gameplayMode: "free_manual", syntheticScenario: "mixed" });
    expect(newPracticeContext("live_paper")).toEqual({ marketSource: "live_paper", gameplayMode: "condition_based", syntheticScenario: null });
    const legacy = createArenaSession({ ownerUserId: "legacy", mode: "virtual", now, symbols: [symbol] });
    tickArena(legacy, now, null, null);
    expect(legacy.practice).toBeUndefined();
    expect(legacy.markets[symbol]).toEqual(buildVirtualMarkets([symbol], now, legacy.virtualSeed)[0]);
    expect(allow(legacy)).toMatchObject({ ok: false, category: "observation" });
    expect(matchesArenaPractice(legacy.mode, legacy.practice, { ...ALL_ARENA_PRACTICE, gameplay: "legacy" })).toBe(true);
    expect(matchesArenaPractice(legacy.mode, legacy.practice, { ...ALL_ARENA_PRACTICE, gameplay: "condition_based" })).toBe(false);
  });

  it.each(["free_manual", "condition_based"] as const)("enforces executable quotes and safety gates in %s", (policy) => {
    const make = () => {
      const session = newSession("virtual", policy);
      tickArena(session, now, buildFixtureMarkets("long", [symbol], now), null);
      return session;
    };
    expect(allow(make()).ok).toBe(true);
    expect(allow(make(), now + ARENA_STALE_MS + 1)).toMatchObject({ ok: false, category: "technical" });
    for (const mutate of [
      (market: SymbolMarket) => { market.bookValid = false; },
      (market: SymbolMarket) => { market.ask = market.bid; },
      (market: SymbolMarket) => { market.last = Number.POSITIVE_INFINITY; },
      (market: SymbolMarket) => { market.ask = market.bid * 1.002; },
    ]) {
      const session = make();
      mutate(session.markets[symbol]!);
      expect(allow(session)).toMatchObject({ ok: false, category: "technical" });
    }
    for (const mutate of [
      (session: ArenaSession) => { session.cash = session.orderMargin; },
      (session: ArenaSession) => { session.risk.maxMarginUsdt = 1; },
      (session: ArenaSession) => { session.risk.maxExposureUsdt = 1; },
      (session: ArenaSession) => { session.risk.maxLeverage = 1; },
      (session: ArenaSession) => { session.risk.maxLossPerTradeUsdt = .01; },
      (session: ArenaSession) => { session.maxDrawdownPct = session.risk.maxDrawdownPct; },
      (session: ArenaSession) => { session.risk.dailyLossLimitUsdt = 0; },
    ]) {
      const session = make();
      mutate(session);
      expect(allow(session)).toMatchObject({ ok: false, category: "account" });
    }
    const session = make();
    session.risk.entriesPaused = true;
    expect(allow(session)).toMatchObject({ ok: false, category: "session" });
    session.risk.entriesPaused = false;
    expect(enterArena(session, { side: "long", actionId: "enter-once", now }).ok).toBe(true);
    const cash = session.cash;
    expect(enterArena(session, { side: "long", actionId: "enter-once", now }).ok).toBe(true);
    expect(session.cash).toBe(cash);
    expect(allow(session)).toMatchObject({ ok: false, category: "position" });
    session.risk.maxPositions = 2;
    expect(allow(session)).toMatchObject({ ok: false, category: "position", message: "같은 종목을 중복으로 보유하지 않습니다." });
    expect(closeArena(session, { all: true, actionId: "stale-close", now: now + ARENA_STALE_MS + 1 }).ok).toBe(false);
    expect(endArena(session, now + ARENA_STALE_MS + 1).status).toBe("running");
    expect(session.closed).toHaveLength(0);
    expect(closeArena(session, { all: true, actionId: "fresh-close", now }).ok).toBe(true);
    expect(closeArena(session, { all: true, actionId: "fresh-close", now }).ok).toBe(true);
    expect(session.closed).toHaveLength(1);
    const closedTrade = session.closed[0]!;
    const expectedCloseFee = Math.round(((closedTrade.notional ?? closedTrade.margin * closedTrade.leverage) / closedTrade.entryPrice) * closedTrade.exitPrice * 0.0004 * 1e8) / 1e8;
    expect(closedTrade).toMatchObject({ entryFee: .08, exitFee: expectedCloseFee, practice: session.practice });
    expect(endArena(session, now).status).toBe("ended");
    expect(allow(session)).toMatchObject({ ok: false, category: "session" });
    expect(matchesArenaPractice(session.mode, session.closed[0]?.practice, { source: "virtual", gameplay: policy, scenario: "mixed" })).toBe(true);
    expect(matchesArenaPractice(session.mode, session.practice, { source: "live_paper", gameplay: "all", scenario: "all" })).toBe(false);
  });

  it("does not invent or duplicate skipped opportunities", () => {
    for (const policy of ["free_manual", "condition_based"] as const) {
      const session = newSession("virtual", policy);
      tickArena(session, now, buildFixtureMarkets("long", [symbol], now), null);
      const id = session.opportunities[0]!.id;
      expect(skipArena(session, { opportunityId: "not-a-real-opportunity", actionId: "bad", now }).ok).toBe(false);
      expect(skipArena(session, { opportunityId: id, actionId: "first", now }).ok).toBe(policy === "condition_based");
      expect(skipArena(session, { opportunityId: id, actionId: "second", now }).ok).toBe(policy === "condition_based");
      expect(session.skips).toHaveLength(policy === "condition_based" ? 1 : 0);
      expect(session.closed).toHaveLength(0);
      expect(session.cash).toBe(session.startingBalance);
    }
  });

  it("replays successful opens and closes beyond the rolling response window after serialization", () => {
    const session = newSession("virtual", "free_manual");
    tickArena(session, now, [neutral("virtual")], null);
    expect(enterArena(session, { side: "long", actionId: "first-entry", now }).ok).toBe(true);
    expect(closeArena(session, { all: true, actionId: "first-close", now }).ok).toBe(true);
    for (let i = 0; i < 50; i++) closeArena(session, { all: true, actionId: `missing-${i}`, now });
    expect(session.actionIds).not.toContain("first-entry");
    expect(session.actionIds).not.toContain("first-close");
    const restored = JSON.parse(JSON.stringify(session)) as ArenaSession;
    expect(enterArena(restored, { side: "long", actionId: "first-entry", now }).positionId).toBe("arena_pos_1");
    expect(restored.positions).toHaveLength(0);
    expect(enterArena(restored, { side: "short", actionId: "second-entry", now }).ok).toBe(true);
    expect(closeArena(restored, { all: true, actionId: "first-close", now }).ok).toBe(true);
    expect(restored.positions).toHaveLength(1);
    expect(restored.closed).toHaveLength(1);
  });

  it("does not replace disconnected public market data with synthetic data", () => {
    const session = newSession("live_paper", "free_manual");
    tickArena(session, now, [neutral("virtual")], null);
    expect(allow(session)).toMatchObject({ ok: false, category: "technical" });
    tickArena(session, now, [neutral("live_paper")], null);
    expect(allow(session).ok).toBe(true);
    tickArena(session, now + 500, null, "disconnected");
    expect(allow(session, now + 500)).toMatchObject({ ok: false, category: "technical" });
    expect(session.markets).toEqual({});
  });

  it.each(["free_manual", "condition_based"] as const)("runs all four auto-protection paths through one engine in %s", (policy) => {
    const paths: Array<{ reason: CloseReason; states: ArenaFixture[] }> = [
      { reason: "take_profit", states: ["take_profit"] },
      { reason: "stop_loss", states: ["stop"] },
      { reason: "breakeven", states: ["breakeven", "breakeven_exit"] },
      { reason: "trail", states: ["trail_arm", "trail_exit"] },
    ];
    for (const { reason, states } of paths) {
      const session = newSession("virtual", policy);
      if (reason === "breakeven") session.trailActivationPct = 10;
      tickArena(session, now, buildFixtureMarkets("long", [symbol], now), null);
      expect(enterArena(session, { side: "long", actionId: "open", now }).ok).toBe(true);
      states.forEach((fixture, i) => {
        const moment = now + (i + 1) * 1000;
        tickArena(session, moment, buildFixtureMarkets(fixture, [symbol], moment), null);
      });
      expect(session.closed.map((trade) => trade.reason)).toEqual([reason]);
      const closedTrade = session.closed[0]!;
      const expectedCloseFee = Math.round(((closedTrade.notional ?? closedTrade.margin * closedTrade.leverage) / closedTrade.entryPrice) * closedTrade.exitPrice * 0.0004 * 1e8) / 1e8;
      expect(closedTrade.entryFee).toBe(.08);
      expect(closedTrade.exitFee).toBe(expectedCloseFee);
      const moment = now + 3000;
      tickArena(session, moment, buildFixtureMarkets(states.at(-1)!, [symbol], moment), null);
      expect(session.closed).toHaveLength(1);
    }
  });
});

describe("STEP 24 synthetic tape", () => {
  it.each(regimes)("%s remains causal, valid and reproducible", (scenario) => {
    const sample = (seconds: number, seed = 23) => buildScenarioMarkets([symbol, "XRPUSDT"], now + seconds * 1000, seed, scenario, now);
    expect(sample(182)).toEqual(sample(182));
    expect(sample(182, 1)[0]?.last).not.toBe(sample(182)[0]?.last);
    for (const second of [0, 1, 58, 59, 60, 178, 179, 180, 181, 359, 360, 600]) {
      for (const market of sample(second)) {
        expect(market.bookValid && market.bid > 0 && market.ask > market.bid).toBe(true);
        expect(market.last).toBe(market.candles.at(-1)?.close);
        expect(market.candles.every((bar, i, bars) => bar.time <= now + second * 1000 &&
          (i === 0 || bar.time - bars[i - 1]!.time === 60_000) &&
          [bar.open, bar.high, bar.low, bar.close, bar.volume, bar.takerBuy].every(Number.isFinite) &&
          bar.low > 0 && bar.low <= Math.min(bar.open, bar.close) && bar.high >= Math.max(bar.open, bar.close) &&
          bar.takerBuy >= 0 && bar.takerBuy <= bar.volume)).toBe(true);
      }
    }
    const partial = sample(1)[0]!.candles.at(-1)!;
    const later = sample(58)[0]!.candles.at(-1)!;
    expect(partial.volume).toBeLessThan(later.volume);
    expect(sample(59)[0]!.candles.at(-1)).toEqual(sample(60)[0]!.candles.at(-2));
    expect(Math.abs(sample(180)[0]!.last / sample(179)[0]!.last - 1)).toBeLessThan(.003);
  });

  it("changes mixed and reversal regimes without making the price path depend on positions", () => {
    expect(arenaSyntheticRegime("reversal", 179)).toBe("uptrend");
    expect(arenaSyntheticRegime("reversal", 180)).toBe("downtrend");
    expect(new Set(Array.from({ length: 6 }, (_, i) => arenaSyntheticRegime("mixed", i * 180))).size).toBe(4);
    const active = newSession("virtual", "free_manual");
    const passive = newSession("virtual", "condition_based");
    tickArena(active, now, null, null);
    tickArena(passive, now, null, null);
    expect(enterArena(active, { side: "long", actionId: "entry", now }).ok).toBe(true);
    for (const second of [1, 10, 30, 60, 180, 360]) {
      const at = now + second * 1_000;
      tickArena(active, at, null, null);
      tickArena(passive, at, null, null);
      expect(active.markets).toEqual(passive.markets);
      if (second === 10) closeArena(active, { all: true, actionId: "close", now: at });
    }
  });
});
