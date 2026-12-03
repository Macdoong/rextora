import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import {
  activatePaperSession,
  getPaperSession,
  pausePaperSession,
  preparePaperSession,
  recordPaperSessionSignalEvaluation,
} from "../src/lib/rextora/paper/paperSessionStore";
import { getPaperSessionById } from "../src/lib/rextora/paper/paperSessionService";
import { projectPaperSessionTradeOutcomes } from "../src/lib/rextora/paper/paperSessionTradeOutcomes";
import { loadUnifiedTradeResults, resetUnifiedTradeResultsForTests } from "../src/lib/rextora/metrics/tradeResultStore";
import { savePaperOrders, savePaperPositions } from "../src/lib/rextora/storage/tradeStore";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { recordPaperEntryFromSafe, recordPaperExit } from "../src/lib/rextora/tradeLifecycle";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

vi.mock("../src/lib/rextora/telegramOperation", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/telegramOperation")>();
  return {
    ...actual,
    notifyTradeEntry: vi.fn(async () => undefined),
    notifyTradeClosed: vi.fn(async () => undefined),
  };
});

vi.mock("../src/lib/rextora/report/aiTradeReport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../src/lib/rextora/report/aiTradeReport")>();
  return { ...actual, generateAiTradeReport: vi.fn(() => ({ id: "isolated-paper-lineage" })) };
});

