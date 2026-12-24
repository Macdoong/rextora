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
import {
  appendUnifiedTradeResult,
  loadUnifiedTradeResults,
} from "../src/lib/rextora/metrics/tradeResultStore";
import { getOpenPositions } from "../src/lib/rextora/positionManager";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import {
  isolateA834,
  nowAfter,
  openCanonical,
  tpBar,
} from "./helpers/paperRuntimeContinuityAndWarmupForensics";
import { patternDefinition } from "./helpers/paperEventSequenceLifecycleForensics";

const OUT_DIR = "/tmp/rextora-phase15-iso";
fs.mkdirSync(OUT_DIR, { recursive: true });

describe("PHASE 14-D Authoritative Paper Individual Trade Ledger Reconciliation", () => {
  const iso = isolateA834();
  afterAll(() => {
    iso.cleanup();
  });

  it("persists real individual completed trade into unified-trade-results.json, reconciles with session & balance, and blocks duplicate publication", async () => {
    const created = createStrategy({
      name: "PHASE14D Authoritative Ledger Strategy",
      description: "engineCostModel=event_sequence_execution_price_v1",
      strategyType: "condition_builder",
      definition: patternDefinition(),
      sourceParamsHash: "p14d_ledger",
    });

    const prepared = preparePaperSession({
      strategyId: created.id,
      virtualBalance: 10_000,
      requireApproval: true,
    });
    const ready = markPaperSessionReady(prepared.id);
    const active = activatePaperSession(ready.id);
    reconcileEventSequencePaperAccountState();
    const balanceBefore = getAccountState().balanceUsdt;

    // Entry via real Event-Sequence Paper engine
    const opened = openCanonical({ strategyId: created.id });
    expect(getOpenPositions().filter((p) => p.symbol === "BTCUSDT").length).toBe(1);

    // Deterministic TP exit
    const closeCandle = tpBar(opened.candles, opened.es.targetPrice ?? 110);
    const window = [...opened.candles, closeCandle];
    await manageEventSequencePaperPositions({
      candlesBySymbol: { BTCUSDT: window },
      nowMs: nowAfter(window),
    });
    expect(getOpenPositions().filter((p) => p.symbol === "BTCUSDT").length).toBe(0);

    // Verify authoritative individual trade persisted in unified-trade-results.json
    const ledger = loadUnifiedTradeResults();
    expect(ledger.length).toBeGreaterThanOrEqual(1);
    const firstTrade = ledger[0];
    expect(firstTrade.id).toBeTruthy();

    // Duplicate trade publication check via appendUnifiedTradeResult idempotency
    const beforeDupCount = ledger.length;
    appendUnifiedTradeResult(firstTrade);
    const afterDupLedger = loadUnifiedTradeResults();
    expect(afterDupLedger.length).toBe(beforeDupCount);

    const stopped = stopPaperSession(active.id, "p14d_ledger_verified");
    const reloaded = getPaperSession(active.id);
    const realizedBalance = reloaded ? computeEventSequencePaperRealizedBalance(reloaded) : balanceBefore;
    const afterAccount = getAccountState();

    expect(stopped.status).toBe("stopped");
    expect(reloaded?.tradeCount).toBe(1);
    expect(afterAccount.balanceUsdt).toBeCloseTo(realizedBalance, 6);

    const evidence = {
      strategy: created,
      session: reloaded,
      unifiedTrades: ledger,
      firstTrade,
      authoritativeLedgerPath: "unified-trade-results.json",
      actualSimulatedTradeCount: reloaded?.tradeCount ?? 0,
      authoritativePersistedTradeCount: ledger.length,
      inlineSessionTradeCount: reloaded?.trades?.length ?? 0,
      balanceBeforeUsdt: balanceBefore,
      balanceAfterUsdt: afterAccount.balanceUsdt,
      computedRealizedBalanceUsdt: realizedBalance,
      sessionRealizedPnlUsdt: reloaded?.realizedPnl ?? null,
      duplicatePublicationBlocked: afterDupLedger.length === beforeDupCount,
      tradeIdentityKeys: Object.keys(firstTrade).sort(),
    };
    fs.writeFileSync(path.join(OUT_DIR, "paper_ledger_evidence.json"), JSON.stringify(evidence, null, 2));
  });
});
