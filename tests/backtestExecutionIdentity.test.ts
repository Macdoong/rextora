import { describe, expect, it, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import {
  backtestResultHash,
  getSavedBacktest,
  listSavedBacktestsForStrategy,
  saveBacktestResult,
} from "../src/lib/rextora/backtest/backtestStore";
import {
  CHART_EVIDENCE_SCHEMA_VERSION,
  loadChartEvidence,
  resolveChartEvidence,
  saveChartEvidence,
} from "../src/lib/rextora/backtest/chartEvidenceStore";
import {
  formatSavedRunOptionLabel,
  backtestStatusLabelKo,
} from "../src/lib/rextora/backtest/savedRunLabels";
import {
  EQUITY_BASIS,
  EQUITY_BASIS_HELP_KO,
  EQUITY_BASIS_TITLE_KO,
} from "../src/lib/rextora/backtest/equityBasis";
import type {
  BacktestConfig,
  BacktestReport,
  BacktestTrade,
  SavedBacktestResult,
} from "../src/lib/rextora/backtest/backtestTypes";
import { overrideRextoraDataDir } from "./helpers/productionResearchBaseline";

const ROOT = path.resolve(__dirname, "..");

function stubReport(
  strategyId: string,
  from: string,
  to: string,
  ret: number,
  mdd = -0.05,
): BacktestReport {
  return {
    strategyId,
    strategyHash: "dbd658af74bc",
    strategyName: "test",
    symbol: "BTCUSDT",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    fromDate: from,
    toDate: to,
    requestedFrom: null,
    requestedTo: null,
    actualFirstCandleTime: null,
    actualLastCandleTime: null,
    candleCount: 100,
    processedCandleCount: 100,
    dataSource: "binance",
    totalReturn: ret,
    mdd,
    tradeCount: 12,
    winRate: 0.5,
    averageTrade: 0.01,
    profitFactor: 1.17,
    maxConsecutiveLosses: 2,
    feeImpact: 0,
    feeTotal: 0,
    slippageTotal: 0,
    fundingTotal: 0,
    spreadTotal: 0,
    costs: {
      fees: 0,
      slippage: 0,
      funding: 0,
      spread: 0,
      totalTradingCost: 10,
      totalCostUsdt: 10,
      grossPnLBeforeCosts: 100,
      netPnLAfterCosts: 90,
    },
    monthlyReturns: [],
    negativeMonths: 0,
    startingBalance: 10_000,
    endingBalance: 10_000 * (1 + ret),
    validation: {
      paramsHashVerified: true,
      feesApplied: true,
      slippageApplied: true,
      fundingApplied: true,
      spreadApplied: true,
      noRealOrders: true,
    },
  };
}

function baseConfig(): BacktestConfig {
  return {
    strategyId: "custom_mrxjff7z",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    fromOpenTime: Date.parse("2026-01-25T00:00:00.000Z"),
    toOpenTime: Date.parse("2026-07-24T00:00:00.000Z"),
    balance: 10_000,
    feeRate: 0.0004,
    slippageRate: 0.0002,
    fundingRate: 0.0001,
    applyFunding: false,
    applySpread: false,
    spreadRate: 0.0001,
    costStressMultipliers: [1],
    costGuardK: 3,
  };
}

describe("backtest execution identity and UX polish", () => {
  let prevCwd: string;
  let tmp: string;
  let restoreDataDir: (() => void) | undefined;

  beforeEach(() => {
    tmp = fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), "rextora-bt-exec-")));
    prevCwd = process.cwd();
    process.chdir(tmp);
    const dataRoot = path.join(tmp, "isolated-data");
    fs.mkdirSync(path.join(dataRoot, "backtests"), { recursive: true });
    restoreDataDir = overrideRextoraDataDir(dataRoot);
  });

  afterEach(() => {
    restoreDataDir?.();
    restoreDataDir = undefined;
    process.chdir(prevCwd);
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("creates unique backtestRunId for identical executions while sharing resultHash", () => {
    const config = baseConfig();
    const report = stubReport("custom_mrxjff7z", "2026-01-25", "2026-07-24", 0.0258, -0.5967);
    const trades: BacktestTrade[] = [];
    const a = saveBacktestResult({
      config,
      report,
      trades,
      sourceType: "user_backtest_run",
      strategyId: "custom_mrxjff7z",
      strategyHash: "dbd658af74bc",
      sourceParamsHash: "candidate-source-hash",
      requestedAt: "2026-07-24T01:00:00.000Z",
      startedAt: "2026-07-24T01:00:01.000Z",
      completedAt: "2026-07-24T01:00:02.000Z",
      hasChartEvidence: true,
    });
    const reloadedA = getSavedBacktest(a.id);
    const listedA = listSavedBacktestsForStrategy("custom_mrxjff7z")
      .find((run) => run.id === a.id);
    for (const reloaded of [reloadedA, listedA]) {
      expect(reloaded?.config).toMatchObject({
        feeRate: config.feeRate,
        slippageRate: config.slippageRate,
        fundingRate: config.fundingRate,
        applyFunding: config.applyFunding,
        applySpread: config.applySpread,
        spreadRate: config.spreadRate,
        costGuardK: config.costGuardK,
      });
    }
    // Own chart sidecar for A
    saveChartEvidence({
      runId: a.id,
      symbol: "BTCUSDT",
      timeframe: "15m",
      dataVersion: "binance",
      actualFirstCandleTime: null,
      actualLastCandleTime: null,
      processedCandleCount: 2,
      candles: [
        { openTime: 1, open: 1, high: 1, low: 1, close: 1, volume: 1 },
        { openTime: 2, open: 1, high: 1, low: 1, close: 1, volume: 1 },
      ] as never,
      equityCurve: [10000, 10258],
      chartSamplingApplied: false,
    });

    const b = saveBacktestResult({
      config,
      report,
      trades,
      sourceType: "user_backtest_run",
      strategyId: "custom_mrxjff7z",
      strategyHash: "dbd658af74bc",
      requestedAt: "2026-07-24T02:00:00.000Z",
      startedAt: "2026-07-24T02:00:01.000Z",
      completedAt: "2026-07-24T02:00:02.000Z",
      hasChartEvidence: true,
    });

    expect(a.id).not.toBe(b.id);
    expect(a.sourceParamsHash).toBe("candidate-source-hash");
    expect(a.backtestRunId).not.toBe(b.backtestRunId);
    expect(a.resultHash).toBe(b.resultHash);
    expect(a.resultHash).toBe(backtestResultHash(a));
    expect(b.deduplicatedResult).toBe(true);
    expect(b.reusedResultFromRunId).toBe(a.id);
    expect(b.chartEvidenceRef).toBe(a.id);
    expect(a.requestedAt).not.toBe(b.requestedAt);
    expect(a.completedAt).not.toBe(b.completedAt);

    const listed = listSavedBacktestsForStrategy("custom_mrxjff7z");
    expect(listed.map((r) => r.id).sort()).toEqual([a.id, b.id].sort());

    const resolved = resolveChartEvidence({
      runId: b.id,
      chartEvidenceRef: b.chartEvidenceRef,
    });
    expect(resolved?.runId).toBe(a.id);
    expect(resolved?.equityBasis).toBe(EQUITY_BASIS);
    expect(resolved?.schemaVersion).toBe(CHART_EVIDENCE_SCHEMA_VERSION);
    expect(process.cwd()).not.toBe(ROOT);
  });

  it("keeps legacy combined run/result records readable", () => {
    const legacy: SavedBacktestResult = {
      id: "bt_legacy_abc",
      createdAt: "2026-07-01T00:00:00.000Z",
      config: baseConfig(),
      report: stubReport("custom_mrxjff7z", "2026-01-01", "2026-02-01", 0.1),
      trades: [],
    };
    fs.writeFileSync(
      path.join(tmp, "isolated-data", "backtests", "bt_legacy_abc.json"),
      JSON.stringify(legacy, null, 2),
      "utf8",
    );
    fs.writeFileSync(
      path.join(tmp, "isolated-data", "backtests", "index.json"),
      JSON.stringify([
        {
          id: "bt_legacy_abc",
          strategyId: "custom_mrxjff7z",
          createdAt: legacy.createdAt,
          totalReturn: 0.1,
          mdd: -0.05,
        },
      ]),
      "utf8",
    );
    const loaded = getSavedBacktest("bt_legacy_abc");
    expect(loaded?.id).toBe("bt_legacy_abc");
    expect(loaded?.report.totalReturn).toBe(0.1);
    expect(loadChartEvidence("bt_legacy_abc")).toBeNull();
  });

  it("formats compact localized saved-run labels without raw ISO primary text", () => {
    const peers = [
      {
        id: "a",
        createdAt: "2026-07-24T05:25:00.000Z",
        status: "completed" as const,
        report: {
          symbol: "BTCUSDT",
          fromDate: "2026-01-25",
          toDate: "2026-07-24",
        },
      },
      {
        id: "b",
        createdAt: "2026-07-24T06:40:00.000Z",
        status: "completed" as const,
        report: {
          symbol: "BTCUSDT",
          fromDate: "2026-01-25",
          toDate: "2026-07-24",
        },
      },
    ];
    const labelA = formatSavedRunOptionLabel(peers[0]!, peers);
    const labelSolo = formatSavedRunOptionLabel(peers[0]!, [peers[0]!]);
    expect(labelSolo).toBe("BTCUSDT · 2026-01-25 ~ 2026-07-24 · 완료");
    expect(labelA).toMatch(/BTCUSDT · 2026-01-25 ~ 2026-07-24 · \d{2}:\d{2}/);
    expect(labelA).not.toContain("T05:25");
    expect(labelA).not.toContain("bt_");
    expect(backtestStatusLabelKo("failed")).toBe("실패");
    expect(backtestStatusLabelKo("running")).toBe("실행 중");
  });

  it("documents trade-exit equity basis and never fabricates candle MTM", () => {
    expect(EQUITY_BASIS).toBe("trade_exit_realized");
    expect(EQUITY_BASIS_TITLE_KO).toBe("실현 자산곡선");
    expect(EQUITY_BASIS_HELP_KO).toContain("청산 시점");
    const engine = fs.readFileSync(
      path.join(ROOT, "src/lib/rextora/backtest/backtestEngine.ts"),
      "utf8",
    );
    // Equity is pushed at trade close, not every candle iteration unconditionally
    expect(engine).toContain("equityCurve.push(equity)");
    expect(engine).not.toMatch(/markToMarket|mtmEquity|candleEquity/i);
  });
});

