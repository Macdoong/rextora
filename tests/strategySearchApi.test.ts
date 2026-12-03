import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  cancelStrategySearchJobApi,
  createStrategySearchJobApi,
  getSearchJob,
  getStrategySearchBestApi,
  getStrategySearchJobApi,
  getSearchPlan,
  getJobExecutionProfile,
  isSearchJobExecutionActive,
  listSearchJobs,
  listStrategySearchJobsApi,
  listStrategySearchTrialsApi,
  markSearchJobCompleted,
  markSearchJobRunning,
  saveSearchPlan,
  saveSearchTrial,
  pauseStrategySearchJobApi,
  readProtectedSafeSnapshot,
  resetSearchJobExecutionRegistryForTests,
  resumeStrategySearchJobApi,
  setDefaultSearchJobExecutionDepsForTests,
  setStrategySearchApiStoreOptionsForTests,
  startStrategySearchJobApi,
  updateSearchCheckpoint,
  waitForSearchJobExecution,
  type EvaluateCompleteCandidateInput,
  type StrategySearchCompleteCandidateEvaluation,
} from "../src/lib/rextora/strategySearch";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import { buildCompletedAnalysisContextApi } from "../src/lib/rextora/strategySearch/completedAnalysisContext";
import { authedRequest } from "./helpers/authSession";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../components/rextora/strategySearch/formDefaults";
import { makePersistedJitterIdentity } from "./helpers/persistedJitterIdentity";
import { validateCreateSearchJobBody } from "../src/lib/rextora/strategySearch/jobApiValidation";
import {
  SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
  searchFamilyGatePassClaim,
  searchFamilyGatePassPrediction,
} from "../src/lib/rextora/agent/v2/research/hypothesisOutcomeEvaluation";

const SAFE_PATH = path.join(
  process.cwd(),
  "data",
  "strategies",
  "SAFE_v44_i4060.json",
);
const STRATEGIES_DIR = path.join(process.cwd(), "data", "strategies");
const FROM = Date.UTC(2024, 0, 1);
const TO = Date.UTC(2024, 0, 10);
const INTERVAL_MS = 15 * 60 * 1000;

function coveringApiCandles(): Record<string, ReturnType<typeof generateSyntheticCandlesForRange>> {
  return {
    "BTCUSDT|full": generateSyntheticCandlesForRange(FROM, TO, INTERVAL_MS),
  };
}

const tempRoots: string[] = [];

function makeTempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-api-"));
  tempRoots.push(root);
  return root;
}

