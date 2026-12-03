import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { createDefaultOperatorFormState, operatorFormToCreateBody } from "../components/rextora/strategySearch/formDefaults";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import {
  createStrategySearchJobApi,
  getJobExecutionProfile,
  getSearchJob,
  getSearchPlan,
  listSearchTrials,
  markSearchJobCompleted,
  markSearchJobRunning,
} from "../src/lib/rextora/strategySearch";
import { createWalkForwardProtocol } from "../src/lib/rextora/strategySearch/walkForwardProtocol";
import { saveWalkForwardProtocol } from "../src/lib/rextora/strategySearch/walkForwardProtocolStore";
import {
  beginWalkForwardFold,
  finishWalkForwardFold,
  initializeWalkForwardRun,
  markWalkForwardFoldEvaluating,
} from "../src/lib/rextora/strategySearch/walkForwardRunStore";
import {
  prepareWalkForwardChildSearchJob,
  walkForwardChildJobId,
} from "../src/lib/rextora/strategySearch/walkForwardChildJobFactory";
import { runWalkForwardResearch } from "../src/lib/rextora/strategySearch/walkForwardRunner";
import {
  getHeldOutValidationResult,
  runHeldOutValidation,
} from "../src/lib/rextora/strategySearch/heldOutValidationService";
import { listJobDataEvidenceAttempts } from "../src/lib/rextora/strategySearch/jobDataEvidence";
import { getWalkForwardRunState } from "../src/lib/rextora/strategySearch/walkForwardRunStore";
import { handleResearchSummary } from "../src/lib/rextora/agent/v2/tools/readHandlers";
import {
  setStrategySearchApiStoreOptionsForTests,
  startStrategySearchJobApi,
} from "../src/lib/rextora/strategySearch/jobApiService";
import { waitForSearchJobExecution } from "../src/lib/rextora/strategySearch/jobExecutionRegistry";
import { buildStrategyDisplayAlias } from "../src/lib/rextora/results/researchDisplay";
import { buildReadableStrategyIdentity } from "../src/lib/rextora/strategySearch/readableStrategyName";

const OWNER = "walk-forward-child-fixture-owner";
const INTERVAL = 15 * 60_000;
const roots: string[] = [];
let previousDataDir: string | undefined;
let previousSearchDir: string | undefined;

function at(day: number, bar = 0): number {
  return Date.UTC(2026, 0, day) + bar * INTERVAL;
}

function tempRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-walk-forward-child-"));
  roots.push(root);
  return root;
}

function createSourceBody() {
  const body = operatorFormToCreateBody(createDefaultOperatorFormState());
  body.symbols = ["BTCUSDT"];
  body.timeframe = "15m";
  body.evaluationWindows = [{
    id: "fold-1-training",
    label: "fold 1 training",
    fromOpenTime: at(1),
    toOpenTime: at(7, 95),
    requiredForPass: true,
  }];
  body.dataRef = { source: "binance_historical", availableFrom: at(1), availableTo: at(11, 95) };
  body.heldOutValidationWindow = { fromOpenTime: at(8), toOpenTime: at(9, 95) };
  body.maxIterations = 10;
  body.operatorPlan = {
    ...body.operatorPlan!,
    candidateBudget: 10,
    maxExperiments: 10,
    stageBatchSize: 10,
    maxRuntimeMs: 300_000,
  };
  return body;
}

function protocolInput(sourceJobId: string) {
  return {
    ownerUserId: OWNER,
    sourceJobId,
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    rankingCompatibilityGroup: "safe_execution_price_v1",
    dataAvailable: { fromOpenTime: at(1), toOpenTime: at(11, 95) },
    createdAt: new Date().toISOString(),
    folds: [
      {
        id: "fold-1",
        training: { fromOpenTime: at(1), toOpenTime: at(7, 95) },
        test: { fromOpenTime: at(8), toOpenTime: at(9, 95) },
      },
      {
        id: "fold-2",
        training: { fromOpenTime: at(1), toOpenTime: at(9, 95) },
        test: { fromOpenTime: at(10), toOpenTime: at(11, 95) },
      },
    ],
    acceptance: { minimumTradesPerSymbolPerFold: 10, maximumDrawdown: -0.1 },
    executionBudget: { maxExperimentsPerFold: 10, maxRuntimeMsPerFold: 300_000 },
  };
}

