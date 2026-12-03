import { describe, expect, it } from "vitest";
import { buildFixtureMarkets } from "../src/lib/rextora/scalpArena/fixtures";
import {
  createArenaSession,
  enterArena,
  tickArena,
  updateProtection,
} from "../src/lib/rextora/scalpArena/sessionEngine";

function session(now: number) {
  const created = createArenaSession({ ownerUserId: "trail-user", mode: "virtual", now });
  created.fixture = "long";
  return created;
}

describe("trailing stop activation", () => {
  it("keeps fixed stop when price moves against before activation", () => {
    const now = 1_702_000_000_000;
    const current = session(now);
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    tickArena(current, now, [entry], null);
    expect(enterArena(current, { side: "long", actionId: "a", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const position = current.positions[0]!;
    const initialSl = position.slPrice;
    const crash = buildFixtureMarkets("stop", ["BTCUSDT"], now + 1000)[0]!;
    tickArena(current, now + 1000, [crash], null);
    expect(current.positions).toHaveLength(0);
    expect(current.closed[0]?.reason).toBe("stop_loss");
    expect(current.closed[0]?.exitPrice).toBe(90);
    expect(position.trailActivationArmed).toBeFalsy();
    expect(initialSl).toBeGreaterThan(90);
  });

  it("arms trailing only after profit threshold and exits on retrace", () => {
    const now = 1_702_000_100_000;
    const current = session(now);
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    tickArena(current, now, [entry], null);
    expect(enterArena(current, { side: "long", actionId: "b", now, symbol: "BTCUSDT" }).ok).toBe(true);
    updateProtection(current, { positionId: current.positions[0]!.id, tpPrice: 1000 });
    const ran = buildFixtureMarkets("trail", ["BTCUSDT"], now + 500)[0]!;
    tickArena(current, now + 500, [ran], null);
    expect(current.positions[0]?.trailActivationArmed).toBe(true);
    const pull = { ...ran, bid: 101.8, ask: 101.84, last: 101.82, receivedAt: now + 600 };
    tickArena(current, now + 600, [pull], null);
    expect(current.closed[0]?.reason).toBe("trail");
    expect(current.closed[0]?.exitPrice).toBe(101.8);
  });

  it("uses immediate trailing when activation is zero and price is in profit", () => {
    const now = 1_702_000_200_000;
    const current = session(now);
    current.trailActivationPct = 0;
    current.trailGapPct = 0.5;
    const entry = buildFixtureMarkets("long", ["BTCUSDT"], now)[0]!;
    tickArena(current, now, [entry], null);
    expect(enterArena(current, { side: "long", actionId: "c", now, symbol: "BTCUSDT" }).ok).toBe(true);
    const position = current.positions[0]!;
    position.trailActivationPct = 0;
    updateProtection(current, { positionId: position.id, tpPrice: 1000, slPrice: 95 });
    const slight = { ...entry, bid: 100.5, ask: 100.52, last: 100.51, receivedAt: now + 100 };
    tickArena(current, now + 100, [slight], null);
    expect(current.positions[0]?.trailActivationArmed).toBe(true);
  });
});