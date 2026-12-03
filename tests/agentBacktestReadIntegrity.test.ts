import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  fetchBacktestFacts,
  fetchCompareFacts,
  fetchFirstRunFacts,
  fetchFactsForIntent,
  fetchPaperStartFacts,
  fetchRecommendNextFacts,
  fetchRiskFacts,
} from "../src/lib/rextora/agent/agentDataFetcher";
import { classifyFirstRunStatus } from "../src/lib/rextora/firstRun/firstRunStatus";
import { buildDecisionContext } from "../src/lib/rextora/agent/decisionContext";
import {
  handleBacktestDetail,
  handleBacktestList,
} from "../src/lib/rextora/agent/v2/tools/readHandlers";
import { createStrategy, ensureStrategyStore } from "../src/lib/rextora/strategy/strategyStore";
import { saveBacktestResult } from "../src/lib/rextora/backtest/backtestStore";
import type { BacktestReport } from "../src/lib/rextora/backtest/backtestTypes";

const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_BACKTESTS_DIR",
] as const;

describe("AI Backtest evidence read integrity", () => {
  let root = "";
  let previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

  beforeEach(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-backtest-integrity-"));
    previousEnv = Object.fromEntries(
      ENV_KEYS.flatMap((key) => process.env[key] == null ? [] : [[key, process.env[key]!]]),
    );
    process.env.REXTORA_DATA_DIR = path.join(root, "data");
    process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
    process.env.REXTORA_BACKTESTS_DIR = path.join(root, "backtests");
    ensureStrategyStore();
  });

  afterEach(() => {
    for (const key of ENV_KEYS) {
      const value = previousEnv[key];
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    fs.rmSync(root, { recursive: true, force: true });
  });

  function writeCorruptIndexedRun() {
    const directory = process.env.REXTORA_BACKTESTS_DIR!;
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(directory + "/index.json", JSON.stringify([
      { id: "bt_corrupt_fixture", strategyId: "strategy_fixture", createdAt: "2026-10-21T00:00:00.000Z" },
    ]));
    fs.writeFileSync(directory + "/bt_corrupt_fixture.json", "{ invalid json");
  }

  it("keeps a genuinely empty Backtest store distinct from read failure", async () => {
    await expect(fetchBacktestFacts(undefined, { userId: "owner", role: "operator" }))
      .resolves.toContainEqual(expect.objectContaining({ labelKo: "저장된 백테스트", value: "없음" }));
    await expect(fetchRiskFacts()).resolves.toContainEqual(
      expect.objectContaining({ labelKo: "백테스트 기반 리스크 데이터", value: "없음" }),
    );
  });

  it("does not turn a corrupt indexed run into empty Backtest or risk evidence", async () => {
    writeCorruptIndexedRun();

    await expect(fetchBacktestFacts(undefined, { userId: "owner", role: "operator" }))
      .resolves.toContainEqual(expect.objectContaining({ value: "백테스트 저장소를 읽을 수 없습니다." }));
    await expect(fetchRiskFacts()).resolves.toContainEqual(
      expect.objectContaining({ value: "백테스트 저장소를 읽을 수 없습니다." }),
    );
  });

  it("surfaces corrupt Backtest evidence as an unavailable comparison instead of no runs", async () => {
    writeCorruptIndexedRun();
    await expect(fetchCompareFacts("BTCUSDT", "ETHUSDT"))
      .resolves.toContainEqual(expect.objectContaining({ value: "아니오 — 저장소 조회 실패" }));
  });

  it("does not disclose a foreign-owned Backtest through a readable strategy in symbol comparison", async () => {
    const strategy = createStrategy({
      name: "Owned strategy with foreign run fixture",
      ownerUserId: "comparison-owner",
      strategyType: "safe_params",
    });
    const foreignRun = saveBacktestResult({
      config: {
        strategyId: strategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
        costStressMultipliers: [1],
        costGuardK: 3,
        dataMode: "synthetic-test",
      },
      report: {
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        strategyName: strategy.name,
        sourceStatus: "completed",
        symbol: "BTCUSDT",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromDate: "2026-01-01",
        toDate: "2026-01-02",
        requestedFrom: null,
        requestedTo: null,
        actualFirstCandleTime: null,
        actualLastCandleTime: null,
        candleCount: 0,
        processedCandleCount: 0,
        totalReturn: 0.42,
        mdd: -0.77,
        tradeCount: 999,
        winRate: 0.99,
        profitFactor: 12,
        endingBalance: 14_200,
        dataSource: "synthetic-test",
      } as BacktestReport,
      trades: [],
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      sourceType: "user_backtest_run",
      status: "completed",
      ownerUserId: "another-user",
    });

    const facts = await fetchCompareFacts("BTCUSDT", "ETHUSDT", {
      userId: "comparison-owner",
      role: "operator",
    });

    expect(facts.find((item) => item.labelKo === "BTCUSDT 최신 백테스트")?.value)
      .toBe("없음");
    expect(JSON.stringify(facts)).not.toContain(foreignRun.id);
    expect(JSON.stringify(facts)).not.toContain("-77.0%");
    expect(JSON.stringify(facts)).not.toContain("999회");
  });

  it("limits authenticated AI risk summaries to the viewer's own Backtest evidence", async () => {
    const ownerStrategy = createStrategy({
      name: "Risk summary owner strategy",
      ownerUserId: "risk-summary-owner",
      strategyType: "safe_params",
    });
    const otherStrategy = createStrategy({
      name: "Risk summary other strategy",
      ownerUserId: "risk-summary-other",
      strategyType: "safe_params",
    });
    const persistRun = (
      strategy: ReturnType<typeof createStrategy>,
      ownerUserId: string,
      totalReturn: number,
      mdd: number,
      tradeCount: number,
    ) => saveBacktestResult({
      config: {
        strategyId: strategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
        costStressMultipliers: [1],
        costGuardK: 3,
        dataMode: "synthetic-test",
      },
      report: {
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        strategyName: strategy.name,
        sourceStatus: "completed",
        symbol: "BTCUSDT",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromDate: "2026-01-01",
        toDate: "2026-01-02",
        requestedFrom: null,
        requestedTo: null,
        actualFirstCandleTime: null,
        actualLastCandleTime: null,
        candleCount: 0,
        processedCandleCount: 0,
        totalReturn,
        mdd,
        tradeCount,
        winRate: totalReturn === 0.05 ? 0.6 : 0.99,
        profitFactor: totalReturn === 0.05 ? 1.5 : 99,
        endingBalance: 10_000 * (1 + totalReturn),
        dataSource: "synthetic-test",
      } as BacktestReport,
      trades: [],
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      sourceType: "user_backtest_run",
      status: "completed",
      ownerUserId,
    });
    persistRun(ownerStrategy, "risk-summary-owner", 0.05, -0.1, 20);
    persistRun(otherStrategy, "risk-summary-other", 0.4, -0.9, 999);

    const facts = await fetchFactsForIntent(
      "risk_summary",
      {},
      null,
      { userId: "risk-summary-owner", role: "operator" },
    );

    expect(facts).toContainEqual(expect.objectContaining({ labelKo: "분석 대상 백테스트", value: "1개" }));
    expect(facts).toContainEqual(expect.objectContaining({ labelKo: "평균 MDD", value: "10.0%" }));
    expect(facts).toContainEqual(expect.objectContaining({ labelKo: "최대 MDD", value: "10.0%" }));
    expect(facts).toContainEqual(expect.objectContaining({ labelKo: "평균 수익률", value: "5.00%" }));
    expect(facts).not.toContainEqual(expect.objectContaining({ labelKo: "최대 MDD", value: "90.0%" }));
    expect(JSON.stringify(facts)).not.toContain("999");
  });

  it("blocks a foreign-owned Backtest from list and detail tools even when its strategy is readable", async () => {
    const strategy = createStrategy({
      name: "Readable strategy with foreign Backtest",
      ownerUserId: "tool-owner",
      strategyType: "safe_params",
    });
    const run = saveBacktestResult({
      config: {
        strategyId: strategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
        costStressMultipliers: [1],
        costGuardK: 3,
        dataMode: "synthetic-test",
      },
      report: {
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        strategyName: strategy.name,
        sourceStatus: "completed",
        symbol: "BTCUSDT",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromDate: "2026-01-01",
        toDate: "2026-01-02",
        requestedFrom: null,
        requestedTo: null,
        actualFirstCandleTime: null,
        actualLastCandleTime: null,
        candleCount: 0,
        processedCandleCount: 0,
        totalReturn: 0.25,
        mdd: -0.4,
        tradeCount: 500,
        winRate: 0.9,
        profitFactor: 5,
        endingBalance: 12_500,
        dataSource: "synthetic-test",
      } as BacktestReport,
      trades: [],
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      sourceType: "user_backtest_run",
      status: "completed",
      ownerUserId: "tool-other-owner",
    });
    const context = {
      sessionId: "tool-owner-session",
      userId: "tool-owner",
      userRole: "operator" as const,
      approved: false,
    };

    await expect(handleBacktestList({}, context)).resolves.toMatchObject({ count: 0, runs: [] });
    await expect(handleBacktestDetail({ runId: run.id }, context))
      .rejects.toThrow("BACKTEST_ACCESS_DENIED");
  });

  it("quarantines ownerless legacy Backtests from ordinary AI readers despite a readable strategy", async () => {
    const strategy = createStrategy({
      name: "Readable strategy with ownerless legacy Backtest",
      ownerUserId: "legacy-viewer",
      strategyType: "safe_params",
    });
    const run = saveBacktestResult({
      config: {
        strategyId: strategy.id,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
        costStressMultipliers: [1],
        costGuardK: 3,
        dataMode: "synthetic-test",
      },
      report: {
        strategyId: strategy.id,
        strategyHash: strategy.strategyHash,
        strategyName: strategy.name,
        sourceStatus: "completed",
        symbol: "BTCUSDT",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromDate: "2026-01-01",
        toDate: "2026-01-02",
        requestedFrom: null,
        requestedTo: null,
        actualFirstCandleTime: null,
        actualLastCandleTime: null,
        candleCount: 0,
        processedCandleCount: 0,
        totalReturn: 0.2,
        mdd: -0.3,
        tradeCount: 50,
        winRate: 0.7,
        profitFactor: 2,
        endingBalance: 12_000,
        dataSource: "synthetic-test",
      } as BacktestReport,
      trades: [],
      strategyId: strategy.id,
      strategyHash: strategy.strategyHash,
      sourceType: "user_backtest_run",
      status: "completed",
    });
    const viewer = { userId: "legacy-viewer", role: "operator" as const };
    const toolContext = {
      sessionId: "legacy-viewer-session",
      userId: viewer.userId,
      userRole: viewer.role,
      approved: false,
    };

    await expect(fetchBacktestFacts(undefined, viewer, { requestedRunId: run.id }))
      .resolves.toEqual([expect.objectContaining({ labelKo: "선택 백테스트", value: "없음" })]);
    await expect(fetchCompareFacts("BTCUSDT", "ETHUSDT", viewer))
      .resolves.toContainEqual(expect.objectContaining({ labelKo: "BTCUSDT 최신 백테스트", value: "없음" }));
    await expect(fetchFactsForIntent("risk_summary", {}, null, viewer))
      .resolves.toEqual([expect.objectContaining({ labelKo: "백테스트 기반 리스크 데이터", value: "없음" })]);
    await expect(handleBacktestList({}, toolContext)).resolves.toMatchObject({ count: 0, runs: [] });
    await expect(handleBacktestDetail({ runId: run.id }, toolContext))
      .rejects.toThrow("BACKTEST_ACCESS_DENIED");
  });

  it("reports Paper evidence unavailable when the Backtest store cannot be read", async () => {
    writeCorruptIndexedRun();
    await expect(fetchPaperStartFacts(undefined, { userId: "owner", role: "operator" }))
      .resolves.toContainEqual(expect.objectContaining({ value: "Paper 준비 근거 확인 불가" }));
  });

  it("fails the read-only Backtest-list tool instead of returning a successful empty list", async () => {
    writeCorruptIndexedRun();
    await expect(handleBacktestList({}, {
      sessionId: "isolated-session",
      userId: "owner",
      userRole: "operator",
      approved: false,
    })).rejects.toThrow("BACKTEST_STORE_RECORD_INVALID");
  });

  it("does not classify a corrupt Backtest store as an empty first-run workspace", async () => {
    const directory = process.env.REXTORA_BACKTESTS_DIR!;
    fs.mkdirSync(directory, { recursive: true });
    fs.writeFileSync(directory + "/index.json", "{ invalid index");

    const status = classifyFirstRunStatus();
    expect(status.mode).toBe("UNAVAILABLE");
    expect(status.evidenceReadStatus).toBe("unavailable");
    expect(status.readErrorSources).toContain("backtest_store");
    await expect(fetchFirstRunFacts()).resolves.toContainEqual(
      expect.objectContaining({ labelKo: "최초 실행 모드", value: "UNAVAILABLE" }),
    );
    const recommendationFacts = await fetchRecommendNextFacts();
    expect(recommendationFacts).toContainEqual(
      expect.objectContaining({ labelKo: "권장 다음 작업", value: "저장 근거 확인" }),
    );
    const decision = buildDecisionContext("recommend_next", recommendationFacts);
    expect(decision.recommendedActionKo).toContain("저장 근거");
    expect(decision.explanationKo).toContain("판단할 수 없습니다");
  });
});
