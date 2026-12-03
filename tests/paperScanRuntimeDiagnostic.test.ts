import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  activatePaperSession,
  getPaperSession,
  preparePaperSession,
} from "../src/lib/rextora/paper/paperSessionStore";
import {
  resetSafePaperCandleRuntimeForTests,
  runSafePaperScanLoop,
} from "../src/lib/rextora/execution/safePaperLoop";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { invalidateJsonStoreCache, writeJsonStore } from "../src/lib/rextora/storage/jsonStore";
import { loadPaperOrders, loadPaperPositions } from "../src/lib/rextora/storage/tradeStore";
import {
  closeAllPositions,
  getAllPaperPositions,
  getOpenPositions,
  getPaperOrderHistory,
  appendPaperOrder,
} from "../src/lib/rextora/positionManager";
import { executePaperExit, getPaperPosition } from "../src/lib/rextora/paperExecutionEngine";
import type { OrderRecord } from "../src/lib/rextora/types";
import { isolateA834 } from "./helpers/paperRuntimeContinuityAndWarmupForensics";

describe("isolated safe Paper runtime diagnostic", () => {
  let cleanup: (() => void) | null = null;

  afterEach(() => {
    cleanup?.();
    cleanup = null;
    resetSafePaperCandleRuntimeForTests();
  });

  it("does not expose or persist seeded example orders in a fresh Paper ledger", () => {
    const isolated = isolateA834();
    cleanup = isolated.cleanup;
    writeJsonStore("orders.json", null);
    fs.rmSync(path.join(isolated.data, "orders.json"), { force: true });
    invalidateJsonStoreCache("orders.json");
    expect(getPaperOrderHistory()).toEqual([]);

    const order: OrderRecord = {
      id: "paper-fixture-entry-1",
      time: "2026-10-20T00:00:00.000Z",
      symbol: "BTCUSDT",
      side: "Long",
      type: "시장가",
      price: 100,
      status: "paper",
      mode: "PAPER",
      serviceState: "paper",
    };
    expect(appendPaperOrder(order)).toEqual([order]);
    expect(getPaperOrderHistory()).toEqual([order]);
  });

  it("does not expose seeded sample positions when the persisted Paper snapshot is null", async () => {
    const isolated = isolateA834();
    cleanup = isolated.cleanup;
    writeJsonStore("positions.json", null);
    expect(getOpenPositions()).toEqual([]);
    expect(getAllPaperPositions()).toEqual([]);
    expect(closeAllPositions()).toEqual([]);
    writeJsonStore("positions.json", null);
    const strategy = createStrategy({
      name: "isolated-paper-scan-diagnostic",
      strategyType: "safe_params",
    });
    const prepared = preparePaperSession({
      strategyId: strategy.id,
      symbol: "BTCUSDT",
      requireApproval: false,
      virtualBalance: 10_000,
    });
    activatePaperSession(prepared.id);
    const ordersBefore = loadPaperOrders();
    const positionsBefore = loadPaperPositions();

    let failure: unknown;
    let scan: Awaited<ReturnType<typeof runSafePaperScanLoop>> | undefined;
    try {
      scan = await runSafePaperScanLoop({ maxSymbols: 1, maxNewEntries: 0 });
    } catch (error) {
      failure = error;
    }

    expect(failure, failure instanceof Error ? failure.stack : String(failure)).toBeUndefined();
    expect(scan?.scanned).toBe(1);
    expect(scan?.entries).toBe(0);
    const scannedSignal = scan?.signals.find(
      (signal) => signal.symbol === "BTCUSDT" && signal.observeCode,
    );
    expect(scannedSignal).toBeTruthy();
    expect(getPaperSession(prepared.id)).toMatchObject({
      id: prepared.id,
      status: "active",
      exchangeCalled: false,
    });
    expect(loadPaperOrders()).toEqual(ordersBefore);
    expect(loadPaperPositions()).toEqual(positionsBefore);

    if (scannedSignal?.observeCode === "MARKET_CONTEXT_UNAVAILABLE") {
      // A public-market outage must fail closed rather than record a synthetic evaluation.
      expect(getPaperSession(prepared.id)?.evaluationCount ?? 0).toBe(0);
      expect(getPaperSession(prepared.id)?.evaluationCursors ?? []).toEqual([]);
    } else {
      // A non-blocked SAFE signal was evaluated against a finalized market candle
      // and persisted under the exact Paper session identity.
      expect(getPaperSession(prepared.id)?.evaluationTrackingStartedAt).toBeTruthy();
      expect(getPaperSession(prepared.id)?.evaluationCount).toBe(1);
      expect(getPaperSession(prepared.id)?.evaluationCursors).toHaveLength(1);
      expect(getPaperSession(prepared.id)?.evaluationCursors?.[0]).toMatchObject({
        candleOpenTime: expect.any(Number),
        passed: expect.any(Boolean),
        marketDataSource: "binance",
      });
      expect(JSON.parse(getPaperSession(prepared.id)!.evaluationCursors![0]!.key)).toEqual([
        strategy.id,
        strategy.strategyHash,
        "BTCUSDT",
        "15m",
      ]);
    }
  }, 30_000);

  it("fails safely when the no-argument Paper close is requested with no persisted position", async () => {
    const isolated = isolateA834();
    cleanup = isolated.cleanup;
    writeJsonStore("positions.json", null);

    await expect(executePaperExit()).resolves.toMatchObject({
      ok: false,
      mode: "PAPER",
      serviceState: "paper",
      message: "청산할 PAPER 포지션이 없습니다.",
    });
    expect(getPaperPosition()).toBeNull();
  });
});
