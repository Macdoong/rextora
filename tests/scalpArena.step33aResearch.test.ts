import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import type { ArenaMarketResearchSnapshot } from "../src/lib/rextora/scalpArena/marketHub";
import {
  extractCandidateDFeatures,
  fitRegularizedLogisticCandidateD,
  scoreMarketShadowCandidates,
} from "../src/lib/rextora/scalpArenaResearch/marketShadowModels";
import { evaluateShadowResearch, SHADOW_ACCEPTANCE_GATE } from "../src/lib/rextora/scalpArenaResearch/shadowEvaluation";
import { resolveShadowOutcomes, resumeShadowResearchCollector, startShadowResearchCollector, shadowResearchCollectorStatus, stopShadowResearchCollector } from "../src/lib/rextora/scalpArenaResearch/shadowCollector";
import { readShadowResearchState, saveShadowRun, shadowResearchStoreLimits, type ShadowCollectorRun } from "../src/lib/rextora/scalpArenaResearch/shadowResearchStore";

const mocks = vi.hoisted(() => ({
  retain: vi.fn(() => vi.fn()),
  read: vi.fn(async () => ({ markets: [], error: null, durationMs: 0, oldestEventAgeMs: null, weightNote: "fixture" })),
  research: vi.fn(),
  markets: vi.fn(() => []),
}));
vi.mock("../src/lib/rextora/scalpArena/marketHub", () => ({
  retainResearchMarketFeed: mocks.retain,
  readArenaLiveMarkets: mocks.read,
  snapshotArenaMarketResearch: mocks.research,
  snapshotArenaMarkets: mocks.markets,
}));

const fullSnapshot = (overrides: Partial<ArenaMarketResearchSnapshot> = {}): ArenaMarketResearchSnapshot => {
  const integrity: ArenaMarketResearchSnapshot["integrity"] = {
    overall: "complete", quote: "complete", orderBook: "complete", tradeFlow: "complete", vwap: "complete",
    returns: { 5: "complete", 15: "complete", 30: "complete", 60: "complete", 120: "complete" }, unresolvedGaps: [],
  };
  return {
    symbol: "BTCUSDT", observedAt: 1_900_000_000_000, bid: 100, ask: 100.1, midpoint: 100.05,
    latestTrade: { price: 100.05, aggregateTradeId: 100, exchangeTradeAt: 1_900_000_000_000, exchangeEventAt: 1_900_000_000_000, receivedAt: 1_900_000_000_000 },
    features: {
      orderBookImbalance: 0.5, tradeFlowImbalance3s: 0.3, previousTradeFlowImbalance3s: 0.1,
      logReturns: { 5: 0.0001, 15: 0.0002, 30: 0.0004, 60: 0.0006, 120: 0.0008 },
      vwap60s: 99.9, vwapDeviation: 0.0015, spreadBps: 5, realizedVolatility60s: 0.0008,
      visibleDepthNotional: 50_000, tradeCount3s: 8,
    },
    integrity,
    funding: { available: true, fetchedAt: 1_900_000_000_000, oldestAt: 1_899_000_000_000, settlements: [] },
    prices: [], latencySummaries: [],
    ...overrides,
  };
};

function outcome(overrides: Partial<ReturnType<typeof sampleOutcome>> = {}) {
  return { ...sampleOutcome(), ...overrides };
}
function sampleOutcome() {
  return {
    id: "s:A-orderflow:5", runId: "r1", snapshotId: "s", symbol: "BTCUSDT", candidateId: "A-orderflow" as const,
    horizonSeconds: 5 as const, direction: "long" as const, score: 0.5, entryAt: 1_900_000_000_000,
    targetAt: 1_900_000_005_000, entryBid: 100, entryAsk: 101, commissionBpsPerSide: 2,
    additionalSlippageBpsPerSide: 1, latencyCostBpsRoundTrip: 3, fundingCoverageAvailableAtEntry: true,
    fundingSettlementsAtEntry: [], state: "pending" as const, outcomeAt: null, grossReturn: null,
    executionCostBps: null, fundingCostBps: null, netReturn: null, integrity: "unresolved" as const, reason: null,
  };
}

