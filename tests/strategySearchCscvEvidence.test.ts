import { describe, expect, it } from "vitest";
import { evaluatePersistedSearchCscv } from "../src/lib/rextora/strategySearch/cscvSearchEvidence";
import type { JobDataEvidenceAttempt } from "../src/lib/rextora/strategySearch/jobDataEvidence";
import type { StrategySearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";
import type { StrategySearchJob, StrategySearchTrial } from "../src/lib/rextora/strategySearch/types";

const interval = 900_000;
const from = Date.UTC(2024, 0, 1);
const windows = Array.from({ length: 4 }, (_, index) => ({
  id: `w${index + 1}`,
  label: `window ${index + 1}`,
  fromOpenTime: from + index * interval * 5,
  toOpenTime: from + index * interval * 5 + interval * 4,
  requiredForPass: true,
}));

function fixtures() {
  const jobId = "search_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
  const job = {
    id: jobId,
    status: "completed",
    config: {
      generatorType: "random",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "binance-v1",
      evaluationWindows: windows,
    },
    checkpoint: { completedIterations: 2 },
  } as unknown as StrategySearchJob;
  const plan = {
    stopWhenQualifiedTarget: false,
    completionReason: "MAX_CANDIDATE_BUDGET",
    candidateBudget: 2,
    spaces: [{ id: "full_safe", uniqueEvaluated: 2 }],
    candidateBudgetUsed: 2,
    uniqueEvaluatedCount: 2,
    mutatedParameterRanges: null,
    lastMutation: null,
  } as unknown as StrategySearchPlan;
  const trials = [
    [0.03, 0.02, 0.025, 0.02],
    [0.2, 0.18, -0.08, -0.1],
  ].map((returns, candidateIndex) => ({
    jobId,
    iteration: candidateIndex,
    candidateId: `candidate-${candidateIndex}`,
    params: { ema_fast: 10 + candidateIndex },
    paramsHash: `params-${candidateIndex}`,
    generatorType: "random",
    parentCandidateIds: [],
    score: candidateIndex,
    passed: false,
    failureReasons: [],
    windowResults: windows.map((window, index) => ({
      windowId: window.id,
      requestedFrom: window.fromOpenTime,
      requestedTo: window.toOpenTime,
      symbol: "BTCUSDT",
      totalReturn: returns[index]!,
    })),
    costStressResults: [],
    jitterResults: [],
    durationMs: 1,
    createdAt: new Date(0).toISOString(),
    engineCostModel: "safe_execution_price_v1",
  })) as StrategySearchTrial[];
  const evidence: JobDataEvidenceAttempt = {
    schemaVersion: 1,
    jobId,
    attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    source: "binance_historical",
    dataVersion: "binance-v1",
    startedAt: new Date(0).toISOString(),
    updatedAt: new Date(0).toISOString(),
    status: "captured",
    windows: windows.map((window) => ({
      symbol: "BTCUSDT",
      timeframe: "15m",
      windowId: window.id,
      requestedFromUtc: new Date(window.fromOpenTime).toISOString(),
      requestedToUtc: new Date(window.toOpenTime).toISOString(),
      actualFirstCandleUtc: new Date(window.fromOpenTime).toISOString(),
      actualLastCandleUtc: new Date(window.toOpenTime).toISOString(),
      candleCount: 5,
      candleSha256: "a".repeat(64),
      pagesFetched: 1,
      expectedBars: 5,
      paginationTerminatedBy: "range_end",
      coverageVerified: true,
    })),
  };
  return { job, plan, trials, evidence };
}

describe("persisted Search CSCV eligibility", () => {
  it("computes PBO only from complete fixed-budget single-symbol evidence", () => {
    const { job, plan, trials, evidence } = fixtures();
    expect(
      evaluatePersistedSearchCscv({
        job,
        plan,
        trials,
        dataEvidenceAttempts: [evidence],
      }),
    ).toMatchObject({
      available: true,
      method: "cscv_compounded_net_return_v2",
      candidateCount: 2,
      partitionCount: 4,
      splitCount: 6,
    });
  });

  it("rejects completed jobs whose candidate set stopped based on results", () => {
    const { job, trials, evidence } = fixtures();
    const adaptivePlan = {
      ...fixtures().plan,
      stopWhenQualifiedTarget: true,
      completionReason: "QUALIFIED_TARGET_REACHED",
    } as unknown as StrategySearchPlan;
    expect(
      evaluatePersistedSearchCscv({
        job,
        plan: adaptivePlan,
        trials,
        dataEvidenceAttempts: [evidence],
      }),
    ).toEqual({ available: false, reason: "unsupported_search_protocol" });
  });

  it("rejects jobs marked complete before exhausting their fixed candidate budget", () => {
    const { job, trials, evidence } = fixtures();
    const partialPlan = {
      ...fixtures().plan,
      candidateBudget: 10,
      candidateBudgetUsed: 2,
    } as unknown as StrategySearchPlan;
    expect(
      evaluatePersistedSearchCscv({
        job,
        plan: partialPlan,
        trials,
        dataEvidenceAttempts: [evidence],
      }),
    ).toEqual({ available: false, reason: "unsupported_search_protocol" });
  });

  it("fails closed for multiple symbols or missing coverage verification", () => {
    const { job, plan, trials, evidence } = fixtures();
    expect(
      evaluatePersistedSearchCscv({
        job: {
          ...job,
          config: { ...job.config, symbols: ["BTCUSDT", "ETHUSDT"] },
        },
        plan,
        trials,
        dataEvidenceAttempts: [evidence],
      }),
    ).toEqual({ available: false, reason: "multi_symbol_job" });

    const unverified = {
      ...evidence,
      windows: evidence.windows.map((window) => ({ ...window, coverageVerified: false })),
    };
    expect(
      evaluatePersistedSearchCscv({
        job,
        plan,
        trials,
        dataEvidenceAttempts: [unverified],
      }),
    ).toEqual({ available: false, reason: "unverified_data_coverage" });
  });

  it("rejects ambiguous persisted candle coverage with duplicate window identities", () => {
    const { job, plan, trials, evidence } = fixtures();
    const duplicateEvidence: JobDataEvidenceAttempt = {
      ...evidence,
      windows: [
        ...evidence.windows,
        { ...evidence.windows[0]!, candleSha256: "b".repeat(64) },
      ],
    };

    expect(evaluatePersistedSearchCscv({
      job,
      plan,
      trials,
      dataEvidenceAttempts: [duplicateEvidence],
    })).toEqual({ available: false, reason: "missing_data_evidence" });
  });

  it("rejects overlapping or gapped configured windows", () => {
    const { job, plan, trials, evidence } = fixtures();
    const badWindows = [
      windows.map((window, index) =>
        index === 1 ? { ...window, fromOpenTime: windows[0]!.toOpenTime } : window,
      ),
      windows.map((window, index) =>
        index === 1 ? { ...window, fromOpenTime: window.fromOpenTime + interval } : window,
      ),
    ];
    for (const evaluationWindows of badWindows) {
      expect(
        evaluatePersistedSearchCscv({
          job: {
            ...job,
            config: { ...job.config, evaluationWindows },
          },
          plan,
          trials,
          dataEvidenceAttempts: [evidence],
        }),
      ).toEqual({ available: false, reason: "invalid_partitions" });
    }
  });

  it("rejects unequal-size partitions even when every window has verified complete evidence", () => {
    const { job, plan, trials, evidence } = fixtures();
    const durationsInBars = [5, 6, 5, 5];
    let nextStart = from;
    const unequalWindows = durationsInBars.map((bars, index) => {
      const window = {
        id: `unequal-w${index + 1}`,
        label: `unequal window ${index + 1}`,
        fromOpenTime: nextStart,
        toOpenTime: nextStart + (bars - 1) * interval,
        requiredForPass: true,
      };
      nextStart = window.toOpenTime + interval;
      return window;
    });
    const unequalJob = {
      ...job,
      config: { ...job.config, evaluationWindows: unequalWindows },
    } as StrategySearchJob;
    const unequalTrials = trials.map((trial) => ({
      ...trial,
      windowResults: unequalWindows.map((window, index) => ({
        windowId: window.id,
        requestedFrom: window.fromOpenTime,
        requestedTo: window.toOpenTime,
        symbol: "BTCUSDT",
        totalReturn: trial.windowResults[index]!.totalReturn,
      })),
    }));
    const unequalEvidence: JobDataEvidenceAttempt = {
      ...evidence,
      windows: unequalWindows.map((window, index) => {
        const expectedBars = durationsInBars[index]!;
        return {
          symbol: "BTCUSDT",
          timeframe: "15m",
          windowId: window.id,
          requestedFromUtc: new Date(window.fromOpenTime).toISOString(),
          requestedToUtc: new Date(window.toOpenTime).toISOString(),
          actualFirstCandleUtc: new Date(window.fromOpenTime).toISOString(),
          actualLastCandleUtc: new Date(window.fromOpenTime + (expectedBars - 1) * interval).toISOString(),
          candleCount: expectedBars,
          candleSha256: "b".repeat(64),
          pagesFetched: 1,
          expectedBars,
          paginationTerminatedBy: "range_end" as const,
          coverageVerified: true,
        };
      }),
    };

    expect(
      evaluatePersistedSearchCscv({
        job: unequalJob,
        plan,
        trials: unequalTrials,
        dataEvidenceAttempts: [unequalEvidence],
      }),
    ).toEqual({ available: false, reason: "invalid_partitions" });
  });

  it("rejects incomplete candidate windows and cost-model mixing", () => {
    const { job, plan, trials, evidence } = fixtures();
    const incomplete = trials.map((trial, index) =>
      index === 0
        ? { ...trial, windowResults: trial.windowResults.slice(1) }
        : trial,
    );
    expect(
      evaluatePersistedSearchCscv({
        job,
        plan,
        trials: incomplete,
        dataEvidenceAttempts: [evidence],
      }),
    ).toEqual({ available: false, reason: "incomplete_trial_evidence" });

    const mixedCostModels = trials.map((trial, index) =>
      index === 1 ? { ...trial, engineCostModel: "event_sequence_ledger_v0" as const } : trial,
    );
    expect(
      evaluatePersistedSearchCscv({
        job,
        plan,
        trials: mixedCostModels,
        dataEvidenceAttempts: [evidence],
      }),
    ).toEqual({ available: false, reason: "incomplete_trial_evidence" });
  });
});
