import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  hashFile,
  installIsolatedStrategyStore,
  canonicalSafeSourcePath,
} from "./helpers/isolatedStrategyStore";
import { createSearchJob, saveSearchTrial } from "../src/lib/rextora/strategySearch/jobStore";
import {
  createEmptySearchPlan,
  saveSearchPlan,
} from "../src/lib/rextora/strategySearch/searchPlan";
import {
  areStructurallyNearDuplicates,
  buildResearchResultsSummary,
  buildStructureFingerprint,
  registerTrialForBacktest,
} from "../src/lib/rextora/strategySearch/researchResultsSummary";
import { resolveResearchOutcome } from "../src/lib/rextora/strategySearch/researchOutcome";
import { buildCompletedAnalysisContextApi } from "../src/lib/rextora/strategySearch/completedAnalysisContext";
import { completionReasonLabelKo as strategySearchReasonLabel } from "../components/rextora/strategySearch/formatters";
import { terminationReasonLabelKo } from "../src/lib/rextora/strategySearch/terminationReason";
import { saveJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { listStrategies } from "../src/lib/rextora/strategy/strategyStore";

import type { StrategySearchTrial } from "../src/lib/rextora/strategySearch/types";
import { RETIRED_SAFE_STRATEGY_ID } from "../src/lib/rextora/strategy/retiredSafeBaseline";


const tempRoots: string[] = [];
const cleanups: Array<() => void> = [];

afterEach(() => {
  for (const c of cleanups.splice(0)) c();
  for (const root of tempRoots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("research outcome presentation", () => {
  it("1. DEADLINE_REACHED displays normal completion", () => {
    const o = resolveResearchOutcome({
      status: "completed",
      completionReason: "DEADLINE_REACHED",
      preservedResultCount: 10,
    });
    expect(o.titleKo).toBe("AI 연구 완료");
    expect(o.isPresentedAsCompleted).toBe(true);
  });

  it.each(["interrupted", "cancelled", "failed"] as const)(
    "does not present a %s Search as completed when only its stored reason says deadline reached",
    (status) => {
      const outcome = resolveResearchOutcome({
        status,
        completionReason: "DEADLINE_REACHED",
        preservedResultCount: 3,
      });

      expect(outcome.isPresentedAsCompleted).toBe(false);
      expect(outcome.titleKo).not.toBe("AI 연구 완료");
      expect(outcome.usable).toBe(true);
    },
  );

  it("explains persisted Search budget and exhaustion stop reasons without implying final recommendation", () => {
    const cases = [
      ["MAX_CANDIDATE_BUDGET", "실험 한도 도달", "한도", "최종 추천이 아닙니다."],
      ["MAX_ITERATIONS", "실험 한도 도달", "한도", "최종 추천이 아닙니다."],
      ["SEARCH_SPACE_EXHAUSTED", "탐색 범위 소진", "범위", "별도의 검증과 위험·비용 검토로 판단합니다."],
      ["HARD_SAFETY_LIMIT", "시스템 안전 한도 도달", "안전 한도", "최종 추천 자격을 뜻하지 않습니다."],
      ["RESOURCE_SAFETY_LIMIT", "시스템 안전 한도 도달", "안전 한도", "최종 추천 자격을 뜻하지 않습니다."],
      ["MAX_RUNTIME", "AI 연구 완료", "탐색 시간이 끝나", "결과가 확정됐습니다."],
      ["QUALIFIED_TARGET_REACHED", "내부 탐색 목표 도달", "내부 기준", "Paper·Live 자격을 뜻하지 않습니다."],
    ] as const;

    for (const [completionReason, title, reasonCopy, limitationCopy] of cases) {
      const outcome = resolveResearchOutcome({
        status: "completed",
        completionReason,
        preservedResultCount: 2,
      });
      expect(outcome.titleKo).toBe(title);
      expect(outcome.detailKo).toContain(reasonCopy);
      expect(outcome.detailKo).toContain(limitationCopy);
      expect(outcome.usable).toBe(true);
      expect(outcome.isPresentedAsCompleted).toBe(true);
      expect(outcome.detailKo).not.toContain("정상적으로 완료됐습니다");
    }
  });

  it("keeps Search UI, completed-analysis API, and AI Desk labels aligned to the persisted terminal reason", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-reason-labels-"));
    tempRoots.push(root);
    const cases = [
      ["QUALIFIED_TARGET_REACHED", "내부 탐색 목표 도달"],
      ["MAX_CANDIDATE_BUDGET", "실험 한도 도달"],
      ["MAX_ITERATIONS", "실험 한도 도달"],
      ["DEADLINE_REACHED", "탐색 시간 종료"],
      ["MAX_RUNTIME", "탐색 시간 종료"],
      ["HARD_SAFETY_LIMIT", "시스템 안전 한도 도달"],
      ["RESOURCE_SAFETY_LIMIT", "시스템 안전 한도 도달"],
      ["SEARCH_SPACE_EXHAUSTED", "탐색 범위 소진"],
      ["USER_CANCELLED", "사용자가 중지함"],
      ["USER_STOPPED", "사용자가 중지함"],
    ] as const;
    const job = {
      id: "job-completion-labels",
      status: "completed",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      config: {
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        evaluationWindows: [{ id: "full", label: "전체", fromOpenTime: 0, toOpenTime: 1 }],
        passCriteria: {},
      },
    } as never;

    for (const [completionReason, expectedLabel] of cases) {
      const plan = { completionReason } as never;
      const apiContext = buildCompletedAnalysisContextApi(job, plan, { rootDir: root });
      expect(terminationReasonLabelKo(completionReason)).toBe(expectedLabel);
      expect(strategySearchReasonLabel(completionReason)).toBe(expectedLabel);
      expect(apiContext?.completionReasonLabelKo).toBe(expectedLabel);
    }
  });

  it("2. cancel_requested with preserved results displays partial results", () => {
    const o = resolveResearchOutcome({
      status: "cancel_requested",
      completionReason: "PAUSED",
      preservedResultCount: 1112,
    });
    expect(o.titleKo).toBe("중지 요청 중");
    expect(o.detailKo).toContain("중지 요청");
    expect(o.isPresentedAsCompleted).toBe(false);
  });

  it("3. PAUSED displays paused state", () => {
    const o = resolveResearchOutcome({
      status: "paused",
      completionReason: "PAUSED",
      preservedResultCount: 5,
    });
    expect(o.titleKo).toBe("일시정지");
    expect(o.isPresentedAsCompleted).toBe(false);
  });

  it("4. failed with preserved results displays partial results", () => {
    const o = resolveResearchOutcome({
      status: "failed",
      preservedResultCount: 3,
    });
    expect(o.titleKo).toBe("부분 결과");
    expect(o.detailKo).toContain("오류");
  });

  it("process-loss interruption is explicit and never presented as completed", () => {
    const o = resolveResearchOutcome({
      status: "interrupted",
      preservedResultCount: 3,
    });
    expect(o.id).toBe("partial_results");
    expect(o.titleKo).toContain("중단");
    expect(o.detailKo).toContain("프로세스 중단");
    expect(o.usable).toBe(true);
    expect(o.isPresentedAsCompleted).toBe(false);
  });
});

describe("structural clustering", () => {
  it("16-18. exact hash / structural rules; performance alone never clusters", () => {
    const base = {
      ema_fast: 20,
      ema_mid: 48,
      ema_slow: 96,
      rsi_period: 14,
      sl_atr_mult: 1.5,
      tp_atr_mult: 2.5,
      vol_ratio_min: 1.1,
      pullback_max_dist: 0.02,
      confirm_bull: false,
      break_margin: 0.001,
      use_trailing: false,
      max_hold_bars: 24,
      allow_in_range: true,
    };
    const near = { ...base, ema_fast: 21, sl_atr_mult: 1.52 };
    const differentLogic = {
      ...base,
      confirm_bull: true,
      break_margin: 0.01,
    };
    expect(buildStructureFingerprint(base)).toBe(
      buildStructureFingerprint(near),
    );
    expect(buildStructureFingerprint(base)).not.toBe(
      buildStructureFingerprint(differentLogic),
    );
    expect(
      areStructurallyNearDuplicates(base, near, {
        aRet: 0.2,
        bRet: 0.21,
        aMdd: -0.05,
        bMdd: -0.05,
      }).ok,
    ).toBe(true);
    // Same performance, different structure → never cluster.
    expect(
      areStructurallyNearDuplicates(base, differentLogic, {
        aRet: 0.5,
        bRet: 0.5,
        aMdd: -0.1,
        bMdd: -0.1,
      }).ok,
    ).toBe(false);
  });
});

describe("register then backtest", () => {
  function makeRoot() {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-rbt-"));
    tempRoots.push(root);
    return { rootDir: root };
  }

  function trial(
    jobId: string,
    iteration: number,
    hash: string,
    params: Record<string, number | boolean>,
    withRobustness = true,
  ): StrategySearchTrial {
    return {
      jobId,
      iteration,
      candidateId: `c_${iteration}`,
      params,
      paramsHash: hash,
      generatorType: "random",
      parentCandidateIds: [],
      score: 0.7,
      passed: true,
      failureReasons: [],
      windowResults: [
        {
          totalReturn: 0.2,
          mdd: -0.05,
          trades: 40,
          profitFactor: 1.5,
          totalCost: 10,
          winRate: 0.5,
        },
      ],
      costStressResults: withRobustness ? [{ passed: true }] : [],
      jitterResults: withRobustness ? [{ passed: true }] : [],
      durationMs: 1,
      createdAt: new Date().toISOString(),
    };
  }

  it("reconstructs objective-ranked champions into the customer Results summary", () => {
    const store = makeRoot();
    const isolated = installIsolatedStrategyStore();
    cleanups.push(isolated.cleanup);
    const job = createSearchJob({
      searchVersion: "1",
      strategyTemplateId: "ranking-summary",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "v1",
      seed: 1,
      generatorType: "random",
      maxIterations: 2,
      parameterRanges: [
        { key: "ema_fast", min: 8, max: 40, step: 1, valueType: "integer" },
      ],
      evaluationWindows: [{
        id: "w1",
        label: "required",
        fromOpenTime: 0,
        toOpenTime: 1,
        requiredForPass: true,
      }],
      balance: 10_000,
      baseCostConfig: {
        feeRate: 0,
        slippageRate: 0,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
      },
      passPolicy: { thresholds: {} },
      scoreWeights: {
        returnWeight: 1,
        mddWeight: 0.5,
        profitFactorWeight: 0.25,
        winRateWeight: 0.25,
        tradeAdequacyWeight: 0.25,
        negativeMonthWeight: 0.1,
        consistencyWeight: 0.1,
      },
      costStressScenarios: [],
      jitter: {
        enabled: false,
        sampleCount: 1,
        mutationScale: 0.1,
        seed: 1,
        minimumPassRate: 1,
        maximumScoreDropRatio: 1,
        parameterRanges: [],
      },
      dataRef: { source: "preloaded", availableFrom: 0, availableTo: 1 },
    }, store);
    saveJobExecutionProfile(job.id, {
      version: 1,
      balance: 10_000,
      baseCostConfig: {
        feeRate: 0,
        slippageRate: 0,
        fundingRate: 0,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0,
      },
      passPolicy: { thresholds: {} },
      scoreWeights: {
        returnWeight: 1,
        mddWeight: 0.5,
        profitFactorWeight: 0.25,
        winRateWeight: 0.25,
        tradeAdequacyWeight: 0.25,
        negativeMonthWeight: 0.1,
        consistencyWeight: 0.1,
      },
      rankingObjective: "maximize_total_return",
      costStressScenarios: [],
      jitterConfig: {
        enabled: false,
        sampleCount: 1,
        mutationScale: 0.1,
        seed: 1,
        minimumPassRate: 1,
        maximumScoreDropRatio: 1,
        parameterRanges: [],
      },
      dataRef: { source: "preloaded", availableFrom: 0, availableTo: 1 },
    }, store);
    const plan = createEmptySearchPlan({
      searchName: "objective summary",
      depthProfile: "standard",
      qualificationProfile: "balanced",
      qualifiedTarget: 1,
      candidateBudget: 2,
      stageBatchSize: 2,
      maxRuntimeMs: null,
      spaces: [{ id: "ema_trend", labelKo: "추세" }],
    });
    plan.uniqueEvaluatedCount = 3;
    plan.qualifiedHashes = ["objective_return_winner", "composite_score_winner", "other_cost_group"];
    saveSearchPlan(job.id, plan, store);

    const params = {
      ema_fast: 22,
      ema_mid: 48,
      ema_slow: 96,
      rsi_period: 14,
      sl_atr_mult: 1.5,
      tp_atr_mult: 2.5,
      vol_ratio_min: 1.1,
      pullback_max_dist: 0.02,
      confirm_bull: false,
    };
    saveSearchTrial({
      ...trial(job.id, 0, "objective_return_winner", params),
      score: 0.2,
      rankingObjective: "maximize_total_return",
      rankingValue: 0.45,
      engineCostModel: "safe_execution_price_v1",
      rankingCompatibilityGroup: "safe_execution_price_v1",
      rankingEligible: true,
      windowResults: [{
        totalReturn: 0.45,
        mdd: -0.2,
        trades: 40,
        profitFactor: 1.5,
        totalCost: 10,
        winRate: 0.5,
      }],
    }, store);
    saveSearchTrial({
      ...trial(job.id, 1, "composite_score_winner", { ...params, ema_fast: 23 }),
      score: 0.9,
      rankingObjective: "maximize_total_return",
      rankingValue: 0.25,
      engineCostModel: "safe_execution_price_v1",
      rankingCompatibilityGroup: "safe_execution_price_v1",
      rankingEligible: true,
      windowResults: [{
        totalReturn: 0.25,
        mdd: -0.1,
        trades: 40,
        profitFactor: 1.5,
        totalCost: 10,
        winRate: 0.5,
      }],
    }, store);
    saveSearchTrial({
      ...trial(job.id, 2, "other_cost_group", { ...params, ema_fast: 24 }),
      score: 0.99,
      rankingObjective: "maximize_total_return",
      rankingValue: 0.9,
      engineCostModel: "event_sequence_execution_price_v1",
      rankingCompatibilityGroup: "event_sequence_execution_price_v1",
      rankingEligible: true,
      windowResults: [{
        totalReturn: 0.9,
        mdd: -0.2,
        trades: 40,
        profitFactor: 1.5,
        totalCost: 10,
        winRate: 0.5,
      }],
    }, store);

    const summary = buildResearchResultsSummary(job.id, store);
    expect(summary.rankingObjective).toBe("maximize_total_return");
    expect(summary.rankingObjectiveLabelKo).toBe("총수익률 우선");
    const safeExecutionGroup = summary.rankingGroups.find(
      (group) => group.rankingCompatibilityGroup === "safe_execution_price_v1",
    );
    expect(safeExecutionGroup).toMatchObject({
      rankingCompatibilityGroup: "safe_execution_price_v1",
      bestCandidate: expect.objectContaining({ paramsHash: "objective_return_winner" }),
    });
    expect(safeExecutionGroup?.bestCandidate?.paramsHash)
      .toBe("objective_return_winner");
    expect(summary.rankingGroups).toHaveLength(3);
    expect(new Set(summary.representatives.map((card) => card.rankingCompatibilityGroup)).size)
      .toBe(2);
    expect(summary.representatives.some((card) =>
      card.rankingCompatibilityGroup === "safe_execution_price_v1" &&
      card.rankingValue === 0.45
    )).toBe(true);
    expect(summary.topRecommend).toBeNull();
    expect(summary.backtestRecommendations).toEqual([]);
    expect(summary.top10).toEqual([]);
    expect(summary.selectionSummary.whyTopSelected[0]).toContain("직접 비교할 수 없는 실행 그룹");
  });

  it("5-13. register-for-backtest creates identity and preserves handoff fields", () => {
    const store = makeRoot();
    const isolated = installIsolatedStrategyStore();
    cleanups.push(isolated.cleanup);
    const safeBefore = hashFile(canonicalSafeSourcePath());

    const job = createSearchJob(
      {
        searchVersion: "1",
        strategyTemplateId: "rbt",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        dataVersion: "v1",
        seed: 1,
        generatorType: "random",
        maxIterations: 5,
        parameterRanges: [
          { key: "ema_fast", min: 8, max: 40, step: 1, valueType: "integer" },
        ],
        evaluationWindows: [
          {
            id: "w1",
            label: "w1",
            fromOpenTime: 0,
            toOpenTime: 1,
            requiredForPass: true,
          },
        ],
        balance: 10_000,
        baseCostConfig: {
          feeRate: 0.0004,
          slippageRate: 0.0002,
          fundingRate: 0,
          applyFunding: false,
          applySpread: false,
          spreadRate: 0,
        },
        passPolicy: { thresholds: {} },
        scoreWeights: {
          returnWeight: 1,
          mddWeight: 1,
          profitFactorWeight: 0.25,
          winRateWeight: 0.25,
          tradeAdequacyWeight: 0.25,
          negativeMonthWeight: 0.1,
          consistencyWeight: 0.1,
        },
        costStressScenarios: [],
        jitter: {
          enabled: false,
          sampleCount: 1,
          mutationScale: 0.1,
          seed: 1,
          minimumPassRate: 0,
          maximumScoreDropRatio: 1,
          parameterRanges: [],
        },
        dataRef: {
          source: "binance_historical",
          availableFrom: 0,
          availableTo: 1,
        },
      },
      store,
    );
    saveJobExecutionProfile(
      job.id,
      {
        version: 1,
        balance: 10_000,
        baseCostConfig: {
          feeRate: 0.0004,
          slippageRate: 0.0002,
          fundingRate: 0,
          applyFunding: false,
          applySpread: false,
          spreadRate: 0,
        },
        passPolicy: { thresholds: {} },
        scoreWeights: {
          returnWeight: 1,
          mddWeight: 1,
          profitFactorWeight: 0.25,
          winRateWeight: 0.25,
          tradeAdequacyWeight: 0.25,
          negativeMonthWeight: 0.1,
          consistencyWeight: 0.1,
        },
        costStressScenarios: [],
        jitterConfig: {
          enabled: false,
          sampleCount: 1,
          mutationScale: 0.1,
          seed: 1,
          minimumPassRate: 0,
          maximumScoreDropRatio: 1,
          parameterRanges: [],
        },
        dataRef: {
          source: "preloaded",
          availableFrom: 0,
          availableTo: 1,
        },
      },
      store,
    );
    const plan = createEmptySearchPlan({
      searchName: "rbt",
      depthProfile: "standard",
      qualificationProfile: "balanced",
      qualifiedTarget: 1,
      candidateBudget: 10,
      stageBatchSize: 5,
      maxRuntimeMs: null,
      spaces: [{ id: "a", labelKo: "a" }],
    });
    plan.uniqueEvaluatedCount = 1;
    plan.qualifiedHashes = ["hash_rbt_1"];
    saveSearchPlan(job.id, plan, store);
    saveSearchTrial(
      trial(job.id, 1, "hash_rbt_1", {
        ema_fast: 22,
        ema_mid: 48,
        ema_slow: 96,
        rsi_period: 14,
        sl_atr_mult: 1.5,
        tp_atr_mult: 2.5,
        vol_ratio_min: 1.1,
        pullback_max_dist: 0.02,
        confirm_bull: false,
      }),
      store,
    );

    const summary0 = buildResearchResultsSummary(job.id, store);
    expect(summary0.counts.registeredStrategies).toBe(0);
    expect(summary0.liveSearchBest.labelKo).toBe("실시간 탐색 최고");
    expect(summary0.finalizedBest.labelKo).toBe("최종 정리 후 최고");

    const first = registerTrialForBacktest(job.id, 1, store);
    expect(first.result.strategyId).not.toBe(RETIRED_SAFE_STRATEGY_ID);
    expect(first.backtestHref).toContain(`strategyId=${first.result.strategyId}`);
    expect(first.backtestHref).toContain(
      `strategyHash=${first.result.strategyHash}`,
    );
    expect(first.backtestHref).toContain(
      `sourceParamsHash=${first.result.sourceParamsHash}`,
    );
    expect(first.backtestHref).toContain("symbol=BTCUSDT");
    expect(first.backtestHref).toContain("timeframe=15m");
    expect(first.backtestHref).toContain(`sourceResearchJobId=${job.id}`);
    expect(first.backtestHref).toContain("sourceTrialIteration=1");
    expect(first.backtestHref).not.toContain("backtestFrom=");

    const after = buildResearchResultsSummary(job.id, store);
    expect(after.counts.registeredStrategies).toBe(1);
    const fromJob = listStrategies().filter((s) =>
      (s.description ?? "").includes(`sourceResearchJobId=${job.id}`),
    );
    expect(fromJob).toHaveLength(1);

    const second = registerTrialForBacktest(job.id, 1, store);
    expect(second.result.alreadyExists).toBe(true);
    expect(second.result.strategyId).toBe(first.result.strategyId);
    expect(listStrategies().filter((s) => !s.locked)).toHaveLength(1);

    expect(hashFile(canonicalSafeSourcePath())).toBe(safeBefore);
  });
});
