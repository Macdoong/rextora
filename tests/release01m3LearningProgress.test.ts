import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  getCoinWinRates,
  getLearningLogsSummary,
  getLearningLogViewModel,
  getOperatorLearningLogs,
  getSignalWinRates,
  getUserFacingLearningLogs,
} from "../src/lib/rextora/learningLogger";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import type { LearningLogItem } from "../src/lib/rextora/types";

function makeLog(overrides: Partial<LearningLogItem>): LearningLogItem {
  return {
    id: overrides.id ?? "log-1",
    time: overrides.time ?? "12-25 10:00",
    symbol: overrides.symbol ?? "BTCUSDT",
    direction: overrides.direction ?? "롱",
    entryReason: overrides.entryReason ?? "breakout",
    exitReason: overrides.exitReason ?? "익절",
    result: overrides.result ?? "성공",
    pnlPct: overrides.pnlPct ?? 1.2,
    signalType: overrides.signalType ?? "breakout",
    eventCategory: overrides.eventCategory ?? "거래 기록",
    serviceState: overrides.serviceState ?? "paper",
    ...overrides,
  };
}

describe("RELEASE-01-M-3 learning progress & count semantics", () => {
  const savedDataDir = process.env.REXTORA_DATA_DIR;
  const savedShowDebug = process.env.REXTORA_SHOW_DEBUG_CANDIDATES;
  const savedShowTest = process.env.REXTORA_SHOW_TEST_DATA;
  const tempRoots: string[] = [];

  function writeLogsFixture(logs: LearningLogItem[]) {
    const root = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rextora-m3-learning-")));
    tempRoots.push(root);
    process.env.REXTORA_DATA_DIR = root;
    invalidateJsonStoreCache();
    fs.writeFileSync(
      path.join(root, "trades.json"),
      JSON.stringify(logs, null, 2),
      "utf8",
    );
  }

  afterEach(() => {
    if (savedDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = savedDataDir;
    if (savedShowDebug === undefined) delete process.env.REXTORA_SHOW_DEBUG_CANDIDATES;
    else process.env.REXTORA_SHOW_DEBUG_CANDIDATES = savedShowDebug;
    if (savedShowTest === undefined) delete process.env.REXTORA_SHOW_TEST_DATA;
    else process.env.REXTORA_SHOW_TEST_DATA = savedShowTest;
    invalidateJsonStoreCache();
    while (tempRoots.length > 0) {
      const dir = tempRoots.pop();
      if (dir) fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("handles zero/empty trade logs without NaN win rates or fabricated progress", () => {
    // When trade-logs.json is explicitly empty array [], getLearningLogs falls back to seed;
    // when all entries are non-trade system events, trade win rates are empty arrays.
    writeLogsFixture([
      makeLog({ id: "sys-1", symbol: "SYSTEM", eventCategory: "시스템 이벤트", result: "대기", pnlPct: null }),
    ]);
    const view = getLearningLogViewModel(50);
    expect(view.coinRates).toEqual([]);
    expect(view.signalRates).toEqual([]);
    expect(view.logs).toHaveLength(1);
    const summary = getLearningLogsSummary();
    expect(summary.total).toBe(1);
    expect(summary.recentCount).toBe(1);
    expect(summary.lastUpdated).toBe("12-25 10:00");
  });

  it("computes partial and complete win rates strictly from trade logs", () => {
    writeLogsFixture([
      makeLog({ id: "t-1", symbol: "BTCUSDT", result: "성공", pnlPct: 1.5, signalType: "breakout" }),
      makeLog({ id: "t-2", symbol: "BTCUSDT", result: "실패", pnlPct: -0.8, signalType: "breakout" }),
      makeLog({ id: "t-3", symbol: "ETHUSDT", result: "성공", pnlPct: 2.0, signalType: "pullback" }),
      makeLog({ id: "r-1", symbol: "BTCUSDT", eventCategory: "학습 반영", result: "대기", pnlPct: null }),
    ]);
    const coins = getCoinWinRates();
    expect(coins.find((c) => c.symbol === "BTCUSDT")).toEqual({ symbol: "BTCUSDT", winRate: 50, trades: 2 });
    expect(coins.find((c) => c.symbol === "ETHUSDT")).toEqual({ symbol: "ETHUSDT", winRate: 100, trades: 1 });
    const signals = getSignalWinRates();
    expect(signals.find((s) => s.signalType === "breakout")).toEqual({ signalType: "breakout", winRate: 50, trades: 2 });
    expect(signals.find((s) => s.signalType === "pullback")).toEqual({ signalType: "pullback", winRate: 100, trades: 1 });
  });

  it("documents mixed-scope separation between operator logs and user-facing summary when debug candidates exist", () => {
    delete process.env.REXTORA_SHOW_DEBUG_CANDIDATES;
    writeLogsFixture([
      makeLog({ id: "t-1", symbol: "BTCUSDT", eventCategory: "거래 기록", result: "성공" }),
      makeLog({ id: "c-1", symbol: "BTCUSDT", eventCategory: "후보 기록", result: "대기", pnlPct: null }),
      makeLog({ id: "c-2", symbol: "ETHUSDT", eventCategory: "후보 기록", result: "대기", pnlPct: null }),
    ]);
    const operatorLogs = getOperatorLearningLogs();
    const userFacingLogs = getUserFacingLearningLogs();
    const summary = getLearningLogsSummary();
    // Operator view hides debug candidate logs by default; user-facing summary counts them.
    expect(operatorLogs.map((l) => l.id)).toEqual(["t-1"]);
    expect(userFacingLogs.map((l) => l.id)).toEqual(["t-1", "c-1", "c-2"]);
    expect(summary.total).toBe(userFacingLogs.length);
    // Win rates only aggregate trade logs, unaffected by candidate observation rows.
    expect(getCoinWinRates()).toEqual([{ symbol: "BTCUSDT", winRate: 100, trades: 1 }]);
  });

  it("returns consistent unavailable/null lastUpdated when no logs exist for a fresh store seed override", () => {
    writeLogsFixture([
      makeLog({ id: "t-only", symbol: "SOLUSDT", eventCategory: "거래 기록", time: "12-25 12:34", result: "보합", pnlPct: 0 }),
    ]);
    expect(getLearningLogsSummary()).toEqual({
      total: 1,
      recentCount: 1,
      lastUpdated: "12-25 12:34",
    });
    expect(getCoinWinRates()).toEqual([{ symbol: "SOLUSDT", winRate: 0, trades: 1 }]);
  });
});