function validCreateBody(overrides: Record<string, unknown> = {}) {
  return {
    searchVersion: "phase6",
    strategyTemplateId: "template_search_base",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "synthetic-v1",
    seed: 101,
    generatorType: "random",
    maxIterations: 3,
    parameterRanges: [
      { key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" },
    ],
    evaluationWindows: [
      {
        id: "full",
        label: "full",
        fromOpenTime: FROM,
        toOpenTime: TO,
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
    passPolicy: { thresholds: { minTradeCount: 0 } },
    scoreWeights: {
      returnWeight: 1,
      mddWeight: 0.5,
      profitFactorWeight: 0.25,
      winRateWeight: 0.25,
      tradeAdequacyWeight: 0.25,
      negativeMonthWeight: 0.1,
      consistencyWeight: 0.1,
    },
    costStressScenarios: [
      {
        id: "s1",
        label: "s1",
        requiredForPass: true,
        feeMultiplier: 1,
        slippageMultiplier: 1,
        fundingMultiplier: 1,
        spreadMultiplier: 1,
        costGuardKMultiplier: 1,
      },
    ],
    jitterConfig: {
      enabled: false,
      sampleCount: 1,
      mutationScale: 0.2,
      seed: 1,
      minimumPassRate: 0,
      maximumScoreDropRatio: 1,
      parameterRanges: [
        { key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" },
      ],
    },
    dataRef: {
      source: "binance_historical",
      availableFrom: FROM,
      availableTo: TO,
    },
    ...overrides,
  };
}

function mockEval(
  scoreFor: (call: number) => number,
  options?: { failCalls?: Set<number>; passScore?: number },
): (
  input: EvaluateCompleteCandidateInput,
) => Promise<StrategySearchCompleteCandidateEvaluation> {
  let call = 0;
  return async (input) => {
    call += 1;
    if (options?.failCalls?.has(call)) {
      throw new Error(`eval fail #${call}`);
    }
    const score = scoreFor(call);
    const passed = score >= (options?.passScore ?? 0);
    return {
      candidateId: input.candidate.candidateId,
      paramsHash: input.candidate.paramsHash,
      baseEvaluation: {
        candidateId: input.candidate.candidateId,
        paramsHash: input.candidate.paramsHash,
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        windows: [],
        costConfig: {
          feeRate: 0,
          slippageRate: 0,
          fundingRate: 0,
          applyFunding: false,
          applySpread: false,
          spreadRate: 0,
        },
        startedAt: "2024-01-01T00:00:00.000Z",
        completedAt: "2024-01-01T00:00:01.000Z",
        durationMs: 1,
      },
      basePass: {
        passed,
        requiredWindowCount: 1,
        passedRequiredWindowCount: passed ? 1 : 0,
        failedRequiredWindowCount: passed ? 0 : 1,
        issues: [],
      },
      baseScore: {
        finalScore: score,
        breakdown: {
          returnReward: score,
          mddPenalty: 0,
          profitFactorReward: 0,
          winRateReward: 0,
          tradeAdequacy: 0,
          negativeMonthPenalty: 0,
          consistency: 0,
          weightedReturn: score,
          weightedMdd: 0,
          weightedProfitFactor: 0,
          weightedWinRate: 0,
          weightedTradeAdequacy: 0,
          weightedNegativeMonth: 0,
          weightedConsistency: 0,
        },
        weights: validCreateBody().scoreWeights as never,
        requiredWindowCount: 1,
      },
      costStressResults: [],
      costStressPassed: true,
      jitterResult: {
        enabled: false,
        jitterPassed: true,
        sampleCount: 0,
        passedSampleCount: 0,
        failedSampleCount: 0,
        passRate: 1,
        averageScore: null,
        minimumScore: null,
        maximumScore: null,
        averageScoreDropRatio: null,
        maximumObservedScoreDropRatio: null,
        baseScore: score,
        samples: [],
      },
      finalPassed: passed,
      startedAt: "2024-01-01T00:00:00.000Z",
      completedAt: "2024-01-01T00:00:01.000Z",
      durationMs: 1,
    };
  };
}

describe("strategySearch Phase 6 API", () => {
  let root: string;
  let safeBefore: Buffer;
  let strategiesBefore: string[];

  beforeEach(() => {
    root = makeTempRoot();
    safeBefore = fs.existsSync(SAFE_PATH) ? fs.readFileSync(SAFE_PATH) : Buffer.alloc(0);
    strategiesBefore = fs.existsSync(STRATEGIES_DIR) ? fs.readdirSync(STRATEGIES_DIR).sort() : [];
    resetSearchJobExecutionRegistryForTests();
    setStrategySearchApiStoreOptionsForTests({ rootDir: root });
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: root },
      evaluate: mockEval(() => 5),
      preloadedCandlesByKey: {
        "BTCUSDT|full": generateSyntheticCandlesForRange(
          FROM,
          TO,
          15 * 60 * 1000,
        ),
      },
    });
  });

  afterEach(() => {
    vi.restoreAllMocks();
    resetSearchJobExecutionRegistryForTests();
    setStrategySearchApiStoreOptionsForTests(null);
    setDefaultSearchJobExecutionDepsForTests(null);
    for (const r of tempRoots.splice(0)) {
      fs.rmSync(r, { recursive: true, force: true });
    }
  });

  it("creates a valid job", () => {
    const job = createStrategySearchJobApi(validCreateBody());
    expect(job.id).toMatch(/^search_/);
    expect(job.status).toBe("queued");
    expect(job.maxIterations).toBe(3);
    expect(job.completedIterations).toBe(0);
    expect(job.heldOutValidationReserved).toBe(false);
    expect(fs.existsSync(path.join(root, "jobs", `${job.id}.execution.json`))).toBe(
      true,
    );
    expect(getJobExecutionProfile(job.id, { rootDir: root })?.heldOutValidationReservation).toBeUndefined();
  });

  it("rejects an unenforceable per-job currency cap before persisting a Search job", () => {
    const body = {
      ...validCreateBody(),
      operatorPlan: structuredClone(
        operatorFormToCreateBody(createDefaultOperatorFormState()).operatorPlan,
      ),
    } as Record<string, unknown>;
    (body.operatorPlan as Record<string, unknown>).maxCostUsd = 2;

    expect(() => createStrategySearchJobApi(body, {
      rootDir: root,
      ownerUserId: "unenforceable-cost-cap-owner",
    })).toThrowError(expect.objectContaining({
      code: "INVALID_REQUEST",
      details: expect.arrayContaining([expect.stringContaining("maxCostUsd")]),
    }));
    expect(listSearchJobs({ rootDir: root })).toHaveLength(0);
  });

  it("bounds each owner's pending Search jobs without breaking idempotent replay", () => {
    const priorLimit = process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER;
    process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = "2";
    try {
      const options = { rootDir: root, ownerUserId: "pending-cap-owner" };
      const first = createStrategySearchJobApi(validCreateBody({ seed: 701 }), {
        ...options,
        idempotencyKey: "pending-cap-1",
      });
      const second = createStrategySearchJobApi(validCreateBody({ seed: 702 }), {
        ...options,
        idempotencyKey: "pending-cap-2",
      });

      const replay = createStrategySearchJobApi(validCreateBody({ seed: 701 }), {
        ...options,
        idempotencyKey: "pending-cap-1",
      });
      expect(replay.id).toBe(first.id);
      expect(() => createStrategySearchJobApi(validCreateBody({ seed: 703 }), {
        ...options,
        idempotencyKey: "pending-cap-3",
      })).toThrowError(expect.objectContaining({ code: "PENDING_JOB_LIMIT_REACHED" }));
      expect(listSearchJobs({ rootDir: root }).map((job) => job.id).sort()).toEqual(
        [first.id, second.id].sort(),
      );
      expect(fs.readdirSync(path.join(root, "agent-search-idempotency"))).toHaveLength(2);

      const otherOwner = createStrategySearchJobApi(validCreateBody({ seed: 704 }), {
        rootDir: root,
        ownerUserId: "pending-cap-other-owner",
      });
      expect(otherOwner.ownerUserId).toBe("pending-cap-other-owner");
    } finally {
      if (priorLimit === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER;
      else process.env.REXTORA_STRATEGY_SEARCH_MAX_PENDING_PER_OWNER = priorLimit;
    }
  });

  it("reuses an approval-keyed Search job without replacing completed execution state", async () => {
    const options = {
      rootDir: root,
      ownerUserId: "owner_search_idempotency",
      idempotencyKey: "approval:pa_fixture:create_search",
    };
    const body = validCreateBody({ maxIterations: 1 });

    const first = createStrategySearchJobApi(body, options);
    const different = createStrategySearchJobApi(body, options);
    expect(different.id).toBe(first.id);
    expect(listSearchJobs({ rootDir: root })).toHaveLength(1);

    startStrategySearchJobApi(first.id);
    await waitForSearchJobExecution(first.id);
    expect(getSearchJob(first.id, { rootDir: root })).toMatchObject({
      status: "completed",
      checkpoint: { completedIterations: 1 },
    });

    const replay = createStrategySearchJobApi(body, options);
    expect(replay.id).toBe(first.id);
    expect(replay.status).toBe("completed");
    expect(replay.completedIterations).toBe(1);
    expect(listSearchJobs({ rootDir: root })).toHaveLength(1);
    expect(() => createStrategySearchJobApi(
      validCreateBody({ maxIterations: 1, balance: 5_000 }),
      options,
    )).toThrow(/같은 Search 승인 키/);
    expect(getSearchJob(first.id, { rootDir: root })).toMatchObject({
      status: "completed",
      checkpoint: { completedIterations: 1 },
    });
  });

  it("binds Paper and Backtest evidence snapshots to the Search creation idempotency fingerprint", () => {
    const options = {
      rootDir: root,
      ownerUserId: "owner_search_evidence_fingerprint",
      idempotencyKey: "approval:evidence-fingerprint:create_search",
    };
    const body = validCreateBody({ maxIterations: 1 });
    const paperResearchBasis = {
      version: 1 as const,
      source: "paper" as const,
      suggestedResearchBasisId: "paper_supplement" as const,
      paperSessionId: "paper_evidence_fingerprint",
      strategyId: "strategy_evidence_fingerprint",
      strategyHash: "strategy-hash-v1",
      strategyName: "Disposable Paper evidence",
      symbol: "BTCUSDT",
      timeframe: "15m",
      capturedAt: "2026-10-30T00:00:00.000Z",
      sessionUpdatedAt: "2026-10-30T00:00:00.000Z",
      paperMetrics: {
        realizedPnl: 1,
        unrealizedPnl: 0,
        tradeCount: 2,
        realizedMaxDrawdownPct: 1,
        realizedDrawdownTrackingStartedAt: null,
      },
      backtestBaseline: { status: "not_linked" as const },
    };
    const backtestResearchBasis = {
      version: 1 as const,
      source: "backtest" as const,
      suggestedResearchBasisId: "backtest_supplement" as const,
      backtestRunId: "bt_evidence_fingerprint",
      strategyId: "strategy_evidence_fingerprint",
      strategyHash: "strategy-hash-v1",
      strategyName: "Disposable Backtest evidence",
      symbol: "BTCUSDT",
      timeframe: "15m",
      period: {
        from: "2026-01-01T00:00:00.000Z",
        to: "2026-02-01T00:00:00.000Z",
        actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
        actualLastCandleTime: "2026-02-01T00:00:00.000Z",
      },
      capturedAt: "2026-10-30T00:00:00.000Z",
      completedAt: "2026-02-01T00:00:00.000Z",
      engineVersion: "canonical-v1",
      dataEvidence: {
        source: "binance" as const,
        dataVersion: "fixture-v1",
        candleCount: 100,
        processedCandleCount: 100,
      },
      metrics: {
        totalReturn: 2,
        mdd: 3,
        tradeCount: 5,
        winRate: 0.5,
        profitFactor: 1.2,
        endingBalance: 10_200,
        totalCostUsdt: 4,
      },
    };

    const first = createStrategySearchJobApi(body, {
      ...options,
      paperResearchBasis,
      backtestResearchBasis,
    });
    expect(first.id).toBeTruthy();
    expect(() => createStrategySearchJobApi(body, {
      ...options,
      paperResearchBasis: {
        ...paperResearchBasis,
        paperMetrics: { ...paperResearchBasis.paperMetrics, realizedPnl: 9 },
      },
      backtestResearchBasis,
    })).toThrow(/같은 Search 승인 키/);
    expect(() => createStrategySearchJobApi(body, {
      ...options,
      paperResearchBasis,
      backtestResearchBasis: {
        ...backtestResearchBasis,
        metrics: { ...backtestResearchBasis.metrics, totalReturn: 9 },
      },
    })).toThrow(/같은 Search 승인 키/);
    expect(listSearchJobs({ rootDir: root })).toHaveLength(1);
  });

  it("persists an explicitly reserved holdout outside every search window", () => {
    const holdoutFrom = Date.UTC(2024, 0, 11);
    const holdoutTo = Date.UTC(2024, 0, 20);
    const body = validCreateBody({
      heldOutValidationWindow: {
        fromOpenTime: holdoutFrom,
        toOpenTime: holdoutTo,
      },
      dataRef: {
        source: "binance_historical",
        availableFrom: FROM,
        availableTo: holdoutTo,
      },
    });

    const job = createStrategySearchJobApi(body);
    expect(job.heldOutValidationReserved).toBe(true);
    const profile = getJobExecutionProfile(job.id, { rootDir: root })!;
    const reservation = profile.heldOutValidationReservation!;

    expect(reservation).toMatchObject({
      schemaVersion: 1,
      sourceJobId: job.id,
      status: "reserved",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "synthetic-v1",
      candidateFrozenAt: null,
      window: {
        fromOpenTime: holdoutFrom,
        toOpenTime: holdoutTo,
        requiredForPass: false,
      },
    });
    expect(reservation.reservationId).toBeTruthy();
    const persistedJob = getSearchJob(job.id, { rootDir: root })!;
    expect(persistedJob.config.evaluationWindows).toHaveLength(1);
    expect(persistedJob.config.evaluationWindows[0]?.toOpenTime).toBe(TO);
    expect(persistedJob.config.evaluationWindows[0]?.toOpenTime).toBeLessThan(
      reservation.window.fromOpenTime,
    );
  });

  it("persists multiple independent validation windows in chronological order before search starts", () => {
    const firstFrom = Date.UTC(2024, 0, 11);
    const firstTo = Date.UTC(2024, 0, 12, 23, 45);
    const secondFrom = Date.UTC(2024, 0, 13);
    const secondTo = Date.UTC(2024, 0, 14, 23, 45);
    const body = validCreateBody({
      dataRef: { source: "binance_historical", availableFrom: FROM, availableTo: secondTo },
      heldOutValidationWindows: [
        { fromOpenTime: firstFrom, toOpenTime: firstTo },
        { fromOpenTime: secondFrom, toOpenTime: secondTo },
      ],
    });
    const job = createStrategySearchJobApi(body);
    const reservation = getJobExecutionProfile(job.id, { rootDir: root })?.heldOutValidationReservation;
    expect(reservation?.windows).toEqual([
      expect.objectContaining({ id: "heldout-validation-1", fromOpenTime: firstFrom, toOpenTime: firstTo }),
      expect.objectContaining({ id: "heldout-validation-2", fromOpenTime: secondFrom, toOpenTime: secondTo }),
    ]);
    expect(reservation?.window).toEqual(reservation?.windows?.[0]);
    expect(job.heldOutValidationReserved).toBe(true);
    expect(getSearchJob(job.id, { rootDir: root })?.config.evaluationWindows.every(
      (window) => window.toOpenTime < firstFrom,
    )).toBe(true);
  });

  it("aligns a current-day held-out endpoint to the last finalized candle open", () => {
    const nowMs = Date.parse("2026-10-18T12:37:00.000Z");
    vi.spyOn(Date, "now").mockReturnValue(nowMs);
    const firstFrom = Date.parse("2026-10-15T00:00:00.000Z");
    const firstTo = Date.parse("2026-10-16T23:45:00.000Z");
    const currentFrom = Date.parse("2026-10-17T00:00:00.000Z");
    const requestedCurrentTo = Date.parse("2026-10-18T23:45:00.000Z");
    const body = validCreateBody({
      dataRef: {
        source: "binance_historical",
        availableFrom: FROM,
        availableTo: Date.parse("2026-10-18T23:59:59.999Z"),
      },
      heldOutValidationWindows: [
        { fromOpenTime: firstFrom, toOpenTime: firstTo },
        { fromOpenTime: currentFrom, toOpenTime: requestedCurrentTo },
      ],
    });

    const job = createStrategySearchJobApi(body);
    const windows = getJobExecutionProfile(job.id, { rootDir: root })
      ?.heldOutValidationReservation?.windows;

    expect(windows?.[0]).toMatchObject({ fromOpenTime: firstFrom, toOpenTime: firstTo });
    expect(windows?.[1]).toMatchObject({
      fromOpenTime: currentFrom,
      toOpenTime: Date.parse("2026-10-18T12:15:00.000Z"),
    });
    expect(windows?.[1]?.toOpenTime).toBeLessThanOrEqual(nowMs);
    expect(windows?.[1]?.toOpenTime! % INTERVAL_MS).toBe(0);
  });

  it("rejects unordered, overlapping, or duplicate multi-window validation ranges", () => {
    const firstFrom = Date.UTC(2024, 0, 11);
    const firstTo = Date.UTC(2024, 0, 12, 23, 45);
    const secondFrom = Date.UTC(2024, 0, 13);
    const secondTo = Date.UTC(2024, 0, 14, 23, 45);
    const base = {
      dataRef: { source: "binance_historical", availableFrom: FROM, availableTo: secondTo },
    };
    expect(() => createStrategySearchJobApi(validCreateBody({
      ...base,
      heldOutValidationWindows: [
        { fromOpenTime: secondFrom, toOpenTime: secondTo },
        { fromOpenTime: firstFrom, toOpenTime: firstTo },
      ],
    }))).toThrow("held-out validation windows are not independent of search windows");
    expect(() => createStrategySearchJobApi(validCreateBody({
      ...base,
      heldOutValidationWindows: [
        { fromOpenTime: firstFrom, toOpenTime: firstTo },
        { fromOpenTime: firstTo, toOpenTime: secondTo },
      ],
    }))).toThrow("held-out validation windows are not independent of search windows");
  });

  it("rejects conflicting single/multi contracts and enforces a combined candle budget", () => {
    const firstFrom = Date.UTC(2024, 0, 11);
    const firstTo = Date.UTC(2024, 2, 10, 23, 59);
    const secondFrom = Date.UTC(2024, 2, 11);
    const secondTo = Date.UTC(2024, 4, 8, 23, 59);
    const shared = {
      timeframe: "1m",
      dataRef: { source: "binance_historical", availableFrom: FROM, availableTo: secondTo },
      heldOutValidationWindows: [
        { fromOpenTime: firstFrom, toOpenTime: firstTo },
        { fromOpenTime: secondFrom, toOpenTime: secondTo },
      ],
    };
    expect(() => createStrategySearchJobApi(validCreateBody({
      ...shared,
      heldOutValidationWindow: { fromOpenTime: firstFrom, toOpenTime: firstTo },
    }))).toThrowError(expect.objectContaining({
      details: expect.arrayContaining([
        "provide heldOutValidationWindow or heldOutValidationWindows, not both",
      ]),
    }));
    expect(() => createStrategySearchJobApi(validCreateBody(shared))).toThrow(
      "held-out validation windows are not independent of search windows",
    );
  });

  it("rejects a holdout window that touches or overlaps the search window", () => {
    expect(() =>
      createStrategySearchJobApi(
        validCreateBody({
          heldOutValidationWindow: {
            fromOpenTime: TO,
            toOpenTime: Date.UTC(2024, 0, 20),
          },
          dataRef: {
            source: "binance_historical",
            availableFrom: FROM,
            availableTo: Date.UTC(2024, 0, 20),
          },
        }),
      ),
    ).toThrow("held-out validation window is not independent of search windows");
  });

  it("rejects an explicitly reserved holdout beyond the bounded candle budget", () => {
    const holdoutFrom = Date.UTC(2024, 0, 11);
    const holdoutTo = holdoutFrom + 100_000 * 60_000;
    expect(() => createStrategySearchJobApi(validCreateBody({
      timeframe: "1m",
      heldOutValidationWindow: { fromOpenTime: holdoutFrom, toOpenTime: holdoutTo },
      dataRef: { source: "binance_historical", availableFrom: FROM, availableTo: holdoutTo },
    }))).toThrowError(expect.objectContaining({
      details: expect.arrayContaining([
        "heldOutValidationWindow exceeds the 100000 total-candle safety limit",
      ]),
    }));
  });

  it("rejects holdout ranges outside data coverage or off the timeframe grid", () => {
    const holdoutFrom = Date.UTC(2024, 0, 11);
    const holdoutTo = Date.UTC(2024, 0, 20);
    const base = {
      heldOutValidationWindow: {
        fromOpenTime: holdoutFrom,
        toOpenTime: holdoutTo,
      },
      dataRef: {
        source: "binance_historical",
        availableFrom: FROM,
        availableTo: holdoutTo - 15 * 60 * 1000,
      },
    };

    expect(() => createStrategySearchJobApi(validCreateBody(base))).toThrow(
      "held-out validation window is not independent of search windows",
    );
    expect(() =>
      createStrategySearchJobApi(
        validCreateBody({
          ...base,
          heldOutValidationWindow: {
            fromOpenTime: holdoutFrom + 1,
            toOpenTime: holdoutTo,
          },
          dataRef: {
            source: "binance_historical",
            availableFrom: FROM,
            availableTo: holdoutTo,
          },
        }),
      ),
    ).toThrow("held-out validation window is not independent of search windows");
    expect(() => createStrategySearchJobApi(validCreateBody({
      heldOutValidationWindow: {
        fromOpenTime: holdoutFrom,
        toOpenTime: holdoutTo + 1,
      },
      dataRef: {
        source: "binance_historical",
        availableFrom: FROM,
        availableTo: holdoutTo + 1,
      },
    }))).toThrow("held-out validation window is not independent of search windows");
  });

  it("persists an explicit bounded Agent objective on the owner-scoped search plan", () => {
    const objective = "비트코인 15분봉에서 거래비용 반영 후 낙폭이 낮은 추세 전략을 비교해 주세요.";
    const body = operatorFormToCreateBody(createDefaultOperatorFormState());
    const job = createStrategySearchJobApi(body, {
      ownerUserId: "research-owner",
      researchObjectiveKo: objective,
    });

    expect(getStrategySearchJobApi(job.id).ownerUserId).toBe("research-owner");
    expect(getSearchPlan(job.id, { rootDir: root })?.researchObjectiveKo).toBe(objective);
  });

  it("rejects a structurally valid but unsupported hypothesis at the Search service boundary", () => {
    const body = operatorFormToCreateBody(createDefaultOperatorFormState());
    body.operatorPlan!.patternSelectionMode = "manual";
    body.operatorPlan!.selectedSpaceIds = ["order_block"];
    const hypothesis = {
      titleKo: "오더블럭의 수익률 가설",
      hypothesisKo: "오더블럭은 높은 수익률을 보입니다.",
      rationaleKo: "이 가설은 탐색할 가치가 있습니다.",
      testablePredictionKo: searchFamilyGatePassPrediction("오더블럭"),
      falsificationCriteriaKo: SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA,
      assumptionsKo: [],
      patternSpaceId: "order_block",
      status: "untested",
    };

    expect(() => createStrategySearchJobApi(body, {
      rootDir: root,
      ownerUserId: "hypothesis-service-owner",
      idempotencyKey: "unsupported-hypothesis-boundary",
      researchHypotheses: [hypothesis],
    })).toThrowError(expect.objectContaining({ code: "INVALID_REQUEST" }));
    expect(listSearchJobs({ rootDir: root })).toHaveLength(0);

    const validHypothesis = {
      ...hypothesis,
      hypothesisKo: searchFamilyGatePassClaim("오더블럭"),
    };
    const job = createStrategySearchJobApi(body, {
      rootDir: root,
      ownerUserId: "hypothesis-service-owner",
      idempotencyKey: "supported-hypothesis-boundary",
      researchHypotheses: [validHypothesis],
    });
    expect(getSearchPlan(job.id, { rootDir: root })?.researchHypotheses).toMatchObject([
      {
        titleKo: validHypothesis.titleKo,
        patternSpaceId: "order_block",
        testablePredictionKo: validHypothesis.testablePredictionKo,
        falsificationCriteriaKo: validHypothesis.falsificationCriteriaKo,
      },
    ]);
  });

  it("persists the hard max-experiments cap and rejects an initial budget above it", () => {
    const body = operatorFormToCreateBody(createDefaultOperatorFormState());
    body.operatorPlan!.candidateBudget = 1;
    body.operatorPlan!.maxExperiments = 1;
    body.operatorPlan!.maxRuntimeMs = 60_000;
    const job = createStrategySearchJobApi(body);
    expect(getSearchPlan(job.id, { rootDir: root })?.maxExperiments).toBe(1);
    expect(getStrategySearchJobApi(job.id).maxExperiments).toBe(1);

    expect(() =>
      createStrategySearchJobApi({
        ...body,
        operatorPlan: { ...body.operatorPlan!, candidateBudget: 2 },
      }),
    ).toThrow("invalid strategy-search job configuration");
  });

  it("reports elapsed runtime utilization for a job completed before its deadline", () => {
    const body = operatorFormToCreateBody(createDefaultOperatorFormState());
    body.operatorPlan!.maxRuntimeMs = 60_000;
    const job = createStrategySearchJobApi(body);
    markSearchJobRunning(job.id, { rootDir: root });
    const plan = getSearchPlan(job.id, { rootDir: root });
    expect(plan).not.toBeNull();
    saveSearchPlan(job.id, {
      ...plan!,
      elapsedMs: 15_000,
      campaignStartedAtMs: Date.now() - 30_000,
    }, { rootDir: root });
    markSearchJobCompleted(job.id, { rootDir: root });

    const detail = getStrategySearchJobApi(job.id);
    expect(detail.status).toBe("completed");
    expect(detail.progressRatio).toBe(0.25);
    expect(detail.overallProgressPct).toBe(25);
  });

  it("does not invent zero runtime usage when a completed plan lacks elapsed evidence", () => {
    const body = operatorFormToCreateBody(createDefaultOperatorFormState());
    body.operatorPlan!.maxRuntimeMs = 60_000;
    const job = createStrategySearchJobApi(body);
    markSearchJobRunning(job.id, { rootDir: root });
    const plan = getSearchPlan(job.id, { rootDir: root });
    expect(plan).not.toBeNull();
    saveSearchPlan(job.id, {
      ...plan!,
      elapsedMs: null as unknown as number,
      campaignStartedAtMs: null,
    }, { rootDir: root });
    markSearchJobCompleted(job.id, { rootDir: root });

    const detail = getStrategySearchJobApi(job.id);
    expect(detail.elapsedMs).toBeNull();
    expect(detail.progressRatio).toBeNull();
    expect(detail.overallProgressPct).toBeNull();
  });

  it("does not persist credential-like text or oversized objective content", () => {
    const body = operatorFormToCreateBody(createDefaultOperatorFormState());
    const secretJob = createStrategySearchJobApi(body, {
      ownerUserId: "research-owner",
      researchObjectiveKo: "API_KEY=do-not-store-this-value",
    });
    const oversizedJob = createStrategySearchJobApi(body, {
      ownerUserId: "research-owner",
      researchObjectiveKo: "목표".repeat(501),
    });

    expect(getSearchPlan(secretJob.id, { rootDir: root })?.researchObjectiveKo).toBeUndefined();
    expect(getSearchPlan(oversizedJob.id, { rootDir: root })?.researchObjectiveKo).toBeUndefined();
  });

  it("rejects invalid configuration", () => {
    expect(() =>
      createStrategySearchJobApi(validCreateBody({ seed: Number.NaN })),
    ).toThrow(/invalid/i);
    try {
      createStrategySearchJobApi(validCreateBody({ candles: [] }));
      expect.unreachable("should reject candles");
    } catch (err) {
      expect(err).toMatchObject({ code: "INVALID_REQUEST" });
      expect((err as { details: string[] }).details.join(" ")).toMatch(
        /not allowed/i,
      );
    }
    try {
      createStrategySearchJobApi(
        validCreateBody({
          baseCostConfig: {
            feeRate: 0.0004,
            slippageRate: 0.0002,
            fundingRate: 0,
            applyFunding: false,
            applySpread: false,
            spreadRate: 0,
            costGuardK: 1,
          },
        }),
      );
      expect.unreachable("should reject costGuardK");
    } catch (err) {
      expect((err as { details: string[] }).details.join(" ")).toMatch(
        /costGuardK/i,
      );
    }
  });

  it.each([
    ["feeRate", -0.0001],
    ["slippageRate", -0.0001],
    ["spreadRate", -0.0001],
  ] as const)("rejects negative %s so a cost cannot improve reported returns", (key, value) => {
    const body = validCreateBody();
    body.baseCostConfig[key] = value;
    try {
      createStrategySearchJobApi(body);
      expect.unreachable(`should reject negative ${key}`);
    } catch (error) {
      expect(error).toMatchObject({ code: "INVALID_REQUEST" });
      expect((error as { details: string[] }).details.join(" ")).toContain(
        `baseCostConfig.${key} must be >= 0`,
      );
    }
  });

  it("preserves signed funding rates while rejecting negative execution costs", () => {
    const body = validCreateBody();
    body.baseCostConfig.fundingRate = -0.0001;
    expect(validateCreateSearchJobBody(body).execution.baseCostConfig.fundingRate).toBe(-0.0001);
  });

  it("rejects Search requests with more than the bounded evaluation-window count", () => {
    const windows = Array.from({ length: 19 }, (_, index) => ({
      id: `window-${index + 1}`,
      label: `window-${index + 1}`,
      fromOpenTime: FROM,
      toOpenTime: TO,
      requiredForPass: true,
    }));

    try {
      validateCreateSearchJobBody(validCreateBody({ evaluationWindows: windows }));
      expect.unreachable("should reject more than 18 Search windows");
    } catch (error) {
      expect(error).toMatchObject({ code: "INVALID_REQUEST" });
      expect((error as { details: string[] }).details.join(" ")).toMatch(/no more than 18 windows/);
    }
  });

  it("rejects an aggregate Search candle request above the bounded input budget", () => {
    const start = Date.UTC(2024, 1, 1);
    const end = start + (500_001 - 1) * 60_000;
    const body = validCreateBody({
      timeframe: "1m",
      evaluationWindows: [{
        id: "large",
        label: "large",
        fromOpenTime: start,
        toOpenTime: end,
        requiredForPass: true,
      }],
      dataRef: {
        source: "binance_historical",
        availableFrom: start,
        availableTo: end,
      },
    });

    try {
      validateCreateSearchJobBody(body);
      expect.unreachable("should reject more than 500,000 Search candles");
    } catch (error) {
      expect(error).toMatchObject({ code: "INVALID_REQUEST" });
      expect((error as { details: string[] }).details.join(" ")).toMatch(/안전 한도 500,000개를 초과합니다/);
    }
  });

  it("includes prior regime-context candles in the aggregate input budget", () => {
    const body = validCreateBody({
      symbols: Array.from({ length: 700 }, () => "BTCUSDT"),
      evaluationWindows: [{
        id: "short-window",
        label: "short-window",
        fromOpenTime: FROM,
        toOpenTime: FROM + INTERVAL_MS,
        requiredForPass: true,
      }],
    });

    try {
      validateCreateSearchJobBody(body);
      expect.unreachable("should include regime warmup candles in the bounded input estimate");
    } catch (error) {
      expect(error).toMatchObject({ code: "INVALID_REQUEST" });
      expect((error as { details: string[] }).details.join(" ")).toMatch(/안전 한도 500,000개를 초과합니다/);
    }
  });

  it("rejects zero required windows", () => {
    try {
      createStrategySearchJobApi(
        validCreateBody({
          evaluationWindows: [
            {
              id: "opt",
              label: "opt",
              fromOpenTime: FROM,
              toOpenTime: TO,
              requiredForPass: false,
            },
          ],
        }),
      );
      expect.unreachable("should reject zero required windows");
    } catch (err) {
      expect((err as { details: string[] }).details.join(" ")).toMatch(
        /requiredForPass/i,
      );
    }
  });

  it("lists jobs and reads job detail", () => {
    const a = createStrategySearchJobApi(validCreateBody({ seed: 1 }));
    const b = createStrategySearchJobApi(validCreateBody({ seed: 2 }));
    const list = listStrategySearchJobsApi({ limit: 100 });
    expect(list.map((j) => j.id).sort()).toEqual([a.id, b.id].sort());
    const detail = getStrategySearchJobApi(a.id);
    expect(detail.id).toBe(a.id);
    expect(detail.config.parameterRangeKeys).toContain("ema_fast");
    expect(detail.progressRatio === 0 || detail.progressRatio === null).toBe(
      true,
    );
  });

  it("fails closed on invalid persisted MDD and trade-count values before presenting a candidate", () => {
    const job = createStrategySearchJobApi(validCreateBody());
    const persisted = getSearchJob(job.id, { rootDir: root })!;
    const candidate = {
      candidateId: "invalid-risk-metrics-candidate",
      iteration: 1,
      paramsHash: "invalid-risk-metrics-hash",
      score: 0.8,
      passed: true,
    };
    updateSearchCheckpoint(
      job.id,
      {
        ...persisted.checkpoint,
        bestCandidate: candidate,
        bestPassedCandidate: candidate,
      },
      { rootDir: root },
    );
    saveSearchTrial(
      {
        jobId: job.id,
        iteration: 1,
        candidateId: candidate.candidateId,
        params: { ema_fast: 12 },
        paramsHash: candidate.paramsHash,
        generatorType: "random",
        parentCandidateIds: [],
        score: 0.8,
        passed: true,
        failureReasons: [],
        windowResults: [{ totalReturn: 0.1, mdd: 0.05, trades: -2 }],
        costStressResults: [{ scenarioId: "s1", passed: true }],
        jitterResults: [],
        durationMs: 1,
        createdAt: new Date(0).toISOString(),
      },
      { rootDir: root },
    );

    const detail = getStrategySearchJobApi(job.id);
    expect(detail.currentBestRisk).toMatchObject({
      recommendable: false,
      eligibilityStatus: "추천 불가",
      robustnessStatus: "검증 대기",
      maxDrawdown: null,
      tradeCount: null,
    });
  });

  it("does not present an enabled but unpersisted jitter gate as recommendable", () => {
    const base = validCreateBody();
    const job = createStrategySearchJobApi({
      ...base,
      jitterConfig: {
        ...base.jitterConfig,
        enabled: true,
        sampleCount: 2,
        minimumPassRate: 0.5,
        maximumScoreDropRatio: 0.35,
      },
    });
    const persisted = getSearchJob(job.id, { rootDir: root })!;
    const candidate = {
      candidateId: "jitter_missing_candidate",
      iteration: 1,
      paramsHash: "jitter_missing_hash",
      score: 0.8,
      passed: true,
    };
    updateSearchCheckpoint(
      job.id,
      {
        ...persisted.checkpoint,
        bestCandidate: candidate,
        bestPassedCandidate: candidate,
      },
      { rootDir: root },
    );
    saveSearchTrial(
      {
        jobId: job.id,
        iteration: 1,
        candidateId: candidate.candidateId,
        params: { ema_fast: 12 },
        paramsHash: candidate.paramsHash,
        generatorType: "random",
        parentCandidateIds: [],
        score: 0.8,
        passed: true,
        failureReasons: [],
        windowResults: [{ totalReturn: 0.1, mdd: -0.05, trades: 30 }],
        costStressResults: [{
          scenarioId: "s1",
          requiredForPass: true,
          passed: true,
          feeMultiplier: 1,
          slippageMultiplier: 1,
          fundingMultiplier: 1,
          spreadMultiplier: 1,
          costGuardKMultiplier: 1,
        }],
        jitterResults: [],
        durationMs: 1,
        createdAt: new Date(0).toISOString(),
        researchEvaluationIdentity: {
          evaluationPolicy: {
            jitter: {
              enabled: true,
              sampleCount: 2,
              minimumPassRate: 0.5,
              maximumScoreDropRatio: 0.35,
            },
          },
        },
      },
      { rootDir: root },
    );

    expect(getJobExecutionProfile(job.id, { rootDir: root })?.costStressScenarios)
      .toEqual(base.costStressScenarios);
    const missingJitterDetail = getStrategySearchJobApi(job.id);
    expect(missingJitterDetail.currentBestRisk).toMatchObject({
      overfittingRisk: "검증 대기",
      robustnessStatus: "파라미터 민감도 검증 대기",
      recommendable: false,
      eligibilityStatus: "추천 불가",
    });
    expect(missingJitterDetail.checkpoint.bestPassedCandidate).toBeNull();
    expect(missingJitterDetail.bestPassedCandidateHash).toBeNull();
    expect(missingJitterDetail.rankingGroups?.every(
      (group) => group.bestPassedCandidate?.paramsHash !== candidate.paramsHash,
    )).toBe(true);
    const missingJitterBest = getStrategySearchBestApi(job.id);
    expect(missingJitterBest.bestPassedCandidate).toBeNull();
    expect(missingJitterBest.bestPassedTrial).toBeNull();

    const failedCandidate = {
      candidateId: "jitter_failed_candidate",
      iteration: 2,
      paramsHash: "jitter_failed_hash",
      score: 0.8,
      passed: true,
    };
    const failedJitterIdentity = makePersistedJitterIdentity({
      paramsHash: failedCandidate.paramsHash,
      sampleCount: 2,
      minimumPassRate: 0.5,
      maximumScoreDropRatio: 0.35,
    });
    const currentPersisted = getSearchJob(job.id, { rootDir: root })!;
    updateSearchCheckpoint(
      job.id,
      {
        ...currentPersisted.checkpoint,
        bestCandidate: failedCandidate,
        bestPassedCandidate: failedCandidate,
      },
      { rootDir: root },
    );
    saveSearchTrial(
      {
        jobId: job.id,
        iteration: 2,
        candidateId: failedCandidate.candidateId,
        params: { ema_fast: 12 },
        paramsHash: failedCandidate.paramsHash,
        generatorType: "random",
        parentCandidateIds: [],
        score: 0.8,
        passed: true,
        failureReasons: [],
        windowResults: [{ totalReturn: 0.1, mdd: -0.05, trades: 30 }],
        costStressResults: [{
          scenarioId: "s1",
          requiredForPass: true,
          passed: true,
          feeMultiplier: 1,
          slippageMultiplier: 1,
          fundingMultiplier: 1,
          spreadMultiplier: 1,
          costGuardKMultiplier: 1,
        }],
        jitterResults: [
          { sampleIndex: 0, paramsHash: "jitter-failed-0", passed: false, score: 0.4 },
          { sampleIndex: 1, paramsHash: "jitter-failed-1", passed: true, score: 0.8 },
        ],
        durationMs: 1,
        createdAt: new Date(0).toISOString(),
        ...failedJitterIdentity,
      },
      { rootDir: root },
    );
    const failedJitterDetail = getStrategySearchJobApi(job.id);
    expect(failedJitterDetail.currentBestRisk).toMatchObject({
      overfittingRisk: "높음",
      robustnessStatus: "파라미터 민감도 미통과",
      recommendable: false,
      eligibilityStatus: "추천 불가",
    });
    expect(failedJitterDetail.rankingGroups?.every(
      (group) => group.bestPassedCandidate?.paramsHash !== failedCandidate.paramsHash,
    )).toBe(true);
  });

  it("does not treat a cost-stress row without an explicit pass as passed", () => {
    const job = createStrategySearchJobApi(validCreateBody());
    saveSearchTrial(
      {
        jobId: job.id,
        iteration: 1,
        candidateId: "ambiguous_stress_candidate",
        params: { ema_fast: 12 },
        paramsHash: "ambiguous_stress_hash",
        generatorType: "random",
        parentCandidateIds: [],
        score: 0.4,
        passed: true,
        failureReasons: [],
        windowResults: [{ totalReturn: 0.1, mdd: -0.05, trades: 12 }],
        costStressResults: [{ scenario: { id: "stress_1_5x", requiredForPass: true } }],
        jitterResults: [],
        durationMs: 1,
        createdAt: new Date(0).toISOString(),
      },
      { rootDir: root },
    );

    const page = listStrategySearchTrialsApi(job.id, { limit: 10 });
    expect(page.trials[0]?.stressPassed).toBeNull();
  });

  it("does not expose a cost-stress pass when persisted rows cover only part of the frozen scenario set", () => {
    const base = validCreateBody();
    const firstScenario = (base.costStressScenarios as Array<Record<string, unknown>>)[0]!;
    const scenarios = [
      firstScenario,
      { ...firstScenario, id: "s2", label: "s2", slippageMultiplier: 2 },
    ];
    const job = createStrategySearchJobApi({
      ...base,
      costStressScenarios: scenarios,
    });
    const persistedJob = getSearchJob(job.id, { rootDir: root })!;
    const candidate = {
      candidateId: "partial_cost_stress_candidate",
      iteration: 1,
      paramsHash: "partial_cost_stress_hash",
      score: 0.8,
      passed: true,
    };
    updateSearchCheckpoint(
      job.id,
      {
        ...persistedJob.checkpoint,
        bestCandidate: candidate,
        bestPassedCandidate: candidate,
      },
      { rootDir: root },
    );
    saveSearchTrial({
      jobId: job.id,
      iteration: candidate.iteration,
      candidateId: candidate.candidateId,
      params: { ema_fast: 12 },
      paramsHash: candidate.paramsHash,
      generatorType: "random",
      parentCandidateIds: [],
      score: candidate.score,
      passed: true,
      failureReasons: [],
      windowResults: [{ totalReturn: 0.1, mdd: -0.05, trades: 12 }],
      costStressResults: [{
        scenarioId: "s1",
        requiredForPass: true,
        passed: true,
        feeMultiplier: 1,
        slippageMultiplier: 1,
        fundingMultiplier: 1,
        spreadMultiplier: 1,
        costGuardKMultiplier: 1,
      }],
      jitterResults: [],
      durationMs: 1,
      createdAt: new Date(0).toISOString(),
    }, { rootDir: root });

    const detail = getStrategySearchJobApi(job.id);
    const trials = listStrategySearchTrialsApi(job.id, { limit: 10 });
    expect(detail.currentBestRisk).toMatchObject({
      recommendable: false,
      eligibilityStatus: "추천 불가",
      robustnessStatus: "비용 스트레스 검증 대기",
    });
    expect(trials.trials[0]?.stressPassed).toBeNull();
  });

  it("withholds first-window headlines and preserves multi-market trial evidence in API reads", () => {
    const job = createStrategySearchJobApi(
      validCreateBody({ symbols: ["BTCUSDT", "ETHUSDT"] }),
    );
    const persisted = getSearchJob(job.id, { rootDir: root });
    expect(persisted).toBeTruthy();
    const context = buildCompletedAnalysisContextApi(
      { ...persisted!, status: "completed" },
      null,
      { rootDir: root },
    );
    expect(context).toMatchObject({
      symbol: "여러 시장",
      symbols: ["BTCUSDT", "ETHUSDT"],
      evaluationWindowLabel: "full",
      evaluationWindows: [{ id: "full", label: "full", requiredForPass: true }],
    });
    const candidate = {
      candidateId: "multi_candidate_1",
      iteration: 1,
      paramsHash: "multi_hash_1",
      score: 0.9,
      passed: true,
    };
    updateSearchCheckpoint(
      job.id,
      {
        ...persisted!.checkpoint,
        bestCandidate: candidate,
        bestPassedCandidate: candidate,
      },
      { rootDir: root },
    );
    saveSearchTrial(
      {
        jobId: job.id,
        iteration: 1,
        candidateId: candidate.candidateId,
        params: { ema_fast: 12 },
        paramsHash: candidate.paramsHash,
        generatorType: "random",
        parentCandidateIds: [],
        score: 0.9,
        passed: true,
        failureReasons: [],
        windowResults: [
          {
            symbol: "BTCUSDT",
            windowId: "full",
            windowLabel: "full period",
            requestedFrom: FROM,
            requestedTo: TO,
            requiredForPass: true,
            totalReturn: 0.22,
            mdd: 0.04,
            trades: 12,
            winRate: 0.6,
            profitFactor: 1.6,
          },
          {
            symbol: "ETHUSDT",
            windowId: "full",
            windowLabel: "full period",
            requestedFrom: FROM,
            requestedTo: TO,
            requiredForPass: true,
            totalReturn: -0.18,
            mdd: 0.3,
            trades: 9,
            winRate: 0.3,
            profitFactor: 0.7,
          },
        ],
        costStressResults: [{ passed: true }],
        jitterResults: [],
        durationMs: 1,
        createdAt: new Date(0).toISOString(),
      },
      { rootDir: root },
    );

    const detail = getStrategySearchJobApi(job.id);
    expect(detail.bestReturn).toBeNull();
    expect(detail.currentBestRisk).toMatchObject({
      netReturn: null,
      maxDrawdown: null,
      recommendable: false,
      eligibilityStatus: "시장별 결과 검토 필요",
    });
    expect(detail.liveTop10).toBeNull();
    const raw = listStrategySearchTrialsApi(job.id, { limit: 10 });
    expect(raw.trials[0]).toMatchObject({
      score: null,
      totalReturn: null,
      mdd: null,
      trades: null,
      winRate: null,
      profitFactor: null,
      promotionEligible: false,
      marketResults: [
        { symbol: "BTCUSDT", totalReturn: 0.22, mdd: 0.04 },
        { symbol: "ETHUSDT", totalReturn: -0.18, mdd: 0.3 },
      ],
    });
  });

  it("returns job not found", () => {
    expect(() =>
      getStrategySearchJobApi("search_00000000-0000-4000-8000-000000000000"),
    ).toThrow(/not found/i);
  });

  it("starts a job and rejects duplicate start", async () => {
    const job = createStrategySearchJobApi(validCreateBody({ maxIterations: 2 }));
    const started = startStrategySearchJobApi(job.id);
    expect(started.executionActive).toBe(true);
    expect(() => startStrategySearchJobApi(job.id)).toThrow(/already running/i);
    await waitForSearchJobExecution(job.id);
    const done = getStrategySearchJobApi(job.id);
    expect(done.status).toBe("completed");
    expect(done.completedIterations).toBe(2);
  });

  it("pauses a running job and rejects invalid pause", async () => {
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: root },
      preloadedCandlesByKey: coveringApiCandles(),
      evaluate: async (input) => {
        // Keep first iteration slow enough to pause
        await new Promise((r) => setTimeout(r, 30));
        return mockEval(() => 3)(input);
      },
    });
    const job = createStrategySearchJobApi(validCreateBody({ maxIterations: 20 }));
    startStrategySearchJobApi(job.id);
    // Wait until status becomes running
    let running = false;
    for (let i = 0; i < 50; i += 1) {
      const cur = getSearchJob(job.id, { rootDir: root });
      if (cur?.status === "running") {
        running = true;
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    expect(running).toBe(true);
    const pausedReq = pauseStrategySearchJobApi(job.id);
    expect(["pause_requested", "paused", "running"]).toContain(pausedReq.status);
    await waitForSearchJobExecution(job.id);
    const after = getStrategySearchJobApi(job.id);
    expect(["paused", "completed"]).toContain(after.status);

    const queued = createStrategySearchJobApi(validCreateBody({ seed: 9 }));
    expect(() => pauseStrategySearchJobApi(queued.id)).toThrow(/cannot pause/i);
  });

  it("resumes a paused job and rejects invalid resume", async () => {
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: root },
      preloadedCandlesByKey: coveringApiCandles(),
      evaluate: async (input) => {
        const job = getSearchJob(input.candidate.jobId, { rootDir: root });
        if (job && job.checkpoint.completedIterations === 0) {
          // request pause after first eval via cooperative path
        }
        return mockEval(() => 4)(input);
      },
    });
    const job = createStrategySearchJobApi(validCreateBody({ maxIterations: 4 }));
    startStrategySearchJobApi(job.id);
    // Force pause request while running
    for (let i = 0; i < 50; i += 1) {
      const cur = getSearchJob(job.id, { rootDir: root });
      if (cur?.status === "running") {
        pauseStrategySearchJobApi(job.id);
        break;
      }
      await new Promise((r) => setTimeout(r, 10));
    }
    await waitForSearchJobExecution(job.id);
    const paused = getStrategySearchJobApi(job.id);
    if (paused.status === "paused") {
      const resumed = resumeStrategySearchJobApi(job.id);
      expect(resumed.executionActive).toBe(true);
      await waitForSearchJobExecution(job.id);
      expect(getStrategySearchJobApi(job.id).status).toBe("completed");
    }
    expect(() => resumeStrategySearchJobApi(job.id)).toThrow(/cannot resume/i);
  });

  it("cancels a running job and rejects invalid cancellation", async () => {
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: root },
      preloadedCandlesByKey: coveringApiCandles(),
      evaluate: async (input) => {
        await new Promise((r) => setTimeout(r, 20));
        return mockEval(() => 2)(input);
      },
    });
    const job = createStrategySearchJobApi(validCreateBody({ maxIterations: 30 }));
    startStrategySearchJobApi(job.id);
    for (let i = 0; i < 50; i += 1) {
      if (getSearchJob(job.id, { rootDir: root })?.status === "running") break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const cancelled = cancelStrategySearchJobApi(job.id);
    expect(["cancel_requested", "cancelled"]).toContain(cancelled.status);
    await waitForSearchJobExecution(job.id);
    expect(getStrategySearchJobApi(job.id).status).toBe("cancelled");

    expect(() => cancelStrategySearchJobApi(job.id)).toThrow(/terminal/i);
  });

  it("settles cancel requested during candle load to cancelled", async () => {
    let releaseLoad: (() => void) | null = null;
    const loadGate = new Promise<void>((resolve) => {
      releaseLoad = resolve;
    });
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: root },
      loadCandles: async () => {
        await loadGate;
        return {};
      },
      evaluate: mockEval(() => 1),
    });
    const job = createStrategySearchJobApi(validCreateBody({ maxIterations: 5 }));
    startStrategySearchJobApi(job.id);
    expect(isSearchJobExecutionActive(job.id)).toBe(true);
    const cancelling = cancelStrategySearchJobApi(job.id);
    expect(cancelling.status).toBe("cancel_requested");
    releaseLoad?.();
    await waitForSearchJobExecution(job.id);
    expect(getStrategySearchJobApi(job.id).status).toBe("cancelled");
    expect(getStrategySearchJobApi(job.id).completedIterations).toBe(0);
  });

  it("bounds trial listing", async () => {
    const job = createStrategySearchJobApi(validCreateBody({ maxIterations: 5 }));
    startStrategySearchJobApi(job.id);
    await waitForSearchJobExecution(job.id);
    const page = listStrategySearchTrialsApi(job.id, { limit: 2, offset: 1 });
    expect(page.limit).toBe(2);
    expect(page.offset).toBe(1);
    expect(page.trials.length).toBe(2);
    expect(page.total).toBe(5);
    const capped = listStrategySearchTrialsApi(job.id, { limit: 10_000 });
    expect(capped.limit).toBe(200);
  });

  it("returns best-scored and best fully-passed results", async () => {
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: root },
      preloadedCandlesByKey: coveringApiCandles(),
      evaluate: mockEval((call) => [10, 2, 7][call - 1] ?? 1, { passScore: 5 }),
    });
    const job = createStrategySearchJobApi(validCreateBody({ maxIterations: 3 }));
    startStrategySearchJobApi(job.id);
    await waitForSearchJobExecution(job.id);
    const best = getStrategySearchBestApi(job.id);
    expect(best.rankingAuthority).toBe("rankingGroups");
    const champ =
      best.rankingGroups
        ?.flatMap((row) => [row.bestPassedCandidate, row.bestCandidate])
        .find((row) => row != null) ?? null;
    expect(champ?.score).toBe(10);
    expect(best.gateNotes.finalPassMeaning).toMatch(/final PASS/i);
    expect(best.bestPassedCandidate?.passed).toBe(true);
    expect(best.gateNotes.bestPassedCandidatePassedFinal).toBe(false);
    expect(best.bestFinalRecommendableCandidate).toBeNull();
    expect(best.gateNotes.finalPassMeaning).toContain("configured Search gate");
    expect(best.gateNotes.finalPassMeaning).toContain(
      "bestFinalRecommendableCandidate",
    );
  });

  it("maps corrupt checkpoint into stable API job detail failure path", async () => {
    const job = createStrategySearchJobApi(validCreateBody({ maxIterations: 1 }));
    updateSearchCheckpoint(
      job.id,
      {
        completedIterations: 0,
        nextIteration: 0,
        randomState: "{bad-json",
        bestCandidate: null,
        bestPassedCandidate: null,
        updatedAt: new Date().toISOString(),
      },
      { rootDir: root },
    );
    // Detail should still load job; statistics null when payload corrupt
    const detail = getStrategySearchJobApi(job.id);
    expect(detail.statistics).toBeNull();
    expect(detail.checkpoint.hasRunnerPayload).toBe(false);

    // Start should fail the job via runner corrupt handling
    startStrategySearchJobApi(job.id);
    await waitForSearchJobExecution(job.id);
    const failed = getStrategySearchJobApi(job.id);
    expect(failed.status).toBe("failed");
    expect(failed.failureMessage).toMatch(/JSON|corrupt|version/i);
  });

  it("reflects recoverable evaluation failures in statistics without writing strategies", async () => {
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: root },
      preloadedCandlesByKey: coveringApiCandles(),
      evaluate: mockEval(() => 1, { failCalls: new Set([1]) }),
    });
    const job = createStrategySearchJobApi(validCreateBody({ maxIterations: 2 }));
    startStrategySearchJobApi(job.id);
    await waitForSearchJobExecution(job.id);
    const done = getStrategySearchJobApi(job.id);
    expect(done.status).toBe("completed");
    expect(done.statistics?.errors).toBeGreaterThanOrEqual(1);
  });

  it("does not resurrect retired SAFE strategy file", async () => {
    const snap = readProtectedSafeSnapshot();
    expect(snap.name).toBe("");
    expect(fs.existsSync(SAFE_PATH)).toBe(false);

    const job = createStrategySearchJobApi(
      validCreateBody({ maxIterations: 2 }),
    );
    startStrategySearchJobApi(job.id);
    await waitForSearchJobExecution(job.id);

    expect(fs.existsSync(SAFE_PATH)).toBe(false);
    expect(fs.existsSync(STRATEGIES_DIR) ? fs.readdirSync(STRATEGIES_DIR).sort() : []).toEqual(
      strategiesBefore,
    );
  });

  it("HTTP create replays an owner-scoped idempotency key and rejects changed input", async () => {
    const { POST: createPost } = await import(
      "../app/api/rextora/strategy-search/route"
    );
    const key = "search-create-http-replay-1";
    const body = validCreateBody({ maxIterations: 1, seed: 701 });
    const send = (requestBody: unknown) =>
      authedRequest("http://localhost/api/rextora/strategy-search", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(requestBody),
      }, "operator");

    const missingKeyResponse = await createPost(await authedRequest(
      "http://localhost/api/rextora/strategy-search",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(body),
      },
      "operator",
    ));
    expect(missingKeyResponse.status).toBe(400);

    const firstResponse = await createPost(await send(body));
    expect(firstResponse.status).toBe(201);
    const first = await firstResponse.json() as { data: { id: string } };

    const replayResponse = await createPost(await send(body));
    expect(replayResponse.status).toBe(201);
    const replay = await replayResponse.json() as { data: { id: string } };
    expect(replay.data.id).toBe(first.data.id);

    const conflictResponse = await createPost(await send({
      ...body,
      seed: 702,
    }));
    expect(conflictResponse.status).toBe(409);
    expect(fs.readdirSync(path.join(root, "agent-search-idempotency"))).toHaveLength(1);
  });

  it("does not share an idempotency-key replay across authenticated owners", async () => {
    const { POST: createPost } = await import(
      "../app/api/rextora/strategy-search/route"
    );
    const key = "search-create-cross-owner-1";
    const body = validCreateBody({ maxIterations: 1, seed: 711 });
    const send = (role: "operator" | "ceo") =>
      authedRequest("http://localhost/api/rextora/strategy-search", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": key,
        },
        body: JSON.stringify(body),
      }, role);

    const operatorResponse = await createPost(await send("operator"));
    const ceoResponse = await createPost(await send("ceo"));
    expect(operatorResponse.status).toBe(201);
    expect(ceoResponse.status).toBe(201);
    const operatorJob = await operatorResponse.json() as { data: { id: string; ownerUserId: string } };
    const ceoJob = await ceoResponse.json() as { data: { id: string; ownerUserId: string } };

    expect(operatorJob.data.id).not.toBe(ceoJob.data.id);
    expect(operatorJob.data.ownerUserId).not.toBe(ceoJob.data.ownerUserId);
    expect(fs.readdirSync(path.join(root, "agent-search-idempotency"))).toHaveLength(2);
    expect(listStrategySearchJobsApi({ viewerUserId: operatorJob.data.ownerUserId }).map((job) => job.id))
      .toEqual([operatorJob.data.id]);
    expect(listStrategySearchJobsApi({ viewerUserId: ceoJob.data.ownerUserId }).map((job) => job.id))
      .toEqual([ceoJob.data.id]);
  });

  it("HTTP routes expose create/list/detail/start/trials/best", async () => {
    setStrategySearchApiStoreOptionsForTests(null);
    setDefaultSearchJobExecutionDepsForTests({
      evaluate: mockEval(() => 5),
      preloadedCandlesByKey: {
        "BTCUSDT|full": generateSyntheticCandlesForRange(
          FROM,
          TO,
          15 * 60 * 1000,
        ),
      },
    });
    const { GET: listGet, POST: createPost } = await import(
      "../app/api/rextora/strategy-search/route"
    );
    const createRes = await createPost(
      await authedRequest("http://localhost/api/rextora/strategy-search", {
        method: "POST",
        headers: {
          "content-type": "application/json",
          "Idempotency-Key": "search-http-route-create-1",
        },
        body: JSON.stringify(validCreateBody({ maxIterations: 2, seed: 55 })),
      }, "operator"),
    );
    expect(createRes.status).toBe(201);
    const created = (await createRes.json()) as {
      ok: boolean;
      data: { id: string };
    };
    expect(created.ok).toBe(true);
    const jobId = created.data.id;

    const listRes = await listGet(
      await authedRequest("http://localhost/api/rextora/strategy-search?limit=20", {}, "operator"),
    );
    const listed = (await listRes.json()) as { ok: boolean; data: unknown[] };
    expect(listed.ok).toBe(true);
    expect(listed.data.length).toBeGreaterThanOrEqual(1);

    const { GET: detailGet } = await import(
      "../app/api/rextora/strategy-search/[jobId]/route"
    );
    const detailRes = await detailGet(
      await authedRequest("http://localhost/api/rextora/strategy-search/job", {}, "operator"),
      {
      params: Promise.resolve({ jobId }),
    });
    const detail = (await detailRes.json()) as { ok: boolean; data: { id: string } };
    expect(detail.data.id).toBe(jobId);

    const { POST: startPost } = await import(
      "../app/api/rextora/strategy-search/[jobId]/start/route"
    );
    const startRes = await startPost(
      await authedRequest("http://localhost/api/rextora/strategy-search/job/start", {
        method: "POST",
      }, "operator"),
      {
      params: Promise.resolve({ jobId }),
    });
    const started = (await startRes.json()) as {
      ok: boolean;
      data: { executionActive: boolean };
    };
    expect(started.ok).toBe(true);
    await waitForSearchJobExecution(jobId);

    const { GET: trialsGet } = await import(
      "../app/api/rextora/strategy-search/[jobId]/trials/route"
    );
    const trialsRes = await trialsGet(
      await authedRequest(
        "http://localhost/api/rextora/strategy-search/x/trials?limit=10&offset=0",
        {},
        "operator",
      ),
      { params: Promise.resolve({ jobId }) },
    );
    const trials = (await trialsRes.json()) as {
      ok: boolean;
      data: { trials: unknown[]; limit: number };
    };
    expect(trials.ok).toBe(true);
    expect(trials.data.trials.length).toBe(2);

    const { GET: bestGet } = await import(
      "../app/api/rextora/strategy-search/[jobId]/best/route"
    );
    const bestRes = await bestGet(
      await authedRequest("http://localhost/api/rextora/strategy-search/job/best", {}, "operator"),
      {
      params: Promise.resolve({ jobId }),
    });
    const best = (await bestRes.json()) as {
      ok: boolean;
      data: {
        rankingAuthority?: string;
        rankingGroups?: Array<{
          bestCandidate: { score: number } | null;
          bestPassedCandidate: { score: number } | null;
        }>;
        bestCandidate: unknown;
      };
    };
    expect(best.ok).toBe(true);
    expect(best.data.rankingAuthority).toBe("rankingGroups");
    const champ = best.data.rankingGroups
      ?.flatMap((row) => [row.bestPassedCandidate, row.bestCandidate])
      .find((row) => row != null);
    expect(champ).toBeTruthy();
  });

  it("keeps existing backtest route importable (unaffected)", async () => {
    const mod = await import("../app/api/rextora/backtest/run/route");
    expect(typeof mod.POST).toBe("function");
    expect(typeof mod.GET).toBe("function");
  });
});