function reserveSecondFold(rootDir: string, researchObjectiveKo?: string) {
  const created = createStrategySearchJobApi(createSourceBody(), {
    rootDir,
    ownerUserId: OWNER,
    ...(researchObjectiveKo ? { researchObjectiveKo } : {}),
  });
  const sourceJobId = created.id;
  const protocol = createWalkForwardProtocol(protocolInput(sourceJobId));
  saveWalkForwardProtocol(protocol, { rootDir });
  initializeWalkForwardRun(sourceJobId, OWNER, { rootDir });
  markSearchJobRunning(sourceJobId, { rootDir });
  markSearchJobCompleted(sourceJobId, { rootDir });
  beginWalkForwardFold(sourceJobId, OWNER, 0, sourceJobId, { rootDir });
  markWalkForwardFoldEvaluating(sourceJobId, OWNER, 0, "evidence:fold-1", "params-hash-1", { rootDir });
  finishWalkForwardFold(sourceJobId, OWNER, 0, {
    status: "evaluated",
    holdoutEvidenceRef: "holdout:fold-1",
    sampleSufficient: true,
    riskCriteriaPassed: true,
  }, { rootDir });
  const childJobId = walkForwardChildJobId(protocol.protocolId, 1);
  beginWalkForwardFold(sourceJobId, OWNER, 1, childJobId, { rootDir });
  return { sourceJobId, protocol, childJobId };
}

