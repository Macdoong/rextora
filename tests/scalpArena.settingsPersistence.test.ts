import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { createArenaSession, enterArena, tickArena } from "../src/lib/rextora/scalpArena/sessionEngine";
import { defaultArenaTradeConfiguration } from "../src/lib/rextora/scalpArena/arenaSettings";
import { newPracticeContext } from "../src/lib/rextora/scalpArena/practice";
import { readArenaSettings, saveArenaSettingsDefaults } from "../src/lib/rextora/scalpArena/store";
import type { SymbolMarket } from "../src/lib/rextora/scalpArena/types";

let dataRoot: string | undefined;
let oldDataRoot: string | undefined;

function useIsolatedDataRoot() {
  oldDataRoot = process.env.REXTORA_DATA_DIR;
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-arena-settings-"));
  process.env.REXTORA_DATA_DIR = dataRoot;
}

afterEach(() => {
  vi.restoreAllMocks();
  if (dataRoot) fs.rmSync(dataRoot, { recursive: true, force: true });
  if (oldDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = oldDataRoot;
  dataRoot = undefined;
});

function livePaperMarket(now: number): SymbolMarket {
  return {
    symbol: "BTCUSDT", bid: 100, ask: 100.05, bidQty: 10, askQty: 10, last: 100.025,
    candles: [], fundingRate: null, markPrice: 100.025, markPriceAt: now, indexPrice: 100.025,
    openInterest: null, bookValid: true, bookIssue: null, receivedAt: now, source: "binance-public",
    fundingHistoryAvailable: true, fundingHistoryFetchedAt: now, fundingHistoryOldestAt: now,
    fundingSettlements: [], bookDepth: {
      bids: [[100, 10], [99.95, 10]], asks: [[100.05, 10], [100.1, 10]],
      receivedAt: now, eventAt: now, updateId: 10,
    },
  };
}

describe("Arena authoritative settings persistence", () => {
  it("saves versioned Paper defaults, reloads them, and applies them to the next simulated position", () => {
    useIsolatedDataRoot();
    const initial = readArenaSettings("owner-settings-test");
    expect(initial.defaults.live_paper.startingBalance).toBe(10_000);
    const saved = saveArenaSettingsDefaults({
      ownerUserId: "owner-settings-test",
      mode: "virtual",
      expectedRevision: 0,
      now: 1_700_000_000_000,
      patch: {
        startingBalance: 20_000,
        orderMargin: 200,
        leverage: 3,
        tpReturnPct: 2,
        slReturnPct: 1.25,
        risk: { maxMarginUsdt: 500, maxExposureUsdt: 500, maxLeverage: 5, maxLossPerTradeUsdt: 25, maxPositions: 1, dailyLossLimitUsdt: 200, maxDrawdownPct: 15, entriesPaused: false },
      },
    });
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") return;
    const reloaded = readArenaSettings("owner-settings-test");
    expect(reloaded.revision).toBe(1);
    expect(reloaded.defaults.virtual).toMatchObject({ startingBalance: 20_000, orderMargin: 200, leverage: 3, tpReturnPct: 2, slReturnPct: 1.25 });

    const now = 1_700_000_120_000;
    const session = createArenaSession({ ownerUserId: "owner-settings-test", mode: "virtual", now, configuration: reloaded.defaults.virtual });
    session.fixture = "long";
    tickArena(session, now, null, null);
    const quote = Object.values(session.quotes).find((item) => item.direction === "long");
    expect(quote).toBeTruthy();
    const result = enterArena(session, { side: "long", actionId: "settings-entry", now, symbol: quote!.symbol });
    expect(result.ok).toBe(true);
    expect(session.startingBalance).toBe(20_000);
    expect(session.positions[0]).toMatchObject({ notional: 600, margin: 200, leverage: 3, tpReturnPct: 2, slReturnPct: 1.25 });
  });

  it("applies persisted leverage, margin, and protection to a real-market Paper position", () => {
    useIsolatedDataRoot();
    const ownerUserId = "owner-paper-settings-test";
    const saved = saveArenaSettingsDefaults({
      ownerUserId, mode: "live_paper", expectedRevision: 0, now: 1_700_000_000_000,
      patch: { startingBalance: 20_000, orderMargin: 200, leverage: 3, tpReturnPct: 2, slReturnPct: 1.25 },
    });
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") return;
    const now = 1_700_000_120_000;
    const session = createArenaSession({
      ownerUserId, mode: "live_paper", now, symbols: ["BTCUSDT"],
      practice: newPracticeContext("live_paper", "free_manual"),
      configuration: readArenaSettings(ownerUserId).defaults.live_paper,
    });
    tickArena(session, now, [livePaperMarket(now)], null);
    const result = enterArena(session, { side: "long", actionId: "settings-paper-entry", now, symbol: "BTCUSDT" });
    expect(result.ok).toBe(true);
    expect(session.startingBalance).toBe(20_000);
    expect(session.positions[0]?.margin).toBeCloseTo(200, 0);
    expect(session.positions[0]).toMatchObject({ leverage: 3, tpReturnPct: 2, slReturnPct: 1.25 });
    expect(session.positions[0]?.notional).toBeCloseTo(600, 0);
    expect(session.paperOrders?.some((order) => order.side === "BUY" && order.executedQuantity > 0)).toBe(true);
  });

  it("preserves the accepted Paper example of 3x, 60 USDT margin, 180 USDT notional, and 500ms modeled latency", () => {
    useIsolatedDataRoot();
    const ownerUserId = "owner-paper-regression-example";
    const saved = saveArenaSettingsDefaults({ ownerUserId, mode: "live_paper", expectedRevision: 0, now: 1_700_000_000_000, patch: {
      startingBalance: 10_000, orderMargin: 60, leverage: 3, paperExecutionLatencyMs: 500,
    } });
    expect(saved.status).toBe("saved");
    if (saved.status !== "saved") return;
    const configuration = readArenaSettings(ownerUserId).defaults.live_paper;
    expect(configuration).toMatchObject({ startingBalance: 10_000, orderMargin: 60, leverage: 3, paperExecutionLatencyMs: 500 });
    expect(configuration.orderMargin * configuration.leverage).toBe(180);
  });

  it("rejects stale concurrent writes and invalid values without replacing saved settings", () => {
    useIsolatedDataRoot();
    const ownerUserId = "owner-settings-test";
    const first = saveArenaSettingsDefaults({ ownerUserId, mode: "live_paper", expectedRevision: 0, now: 1_700_000_000_000, patch: { orderMargin: 120 } });
    expect(first.status).toBe("saved");
    const stale = saveArenaSettingsDefaults({ ownerUserId, mode: "live_paper", expectedRevision: 0, now: 1_700_000_000_001, patch: { orderMargin: 240 } });
    expect(stale.status).toBe("conflict");
    const invalid = saveArenaSettingsDefaults({ ownerUserId, mode: "live_paper", expectedRevision: 1, now: 1_700_000_000_002, patch: { leverage: 6 } });
    expect(invalid.status).toBe("invalid");
    expect(readArenaSettings(ownerUserId).defaults.live_paper.orderMargin).toBe(120);
    expect(readArenaSettings(ownerUserId).defaults.live_paper.leverage).toBe(defaultArenaTradeConfiguration().leverage);
  });

  it("keeps the last valid settings when atomic persistence fails", () => {
    useIsolatedDataRoot();
    const ownerUserId = "owner-settings-write-failure";
    const first = saveArenaSettingsDefaults({ ownerUserId, mode: "live_paper", expectedRevision: 0, now: 1_700_000_000_000, patch: { orderMargin: 120 } });
    expect(first.status).toBe("saved");
    vi.spyOn(fs, "renameSync").mockImplementationOnce(() => { throw new Error("isolated persistence failure"); });
    expect(() => saveArenaSettingsDefaults({ ownerUserId, mode: "live_paper", expectedRevision: 1, now: 1_700_000_000_001, patch: { orderMargin: 240 } })).toThrow("isolated persistence failure");
    expect(readArenaSettings(ownerUserId).defaults.live_paper.orderMargin).toBe(120);
  });

  it("survives a fresh server process reading the same isolated settings store", () => {
    useIsolatedDataRoot();
    const ownerUserId = "owner-settings-restart";
    const saved = saveArenaSettingsDefaults({ ownerUserId, mode: "live_paper", expectedRevision: 0, now: 1_700_000_000_000, patch: { orderMargin: 175, leverage: 4 } });
    expect(saved.status).toBe("saved");
    const file = path.join(dataRoot!, "scalp-arena", ownerUserId, "settings-v1.json");
    const script = `const fs = require("node:fs"); const settings = JSON.parse(fs.readFileSync(process.argv[1], "utf8")); console.log(JSON.stringify(settings));`;
    const restarted = spawnSync(process.execPath, ["--eval", script, file], {
      cwd: process.cwd(), encoding: "utf8", env: process.env,
    });
    expect(restarted.status, restarted.stderr).toBe(0);
    const settings = JSON.parse(restarted.stdout.trim()) as { revision: number; ownerUserId: string; defaults: { live_paper: { orderMargin: number; leverage: number } } };
    expect(settings).toMatchObject({ revision: 1, ownerUserId, defaults: { live_paper: { orderMargin: 175, leverage: 4 } } });
  });
});