describe("Paper close trade lineage", () => {
  let cleanupStrategies: (() => void) | undefined;
  let dataRoot = "";
  let paperRoot = "";
  let previousDataRoot: string | undefined;
  let previousPaperRoot: string | undefined;

  beforeEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-lineage-data-"));
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-lineage-sessions-"));
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    invalidateJsonStoreCache();
    savePaperPositions([]);
    savePaperOrders([]);
    resetUnifiedTradeResultsForTests([]);
  });

  afterEach(() => {
    vi.restoreAllMocks();
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(dataRoot, { recursive: true, force: true });
    fs.rmSync(paperRoot, { recursive: true, force: true });
    invalidateJsonStoreCache();
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
    if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
  });

  it("persists the exact owning Paper session and stop/target references on a closed trade", () => {
    const ownerUserId = "paper-lineage-owner";
    const strategy = createStrategy({
      name: "isolated lineage strategy",
      ownerUserId,
      strategyType: "safe_params",
    });
    const session = preparePaperSession(
      { strategyId: strategy.id, ownerUserId, symbol: "BTCUSDT", timeframe: "15m" },
      { rootDir: paperRoot },
    );
    activatePaperSession(session.id, { rootDir: paperRoot });
    const opened = recordPaperEntryFromSafe({
      symbol: "BTCUSDT",
      side: "LONG",
      signalType: "trend_long",
      entryReason: "isolated lineage fixture",
      score: 1,
      entryPrice: 100,
      stopLoss: 98,
      takeProfit: 104,
      leverage: 1,
      quantity: 1,
      margin: 100,
      strategyName: strategy.name,
      paramsHash: strategy.paramsHash,
      paperSessionId: session.id,
      paperStrategyId: strategy.id,
    });

    expect(opened.position.paperSessionId).toBe(session.id);
    expect(recordPaperExit("BTCUSDT", 98, "손절")).not.toBeNull();

    const persisted = loadUnifiedTradeResults();
    expect(persisted).toEqual([
      expect.objectContaining({
        id: `safe-close-${opened.position.id}`,
        mode: "PAPER",
        paperSessionId: session.id,
        stopLossPrice: 98,
        takeProfitPrice: 104,
      }),
    ]);

    const reloadedSession = getPaperSessionById(session.id, { actor: { userId: ownerUserId } });
    expect(reloadedSession?.tradeCount).toBe(1);
    expect(projectPaperSessionTradeOutcomes(reloadedSession!, persisted)).toEqual({
      available: true,
      reason: "verified",
      tradeCount: 1,
      stopCount: 1,
      targetCount: 0,
      trailingExitCount: 0,
      otherExitCount: 0,
    });
    expect(projectPaperSessionTradeOutcomes(reloadedSession!, [
      ...persisted,
      { ...persisted[0]!, id: "foreign-session", paperSessionId: "another-session" },
      { ...persisted[0]!, id: "live-trade", mode: "LIVE" },
    ])).toEqual({
      available: true,
      reason: "verified",
      tradeCount: 1,
      stopCount: 1,
      targetCount: 0,
      trailingExitCount: 0,
      otherExitCount: 0,
    });
    expect(projectPaperSessionTradeOutcomes(
      { ...reloadedSession!, tradeCount: 2 },
      persisted,
    )).toMatchObject({ available: false, reason: "trade_count_mismatch", tradeCount: null });
    expect(projectPaperSessionTradeOutcomes(reloadedSession!, [])).toMatchObject({
      available: false,
      tradeCount: null,
    });
  });

  it("persists Paper finalized-candle evaluation counts idempotently across reloads", () => {
    const ownerUserId = "paper-evaluation-owner";
    const strategy = createStrategy({
      name: "isolated evaluation strategy",
      ownerUserId,
      strategyType: "safe_params",
    });
    const prepared = preparePaperSession(
      { strategyId: strategy.id, ownerUserId, symbol: "BTCUSDT", timeframe: "15m" },
      { rootDir: paperRoot },
    );
    const session = activatePaperSession(prepared.id, { rootDir: paperRoot });
    const legacySessionPath = path.join(paperRoot, `${session.id}.json`);
    const legacySessionRecord = JSON.parse(fs.readFileSync(legacySessionPath, "utf8")) as Record<string, unknown>;
    legacySessionRecord.signalCount = 7;
    fs.writeFileSync(legacySessionPath, JSON.stringify(legacySessionRecord), "utf8");
    const evidence = {
      paperSessionId: session.id,
      strategyId: strategy.id,
      strategyHash: session.strategyHash,
      symbol: "BTCUSDT",
      timeframe: "15m",
      candleOpenTime: 1_800_000_000_000,
      passed: false,
      marketDataSource: "binance",
      options: { rootDir: paperRoot },
    } as const;

    recordPaperSessionSignalEvaluation(evidence);
    recordPaperSessionSignalEvaluation(evidence);
    recordPaperSessionSignalEvaluation({ ...evidence, candleOpenTime: evidence.candleOpenTime - 1, passed: true });
    const reloaded = getPaperSession(session.id, { rootDir: paperRoot })!;
    expect(reloaded.evaluationCount).toBe(1);
    expect(reloaded.rejectedEvaluationCount).toBe(1);
    expect(reloaded.signalCount).toBe(0);
    expect(reloaded.evaluationCursors).toHaveLength(1);
    expect(reloaded.evaluationCursors?.[0]).toMatchObject({
      candleOpenTime: evidence.candleOpenTime,
      passed: false,
      marketDataSource: "binance",
    });

    recordPaperSessionSignalEvaluation({ ...evidence, candleOpenTime: evidence.candleOpenTime + 1, passed: true });
    const advanced = getPaperSession(session.id, { rootDir: paperRoot })!;
    expect(advanced.evaluationCount).toBe(2);
    expect(advanced.rejectedEvaluationCount).toBe(1);
    expect(advanced.signalCount).toBe(1);
    expect(advanced.evaluationTrackingStartedAt).toBeTruthy();
  });

  it("fails closed on mismatched identity, invalid provenance, and cursor-capacity exhaustion", () => {
    const strategy = createStrategy({
      name: "isolated bounded evaluation strategy",
      ownerUserId: "paper-evaluation-capacity-owner",
      strategyType: "safe_params",
    });
    const prepared = preparePaperSession(
      { strategyId: strategy.id, ownerUserId: "paper-evaluation-capacity-owner" },
      { rootDir: paperRoot },
    );
    const session = activatePaperSession(prepared.id, { rootDir: paperRoot });
    const evidence = {
      paperSessionId: session.id,
      strategyId: strategy.id,
      strategyHash: session.strategyHash,
      symbol: "BTCUSDT",
      timeframe: "15m",
      candleOpenTime: 1_800_000_000_000,
      passed: true,
      marketDataSource: "binance" as const,
      options: { rootDir: paperRoot },
    };
    expect(recordPaperSessionSignalEvaluation({
      ...evidence,
      strategyHash: "mismatched-hash",
    })).toBeNull();
    expect(recordPaperSessionSignalEvaluation({
      ...evidence,
      strategyId: "another-strategy",
    })).toBeNull();
    expect(recordPaperSessionSignalEvaluation({
      ...evidence,
      paperSessionId: "paper_missing_session",
    })).toBeNull();
    expect(() => recordPaperSessionSignalEvaluation({
      ...evidence,
      marketDataSource: "synthetic" as "binance",
    })).toThrow(/invalid finalized Paper evaluation evidence/);

    const recordPath = path.join(paperRoot, `${session.id}.json`);
    const raw = JSON.parse(fs.readFileSync(recordPath, "utf8")) as Record<string, unknown>;
    raw.evaluationCursors = Array.from({ length: 256 }, (_, index) => ({
      key: `existing-${index}`,
      candleOpenTime: index,
      passed: false,
      marketDataSource: "binance",
    }));
    fs.writeFileSync(recordPath, JSON.stringify(raw), "utf8");
    expect(() => recordPaperSessionSignalEvaluation(evidence))
      .toThrow(/cursor capacity reached/);
    const persisted = getPaperSession(session.id, { rootDir: paperRoot })!;
    expect(persisted.evaluationCursors).toHaveLength(256);
    expect(persisted.evaluationCount).toBe(0);
    expect(persisted.signalCount).toBe(0);
    pausePaperSession(session.id, { rootDir: paperRoot });
    expect(recordPaperSessionSignalEvaluation({
      ...evidence,
      candleOpenTime: evidence.candleOpenTime + 1,
    })).toBeNull();
    expect(getPaperSession(session.id, { rootDir: paperRoot })?.evaluationCount).toBe(0);
  });
});
