import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  activatePaperSession,
  applySafePaperSessionCloseAccounting,
  getPaperSession,
  preparePaperSession,
} from "../src/lib/rextora/paper/paperSessionStore";
import { buildUnifiedTradeResult } from "../src/lib/rextora/metrics/tradeResult";
import {
  appendUnifiedTradeResult,
  loadUnifiedTradeResults,
  resetUnifiedTradeResultsForTests,
} from "../src/lib/rextora/metrics/tradeResultStore";
import {
  appendPaperOrder,
  getOpenPositions,
  getPaperOrderHistory,
} from "../src/lib/rextora/positionManager";
import {
  recoverPendingPaperPositionClosures,
  recordPaperEntryFromSafe,
  recordPaperExit,
} from "../src/lib/rextora/tradeLifecycle";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import { savePaperOrders, savePaperPositions } from "../src/lib/rextora/storage/tradeStore";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import * as sessionStore from "../src/lib/rextora/paper/paperSessionStore";
import * as tradeResultStore from "../src/lib/rextora/metrics/tradeResultStore";
import * as tradeStore from "../src/lib/rextora/storage/tradeStore";

describe("persisted Paper close recovery", () => {
  let cleanupStrategies: (() => void) | undefined;
  let dataRoot = "";
  let paperRoot = "";
  let previousDataRoot: string | undefined;
  let previousPaperRoot: string | undefined;

  beforeEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-close-data-"));
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-close-sessions-"));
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

  function createPendingClose() {
    const strategy = createStrategy({
      name: "isolated Paper close recovery strategy",
      ownerUserId: "paper-close-owner",
      strategyType: "safe_params",
    });
    const session = preparePaperSession(
      { strategyId: strategy.id, ownerUserId: "paper-close-owner", virtualBalance: 5_000 },
      { rootDir: paperRoot },
    );
    activatePaperSession(session.id, { rootDir: paperRoot });
    const opened = recordPaperEntryFromSafe({
      symbol: "BTCUSDT",
      side: "LONG",
      signalType: "trend_long",
      entryReason: "isolated recovery fixture",
      score: 1,
      entryPrice: 100,
      stopLoss: 98,
      takeProfit: 104,
      leverage: 1,
      quantity: 2,
      margin: 200,
      strategyName: strategy.name,
      paramsHash: strategy.paramsHash,
      paperSessionId: session.id,
      paperStrategyId: strategy.id,
      paperStrategyExecutionKind: "safe_params",
    });
    const settled = buildUnifiedTradeResult({
      id: `safe-close-${opened.position.id}`,
      symbol: opened.position.symbol,
      side: "LONG",
      strategyId: strategy.id,
      entryPrice: opened.position.entryPrice,
      exitPrice: 103,
      quantity: opened.position.quantity,
      leverage: opened.position.leverage,
      exitReason: "익절",
      mode: "PAPER",
      openedAt: opened.position.openedAt,
      timestamp: "2026-10-14T00:00:00.000Z",
    });
    return { strategy, session, opened, settled };
  }

  function injectOneShotWriteFailure(
    boundary: "trade-result" | "session" | "exit-order" | "position",
  ) {
    const failure = new Error(`injected ${boundary} persistence failure`);
    if (boundary === "trade-result") {
      vi.spyOn(tradeResultStore, "appendUnifiedTradeResult").mockImplementationOnce(() => {
        throw failure;
      });
    } else if (boundary === "session") {
      vi.spyOn(sessionStore, "applySafePaperSessionCloseAccounting").mockImplementationOnce(() => {
        throw failure;
      });
    } else if (boundary === "exit-order") {
      vi.spyOn(tradeStore, "savePaperOrders").mockImplementationOnce(() => {
        throw failure;
      });
    } else {
      vi.spyOn(tradeStore, "savePaperPositions").mockImplementationOnce(() => {
        throw failure;
      });
    }
    return failure;
  }

  function expectOneCompletedClose(input: ReturnType<typeof createPendingClose>) {
    const { session, opened, settled } = input;
    const persistedTrades = loadUnifiedTradeResults().filter(
      (trade) => trade.id === settled.id,
    );
    expect(persistedTrades).toHaveLength(1);
    const persisted = persistedTrades[0]!;
    expect(getPaperOrderHistory().filter((order) => order.id === `paper-exit-${opened.position.id}`)).toHaveLength(1);
    expect(getOpenPositions().some((position) => position.id === opened.position.id)).toBe(false);
    expect(getPaperSession(session.id, { rootDir: paperRoot })).toMatchObject({
      tradeCount: 1,
      realizedPnl: persisted.realizedUsdt,
      accountedCloseIds: [settled.id],
    });
  }

  it("repairs session accounting, exit order, and position state after a persisted-settlement interruption", () => {
    const { session, opened, settled } = createPendingClose();

    // Simulate process loss after the immutable settlement was persisted but
    // before session accounting, exit-order append, and position flattening.
    appendUnifiedTradeResult(settled);
    invalidateJsonStoreCache();
    expect(getOpenPositions().find((position) => position.id === opened.position.id)?.side).toBe("Long");
    expect(getPaperSession(session.id, { rootDir: paperRoot })?.tradeCount).toBe(0);

    expect(recoverPendingPaperPositionClosures()).toBe(1);

    const recoveredSession = getPaperSession(session.id, { rootDir: paperRoot });
    expect(recoveredSession).toMatchObject({
      status: "active",
      tradeCount: 1,
      realizedPnl: settled.realizedUsdt,
      accountedCloseIds: [settled.id],
    });
    expect(getOpenPositions().find((position) => position.id === opened.position.id)).toBeUndefined();
    expect(getPaperOrderHistory().filter((order) => order.id === `paper-exit-${opened.position.id}`)).toHaveLength(1);
    expect(loadUnifiedTradeResults().filter((trade) => trade.id === settled.id)).toEqual([settled]);

    invalidateJsonStoreCache();
    expect(recoverPendingPaperPositionClosures()).toBe(0);
    expect(getPaperSession(session.id, { rootDir: paperRoot })?.tradeCount).toBe(1);
    expect(loadUnifiedTradeResults().filter((trade) => trade.id === settled.id)).toHaveLength(1);
  });

  it("does not double-account when recovery starts after session persistence", () => {
    const { session, opened, settled } = createPendingClose();
    appendUnifiedTradeResult(settled);
    applySafePaperSessionCloseAccounting({
      paperSessionId: session.id,
      paperStrategyId: opened.position.paperStrategyId,
      closeId: settled.id,
      realizedNetUsdt: settled.realizedUsdt,
    });
    invalidateJsonStoreCache();

    expect(recoverPendingPaperPositionClosures()).toBe(1);
    expect(getPaperSession(session.id, { rootDir: paperRoot })).toMatchObject({
      tradeCount: 1,
      realizedPnl: settled.realizedUsdt,
    });
    expect(getPaperOrderHistory().filter((order) => order.id === `paper-exit-${opened.position.id}`)).toHaveLength(1);
    expect(getOpenPositions().some((position) => position.id === opened.position.id)).toBe(false);
  });

  it("does not duplicate close results or orders when recovery starts after order persistence", () => {
    const { session, opened, settled } = createPendingClose();
    appendUnifiedTradeResult(settled);
    applySafePaperSessionCloseAccounting({
      paperSessionId: session.id,
      paperStrategyId: opened.position.paperStrategyId,
      closeId: settled.id,
      realizedNetUsdt: settled.realizedUsdt,
    });
    appendPaperOrder({
      id: `paper-exit-${opened.position.id}`,
      time: settled.timestamp,
      symbol: opened.position.symbol,
      side: "Long",
      type: "청산",
      price: settled.exitPrice,
      status: "paper",
      mode: "PAPER",
      serviceState: "paper",
    });
    invalidateJsonStoreCache();

    expect(recoverPendingPaperPositionClosures()).toBe(1);
    expect(loadUnifiedTradeResults().filter((trade) => trade.id === settled.id)).toHaveLength(1);
    expect(getPaperOrderHistory().filter((order) => order.id === `paper-exit-${opened.position.id}`)).toHaveLength(1);
    expect(getPaperSession(session.id, { rootDir: paperRoot })?.tradeCount).toBe(1);
    expect(getOpenPositions().some((position) => position.id === opened.position.id)).toBe(false);
  });

  it.each(["trade-result", "session", "exit-order", "position"] as const)(
    "converges after a one-shot %s persistence failure",
    (boundary) => {
      const input = createPendingClose();
      const failure = injectOneShotWriteFailure(boundary);

      expect(() =>
        // The entry remains durable and only the close write boundary fails.
        recordPaperExit(input.opened.position.symbol, input.settled.exitPrice, input.settled.exitReason),
      ).toThrow(failure);

      vi.restoreAllMocks();
      invalidateJsonStoreCache();
      expect(getOpenPositions().some((position) => position.id === input.opened.position.id)).toBe(true);

      if (boundary === "trade-result") {
        expect(loadUnifiedTradeResults().some((trade) => trade.id === input.settled.id)).toBe(false);
        expect(recoverPendingPaperPositionClosures()).toBe(0);
        recordPaperExit(input.opened.position.symbol, input.settled.exitPrice, input.settled.exitReason);
      } else {
        expect(loadUnifiedTradeResults().filter((trade) => trade.id === input.settled.id)).toHaveLength(1);
        expect(recoverPendingPaperPositionClosures()).toBe(1);
      }

      invalidateJsonStoreCache();
      expectOneCompletedClose(input);
      expect(recoverPendingPaperPositionClosures()).toBe(0);
    },
  );
});
