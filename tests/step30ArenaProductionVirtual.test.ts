import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { GENERIC_SEARCH_BASELINE_PARAMS } from "../src/lib/rextora/strategy/safeV44Params";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { bindProductionVirtualStrategy, evaluateArenaSavedStrategy, productionVirtualStrategyEligibility } from "../src/lib/rextora/scalpArena/savedStrategy";
import { closeArena, createArenaSession, enterArena, tickArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { readArenaSession, withArenaUserLock, writeArenaSession } from "../src/lib/rextora/scalpArena/store";
import type { SymbolMarket } from "../src/lib/rextora/scalpArena/types";

const now = 1_800_000_000_000;
const params = { ...GENERIC_SEARCH_BASELINE_PARAMS, ema_fast: 5, ema_mid: 10, ema_slow: 20, slope_lookback: 10 };
let root: string;
let strategy: ReturnType<typeof createStrategy>;

function quote(side: "long" | "short"): SymbolMarket {
  const sign = side === "long" ? 1 : -1;
  const candles = Array.from({ length: 30 }, (_, i) => {
    const close = 100 + sign * (i >= 28 ? 0.5 : i % 2 ? 0.02 : -0.02);
    return { time: now - (29 - i) * 60_000, open: close - sign * 0.01, high: close + 0.15,
      low: close - 0.15, close, volume: i === 28 ? 250 : 100, takerBuy: 50 };
  });
  const last = 100 + sign * 0.5;
  return { symbol: "BTCUSDT", last, bid: last - 0.005, ask: last + 0.005, bidQty: 100, askQty: 100,
    candles, fundingRate: null, markPrice: last, indexPrice: last, openInterest: null,
    bookValid: true, bookIssue: null, receivedAt: now, source: "binance-public" };
}

function binding() {
  return bindProductionVirtualStrategy(strategy, "owner", { id: strategy.id, paramsHash: strategy.paramsHash,
    symbol: "BTCUSDT", strategyHash: strategy.strategyHash, version: strategy.version });
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step30-test-"));
  vi.stubEnv("REXTORA_DATA_DIR", root);
  vi.stubEnv("REXTORA_STRATEGIES_DIR", path.join(root, "strategies"));
  vi.stubEnv("REXTORA_ISOLATED_RUNTIME", "1");
  vi.stubEnv("REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS", "1");
  vi.stubEnv("REXTORA_ARENA_FIXTURES", "0");
  strategy = createStrategy({ ownerUserId: "owner", name: "격리 운영 유사 SAFE", timeframe: "1m", strategyType: "safe_params", params });
});
afterEach(() => { vi.unstubAllEnvs(); fs.rmSync(root, { recursive: true, force: true }); });