afterEach(() => {
  if (previousDataDir === undefined) delete process.env.REXTORA_DATA_DIR;
  else process.env.REXTORA_DATA_DIR = previousDataDir;
  if (previousSearchDir === undefined) delete process.env.REXTORA_STRATEGY_SEARCH_DIR;
  else process.env.REXTORA_STRATEGY_SEARCH_DIR = previousSearchDir;
  previousDataDir = undefined;
  previousSearchDir = undefined;
  setStrategySearchApiStoreOptionsForTests(null);
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("walk-forward sequential child Search job preparation", () => {
  it("creates one owner-scoped bounded training job with a pre-reserved later test period", () => {
    const rootDir = tempRoot();
    const { sourceJobId, childJobId } = reserveSecondFold(rootDir);

    const first = prepareWalkForwardChildSearchJob({
      sourceJobId,
      ownerUserId: OWNER,
      foldIndex: 1,
      options: { rootDir },
    });
    const replay = prepareWalkForwardChildSearchJob({
      sourceJobId,
      ownerUserId: OWNER,
      foldIndex: 1,
      options: { rootDir },
    });

    expect(first.id).toBe(childJobId);
    expect(replay).toEqual(first);
    expect(getSearchJob(childJobId, { rootDir })).toMatchObject({
      status: "queued",
      ownerUserId: OWNER,
      config: {
        maxIterations: 10,
        evaluationWindows: [{
          id: "fold-2-training",
          fromOpenTime: at(1),
          toOpenTime: at(9, 95),
          requiredForPass: true,
        }],
      },
    });
    expect(getJobExecutionProfile(childJobId, { rootDir })?.heldOutValidationReservation).toMatchObject({
      sourceJobId: childJobId,
      status: "reserved",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      window: { id: "fold-2-test", fromOpenTime: at(10), toOpenTime: at(11, 95) },
    });
    expect(getSearchPlan(childJobId, { rootDir })).toMatchObject({
      candidateBudget: 10,
      maxExperiments: 10,
      maxRuntimeMs: 300_000,
      uniqueEvaluatedCount: 0,
      completionReason: null,
    });
    expect(listSearchTrials(childJobId, { rootDir })).toEqual([]);
    expect(getHeldOutValidationResult(childJobId, { rootDir })).toBeNull();
    expect(getWalkForwardRunState(sourceJobId, OWNER, { rootDir })?.folds[0]).toMatchObject({
      status: "evaluated",
      holdoutEvidenceRef: "holdout:fold-1",
      sampleSufficient: true,
      riskCriteriaPassed: true,
    });
  });

  it("rebinds an inherited research objective to the authorized fold before child execution", async () => {
    const rootDir = tempRoot();
    const objective = "BTCUSDT 15분봉의 저장 후보를 예약된 후속 구간에서 별도로 평가합니다.";
    const { sourceJobId, childJobId } = reserveSecondFold(rootDir, objective);

    const child = prepareWalkForwardChildSearchJob({
      sourceJobId,
      ownerUserId: OWNER,
      foldIndex: 1,
      options: { rootDir },
    });
    const childPlan = getSearchPlan(child.id, { rootDir });
    expect(childPlan?.researchObjectiveKo).toBe(objective);
    expect(childPlan?.settingProvenance).toMatchObject({
      version: 2,
      status: "partial",
      explicitRequirements: expect.arrayContaining([
        expect.objectContaining({ key: "symbol", status: "applied" }),
        expect.objectContaining({ key: "timeframe", status: "applied" }),
      ]),
    });

    const syntheticFor = (fromOpenTime: number, toOpenTime: number) =>
      generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL, 100, 0.0002);
    startStrategySearchJobApi(childJobId, {
      storeOptions: { rootDir },
      loadCandles: async (job) => Object.fromEntries(job.config.evaluationWindows.map((window) => [
        `BTCUSDT|${window.id}`,
        syntheticFor(window.fromOpenTime, window.toOpenTime),
      ])),
    });
    await waitForSearchJobExecution(childJobId);
    expect(getSearchJob(childJobId, { rootDir })?.status).toBe("completed");
  }, 30_000);

  it("refuses child preparation before the previous fold has completed", () => {
    const rootDir = tempRoot();
    const created = createStrategySearchJobApi(createSourceBody(), { rootDir, ownerUserId: OWNER });
    const protocol = createWalkForwardProtocol(protocolInput(created.id));
    saveWalkForwardProtocol(protocol, { rootDir });
    initializeWalkForwardRun(created.id, OWNER, { rootDir });
    const childJobId = walkForwardChildJobId(protocol.protocolId, 1);
    beginWalkForwardFold(created.id, OWNER, 0, created.id, { rootDir });
    expect(() => prepareWalkForwardChildSearchJob({
      sourceJobId: created.id,
      ownerUserId: OWNER,
      foldIndex: 1,
      options: { rootDir },
    })).toThrow(expect.objectContaining({ code: "FOLD_NOT_READY" }));
    expect(getSearchJob(childJobId, { rootDir })).toBeNull();
  });

  it("continues to the next reserved fold and ends with NO_RECOMMENDATION when the selected group has no passed candidate", async () => {
    const rootDir = tempRoot();
    const { sourceJobId, childJobId } = reserveSecondFold(rootDir);
    let holdoutCalled = false;

    const result = await runWalkForwardResearch(sourceJobId, OWNER, {
      storeOptions: { rootDir },
      startAndWaitForSearch: async (jobId) => {
        expect(jobId).toBe(childJobId);
        const child = getSearchJob(jobId, { rootDir });
        expect(child?.config.evaluationWindows[0]).toMatchObject({
          fromOpenTime: at(1),
          toOpenTime: at(9, 95),
        });
        expect(getJobExecutionProfile(jobId, { rootDir })?.heldOutValidationReservation?.window)
          .toMatchObject({ fromOpenTime: at(10), toOpenTime: at(11, 95) });
        markSearchJobRunning(jobId, { rootDir });
        markSearchJobCompleted(jobId, { rootDir });
      },
      validateHeldOut: async () => {
        holdoutCalled = true;
        throw new Error("held-out validation must not run without a passed candidate");
      },
    });

    expect(result).toMatchObject({
      status: "no_recommendation",
      recommendationEligible: false,
      currentFoldIndex: 1,
      folds: [
        { foldId: "fold-1", status: "evaluated" },
        { foldId: "fold-2", status: "no_candidate", failureCode: "NO_PASSED_CANDIDATE_IN_PROTOCOL_GROUP" },
      ],
    });
    expect(holdoutCalled).toBe(false);
  });

  it("executes both folds through the real Search and held-out Backtest paths using only isolated synthetic candles", async () => {
    const rootDir = tempRoot();
    previousDataDir = process.env.REXTORA_DATA_DIR;
    previousSearchDir = process.env.REXTORA_STRATEGY_SEARCH_DIR;
    process.env.REXTORA_DATA_DIR = path.join(rootDir, "data");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = rootDir;
    setStrategySearchApiStoreOptionsForTests({ rootDir });
    const body = createSourceBody();
    body.maxIterations = 1;
    body.passPolicy.thresholds = {
      minTradeCount: 1,
      minTotalReturn: -1,
      maxMdd: -1,
      minWinRate: null,
    };
    body.costStressScenarios = [];
    body.jitterConfig = { ...body.jitterConfig, enabled: false };
    body.operatorPlan = {
      ...body.operatorPlan!,
      candidateBudget: 1,
      maxExperiments: 1,
      stageBatchSize: 1,
      maxRuntimeMs: 60_000,
    };
    const created = createStrategySearchJobApi(body, { rootDir, ownerUserId: OWNER });
    const sourceJobId = created.id;
    const input = protocolInput(sourceJobId);
    input.acceptance.minimumTradesPerSymbolPerFold = 1;
    input.acceptance.maximumDrawdown = -1;
    input.executionBudget.maxExperimentsPerFold = 1;
    input.executionBudget.maxRuntimeMsPerFold = 60_000;
    const protocol = createWalkForwardProtocol(input);
    saveWalkForwardProtocol(protocol, { rootDir });

    const syntheticFor = (fromOpenTime: number, toOpenTime: number) =>
      generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL, 100, 0.0002);
    const result = await runWalkForwardResearch(sourceJobId, OWNER, {
      storeOptions: { rootDir },
      searchExecution: {
        loadCandles: async (job) => Object.fromEntries(job.config.evaluationWindows.map((window) => [
          `BTCUSDT|${window.id}`,
          syntheticFor(window.fromOpenTime, window.toOpenTime),
        ])),
      },
      heldOutValidation: {
        now: () => Date.UTC(2026, 1, 1),
        loadCandles: async ({ symbol, timeframe, fromOpenTime, toOpenTime }) => ({
          candles: syntheticFor(fromOpenTime, toOpenTime),
          source: "binance",
          symbol,
          timeframe: "15m",
          intervalMs: INTERVAL,
          requestedFrom: new Date(fromOpenTime).toISOString(),
          requestedTo: new Date(toOpenTime).toISOString(),
          actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
          actualLastCandleTime: new Date(toOpenTime).toISOString(),
          pagination: {
            pagesFetched: 0,
            expectedBars: (toOpenTime - fromOpenTime) / INTERVAL + 1,
            expectedPages: 0,
            safetyPages: 0,
            terminatedBy: "range_end",
            explicitMaxCandles: null,
          },
        }),
      },
    });

    expect(result.folds).toHaveLength(2);
    expect(result.folds.map((fold) => fold.status)).toEqual([
      "insufficient_evidence",
      "insufficient_evidence",
    ]);
    expect(result.recommendationEligible).toBe(false);
    expect(getWalkForwardRunState(sourceJobId, OWNER, { rootDir })).toEqual(result);
    const sourceEvidence = listJobDataEvidenceAttempts(sourceJobId, { rootDir });
    expect(sourceEvidence).toHaveLength(1);
    expect(sourceEvidence[0]?.source).toBe("custom_loader");
    expect(sourceEvidence[0]?.status).toBe("captured");

    const expectedFoldCandidates: Array<{ name: string; symbols: string[]; timeframe: string }> = [];
    for (const [index, fold] of result.folds.entries()) {
      const searchJobId = index === 0 ? sourceJobId : fold.searchJobId;
      const artifact = getHeldOutValidationResult(searchJobId, { rootDir });
      expect(artifact).toMatchObject({
        jobId: searchJobId,
        recommendationEligible: false,
        holdoutEvidence: [{ symbol: "BTCUSDT", timeframe: "15m", candleCount: 192 }],
      });
      if (!artifact) throw new Error("verified fold fixture artifact missing");
      expect(artifact?.evaluation?.windows).toHaveLength(1);
      expect(artifact?.candidate.paramsHash).toMatch(/^[a-f0-9]{12}$/i);
      const trial = listSearchTrials(searchJobId, { rootDir }).find(
        (candidateTrial) => candidateTrial.iteration === artifact.candidate.iteration,
      );
      if (!trial) throw new Error("verified fold fixture trial missing");
      const readableIdentity = buildReadableStrategyIdentity(
        trial.params as Record<string, unknown>,
        artifact.candidate.paramsHash,
        { includeSuffix: false, symbol: "BTCUSDT", timeframe: "15m", comboAware: true },
      );
      expectedFoldCandidates.push({
        name: buildStrategyDisplayAlias({
          readableName: readableIdentity.readableName,
          paramsHash: artifact.candidate.paramsHash,
        }),
        symbols: ["BTCUSDT"],
        timeframe: "15m",
      });
    }

    const firstReport = await handleResearchSummary({ jobId: sourceJobId }, {
      userId: OWNER,
      userRole: "operator",
    } as never) as { report?: { walkForward?: { evidenceIntegrity?: string; folds?: Array<{ holdoutEvidenceCaptured: boolean; candidate: { name: string; symbols: string[]; timeframe: string } | null }> } } };
    expect(firstReport.report?.walkForward, JSON.stringify({
      walkForward: firstReport.report?.walkForward,
      heldOutValidation: (firstReport.report as { heldOutValidation?: unknown } | undefined)?.heldOutValidation,
    })).toMatchObject({
      evidenceIntegrity: "verified",
      folds: [
        { holdoutEvidenceCaptured: true, candidate: expectedFoldCandidates[0] },
        { holdoutEvidenceCaptured: true, candidate: expectedFoldCandidates[1] },
      ],
    });

    const childJob = getSearchJob(result.folds[1]!.searchJobId!, { rootDir })!;
    const trainingWindow = childJob.config.evaluationWindows[0]!;
    const expandedTrainingJob = {
      ...childJob,
      config: {
        ...childJob.config,
        evaluationWindows: [{ ...trainingWindow, toOpenTime: trainingWindow.toOpenTime + INTERVAL }],
      },
    };
    const { saveSearchJob } = await import("../src/lib/rextora/strategySearch/jobStore");
    saveSearchJob(expandedTrainingJob, { rootDir });
    const tamperedReport = await handleResearchSummary({ jobId: sourceJobId }, {
      userId: OWNER,
      userRole: "operator",
    } as never) as { report?: { walkForward?: { evidenceIntegrity?: string; folds?: Array<{ holdoutEvidenceCaptured: boolean; candidate: { name: string; symbols: string[]; timeframe: string } | null }> } } };
    expect(tamperedReport.report?.walkForward).toMatchObject({
      evidenceIntegrity: "incomplete",
      folds: [
        { holdoutEvidenceCaptured: true, candidate: expectedFoldCandidates[0] },
        { holdoutEvidenceCaptured: false, candidate: null },
      ],
    });
  });

  it("fails a walk-forward fold when held-out evidence reports impossible positive drawdown", async () => {
    const rootDir = tempRoot();
    previousDataDir = process.env.REXTORA_DATA_DIR;
    previousSearchDir = process.env.REXTORA_STRATEGY_SEARCH_DIR;
    process.env.REXTORA_DATA_DIR = path.join(rootDir, "data");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = rootDir;
    setStrategySearchApiStoreOptionsForTests({ rootDir });
    const body = createSourceBody();
    body.maxIterations = 1;
    body.passPolicy.thresholds = {
      minTradeCount: 1,
      minTotalReturn: -1,
      maxMdd: -1,
      minWinRate: null,
    };
    body.costStressScenarios = [];
    body.jitterConfig = { ...body.jitterConfig, enabled: false };
    body.operatorPlan = {
      ...body.operatorPlan!,
      candidateBudget: 1,
      maxExperiments: 1,
      stageBatchSize: 1,
      maxRuntimeMs: 60_000,
    };
    const created = createStrategySearchJobApi(body, { rootDir, ownerUserId: OWNER });
    const protocolInputForJob = protocolInput(created.id);
    protocolInputForJob.acceptance.minimumTradesPerSymbolPerFold = 1;
    protocolInputForJob.acceptance.maximumDrawdown = -1;
    protocolInputForJob.executionBudget.maxExperimentsPerFold = 1;
    protocolInputForJob.executionBudget.maxRuntimeMsPerFold = 60_000;
    saveWalkForwardProtocol(createWalkForwardProtocol(protocolInputForJob), { rootDir });

    let validationDeadlineAtMs: number | undefined;
    const syntheticFor = (fromOpenTime: number, toOpenTime: number) =>
      generateSyntheticCandlesForRange(fromOpenTime, toOpenTime, INTERVAL, 100, 0.0002);
    const result = await runWalkForwardResearch(created.id, OWNER, {
      storeOptions: { rootDir },
      searchExecution: {
        loadCandles: async (job) => Object.fromEntries(job.config.evaluationWindows.map((window) => [
          `BTCUSDT|${window.id}`,
          syntheticFor(window.fromOpenTime, window.toOpenTime),
        ])),
      },
      heldOutValidation: {
        now: () => Date.UTC(2026, 1, 1),
        loadCandles: async ({ symbol, timeframe, fromOpenTime, toOpenTime }) => ({
          candles: syntheticFor(fromOpenTime, toOpenTime),
          source: "binance",
          symbol,
          timeframe: "15m",
          intervalMs: INTERVAL,
          requestedFrom: new Date(fromOpenTime).toISOString(),
          requestedTo: new Date(toOpenTime).toISOString(),
          actualFirstCandleTime: new Date(fromOpenTime).toISOString(),
          actualLastCandleTime: new Date(toOpenTime).toISOString(),
          pagination: {
            pagesFetched: 0,
            expectedBars: (toOpenTime - fromOpenTime) / INTERVAL + 1,
            expectedPages: 0,
            safetyPages: 0,
            terminatedBy: "range_end",
            explicitMaxCandles: null,
          },
        }),
      },
      validateHeldOut: async (jobId, selection, options, serviceDeps) => {
        validationDeadlineAtMs = serviceDeps?.deadlineAtMs;
        const heldOut = await runHeldOutValidation(jobId, selection, options, serviceDeps);
        if (!heldOut.evaluation) return heldOut;
        return {
          ...heldOut,
          evaluation: {
            ...heldOut.evaluation,
            windows: heldOut.evaluation.windows.map((window) => ({
              ...window,
              metrics: { ...window.metrics, mdd: 0.01 },
            })),
          },
        };
      },
    });

    expect(result).toMatchObject({
      status: "failed",
      recommendationEligible: false,
      currentFoldIndex: 0,
      folds: [
        { status: "failed", failureCode: "RISK_METRIC_INVALID" },
        { status: "pending" },
      ],
    });
    expect(validationDeadlineAtMs).toBe(
      Date.parse(result.folds[0]!.startedAt!) + protocolInputForJob.executionBudget.maxRuntimeMsPerFold,
    );
  });
});
