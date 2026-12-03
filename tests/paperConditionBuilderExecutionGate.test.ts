import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { saveBacktestResult } from "../src/lib/rextora/backtest/backtestStore";
import type { BacktestConfig, BacktestReport } from "../src/lib/rextora/backtest/backtestTypes";
import { normalizeCostAssumptions, resolvePrimaryCostAssumptions } from "../src/lib/rextora/backtest/costAssumptions";
import { createStrategy, ensureStrategyStore, getStrategyById, saveStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { LiveTradeBlockedError, placeFuturesOrder } from "../src/lib/rextora/binance/binanceTradeService";
import { readExchangeOrderAttempts } from "../src/lib/rextora/binance/exchangeOrderAttemptLedger";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { buildOrderBlockLongSequence } from "../src/lib/rextora/strategy/definition/eventSequence";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import {
  activatePaperSession,
  preparePaperSession,
  getPaperSession,
  assertPaperStrategyExecutionSupported,
} from "../src/lib/rextora/paper/paperSessionStore";
import {
  approveAndStartPaperSession,
  preparePaperSessionService,
  resumePaperSessionService,
} from "../src/lib/rextora/paper/paperSessionService";
import {
  resetSafePaperCandleRuntimeForTests,
  runSafePaperScanLoop,
} from "../src/lib/rextora/execution/safePaperLoop";
import { executePaperEntryFromSignal } from "../src/lib/rextora/execution/safePaperExecution";
import type { SafeV44SignalResult } from "../src/lib/rextora/signal/safeV44SignalEngine";
import type { RiskEngineResult } from "../src/lib/rextora/risk/safeV44RiskEngine";
import { POST as mutateStrategy } from "../app/api/rextora/strategies/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import {
  getAllPaperPositions,
  getOpenPositions,
  getPaperOrderHistory,
} from "../src/lib/rextora/positionManager";
import { recordPaperEntryFromSafe, recordPaperExit } from "../src/lib/rextora/tradeLifecycle";
import { loadUnifiedTradeResults } from "../src/lib/rextora/metrics/tradeResultStore";
import { settleConditionBuilderTrade } from "../src/lib/rextora/strategy/conditionBuilderSettlement";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";
import {
  savePaperOrders,
  savePaperPositions,
} from "../src/lib/rextora/storage/tradeStore";

let actor = { userId: "condition-builder-owner", role: "operator" as const };
let actorCookie = "";