describe("STEP 33-A shadow research is bounded, causal, and isolated", () => {
  let root = "";
  let previous: string | undefined;
  beforeEach(() => {
    previous = process.env.REXTORA_DATA_DIR;
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-step33a-shadow-"));
    process.env.REXTORA_DATA_DIR = root;
    mocks.retain.mockClear();
    mocks.read.mockClear();
    mocks.research.mockReset();
    mocks.markets.mockReset();
    vi.useFakeTimers();
    vi.setSystemTime(1_900_000_000_000);
  });
  afterEach(() => {
    vi.useRealTimers();
    if (previous === undefined) delete process.env.REXTORA_DATA_DIR;
    else process.env.REXTORA_DATA_DIR = previous;
    if (root) fs.rmSync(root, { recursive: true, force: true });
  });

  it("versions A/B/C formulas and defers D without enough chronological labels", () => {
    const snap = fullSnapshot();
    const rows = scoreMarketShadowCandidates(snap);
    expect(rows.map((row) => row.version)).toEqual([
      "candidate-a-orderflow-v1", "candidate-b-momentum-v1", "candidate-c-normalized-composite-v1", "candidate-d-regularized-logistic-v1",
    ]);
    expect(rows[0]).toMatchObject({ score: 0.4, direction: "long", status: "scored" });
    expect(rows[1]?.status).toBe("scored");
    expect(rows[2]?.status).toBe("scored");
    expect(rows[3]).toMatchObject({ status: "deferred", score: null, direction: "wait" });
    expect(extractCandidateDFeatures(snap)).toHaveLength(8);
    expect(fitRegularizedLogisticCandidateD([]).status).toBe("INSUFFICIENT_EVIDENCE");
    expect(shadowResearchStoreLimits.MAX_OUTCOMES).toBeGreaterThanOrEqual(shadowResearchStoreLimits.MAX_SNAPSHOTS * 4 * 5);
  });

  it("does not turn missing/stale features into neutral candidate values", () => {
    const snap = fullSnapshot({ integrity: { ...fullSnapshot().integrity, returns: { ...fullSnapshot().integrity.returns, 60: "unknown", 120: "unknown" } } });
    const rows = scoreMarketShadowCandidates(snap);
    expect(rows.find((row) => row.candidateId === "B-momentum")).toMatchObject({ status: "unavailable", score: null });
    expect(extractCandidateDFeatures(snap)).toBeNull();
  });

  it("resolves executable long and short prices without subtracting spread twice", () => {
    const run = { id: "r1", samplingIntervalMs: 1_000 } as never;
    const snap = fullSnapshot({ observedAt: 1_900_000_005_000, bid: 102, ask: 103, midpoint: 102.5 });
    const [resolved] = resolveShadowOutcomes([outcome()], snap, run);
    const gross = (102 - 101) / 101;
    expect(resolved).toMatchObject({ state: "resolved", integrity: "complete", grossReturn: gross, executionCostBps: 9, fundingCostBps: 0 });
    expect(resolved.netReturn).toBeCloseTo(gross - 0.0009, 12);
    const shortRecord = outcome({ id: "short", direction: "short", entryBid: 101, entryAsk: 102 });
    const [short] = resolveShadowOutcomes([shortRecord], snap, run);
    expect(short.grossReturn).toBe((101 - 103) / 101);
  });

  it("requires an observed executable quote at the future horizon", () => {
    const broken = fullSnapshot({ observedAt: 1_900_000_005_000, integrity: { ...fullSnapshot().integrity, quote: "stale" } });
    expect(resolveShadowOutcomes([outcome()], broken, { samplingIntervalMs: 1_000 } as never)[0]).toMatchObject({ state: "unresolved", reason: "executable_bid_ask_quote_incomplete" });
  });

  it("fits D only from train data after chronological purge/embargo and leaves final test untouched", () => {
    const labels = Array.from({ length: 3_000 }, (_, index) => ({
      id: `label-${index}`, runId: "r1", snapshotId: `snap-${index}`, symbol: "BTCUSDT", horizonSeconds: 60 as const,
      entryAt: 1_900_000_000_000 + index * 1_000, targetAt: 1_900_000_060_000 + index * 1_000,
      entryBid: 100, entryAsk: 100.1, featureVector: [index % 9, index % 7, index % 5],
      costAssumptions: { source: "explicit_research_assumption" as const, commissionBpsPerSide: 2, additionalSlippageBpsPerSide: 1, latencyCostBpsRoundTrip: 1, fundingHandling: "observed_settlements_only" as const },
      fundingCoverageAvailableAtEntry: true, fundingSettlementsAtEntry: [], state: "resolved" as const,
      outcomeAt: 1_900_000_060_000 + index * 1_000, longNetReturn: 0.001, shortNetReturn: -0.001,
      direction: (["long", "short", "wait"] as const)[index % 3], integrity: "complete" as const, reason: null,
    }));
    const trained = fitRegularizedLogisticCandidateD(labels);
    expect(trained.status).toBe("TRAINED_FOR_SHADOW_ONLY");
    if (trained.status !== "TRAINED_FOR_SHADOW_ONLY") return;
    expect(trained.model.targetHorizonSeconds).toBe(60);
    const duplicatedOtherHorizons = labels.flatMap((row) => [row, ...([5, 15, 30, 120] as const).map((horizonSeconds) => ({
      ...row, id: `${row.id}:${horizonSeconds}`, horizonSeconds, targetAt: row.entryAt + horizonSeconds * 1_000,
    }))]);
    const trainedWithOverlappingHorizonRows = fitRegularizedLogisticCandidateD(duplicatedOtherHorizons);
    expect(trainedWithOverlappingHorizonRows.status).toBe("TRAINED_FOR_SHADOW_ONLY");
    if (trainedWithOverlappingHorizonRows.status !== "TRAINED_FOR_SHADOW_ONLY") return;
    expect(trainedWithOverlappingHorizonRows.model.trainingRows).toBe(trained.model.trainingRows);
    expect(trainedWithOverlappingHorizonRows.model.weights).toEqual(trained.model.weights);
    const changedTest = labels.map((row, index) => index > 2_500 ? { ...row, featureVector: [999, 999, 999] } : row);
    const trainedWithDifferentTest = fitRegularizedLogisticCandidateD(changedTest);
    expect(trainedWithDifferentTest.status).toBe("TRAINED_FOR_SHADOW_ONLY");
    if (trainedWithDifferentTest.status !== "TRAINED_FOR_SHADOW_ONLY") return;
    expect(trained.model.featureMeans).toEqual(trainedWithDifferentTest.model.featureMeans);
    expect(trained.model.weights).toEqual(trainedWithDifferentTest.model.weights);
    expect(trained.model.split.purgeEmbargoSeconds).toBe(120);
  });

  it("keeps predeclared evidence gates closed on small fixture data", () => {
    const snap = fullSnapshot();
    const candidateScores = scoreMarketShadowCandidates(snap);
    const snapshots = Array.from({ length: 8 }, (_, index) => ({
      id: `s${index}`, runId: "r1", symbol: "BTCUSDT", observedAt: snap.observedAt + index * 1_000,
      featureVersion: "arena-market-features-v1", candidateScores, legacyObservation: { score: null, direction: null, status: "insufficient_inputs" as const, reasons: [] }, snapshot: snap,
    }));
    const outcomes = snapshots.slice(0, 4).map((row, index) => outcome({ id: `o${index}`, snapshotId: row.id, entryAt: row.observedAt, targetAt: row.observedAt + 5_000, state: "resolved", integrity: "complete", grossReturn: 0.001, netReturn: 0.0001 }));
    const evaluation = evaluateShadowResearch({ snapshots, outcomes });
    expect(evaluation[0]?.gate).toBe("INSUFFICIENT_EVIDENCE");
    expect(evaluation[0]?.gateFailures).toContain("학습 표본 수 부족");
    expect(SHADOW_ACCEPTANCE_GATE.purgeEmbargoSeconds).toBe(120);
  });

  it("uses only the untouched chronological test partition for the acceptance expectancy", () => {
    const base = 1_900_000_000_000;
    const rows = Array.from({ length: 8_000 }, (_, index) => {
      const entryAt = base + index * 1_000;
      const untouchedTest = index >= 6_520;
      const grossReturn = untouchedTest ? -0.001 : 0.001;
      return outcome({
        id: `holdout-${index}`, entryAt, targetAt: entryAt + 5_000,
        direction: index % 2 ? "short" : "long", state: "resolved", integrity: "complete",
        grossReturn, netReturn: untouchedTest ? -0.0015 : 0.0005, executionCostBps: 9, fundingCostBps: 0, outcomeAt: entryAt + 5_000,
      });
    });
    const [result] = evaluateShadowResearch({ snapshots: [], outcomes: rows });
    expect(result?.meanNetReturn).toBeGreaterThan(0);
    expect(result?.untouchedTestMeanNetReturn).toBeLessThan(0);
    expect(result?.independentTestBlockCount).toBeLessThan(result?.partitions.untouchedTest ?? 0);
    expect(result?.costAdjustedExpectancy).toBe(result?.independentTestMeanNetReturn);
    expect(result?.costAdjustedExpectancy).toBeLessThan(0);
    expect(result?.familyWiseAdjustedAccuracyLowerBound).toBe(0);
    expect(result?.costSensitivity).toHaveLength(3);
    expect(result?.costSensitivity[2]?.independentTestMeanNetReturn).toBeLessThan(result?.costSensitivity[0]?.independentTestMeanNetReturn ?? 0);
    expect(result?.partitions.train).toBeGreaterThanOrEqual(SHADOW_ACCEPTANCE_GATE.minTrainResolved);
    expect(result?.partitions.validation).toBeGreaterThanOrEqual(SHADOW_ACCEPTANCE_GATE.minValidationResolved);
    expect(result?.partitions.untouchedTest).toBeGreaterThanOrEqual(SHADOW_ACCEPTANCE_GATE.minUntouchedTestResolved);
    expect(result?.gate).toBe("NOT_ACCEPTED");
    expect(result?.gateFailures).toContain("비중첩 미접촉 시험 비용 차감 기대수익 기준 미달");
  });

  it("derives volatility regimes from training-window features and reports untouched-test blocks", () => {
    const base = 1_900_000_000_000;
    const snapshots = Array.from({ length: 30 }, (_, index) => {
      const id = `regime-snap-${index}`;
      const snapshot = fullSnapshot({
        observedAt: base + index * 60_000,
        features: { ...fullSnapshot().features, realizedVolatility60s: index / 10_000 },
      });
      return { id, runId: "r1", symbol: "BTCUSDT", observedAt: snapshot.observedAt, featureVersion: "arena-market-features-v1", candidateScores: [],
        legacyObservation: { score: null, direction: null, status: "insufficient_inputs" as const, reasons: [] }, snapshot };
    });
    const outcomes = snapshots.map((snapshot, index) => outcome({
      id: `regime-outcome-${index}`, snapshotId: snapshot.id, entryAt: snapshot.observedAt, targetAt: snapshot.observedAt + 5_000,
      state: "resolved", integrity: "complete", grossReturn: index % 2 ? 0.001 : -0.001,
      netReturn: index % 2 ? 0.0005 : -0.0015, executionCostBps: 5, fundingCostBps: 0, outcomeAt: snapshot.observedAt + 5_000,
    }));
    const [result] = evaluateShadowResearch({ snapshots, outcomes });
    expect(result?.volatilityRegimes?.method).toBe("training_tertiles_realized_volatility_60s");
    expect(result?.volatilityRegimes?.trainingCuts.lowToMiddle).toBeLessThan(result?.volatilityRegimes?.trainingCuts.middleToHigh ?? Infinity);
    expect(result?.volatilityRegimes?.independentTest.reduce((sum, row) => sum + row.count, 0)).toBeGreaterThan(0);
  });

  it("runs an explicit one-snapshot collector into isolated persistent storage only", async () => {
    const incomplete = fullSnapshot({ integrity: { ...fullSnapshot().integrity, tradeFlow: "unknown", returns: { 5: "unknown", 15: "unknown", 30: "unknown", 60: "unknown", 120: "unknown" }, vwap: "unknown" } });
    mocks.research.mockReturnValue(incomplete);
    mocks.markets.mockReturnValue([]);
    const release = vi.fn();
    mocks.retain.mockReturnValue(release);
    const status = await startShadowResearchCollector({
      symbols: ["BTCUSDT"], samplingIntervalMs: 1_000, maxSamples: 1, retentionDays: 7,
      costAssumptions: { commissionBpsPerSide: 2, additionalSlippageBpsPerSide: 1, latencyCostBpsRoundTrip: 1 },
    });
    expect(status.active).toBe(true);
    await vi.advanceTimersByTimeAsync(1_000);
    const stored = readShadowResearchState();
    expect(stored.snapshots).toHaveLength(1);
    expect(stored.runs[0]).toMatchObject({ state: "completed", sampleCount: 1, retentionDays: 7 });
    expect(stored.snapshots[0]?.snapshot.integrity.tradeFlow).toBe("unknown");
    expect(release).toHaveBeenCalledTimes(1);
    expect(shadowResearchCollectorStatus()).toMatchObject({ active: false });
  });

  it("keeps a persistent owner lease longer than the maximum configured sample interval", async () => {
    const status = await startShadowResearchCollector({
      symbols: ["BTCUSDT"], samplingIntervalMs: 60_000, maxSamples: 1, retentionDays: 7,
      costAssumptions: { commissionBpsPerSide: 2, additionalSlippageBpsPerSide: 1, latencyCostBpsRoundTrip: 1 },
    });
    const run = status.run as { leaseUntil: number; updatedAt: number };
    expect(run.leaseUntil - run.updatedAt).toBeGreaterThanOrEqual(130_000);
    expect(readShadowResearchState().runs[0]?.leaseUntil).toBe(run.leaseUntil);
    expect(stopShadowResearchCollector()).toMatchObject({ active: false });
  });

  it("keeps expired-lease status reads non-mutating while allowing explicit resume", () => {
    const now = Date.now();
    const expired: ShadowCollectorRun = {
      id: "expired-status-run",
      schemaVersion: 2,
      state: "running",
      symbols: ["BTCUSDT"],
      samplingIntervalMs: 1_000,
      maxSamples: 5,
      retentionDays: 7,
      sampleCount: 0,
      startedAt: now - 2_000,
      updatedAt: now - 1_000,
      stoppedAt: null,
      ownerId: "previous-runtime",
      leaseUntil: now - 1,
      costAssumptions: { source: "explicit_research_assumption", commissionBpsPerSide: 2, additionalSlippageBpsPerSide: 1, latencyCostBpsRoundTrip: 1, fundingHandling: "observed_settlements_only" },
      candidateDModel: null,
      statusReason: null,
    };
    saveShadowRun(expired);

    expect(shadowResearchCollectorStatus()).toMatchObject({ active: false, run: { state: "interrupted" } });
    expect(readShadowResearchState().runs.find((run) => run.id === expired.id)?.state).toBe("running");

    expect(resumeShadowResearchCollector(expired.id)).toMatchObject({ active: true, run: { state: "running" } });
    expect(stopShadowResearchCollector()).toMatchObject({ active: false, runId: expired.id });
  });
});
