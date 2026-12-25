import { expect, it, vi } from "vitest";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import { assessArenaEntry, closeArena, createArenaSession, endArena, enterArena, tickArena, viewArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { buildScenarioMarkets, buildVirtualMarkets } from "../src/lib/rextora/scalpArena/virtualMarket";

const t = Date.UTC(2026, 11, 3, 12);
const from = t - 5 * 60 * 60_000;
const btc = "BTCUSDT";
const fresh = () => createArenaSession({ ownerUserId: "step27a-fixture", mode: "virtual", now: from, symbols: [btc], practice: newPracticeContext("virtual") });

it.each(["long", "short"] as const)("rejects incompatible quote paths across %s execution and keeps the position", (side) => {
  const session = fresh();
  tickArena(session, t, null, null);
  const entered = enterArena(session, { side, now: t, actionId: "enter" });
  expect(entered.ok).toBe(true);
  expect(session.positions[0]!.entryPrice).toBeGreaterThan(65_000);
  const legacy = buildVirtualMarkets([btc], t + 40, session.virtualSeed)[0]!;
  expect(legacy.last).toBeLessThan(60_020);
  const previous = structuredClone(session);
  const previouslyVulnerable = structuredClone(session);
  delete previouslyVulnerable.practice;
  tickArena(previouslyVulnerable, t + 40, [legacy], null);
  expect(previouslyVulnerable.closed[0]?.reason).toBe(side === "long" ? "stop_loss" : "take_profit");
  tickArena(session, t + 40, [legacy], null);
  expect(session.positions[0]?.id).toBe(entered.positionId);
  expect(session.closed).toHaveLength(0);
  expect(session.cash).toBe(previous.cash);
  expect(session.protectionNote).toContain("자동 청산을 실행하지 않았습니다");
  const restored = structuredClone(session);
  restored.markets[btc] = legacy; // a mismatched snapshot written by an old runtime
  expect(viewArena(restored,t+40).openPositions[0]?.mark).toBeNull();
  expect(viewArena(restored,t+40).closeBlocks?.[entered.positionId!]).toContain("시세 경로");
  expect(closeArena(restored,{now:t+40,positionId:entered.positionId,actionId:"foreign"}).ok).toBe(false);
  expect(endArena(restored,t+40).status).toBe("running");
  tickArena(restored,t+1000,null,null);
  expect(restored.markets[btc]?.syntheticGeneration).toBe(previous.markets[btc]?.syntheticGeneration);
  expect(restored.positions).toHaveLength(1);
  const result = closeArena(restored,{ now:t+1000,positionId:entered.positionId,actionId:"correct" });
  expect(result.ok).toBe(true);
  expect(closeArena(restored,{ now:t+1000,positionId:entered.positionId,actionId:"correct" })).toEqual(result);
  expect(restored.closed).toHaveLength(1);
});

it("rejects a scenario snapshot from another seed and rejects an untagged snapshot on restore", () => {
  const session = fresh();
  const wrong = buildScenarioMarkets([btc],t,session.virtualSeed+1,"mixed",from)[0]!;
  tickArena(session,t,[wrong],null);
  expect(session.markets).toEqual({});
  expect(assessArenaEntry(session,{side:"long",now:t})).toMatchObject({ok:false,category:"technical"});
  const legacy = buildVirtualMarkets([btc],t,session.virtualSeed)[0]!;
  session.markets[btc] = legacy;
  expect(assessArenaEntry(session,{side:"long",now:t})).toMatchObject({ok:false,category:"technical",message:expect.stringContaining("시세 경로")});
});

it.each(["long", "short"] as const)("holds %s on an unchanged valid quote and independently reconciles a 1%% margin stop", (side) => {
  const session = fresh();
  const fixture = buildFixtureMarkets("long",[btc],t)[0]!;
  const bid = side === "long" ? 59_999 : 60_000;
  const ask = bid + 1;
  const market = { ...fixture, bid, ask, last:(bid+ask)/2 };
  tickArena(session,t,[market],null);
  expect(enterArena(session,{side,now:t,actionId:"same-entry"}).ok).toBe(true);
  expect(enterArena(session,{side,now:t,actionId:"same-entry"}).ok).toBe(true);
  expect(session.positions).toHaveLength(1);
  expect(session.positions[0]).toMatchObject({ entryPrice:60000, notional:200, entryFee:.08, initialSlPrice:side==="long"?59700:60300 });
  tickArena(session,t+1000,[{...market,receivedAt:t+1000}],null);
  expect(session.closed).toHaveLength(0);
  const exit = side === "long" ? { bid:59_700,ask:59_701 } : { bid:60_299,ask:60_300 };
  tickArena(session,t+2000,[{...market,...exit,last:(exit.bid+exit.ask)/2,receivedAt:t+2000}],null);
  const expectedExitFee = side === "long" ? 0.0796 : 0.0804;
  const expectedNetPnl = Math.round((-1 - 0.08 - expectedExitFee) * 1e8) / 1e8;
  const expectedCash = Math.round((10_000 + expectedNetPnl) * 1e8) / 1e8;
  expect(session.closed[0]).toMatchObject({ reason:"stop_loss", grossPnl:-1, entryFee:.08, exitFee:expectedExitFee, netPnl:expectedNetPnl, funding:0 });
  expect(session.cash).toBe(expectedCash);
  expect(session.closed).toHaveLength(1);
});

it("shares the write fence between two module instances", async () => {
  vi.resetModules();
  const first = await import("../src/lib/rextora/scalpArena/store");
  vi.resetModules();
  const second = await import("../src/lib/rextora/scalpArena/store");
  const order: string[] = [];
  let release!: () => void;
  const gate = new Promise<void>((resolve) => { release = resolve; });
  const a = first.withArenaUserLock("step27a-unit", async () => { order.push("first"); await gate; order.push("released"); });
  const b = second.withArenaUserLock("step27a-unit", async () => { order.push("second"); });
  await Promise.resolve();
  expect(order).toEqual(["first"]);
  release(); await Promise.all([a,b]);
  expect(order).toEqual(["first","released","second"]);
});

it("reuses the supervisor timer and updates its callback across module reloads", async () => {
  const scope = globalThis as typeof globalThis & { __rextoraArenaSupervisor?: unknown };
  const previous = scope.__rextoraArenaSupervisor;
  delete scope.__rextoraArenaSupervisor;
  vi.stubEnv("VITEST", undefined);
  vi.stubEnv("NODE_ENV", "production");
  vi.stubEnv("REXTORA_ARENA_SUPERVISOR", "1");
  vi.useFakeTimers();
  try {
    vi.resetModules();
    const first = await import("../src/lib/rextora/scalpArena/supervisor");
    first.startArenaSupervisor();
    expect(scope.__rextoraArenaSupervisor).toMatchObject({ run: first.runArenaMaintenanceOnce });
    const state = scope.__rextoraArenaSupervisor;
    vi.resetModules();
    const second = await import("../src/lib/rextora/scalpArena/supervisor");
    expect(second.runArenaMaintenanceOnce).not.toBe(first.runArenaMaintenanceOnce);
    second.startArenaSupervisor();
    expect(scope.__rextoraArenaSupervisor).toBe(state);
    expect(state).toMatchObject({ run: second.runArenaMaintenanceOnce });
    expect(vi.getTimerCount()).toBe(1);
    // Do not advance the timer: this test must never open the default data store.
  } finally {
    vi.clearAllTimers();
    vi.useRealTimers();
    vi.unstubAllEnvs();
    if (previous === undefined) delete scope.__rextoraArenaSupervisor;
    else scope.__rextoraArenaSupervisor = previous;
  }
});