describe("condition-builder Paper execution gate", () => {
  let cleanupStrategies: (() => void) | undefined;
  let paperRoot = "";
  let dataRoot = "";
  let previousPaperRoot: string | undefined;
  let previousDataRoot: string | undefined;
  let previousBacktestsRoot: string | undefined;

  beforeEach(async () => {
    cleanupStrategies?.();
    cleanupStrategies = installIsolatedStrategyStore().cleanup;
    ensureStrategyStore();
    paperRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-cb-gate-"));
    dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-paper-cb-data-"));
    previousPaperRoot = process.env.REXTORA_PAPER_SESSIONS_DIR;
    previousDataRoot = process.env.REXTORA_DATA_DIR;
    previousBacktestsRoot = process.env.REXTORA_BACKTESTS_DIR;
    process.env.REXTORA_PAPER_SESSIONS_DIR = paperRoot;
    process.env.REXTORA_DATA_DIR = dataRoot;
    process.env.REXTORA_BACKTESTS_DIR = path.join(dataRoot, "backtests");
    invalidateJsonStoreCache();
    const user = await createUser({
      username: "condition_builder_paper_owner",
      displayName: "Condition Builder Paper Owner",
      role: "operator",
      password: "ConditionBuilderPaper-test-9f3a",
    });
    actor = { userId: user.userId, role: "operator" };
    actorCookie = `${AUTH_SESSION_COOKIE}=${createSession(user.userId).token}`;
    savePaperPositions([]);
    savePaperOrders([]);
  });

  afterEach(() => {
    cleanupStrategies?.();
    cleanupStrategies = undefined;
    fs.rmSync(paperRoot, { recursive: true, force: true });
    fs.rmSync(dataRoot, { recursive: true, force: true });
    resetSafePaperCandleRuntimeForTests();
    invalidateJsonStoreCache();
    if (previousPaperRoot === undefined) delete process.env.REXTORA_PAPER_SESSIONS_DIR;
    else process.env.REXTORA_PAPER_SESSIONS_DIR = previousPaperRoot;
    if (previousBacktestsRoot === undefined) delete process.env.REXTORA_BACKTESTS_DIR;
    else process.env.REXTORA_BACKTESTS_DIR = previousBacktestsRoot;
    if (previousDataRoot === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previousDataRoot;
  });

  function conditionBuilderStrategy() {
    return createStrategy({
      name: "isolated condition-builder execution gate fixture",
      ownerUserId: actor.userId,
      strategyType: "condition_builder",
    });
  }

  function preparedSession(strategyId: string, requireApproval = false) {
    return preparePaperSession(
      {
        strategyId,
        ownerUserId: actor.userId,
        virtualBalance: 1_000,
        requireApproval,
      },
      { rootDir: paperRoot },
    );
  }

  function saveCompletedBacktestEvidence(strategyId: string, strategyHash: string) {
    const feeRate = 0.0004;
    const slippageRate = 0.0002;
    const fundingRate = 0.0001;
    const spreadRate = 0.0001;
    const applyFunding = false;
    const applySpread = false;
    const costAssumptions = normalizeCostAssumptions({
      feeRate,
      slippageRate,
      fundingRate,
      applyFunding,
      spreadRate,
      applySpread,
    });
    const primaryCostAssumptions = resolvePrimaryCostAssumptions(costAssumptions, 1);
    const report: BacktestReport = {
      strategyId,
      strategyHash,
      strategyName: "Isolated Paper parity fixture",
      sourceStatus: "user_created",
      symbol: "BTCUSDT",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromDate: "2026-01-01",
      toDate: "2026-02-01",
      requestedFrom: null,
      requestedTo: null,
      actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
      actualLastCandleTime: "2026-02-01T00:00:00.000Z",
      candleCount: 100,
      processedCandleCount: 100,
      dataSource: "binance",
      totalReturn: 0,
      mdd: 0,
      tradeCount: 0,
      winRate: 0,
      averageTrade: 0,
      profitFactor: 0,
      maxConsecutiveLosses: 0,
      feeImpact: 0,
      feeTotal: 0,
      slippageTotal: 0,
      fundingTotal: 0,
      spreadTotal: 0,
      costs: { fees: 0, slippage: 0, funding: 0, spread: 0, total: 0 },
      monthlyReturns: [],
      negativeMonths: 0,
      startingBalance: 1_000,
      endingBalance: 1_000,
      costAssumptions,
      primaryCostAssumptions,
      validation: {
        paramsHashVerified: true,
        feesApplied: true,
        slippageApplied: true,
        fundingApplied: false,
        spreadApplied: false,
        noRealOrders: true,
      },
    };
    const config: BacktestConfig = {
      strategyId,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      balance: 1_000,
      feeRate,
      slippageRate,
      fundingRate,
      applyFunding,
      applySpread,
      spreadRate,
      costStressMultipliers: [1, 1.5, 2],
      costGuardK: 3,
      dataMode: "binance",
      costAssumptions,
    };
    return saveBacktestResult({
      config,
      report,
      trades: [],
      strategyId,
      strategyHash,
      sourceType: "user_backtest_run",
      status: "completed",
      ownerUserId: actor.userId,
      hasChartEvidence: false,
    });
  }

  it("blocks direct store activation before changing a prepared session", () => {
    const strategy = conditionBuilderStrategy();
    const session = preparedSession(strategy.id);
    const file = path.join(paperRoot, `${session.id}.json`);
    const before = fs.readFileSync(file, "utf8");

    expect(() => activatePaperSession(session.id, { rootDir: paperRoot })).toThrow(
      expect.objectContaining({ code: "STRATEGY_EXECUTION_UNSUPPORTED" }),
    );
    expect(fs.readFileSync(file, "utf8")).toBe(before);
  });

  it("rejects a persisted condition-builder sequence that became invalid before Paper preparation", () => {
    const strategy = conditionBuilderStrategy();
    const definition = defaultDefinition({
      strategyId: strategy.id,
      strategyName: strategy.name,
      strategyType: "condition_builder",
      safeParams: strategy.params,
      eventSequence: buildOrderBlockLongSequence({
        penetrationPct: 0.2,
        stopAtrMult: 1,
        tpAtrMult: 2,
        maxHoldBars: 24,
        zoneLookback: 5,
      }),
    });
    saveStrategy(strategy.id, { definition });

    // Model validly persisted bytes that are corrupted/obsolete after save;
    // preparation must not trust mere non-null presence of the sequence.
    const strategyFile = path.join(process.env.REXTORA_STRATEGIES_DIR!, `${strategy.id}.json`);
    const stored = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
      definition: { eventSequence: { version: number } };
    };
    stored.definition.eventSequence.version += 1;
    fs.writeFileSync(strategyFile, JSON.stringify(stored, null, 2), "utf8");

    expect(() => preparePaperSessionService(
      { strategyId: strategy.id, symbol: "BTCUSDT", timeframe: "15m" },
      { actor, rootDir: paperRoot, manageExecutor: false },
    )).toThrow(/unsupported event-sequence version/);
    expect(fs.readdirSync(paperRoot).filter((name) => name.endsWith(".json"))).toEqual([]);
  });

  it("blocks approve-after-prepare without changing status or starting the executor", async () => {
    const strategy = conditionBuilderStrategy();
    const session = preparedSession(strategy.id, true);
    const file = path.join(paperRoot, `${session.id}.json`);
    const before = fs.readFileSync(file, "utf8");

    await expect(
      approveAndStartPaperSession(
        { sessionId: session.id, strategyId: strategy.id },
        { rootDir: paperRoot, actor, manageExecutor: false },
      ),
    ).rejects.toMatchObject({ code: "STRATEGY_EXECUTION_UNSUPPORTED" });

    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(JSON.parse(before)).toMatchObject({
      status: "pending_approval",
      startedAt: null,
      exchangeCalled: false,
    });
  });

  it("blocks resuming an existing paused condition-builder session without mutation", async () => {
    const strategy = conditionBuilderStrategy();
    const session = preparedSession(strategy.id);
    const file = path.join(paperRoot, `${session.id}.json`);
    const indexFile = path.join(paperRoot, "index.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    record.status = "paused";
    record.startedAt = "2026-10-14T00:00:00.000Z";
    record.pausedAt = "2026-10-14T00:01:00.000Z";
    fs.writeFileSync(file, JSON.stringify(record, null, 2), "utf8");
    const index = JSON.parse(fs.readFileSync(indexFile, "utf8")) as {
      sessions: Array<Record<string, unknown>>;
    };
    index.sessions = index.sessions.map((row) =>
      row.id === session.id ? { ...row, status: "paused" } : row,
    );
    fs.writeFileSync(indexFile, JSON.stringify(index, null, 2), "utf8");
    const before = fs.readFileSync(file, "utf8");

    await expect(
      resumePaperSessionService(
        { sessionId: session.id, strategyId: strategy.id },
        { rootDir: paperRoot, actor, manageExecutor: false },
      ),
    ).rejects.toMatchObject({ code: "STRATEGY_EXECUTION_UNSUPPORTED" });

    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(JSON.parse(before)).toMatchObject({
      status: "paused",
      exchangeCalled: false,
    });
  });

  it("blocks new entries from a legacy active condition-builder session at runtime", async () => {
    const strategy = conditionBuilderStrategy();
    const session = preparedSession(strategy.id);
    const file = path.join(paperRoot, `${session.id}.json`);
    const indexFile = path.join(paperRoot, "index.json");
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    record.status = "active";
    record.startedAt = "2026-10-14T00:00:00.000Z";
    fs.writeFileSync(file, JSON.stringify(record, null, 2), "utf8");
    const index = JSON.parse(fs.readFileSync(indexFile, "utf8")) as {
      sessions: Array<Record<string, unknown>>;
    };
    index.sessions = index.sessions.map((row) =>
      row.id === session.id ? { ...row, status: "active" } : row,
    );
    fs.writeFileSync(indexFile, JSON.stringify(index, null, 2), "utf8");
    const positionsBefore = getAllPaperPositions();
    const ordersBefore = getPaperOrderHistory();

    const result = await runSafePaperScanLoop({
      maxSymbols: 2,
      maxNewEntries: 2,
      nowMs: Date.parse("2026-10-14T00:02:00.000Z"),
    });

    expect(result.entries).toBe(0);
    expect(result.signals.length).toBeGreaterThan(0);
    expect(result.signals.every((signal) => signal.status === "차단")).toBe(true);
    expect(result.signals[0]?.reason).toContain("완료 백테스트와 비용 가정이 확인되어야");
    expect(JSON.parse(fs.readFileSync(file, "utf8"))).toMatchObject({
      status: "active",
      exchangeCalled: false,
    });
    expect(getAllPaperPositions()).toEqual(positionsBefore);
    expect(getPaperOrderHistory()).toEqual(ordersBefore);
  });

  it("prepares the Backtest-results handoff as approval-pending and permits isolated approval without exchange calls", async () => {
    const strategy = conditionBuilderStrategy();
    const evidence = saveCompletedBacktestEvidence(strategy.id, strategy.strategyHash!);
    const ordersBefore = getPaperOrderHistory();
    const prepareRequest = () => new Request(
      "http://localhost/api/rextora/strategies",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Cookie: actorCookie,
          Origin: "http://localhost",
        },
        body: JSON.stringify({
          action: "apply_paper",
          id: strategy.id,
          idempotencyKey: "condition-builder-apply-paper-replay",
          backtestRunId: evidence.id,
          symbol: "BTCUSDT",
          timeframe: "15m",
        }),
      },
    );
    const response = await mutateStrategy(prepareRequest());
    const replayResponse = await mutateStrategy(prepareRequest());
    const replayBody = await replayResponse.json() as {
      ok?: boolean;
      data?: { session?: { id?: string } };
    };
    const body = await response.json() as {
      ok?: boolean;
      data?: {
        strategy: typeof strategy;
        session: ReturnType<typeof preparePaperSession>;
        paperApprovalDeepLink: string;
      };
    };
    expect(response.status).toBe(200);
    expect(replayResponse.status).toBe(200);
    expect(replayBody.ok).toBe(true);
    expect(body.ok).toBe(true);
    const handoff = body.data!;
    const prepared = handoff.session;
    expect(replayBody.data?.session?.id).toBe(prepared.id);
    expect(handoff.strategy).toMatchObject({
      id: strategy.id,
      ownerUserId: actor.userId,
      strategyHash: strategy.strategyHash,
    });
    expect(handoff.paperApprovalDeepLink).toBe(
      `/paper-trading?strategyId=${encodeURIComponent(strategy.id)}&sessionId=${encodeURIComponent(prepared.id)}`,
    );
    expect(prepared).toMatchObject({
      status: "pending_approval",
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      backtestRunId: evidence.id,
      ownerUserId: actor.userId,
      exchangeCalled: false,
      conditionBuilderCostSnapshot: {
        sourceBacktestRunId: evidence.id,
        sourceBacktestResultHash: evidence.resultHash,
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        ownerUserId: actor.userId,
      },
    });
    expect(getPaperOrderHistory()).toEqual(ordersBefore);

    const reloaded = getPaperSession(prepared.id, { rootDir: paperRoot });
    expect(reloaded?.conditionBuilderCostSnapshot).toEqual(prepared.conditionBuilderCostSnapshot);
    expect(() => assertPaperStrategyExecutionSupported(strategy.id, reloaded ?? undefined)).not.toThrow();

    const active = await approveAndStartPaperSession(
      { sessionId: prepared.id, strategyId: strategy.id },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    expect(active).toMatchObject({
      status: "active",
      exchangeCalled: false,
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      backtestRunId: evidence.id,
    });
    expect(active.conditionBuilderCostSnapshot).toEqual(prepared.conditionBuilderCostSnapshot);
  });

  it("rejects an apply_paper request without a stable idempotency key before creating a session", async () => {
    const strategy = conditionBuilderStrategy();
    const response = await mutateStrategy(new Request(
      "http://localhost/api/rextora/strategies",
      {
        method: "POST",
        headers: {
          "content-type": "application/json",
          Cookie: actorCookie,
          Origin: "http://localhost",
        },
        body: JSON.stringify({ action: "apply_paper", id: strategy.id }),
      },
    ));

    expect(response.status).toBe(400);
    expect(await response.json()).toMatchObject({ ok: false, error: expect.stringContaining("재시도 보호 키") });
    expect(getPaperSession("", { rootDir: paperRoot })).toBeNull();
  });

  it("rejects verified-looking evidence owned by a different user", () => {
    const strategy = conditionBuilderStrategy();
    const evidence = saveCompletedBacktestEvidence(strategy.id, strategy.strategyHash!);
    expect(() => preparePaperSessionService(
      { strategyId: strategy.id, backtestRunId: evidence.id, symbol: "BTCUSDT", timeframe: "15m" },
      { actor: { userId: "another-owner", role: "operator" }, rootDir: paperRoot, manageExecutor: false },
    )).toThrow(expect.objectContaining({ code: "STRATEGY_ACCESS_DENIED" }));
    expect(fs.readdirSync(paperRoot).filter((name) => name.endsWith(".json"))).toEqual([]);
  });

  it("fails closed if a persisted cost snapshot no longer matches the immutable Backtest evidence", async () => {
    const strategy = conditionBuilderStrategy();
    const evidence = saveCompletedBacktestEvidence(strategy.id, strategy.strategyHash!);
    const prepared = preparePaperSessionService(
      { strategyId: strategy.id, backtestRunId: evidence.id, symbol: "BTCUSDT", timeframe: "15m" },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    const file = path.join(paperRoot, `${prepared.id}.json`);
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown> & {
      conditionBuilderCostSnapshot: { feeRate: number };
    };
    record.conditionBuilderCostSnapshot.feeRate += 0.001;
    fs.writeFileSync(file, JSON.stringify(record, null, 2), "utf8");
    const before = fs.readFileSync(file, "utf8");

    await expect(approveAndStartPaperSession(
      { sessionId: prepared.id, strategyId: strategy.id },
      { actor, rootDir: paperRoot, manageExecutor: false },
    )).rejects.toMatchObject({ code: "STRATEGY_EXECUTION_UNSUPPORTED" });
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(JSON.parse(before)).toMatchObject({ status: "ready", exchangeCalled: false });
  });

  it("revalidates the cost evidence at the final Paper entry boundary", async () => {
    const strategy = conditionBuilderStrategy();
    const evidence = saveCompletedBacktestEvidence(strategy.id, strategy.strategyHash!);
    const prepared = preparePaperSessionService(
      { strategyId: strategy.id, backtestRunId: evidence.id, symbol: "BTCUSDT", timeframe: "15m" },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    await approveAndStartPaperSession(
      { sessionId: prepared.id, strategyId: strategy.id },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    const file = path.join(paperRoot, `${prepared.id}.json`);
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown> & {
      conditionBuilderCostSnapshot: { feeRate: number };
    };
    record.conditionBuilderCostSnapshot.feeRate += 0.001;
    fs.writeFileSync(file, JSON.stringify(record, null, 2), "utf8");
    const positionsBefore = getAllPaperPositions();
    const ordersBefore = getPaperOrderHistory();
    const signal: SafeV44SignalResult = {
      symbol: "BTCUSDT",
      side: "LONG",
      signalType: "trend_long",
      passed: true,
      score: 1,
      entryReason: "fixture",
      rejectReason: null,
      indicators: null,
      paramsHash: "fixture-params",
      cooldownActive: false,
      inRange: false,
    };
    const risk: RiskEngineResult = {
      entryPrice: 100,
      stopLossPrice: 99,
      takeProfitPrice: 102,
      trailingStopDistance: 0,
      leverage: 1,
      marginAmount: 100,
      positionNotional: 100,
      sizeMultiplier: 1,
      quantity: 1,
      maxHoldBars: 10,
      useTrailing: false,
      riskReason: "fixture",
    };

    const result = await executePaperEntryFromSignal({
      signal,
      risk,
      strategyName: "fixture",
      paramsHash: "fixture-params",
      paperSessionId: prepared.id,
      paperStrategyId: strategy.id,
      paperStrategyExecutionKind: "condition_builder",
    });

    expect(result.ok).toBe(false);
    expect(result.message).toContain("비용 근거가 바뀌었거나 무효화");
    expect(getAllPaperPositions()).toEqual(positionsBefore);
    expect(getPaperOrderHistory()).toEqual(ordersBefore);
    expect(JSON.parse(fs.readFileSync(file, "utf8")).exchangeCalled).toBe(false);
  });

  it("settles an isolated persisted Paper close with the session's verified Backtest rates", async () => {
    const strategy = conditionBuilderStrategy();
    const evidence = saveCompletedBacktestEvidence(strategy.id, strategy.strategyHash!);
    const prepared = preparePaperSessionService(
      { strategyId: strategy.id, backtestRunId: evidence.id, symbol: "BTCUSDT", timeframe: "15m" },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    const active = await approveAndStartPaperSession(
      { sessionId: prepared.id, strategyId: strategy.id },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    const snapshot = active.conditionBuilderCostSnapshot!;
    recordPaperEntryFromSafe({
      symbol: "BTCUSDT",
      side: "LONG",
      signalType: "CONDITION_BUILDER",
      entryReason: "isolated fixture",
      score: 1,
      entryPrice: 100,
      stopLoss: 99,
      takeProfit: 102,
      leverage: 1,
      quantity: 1,
      margin: 100,
      strategyName: "isolated fixture",
      paramsHash: "fixture-params",
      paperSessionId: active.id,
      paperStrategyId: strategy.id,
      paperStrategyExecutionKind: "condition_builder",
      conditionBuilderCostSnapshot: snapshot,
    });

    const closed = recordPaperExit("BTCUSDT", 101, "fixture close");
    const storedTrade = loadUnifiedTradeResults().find(
      (trade) => trade.id.startsWith("safe-close-paper-safe-BTCUSDT-") && trade.paperSessionId === active.id,
    );
    const expected = settleConditionBuilderTrade({
      side: "LONG",
      entryPrice: 100,
      exitPrice: 101,
      allocatedBalance: 100,
      feeRate: snapshot.feeRate,
      slippageRate: snapshot.slippageRate,
      fundingRate: snapshot.fundingRate,
      applyFunding: snapshot.applyFunding,
      spreadRate: snapshot.spreadRate,
      applySpread: snapshot.applySpread,
    });

    expect(closed?.phase).toBe("exit");
    expect(storedTrade?.grossPnl).toBeCloseTo(expected.grossPnlUsdt, 10);
    expect(storedTrade?.netPnl).toBeCloseTo(expected.netPnlUsdt, 10);
    expect(storedTrade?.fee).toBeCloseTo(expected.feeCostUsdt, 10);
    expect(storedTrade?.slippage).toBeCloseTo(expected.slippageCostUsdt, 10);
    expect(getOpenPositions().filter((position) => position.paperSessionId === active.id)).toEqual([]);
    expect(getPaperOrderHistory().filter((order) => order.type === "청산")).toHaveLength(1);
    expect(getPaperSession(active.id, { rootDir: paperRoot })).toMatchObject({
      status: "active",
      exchangeCalled: false,
    });
  });

  it("retains isolated Paper activation for supported non-condition-builder strategies", async () => {
    const strategy = createStrategy({
      name: "isolated safe-params execution gate fixture",
      ownerUserId: actor.userId,
      strategyType: "safe_params",
    });
    const session = preparedSession(strategy.id);

    const activated = await approveAndStartPaperSession(
      { sessionId: session.id, strategyId: strategy.id },
      { rootDir: paperRoot, actor, manageExecutor: false },
    );

    expect(activated).toMatchObject({
      id: session.id,
      status: "active",
      exchangeCalled: false,
    });
    expect(readExchangeOrderAttempts()).toEqual([]);
  });

  it("does not activate a changed event-sequence strategy or call the exchange order adapter", async () => {
    const strategy = createStrategy({
      name: "isolated event-sequence stale approval",
      ownerUserId: actor.userId,
      strategyType: "condition_builder",
    });
    const definition = defaultDefinition({
      strategyId: strategy.id,
      strategyName: strategy.name,
      strategyType: "condition_builder",
      safeParams: strategy.params,
      eventSequence: buildOrderBlockLongSequence({
        penetrationPct: 0.2,
        stopAtrMult: 1,
        tpAtrMult: 2,
        maxHoldBars: 24,
        zoneLookback: 5,
      }),
    });
    saveStrategy(strategy.id, { definition });
    const prepared = preparePaperSessionService(
      { strategyId: strategy.id, symbol: "BTCUSDT", timeframe: "15m", requireApproval: true },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    const file = path.join(paperRoot, `${prepared.id}.json`);
    const before = fs.readFileSync(file, "utf8");
    const strategyFile = path.join(process.env.REXTORA_STRATEGIES_DIR!, `${strategy.id}.json`);
    const stored = JSON.parse(fs.readFileSync(strategyFile, "utf8")) as {
      strategyHash: string;
      definition: { eventSequence: { steps: Array<{ kind: string; params: { zoneLookback?: number } }> } };
    };
    const creation = stored.definition.eventSequence.steps.find((step) => step.kind === "pattern_creation");
    expect(creation).toBeTruthy();
    creation!.params.zoneLookback = 11;
    stored.strategyHash = `${stored.strategyHash.slice(0, 63)}${stored.strategyHash.endsWith("a") ? "b" : "a"}`;
    fs.writeFileSync(strategyFile, JSON.stringify(stored), "utf8");
    expect(getStrategyById(strategy.id)?.strategyHash).not.toBe(prepared.strategyHash);

    await expect(approveAndStartPaperSession(
      { sessionId: prepared.id, strategyId: strategy.id },
      { actor, rootDir: paperRoot, manageExecutor: false },
    )).rejects.toMatchObject({ code: "STRATEGY_CHANGED_AFTER_APPROVAL" });
    expect(fs.readFileSync(file, "utf8")).toBe(before);
    expect(readExchangeOrderAttempts()).toEqual([]);

    await expect(placeFuturesOrder({
      symbol: "BTCUSDT",
      side: "BUY",
      type: "MARKET",
      quantity: 1,
    })).rejects.toBeInstanceOf(LiveTradeBlockedError);
    expect(readExchangeOrderAttempts().map((attempt) => attempt.source)).toEqual([
      "blocked:POST:/fapi/v1/order",
    ]);
  });

  it("activates one approved event-sequence session and rejects a duplicate start", async () => {
    const strategy = createStrategy({
      name: "isolated event-sequence single approval",
      ownerUserId: actor.userId,
      strategyType: "condition_builder",
    });
    saveStrategy(strategy.id, {
      definition: defaultDefinition({
        strategyId: strategy.id,
        strategyName: strategy.name,
        strategyType: "condition_builder",
        safeParams: strategy.params,
        eventSequence: buildOrderBlockLongSequence({
          penetrationPct: 0.2,
          stopAtrMult: 1,
          tpAtrMult: 2,
          maxHoldBars: 24,
          zoneLookback: 5,
        }),
      }),
    });
    const prepared = preparePaperSessionService(
      { strategyId: strategy.id, symbol: "BTCUSDT", timeframe: "15m", requireApproval: true },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    const started = await approveAndStartPaperSession(
      { sessionId: prepared.id, strategyId: strategy.id, idempotencyKey: "r19-single-approval" },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    const replay = await approveAndStartPaperSession(
      { sessionId: prepared.id, strategyId: strategy.id, idempotencyKey: "r19-single-approval" },
      { actor, rootDir: paperRoot, manageExecutor: false },
    );
    expect(replay).toMatchObject({
      id: started.id,
      status: "active",
      strategyHash: prepared.strategyHash,
      exchangeCalled: false,
      version: started.version,
    });
    await expect(approveAndStartPaperSession(
      { sessionId: prepared.id, strategyId: strategy.id },
      { actor, rootDir: paperRoot, manageExecutor: false },
    )).rejects.toMatchObject({ code: "DUPLICATE_START" });
    expect(fs.readdirSync(paperRoot).filter((name) => /^paper_.*\.json$/.test(name))).toEqual([
      `${prepared.id}.json`,
    ]);
    expect(readExchangeOrderAttempts()).toEqual([]);
  });
});
