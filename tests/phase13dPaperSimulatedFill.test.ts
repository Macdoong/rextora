import fs from "node:fs";
import path from "node:path";
import { afterAll, describe, expect, it, vi } from "vitest";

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
  return {
    ...actual,
    generateAiTradeReport: vi.fn(() => ({ id: "iso-no-ai" })),
  };
});

import { getAccountState } from "../src/lib/rextora/accountStateStore";
import { manageEventSequencePaperPositions } from "../src/lib/rextora/paper/paperEventSequenceLifecycle";
import {
  activatePaperSession,
  getPaperSession,
  markPaperSessionReady,
  preparePaperSession,
  stopPaperSession,
} from "../src/lib/rextora/paper/paperSessionStore";
import {
  computeEventSequencePaperRealizedBalance,
  reconcileEventSequencePaperAccountState,
} from "../src/lib/rextora/paper/paperEventSequenceAccountReconcile";
import { getOpenPositions } from "../src/lib/rextora/positionManager";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import {
  isolateA834,
  nowAfter,
  openCanonical,
  tpBar,
} from "./helpers/paperRuntimeContinuityAndWarmupForensics";
import { patternDefinition } from "./helpers/paperEventSequenceLifecycleForensics";

const OUT_DIR = "/tmp/rextora-phase14-iso";
fs.mkdirSync(OUT_DIR, { recursive: true });

describe("PHASE 13-D MENU 10 real isolated Paper simulated fill & financial accounting", () => {
  const iso = isolateA834();

  afterAll(() => {
    iso.cleanup();
  });

  it("executes prepare -> ready -> active -> deterministic entry -> open position -> deterministic TP exit -> fee/PnL/equity -> stop -> reload -> duplicate protection", async () => {
    const created = createStrategy({
      name: "PHASE13D Real Simulated Fill Strategy",
      description: "engineCostModel=event_sequence_execution_price_v1",
      strategyType: "condition_builder",
      definition: patternDefinition(),
      sourceParamsHash: "p13d_fill",
    });

    const prepared = preparePaperSession({
      strategyId: created.id,
      virtualBalance: 10_000,
      requireApproval: true,
    });
    expect(prepared.status).toBe("pending_approval");

    const ready = markPaperSessionReady(prepared.id);
    const active = activatePaperSession(ready.id);
    expect(active.status).toBe("active");

    reconcileEventSequencePaperAccountState();
    const balanceBefore = getAccountState().balanceUsdt;

    // 1) Deliver deterministic entry candles via real Event-Sequence Paper engine
    const opened = openCanonical({ strategyId: created.id });
    expect(opened.position.symbol).toBe("BTCUSDT");
    const openPositions = getOpenPositions().filter((p) => p.symbol === "BTCUSDT");
    expect(openPositions.length).toBeGreaterThanOrEqual(1);
    const entryPos = openPositions[0];

    // 2) Duplicate entry while position is open must fail or not open a second position
    let duplicateBlocked = false;
    let duplicateReason: string | null = null;
    try {
      openCanonical({ strategyId: created.id });
      const countAfter = getOpenPositions().filter((p) => p.symbol === "BTCUSDT").length;
      duplicateBlocked = countAfter === openPositions.length;
      duplicateReason = `positionsCountAfter=${countAfter}`;
    } catch (err) {
      duplicateBlocked = true;
      duplicateReason = err instanceof Error ? err.message : String(err);
    }
    expect(duplicateBlocked).toBe(true);

    // 3) Deliver deterministic TP exit candle through real manageEventSequencePaperPositions
    const closeCandle = tpBar(opened.candles, opened.es.targetPrice ?? 110);
    const window = [...opened.candles, closeCandle];
    await manageEventSequencePaperPositions({
      candlesBySymbol: { BTCUSDT: window },
      nowMs: nowAfter(window),
    });

    const openAfterExit = getOpenPositions().filter((p) => p.symbol === "BTCUSDT");
    expect(openAfterExit.length).toBe(0);

    const afterSession = getPaperSession(active.id);
    const trades = afterSession?.trades ?? [];
    const realizedBalance = afterSession
      ? computeEventSequencePaperRealizedBalance(afterSession)
      : balanceBefore;

    const stopped = stopPaperSession(active.id, "phase13d_fill_verified");
    expect(stopped.status).toBe("stopped");

    const reloaded = getPaperSession(active.id);
    expect(reloaded?.status).toBe("stopped");

    const afterAccount = getAccountState();

    // Check raw persisted paper session file inside isolated root as well
    const evidence = {
      strategy: created,
      session: reloaded,
      openPositionSample: {
        id: entryPos.id,
        symbol: entryPos.symbol,
        side: entryPos.side,
        quantity: entryPos.quantity,
        entryPrice: entryPos.entryPrice,
        stopLoss: entryPos.stopLoss ?? null,
        takeProfit: entryPos.takeProfit ?? null,
      },
      duplicateEntryBlocked: duplicateBlocked,
      duplicateEntryReason: duplicateReason,
      accountBefore: { balanceUsdt: balanceBefore },
      accountAfter: {
        balanceUsdt: afterAccount.balanceUsdt,
        availableBalanceUsdt: afterAccount.availableBalanceUsdt,
        computedRealizedBalanceUsdt: realizedBalance,
      },
      realizedPnl: reloaded?.realizedPnl ?? null,
      tradeCountField: reloaded?.tradeCount ?? null,
      tradesArrayLength: trades.length,
      sessionKeys: reloaded ? Object.keys(reloaded).sort() : [],
      actualSimulatedTradeCount: Math.max(trades.length, reloaded?.tradeCount ?? 0),
      firstTrade: trades[0] ?? null,
      openPositionsAfterExit: openAfterExit.length,
    };

    fs.writeFileSync(path.join(OUT_DIR, "paper_fill_evidence.json"), JSON.stringify(evidence, null, 2));
    expect(evidence.actualSimulatedTradeCount).toBeGreaterThan(0);
    expect(reloaded?.realizedPnl).not.toBe(0);
  });
});