describe("backtest polish UI source contracts", () => {
  const wb = () =>
    fs.readFileSync(
      path.join(ROOT, "components/rextora/backtest/BacktestReviewWorkbench.tsx"),
      "utf8",
    );
  const av = () =>
    fs.readFileSync(
      path.join(ROOT, "components/rextora/charts/BacktestAnalysisView.tsx"),
      "utf8",
    );

  it("uses beginner-friendly completion messaging and reuse note", () => {
    const src = wb();
    expect(src).toContain("백테스트가 완료되고 저장되었습니다.");
    expect(src).toContain("백테스트 실행 중입니다.");
    expect(src).toContain("백테스트를 준비하고 있습니다.");
    expect(src).toContain("백테스트 실행에 실패했습니다.");
    expect(src).toContain("동일한 조건의 기존 계산 결과를 사용했습니다.");
    expect(src).toContain("이번 실행 기록은 새로 저장되었습니다.");
    expect(src).toContain("formatSavedRunOptionLabel");
  });

  it("shows shared Paper/Live block once when codes match", () => {
    const src = wb();
    expect(src).toContain("다음 단계 진행 조건 미충족");
    expect(src).toContain("sharedPromotionBlock");
    expect(src).toContain("모의매매 조건 미충족");
    expect(src).toContain("실전 단계 이용 전 확인");
    expect(src).toContain("backtest-paper-block-reason");
    expect(src).toContain("backtest-live-block-reason");
  });

  it("keeps supporting evidence separate from the primary KPI hero", () => {
    const src = av();
    const evidence = src.slice(
      src.indexOf('data-testid="backtest-evidence-metrics"'),
      src.indexOf('data-testid="backtest-extra-metrics"'),
    );
    expect(evidence).toContain('data-testid="backtest-evidence-metrics"');
    expect(src).not.toContain('data-testid="backtest-primary-metrics"');
    expect(evidence).not.toContain('label: "순수익률"');
    expect(evidence).not.toContain('label: "최대 낙폭"');
    expect(evidence).not.toContain('label: "순손익"');
    expect(evidence).toContain('label: "이익 거래"');
    expect(evidence).toContain('label: "손실 거래"');
    expect(evidence).toContain('label: "별도 차감 비용"');
    expect(src).toContain("추가 위험 지표");
    expect(src).toContain("summary-mdd-warning");
    expect(src).toContain("summary-cost-warning");
  });

  it("tab navigation order and active state wiring are present", () => {
    const src = wb();
    const navStart = src.indexOf("workbenchSections");
    const navEnd = src.indexOf("selectWorkbenchSection");
    expect(navStart).toBeGreaterThan(0);
    expect(navEnd).toBeGreaterThan(navStart);
    const nav = src.slice(navStart, navEnd);
    expect(nav).toContain('{ id: "overview", label: "개요" }');
    expect(nav).toContain('{ id: "price", label: "차트" }');
    expect(nav).toContain('{ id: "trades", label: "거래" }');
    expect(nav).toContain('{ id: "equity", label: "성과·위험" }');
    expect(nav).toContain('{ id: "validation", label: "검증" }');
    expect(nav).toContain('id: "monthly"');
    expect(nav).toContain('id: "cost"');
    expect(nav).toContain('id: "timeline"');
    expect(nav).toContain('id: "advanced"');
    expect(nav).toContain('id: "technical"');
    expect(nav).toContain('id: "expert"');
    expect(src).toContain("activeNavSection");
    expect(src).toContain("selectWorkbenchSection");
    expect(src).toContain("analysisSection");
    expect(src).toContain('data-testid="backtest-more-section-select"');
    expect(src).toContain('aria-label="다른 백테스트 보기"');
    // Click-owned tabs — scroll-spy lock / bottom-gap pin removed.
    expect(src).not.toContain("navClickLocked");
    expect(src).not.toContain("scrollBottomGap");
    expect(src).not.toContain("IntersectionObserver");
  });

  it("places one primary KPI hero before settings and omits repeated overview metrics", () => {
    const src = wb();
    const headerAt = src.indexOf("<BacktestOperatorHeader");
    const heroAt = src.indexOf("{primaryKpiHero}");
    const runAt = src.indexOf('id="bt-run"');
    expect(headerAt).toBeGreaterThan(0);
    expect(heroAt).toBeGreaterThan(headerAt);
    expect(runAt).toBeGreaterThan(heroAt);
    expect(src.match(/<BacktestKpiGrid/g)).toHaveLength(1);
    expect(src).not.toContain("<BacktestOperatorAnalysis");
    expect(src).not.toContain('data-testid="backtest-statusbar"');
    expect(src).toContain('data-testid="backtest-history-disclosure"');
    expect(src).toContain("open={!historicalReview}");
    expect(src).toContain('data-testid="backtest-more-section-select"');
  });

  it("overlay controls keep three groups with accessible disabled reasons", () => {
    const src = av();
    expect(src).toContain("기본 표시");
    expect(src).toContain("기술 패턴");
    expect(src).toContain("패턴 감지");
    expect(src).toContain("pattern-group-status");
    expect(src).toContain("aria-describedby");
    expect(src).toContain("EQUITY_BASIS_TITLE_KO");
    expect(src).toContain("equity-basis-note");
  });
});
