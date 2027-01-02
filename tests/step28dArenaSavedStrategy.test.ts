import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GENERIC_SEARCH_BASELINE_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import { arenaSavedStrategyEligibility, bindArenaSavedStrategy, evaluateArenaSavedStrategy } from "../src/lib/rextora/scalpArena/savedStrategy";
import { closeArena, createArenaSession, enterArena, tickArena, updateProtection, viewArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { readArenaSession, writeArenaSession } from "../src/lib/rextora/scalpArena/store";
import type { SymbolMarket } from "../src/lib/rextora/scalpArena/types";

const now = 1_800_000_000_000;
const params = { ...GENERIC_SEARCH_BASELINE_PARAMS, ema_fast: 5, ema_mid: 10, ema_slow: 20, slope_lookback: 10 };
let root: string;
let strategy: ReturnType<typeof createStrategy>;

function market(side: "long" | "short", at = now): SymbolMarket {
  const sign = side === "long" ? 1 : -1;
  const candles = Array.from({ length: 30 }, (_, i) => {
    const close = 100 + sign * (i === 28 ? 0.5 : i === 29 ? 0.5 : (i % 2 ? 0.02 : -0.02));
    return { time: Math.floor(at / 60_000) * 60_000 - (29 - i) * 60_000,
      open: close - sign * 0.01, high: close + 0.15, low: close - 0.15, close,
      volume: i === 28 ? 250 : 100, takerBuy: 50 };
  });
  const last = 100 + sign * 0.5;
  return { symbol: "BTCUSDT", last, bid: last - 0.005, ask: last + 0.005, bidQty: 100, askQty: 100,
    candles, fundingRate: null, markPrice: last, indexPrice: last, openInterest: null,
    bookValid: true, bookIssue: null, receivedAt: at, source: "fixture" };
}

function binding() {
  return bindArenaSavedStrategy(strategy, "owner", { id: strategy.id, paramsHash: strategy.paramsHash, symbol: "BTCUSDT" });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step28d-"));
  vi.stubEnv("REXTORA_DATA_DIR", root);
  vi.stubEnv("REXTORA_STRATEGIES_DIR", path.join(root, "strategies"));
  vi.stubEnv("REXTORA_ISOLATED_RUNTIME", "1");
  vi.stubEnv("REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS", "1");
  vi.stubEnv("REXTORA_ARENA_FIXTURES", "1");
  strategy = createStrategy({ ownerUserId: "owner", name: "격리 SAFE", timeframe: "1m", strategyType: "safe_params", params });
});
afterEach(() => {
  vi.unstubAllEnvs();
  if (root) fs.rmSync(root, { recursive: true, force: true });
});

describe("STEP 28-D isolated saved strategy", () => {
  it("binds only complete owned supported identities without fallback", () => {
    expect(arenaSavedStrategyEligibility(strategy, "owner").ok).toBe(true);
    expect(binding().params).toEqual(params);
    expect(arenaSavedStrategyEligibility(strategy, "other").ok).toBe(false);
    expect(arenaSavedStrategyEligibility({ ...strategy, timeframe: "15m" }, "owner").ok).toBe(false);
    expect(arenaSavedStrategyEligibility({ ...strategy, strategyType: "condition_builder" }, "owner").ok).toBe(false);
    expect(arenaSavedStrategyEligibility({ ...strategy, paramsHash: "bad" }, "owner").ok).toBe(false);
    expect(arenaSavedStrategyEligibility({ ...strategy, description: "libraryCategory=archive" }, "owner").ok).toBe(false);
    expect(() => bindArenaSavedStrategy(strategy, "other", { id: strategy.id, paramsHash: strategy.paramsHash, symbol: "BTCUSDT" })).toThrow();
    expect(() => bindArenaSavedStrategy(strategy, "owner", { id: strategy.id, paramsHash: strategy.paramsHash, symbol: "UNKNOWN" })).toThrow();
    const modified = { ...params, ema_slow: 200 };
    expect(arenaSavedStrategyEligibility({ ...strategy, params: modified, paramsHash: computeParamsHash(modified) }, "owner").ok).toBe(false);
  });

  it.each(["long", "short"] as const)("executes and closes an actual %s signal through Arena, persisting attribution", (side) => {
    const savedStrategy = binding();
    const session = createArenaSession({ ownerUserId: "owner__lab", mode: "virtual", now, symbols: ["BTCUSDT"], savedStrategy });
    const quote = market(side);
    const plan = evaluateArenaSavedStrategy({ binding: savedStrategy, market: quote, now, balance: session.cash, drawdown: 0, feeRate: session.fee.rate });
    expect(plan?.side).toBe(side);
    tickArena(session, now, [quote], null);
    expect(session.positions).toHaveLength(1);
    const position = session.positions[0]!;
    expect(position.savedStrategy).toMatchObject({ id: strategy.id, paramsHash: strategy.paramsHash });
    expect(position.margin).toBe(plan!.risk.marginAmount);
    expect(position.slPrice).toBe(plan!.risk.stopLossPrice);
    expect(updateProtection(session, { positionId: position.id, slPrice: 1 }).ok).toBe(false);
    expect(position.slPrice).toBe(plan!.risk.stopLossPrice);
    position.savedTrailingDistance = 0.01;
    tickArena(session, now, [quote], null);
    expect(position.slPrice).toBe(plan!.risk.stopLossPrice);
    expect(viewArena(session, now).unrealized).toBeLessThan(0);
    tickArena(session, now, [quote], null);
    expect(session.positions).toHaveLength(1);
    expect(enterArena(session, { side, now, actionId: "manual" }).ok).toBe(false);
    writeArenaSession(session);
    const reloaded = readArenaSession("owner__lab", "virtual")!;
    expect(reloaded.savedStrategy?.params).toEqual(params);
    expect(reloaded.positions[0]?.savedStrategy).toEqual(position.savedStrategy);
    const price = position.entryPrice + (side === "long" ? 0.1 : -0.1);
    const exit = { ...quote, bid: price - 0.005, ask: price + 0.005, last: price };
    tickArena(reloaded, now, [exit], null);
    expect(closeArena(reloaded, { positionId: position.id, actionId: "close", now }).ok).toBe(true);
    expect(reloaded.positions).toHaveLength(0);
    expect(reloaded.closed).toHaveLength(1);
    expect(reloaded.closed[0]?.savedStrategy?.id).toBe(strategy.id);
    expect(reloaded.closed[0]?.netPnl).toBeCloseTo(reloaded.closed[0]!.grossPnl - reloaded.closed[0]!.entryFee - reloaded.closed[0]!.exitFee, 4);
    tickArena(reloaded, now, [exit], null);
    expect(reloaded.positions).toHaveLength(0);
  });

  it("enforces current risk and rejects non-isolated or Live bindings", () => {
    const savedStrategy = binding();
    expect(() => createArenaSession({ ownerUserId: "owner__lab", mode: "live_paper", now, savedStrategy })).toThrow();
    expect(() => createArenaSession({ ownerUserId: "other__lab", mode: "virtual", now, savedStrategy })).toThrow();
    const session = createArenaSession({ ownerUserId: "owner__lab", mode: "virtual", now, symbols: ["BTCUSDT"], savedStrategy });
    session.risk.entriesPaused = true;
    tickArena(session, now, [market("long")], null);
    expect(session.positions).toHaveLength(0);
    expect(session.closed).toHaveLength(0);
    vi.stubEnv("REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS", "0");
    expect(() => createArenaSession({ ownerUserId: "owner__lab", mode: "virtual", now, savedStrategy })).toThrow();
  });
});