describe("STEP 30 production virtual boundary (isolated data only)", () => {
  it("requires exact owner, version, full hash and supported definition", () => {
    const request = { id: strategy.id, paramsHash: strategy.paramsHash, symbol: "BTCUSDT", strategyHash: strategy.strategyHash, version: strategy.version };
    expect(productionVirtualStrategyEligibility(strategy, "owner").ok).toBe(true);
    expect(() => bindProductionVirtualStrategy(strategy, "other", request)).toThrow();
    expect(() => bindProductionVirtualStrategy(strategy, "owner", { ...request, strategyHash: "bad" })).toThrow();
    expect(() => bindProductionVirtualStrategy(strategy, "owner", { ...request, paramsHash: "bad" })).toThrow();
    expect(productionVirtualStrategyEligibility({ ...strategy, timeframe: "15m" }, "owner").ok).toBe(false);
    expect(productionVirtualStrategyEligibility({ ...strategy, strategyType: "condition_builder" }, "owner").ok).toBe(false);
    expect(() => createArenaSession({ ownerUserId: "other", mode: "virtual", now, productionVirtual: true, savedStrategy: binding() })).toThrow();
    expect(() => createArenaSession({ ownerUserId: "owner", mode: "live_paper", now, productionVirtual: true, savedStrategy: binding() })).toThrow();
  });

  it.each(["long", "short"] as const)("runs only public-price virtual %s with attribution and idempotent settlement", (side) => {
    const savedStrategy = binding();
    const session = createArenaSession({ ownerUserId: "owner", mode: "virtual", now, productionVirtual: true, symbols: ["BTCUSDT"], savedStrategy });
    const market = quote(side);
    expect(evaluateArenaSavedStrategy({ binding: savedStrategy, market, now, balance: session.cash, drawdown: 0, feeRate: session.fee.rate })?.side).toBe(side);
    tickArena(session, now, [market], null);
    expect(session.positions).toHaveLength(1);
    const position = session.positions[0]!;
    expect(position.savedStrategy?.paramsHash).toBe(strategy.paramsHash);
    expect(enterArena(session, { side, now, actionId: "manual" }).ok).toBe(false);
    tickArena(session, now, [market], null);
    expect(session.positions).toHaveLength(1);
    writeArenaSession(session);
    const restored = readArenaSession("owner", "virtual")!;
    expect(restored.virtualMarketSource).toBe("binance-public");
    expect(closeArena(restored, { positionId: position.id, actionId: "close", now }).ok).toBe(true);
    closeArena(restored, { positionId: position.id, actionId: "close", now });
    expect(restored.closed).toHaveLength(1);
    expect(restored.closed[0]?.savedStrategy?.id).toBe(strategy.id);
  });

  it("never substitutes synthetic prices, stale candles, or bypassed risk", () => {
    const savedStrategy = binding();
    const session = createArenaSession({ ownerUserId: "owner", mode: "virtual", now, productionVirtual: true, symbols: ["BTCUSDT"], savedStrategy });
    tickArena(session, now, null, "feed unavailable");
    expect(session.positions).toHaveLength(0);
    expect(Object.keys(session.markets)).toHaveLength(0);
    tickArena(session, now, [{ ...quote("long"), source: "virtual" }], null);
    expect(session.positions).toHaveLength(0);
    const stale = quote("long"); stale.candles.pop(); stale.candles.pop();
    tickArena(session, now, [stale], null);
    expect(session.positions).toHaveLength(0);
    const gap = quote("long"); gap.candles.splice(10, 1);
    tickArena(session, now, [gap], null);
    expect(session.positions).toHaveLength(0);
    session.risk.entriesPaused = true;
    tickArena(session, now, [quote("long")], null);
    expect(session.positions).toHaveLength(0);
  });

  it("serializes asynchronous owner transactions and fails closed on an invalid lease", async () => {
    const order: string[] = [];
    await Promise.all([
      withArenaUserLock("owner", async () => { order.push("a-start"); await new Promise((r) => setTimeout(r, 40)); order.push("a-end"); }),
      withArenaUserLock("owner", async () => { order.push("b-start"); }),
    ]);
    expect(order).toEqual(["a-start", "a-end", "b-start"]);
    const lease = path.join(root, "scalp-arena", "owner", ".arena-session-lease.json");
    fs.writeFileSync(lease, "invalid");
    await expect(withArenaUserLock("owner", async () => "unsafe")).rejects.toThrow();
    expect(fs.readFileSync(lease, "utf8")).toBe("invalid");
  });

  it("serializes two independent processes sharing the owner store", async () => {
    const program = `
      import { createServer } from 'vite';
      const server = await createServer({ configFile: false, cacheDir: process.env.REXTORA_DATA_DIR + '/vite-cache', server: { middlewareMode: true }, appType: 'custom' });
      try {
        const { withArenaUserLock } = await server.ssrLoadModule('/src/lib/rextora/scalpArena/store.ts');
        await withArenaUserLock('owner', async () => {
          process.stdout.write('LEASE_READY\\n');
          await new Promise(resolve => process.stdin.once('data', resolve));
        });
      } finally { await server.close(); }
    `;
    const child = spawn(process.execPath, ["--input-type=module", "-e", program], { stdio: ["pipe", "pipe", "pipe"] });
    const exited = once(child, "exit");
    let stderr = "";
    child.stderr.on("data", (chunk: Buffer) => { stderr += chunk.toString(); });
    try {
      const ready = new Promise<void>((resolve, reject) => {
        let output = "";
        child.stdout.on("data", (chunk: Buffer) => { output += chunk.toString(); if (output.includes("LEASE_READY")) resolve(); });
        child.once("exit", () => reject(new Error(`child exited before lease: ${stderr}`)));
      });
      await ready;
      let entered = false;
      const pending = withArenaUserLock("owner", async () => { entered = true; });
      await new Promise((resolve) => setTimeout(resolve, 80));
      expect(entered).toBe(false);
      child.stdin.end("release");
      await pending;
      expect(entered).toBe(true);
      expect((await exited)[0], stderr).toBe(0);
    } finally {
      if (child.exitCode === null) child.kill();
    }
  }, 20_000);
});
