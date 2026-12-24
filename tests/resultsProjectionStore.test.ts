import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createSearchJob,
  markSearchJobRunning,
  type StrategySearchStoreOptions,
} from "../src/lib/rextora/strategySearch/jobStore";
import type { ResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";
import {
  RESEARCH_RESULTS_PROJECTION_MAX_FILE_BYTES,
  RESEARCH_RESULTS_PROJECTION_MAX_RECORDS,
  ensurePartialResearchResultsProjection,
  readResearchResultsProjectionReadOnly,
  researchResultsProjectionIsStale,
  researchResultsProjectionPath,
  saveResearchResultsProjection,
} from "../src/lib/rextora/strategySearch/resultsProjectionStore";

const roots: string[] = [];

function fixtureStore(): StrategySearchStoreOptions {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-results-projection-"));
  roots.push(rootDir);
  return { rootDir };
}

function fixtureJob(store: StrategySearchStoreOptions) {
  return createSearchJob({
    searchVersion: "1",
    strategyTemplateId: "projection-fixture",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "fixture-v1",
    seed: 1,
    generatorType: "random",
    maxIterations: 2,
    parameterRanges: [{ key: "ema_fast", min: 8, max: 20, step: 1, valueType: "integer" }],
    evaluationWindows: [{ id: "w1", label: "fixture", fromOpenTime: 1, toOpenTime: 2, requiredForPass: true }],
    balance: 10_000,
    baseCostConfig: { feeRate: 0, slippageRate: 0, fundingRate: 0, applyFunding: false, applySpread: false, spreadRate: 0 },
    passPolicy: { thresholds: {} },
    scoreWeights: { returnWeight: 1, mddWeight: 1, profitFactorWeight: 1, winRateWeight: 1, tradeAdequacyWeight: 1, negativeMonthWeight: 1, consistencyWeight: 1 },
    costStressScenarios: [],
    jitter: { enabled: false, sampleCount: 0, mutationScale: 0, seed: 1, minimumPassRate: 0, maximumScoreDropRatio: 1, parameterRanges: [] },
    dataRef: { source: "binance_historical", availableFrom: 1, availableTo: 2 },
  }, { ...store, ownerUserId: "projection-owner" });
}

function fixtureSummary(jobId: string): ResearchResultsSummary {
  return {
    jobId,
    searchName: "projection fixture",
    status: "completed",
    symbols: ["BTCUSDT"],
    symbol: "BTCUSDT",
    timeframe: "15m",
    outcome: { id: "complete", titleKo: "완료", detailKo: "fixture", isPresentedAsCompleted: true } as ResearchResultsSummary["outcome"],
    rankingObjective: "balanced_composite",
    rankingObjectiveLabelKo: "기본",
    cscvEvidence: {} as ResearchResultsSummary["cscvEvidence"],
    counts: {
      evaluatedStrategies: 1,
      qualifiedStrategies: 1,
      uniqueQualifiedStrategies: 1,
      clusteredRepresentatives: 1,
      duplicateOrNearDuplicateMembers: 0,
      promotedStrategies: 0,
      registeredStrategies: 0,
      recommendationEligibleStrategies: 0,
      backtestRecommendedStrategies: 0,
      top10Saved: 0,
      stageBasicQualified: 1,
      stageStabilityPassed: 0,
      stageCostPassed: 0,
      stageSampleOk: 0,
      stageOverfitOk: 0,
      stageFinalRecommendable: 0,
    },
    equation: "fixture",
    liveSearchBest: { labelKo: "fixture", netReturn: null, iteration: null, paramsHash: null, readableName: null, explanationKo: "fixture" },
    finalizedBest: { labelKo: "fixture", netReturn: null, iteration: null, paramsHash: null, readableName: null, explanationKo: "fixture" },
    topProfit: null,
    topStable: null,
    topRecommend: null,
    backtestRecommendations: [],
    top10: [],
    top10RankChanges: [],
    clusters: [],
    representatives: [],
    selectionSummary: { whyTopSelected: [], whyExcluded: [], overfittingNote: "fixture", costSensitivityNote: "fixture", drawdownRiskNote: "fixture", tradeConfidenceNote: "fixture", nextActions: [] },
    provenanceNote: "isolated fixture",
  };
}

function snapshotTree(root: string): Array<{ path: string; size: number; mtimeMs: number; bytes: string }> {
  const result: Array<{ path: string; size: number; mtimeMs: number; bytes: string }> = [];
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (entry.isFile()) {
        const stat = fs.statSync(target);
        result.push({ path: path.relative(root, target), size: stat.size, mtimeMs: stat.mtimeMs, bytes: fs.readFileSync(target, "base64") });
      }
    }
  };
  if (fs.existsSync(root)) visit(root);
  return result.sort((a, b) => a.path.localeCompare(b.path));
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("bounded Results projection store", () => {
  it("persists a versioned per-job summary and reads it without changing fixture files", () => {
    const store = fixtureStore();
    const job = fixtureJob(store);
    const summary = fixtureSummary(job.id);
    const write = saveResearchResultsProjection({ job, summary, completeness: "complete", options: store });
    expect(write).toMatchObject({ written: true, completeness: "complete", reason: null });

    const beforeRead = snapshotTree(store.rootDir!);
    const read = readResearchResultsProjectionReadOnly(job.id, store);
    expect(read?.projection).toMatchObject({ schemaVersion: 1, jobId: job.id, ownerUserId: "projection-owner", completeness: "complete", summary });
    expect(read?.fileCount).toBe(1);
    expect(read?.bytesRead).toBeLessThanOrEqual(RESEARCH_RESULTS_PROJECTION_MAX_FILE_BYTES);
    expect(read?.readOperations).toBeGreaterThan(0);
    expect(snapshotTree(store.rootDir!)).toEqual(beforeRead);
  });

  it("does not create a missing projection on read and marks changed jobs stale", () => {
    const store = fixtureStore();
    const job = fixtureJob(store);
    expect(readResearchResultsProjectionReadOnly(job.id, store)).toBeNull();
    expect(fs.existsSync(researchResultsProjectionPath(job.id, store))).toBe(false);

    saveResearchResultsProjection({ job, summary: fixtureSummary(job.id), completeness: "complete", options: store });
    const changed = markSearchJobRunning(job.id, store);
    const read = readResearchResultsProjectionReadOnly(job.id, store);
    expect(read).not.toBeNull();
    expect(researchResultsProjectionIsStale(read!.projection, changed)).toBe(true);
  });

  it("rejects a stale concurrent writer and preserves the existing projection bytes", () => {
    const store = fixtureStore();
    const job = fixtureJob(store);
    const summary = fixtureSummary(job.id);
    saveResearchResultsProjection({ job, summary, completeness: "complete", options: store });
    const target = researchResultsProjectionPath(job.id, store);
    const before = fs.readFileSync(target);
    markSearchJobRunning(job.id, store);

    const staleWrite = saveResearchResultsProjection({
      job,
      summary: { ...summary, searchName: "stale fixture summary" },
      completeness: "complete",
      options: store,
    });

    expect(staleWrite).toMatchObject({ written: false, completeness: "stale", reason: "source_changed_during_projection" });
    expect(fs.readFileSync(target)).toEqual(before);
  });

  it("persists an explicit partial marker without claiming complete summary data", () => {
    const store = fixtureStore();
    const job = fixtureJob(store);
    const write = ensurePartialResearchResultsProjection(job.id, store);
    expect(write).toMatchObject({ written: true, completeness: "partial", reason: "search_in_progress_summary_not_emitted" });
    expect(readResearchResultsProjectionReadOnly(job.id, store)?.projection).toMatchObject({
      completeness: "partial",
      summary: null,
      reason: "search_in_progress_summary_not_emitted",
    });
  });

  it("writes an explicit unavailable marker instead of truncating over-limit records", () => {
    const store = fixtureStore();
    const job = fixtureJob(store);
    const summary = fixtureSummary(job.id);
    summary.representatives = Array.from({ length: RESEARCH_RESULTS_PROJECTION_MAX_RECORDS + 1 }, (_, iteration) => ({ iteration } as never));
    const write = saveResearchResultsProjection({ job, summary, completeness: "complete", options: store });
    expect(write).toMatchObject({ written: true, completeness: "unavailable", reason: "record_limit_exceeded" });
    const read = readResearchResultsProjectionReadOnly(job.id, store);
    expect(read?.projection).toMatchObject({ completeness: "unavailable", summary: null, reason: "record_limit_exceeded" });
  });

  it("counts shared in-memory arrays by their serialized occurrences", () => {
    const store = fixtureStore();
    const job = fixtureJob(store);
    const summary = fixtureSummary(job.id);
    const sharedRows = [{ candidateId: "shared-fixture-row" }];
    summary.top10RankChanges = sharedRows as never;
    summary.backtestRecommendations = sharedRows as never;

    const write = saveResearchResultsProjection({ job, summary, completeness: "complete", options: store });
    expect(write).toMatchObject({ written: true, completeness: "complete" });
    expect(readResearchResultsProjectionReadOnly(job.id, store)?.projection.summary).toMatchObject({
      top10RankChanges: sharedRows,
      backtestRecommendations: sharedRows,
    });
  });

  it("rejects malformed and oversized files without repair or deletion", () => {
    const store = fixtureStore();
    const job = fixtureJob(store);
    const target = researchResultsProjectionPath(job.id, store);
    fs.writeFileSync(target, "{malformed", { mode: 0o600 });
    const malformedBefore = snapshotTree(store.rootDir!);
    expect(() => readResearchResultsProjectionReadOnly(job.id, store)).toThrow(/projection JSON is malformed/);
    expect(snapshotTree(store.rootDir!)).toEqual(malformedBefore);

    fs.writeFileSync(target, Buffer.alloc(RESEARCH_RESULTS_PROJECTION_MAX_FILE_BYTES + 1, 0x20), { mode: 0o600 });
    const oversizedBefore = snapshotTree(store.rootDir!);
    expect(() => readResearchResultsProjectionReadOnly(job.id, store)).toThrow(/8 MiB read limit/);
    expect(snapshotTree(store.rootDir!)).toEqual(oversizedBefore);
  });

  it("rejects unsupported schema versions and invalid job identifiers without repair", () => {
    const store = fixtureStore();
    const job = fixtureJob(store);
    saveResearchResultsProjection({ job, summary: fixtureSummary(job.id), completeness: "complete", options: store });
    const target = researchResultsProjectionPath(job.id, store);
    const parsed = JSON.parse(fs.readFileSync(target, "utf8")) as { schemaVersion: number };
    parsed.schemaVersion = 2;
    fs.writeFileSync(target, JSON.stringify(parsed), { mode: 0o600 });
    const before = snapshotTree(store.rootDir!);
    expect(() => readResearchResultsProjectionReadOnly(job.id, store)).toThrow(/schema version is unsupported/);
    expect(() => readResearchResultsProjectionReadOnly("../../outside", store)).toThrow();
    expect(snapshotTree(store.rootDir!)).toEqual(before);
  });
});
