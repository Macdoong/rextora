import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";
import {
  createSearchJob,
  getSearchJob,
  listSearchTrials,
  markSearchJobCompleted,
  markSearchJobRunning,
  saveSearchTrial,
  type StrategySearchTrial,
} from "../src/lib/rextora/strategySearch/jobStore";
import {
  buildAndPersistResearchResultsProjection,
  buildResearchResultsSummary,
  refreshLiveResearchTop10,
} from "../src/lib/rextora/strategySearch/researchResultsSummary";
import { finalizeResearchTop10, getResearchTop10 } from "../src/lib/rextora/strategySearch/researchTop10";
import {
  RESEARCH_RESULTS_PROJECTION_MAX_FILE_BYTES,
  RESEARCH_RESULTS_PROJECTION_MAX_RECORDS,
  readResearchResultsProjectionReadOnly,
  researchResultsProjectionSourceFingerprint,
  saveResearchResultsProjection,
} from "../src/lib/rextora/strategySearch/resultsProjectionStore";

const roots: string[] = [];
const cleanups: Array<() => void> = [];

function countArrayRecords(value: unknown): number {
  const pending: unknown[] = [value];
  const visited = new Set<object>();
  let records = 0;
  while (pending.length > 0) {
    const current = pending.pop();
    if (!current || typeof current !== "object" || visited.has(current)) continue;
    visited.add(current);
    if (Array.isArray(current)) {
      records += current.length;
      for (const item of current) pending.push(item);
    } else {
      for (const item of Object.values(current as Record<string, unknown>)) pending.push(item);
    }
  }
  return records;
}

afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("canonical Results summary projection equivalence", () => {
  it("preserves canonical counts, identities, full representatives, Top-10 order, clusters, CSCV, and metrics", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-projection-equivalence-"));
    roots.push(rootDir);
    const isolatedStrategies = installIsolatedStrategyStore();
    cleanups.push(isolatedStrategies.cleanup);
    const store = { rootDir: path.join(rootDir, "strategy-search"), ownerUserId: "equivalence-owner" };
    const job = createSearchJob({
      searchVersion: "1",
      strategyTemplateId: "projection-equivalence-fixture",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "isolated-fixture-v1",
      seed: 17,
      generatorType: "random",
      maxIterations: 14,
      parameterRanges: [{ key: "ema_fast", min: 8, max: 30, step: 1, valueType: "integer" }],
      evaluationWindows: [{ id: "window-1", label: "fixture window", fromOpenTime: 1, toOpenTime: 2, requiredForPass: true }],
      passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
      costStress: { enabled: false, multipliers: [1] },
      jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
    }, store);
    markSearchJobRunning(job.id, store);

    for (let iteration = 1; iteration <= 14; iteration += 1) {
      const passed = iteration <= 12;
      const totalReturn = (21 - iteration) / 100;
      const trial: StrategySearchTrial = {
        jobId: job.id,
        iteration,
        candidateId: `equivalence-candidate-${String(iteration).padStart(2, "0")}`,
        params: {
          ema_fast: 8 + iteration,
          ema_mid: 48,
          ema_slow: 96,
          rsi_period: 14,
          sl_atr_mult: 1.5 + iteration * 0.25,
          tp_atr_mult: 2.5,
          vol_ratio_min: 1.1,
          pullback_max_dist: 0.02 + iteration / 1000,
        },
        paramsHash: `equivalence-params-${iteration}`,
        generatorType: "random",
        parentCandidateIds: [],
        score: totalReturn,
        passed,
        failureReasons: passed ? [] : ["isolated fixture exclusion"],
        windowResults: [{
          symbol: "BTCUSDT",
          windowId: "window-1",
          windowLabel: "fixture window",
          requestedFrom: 1,
          requestedTo: 2,
          requiredForPass: true,
          totalReturn,
          mdd: -iteration / 1000,
          trades: 40 + iteration,
          winRate: 0.55 + iteration / 1000,
          profitFactor: 1.2 + iteration / 100,
          totalCost: 12 + iteration,
        }],
        costStressResults: [],
        jitterResults: [],
        durationMs: 1,
        createdAt: new Date(Date.UTC(2026, 11, 21, 0, iteration)).toISOString(),
      };
      saveSearchTrial(trial, store);
    }
    markSearchJobCompleted(job.id, store);

    const canonical = buildResearchResultsSummary(job.id, store, { persistTop10: false });
    expect(canonical.counts.evaluatedStrategies).toBe(14);
    expect(canonical.counts.qualifiedStrategies).toBe(12);
    expect(canonical.counts.uniqueQualifiedStrategies).toBe(12);
    expect(canonical.counts.top10Saved).toBeLessThanOrEqual(10);
    expect(canonical.representatives.map((candidate) => candidate.candidateId)).toContain("equivalence-candidate-12");
    expect(canonical.top10.map((candidate) => candidate.candidateId)).not.toContain("equivalence-candidate-12");

    const completedJob = getSearchJob(job.id, { ...store, readOnly: true });
    expect(completedJob?.status).toBe("completed");
    const write = saveResearchResultsProjection({ job: completedJob!, summary: canonical, completeness: "complete", options: store });
    expect(write).toMatchObject({ written: true, completeness: "complete", reason: null });
    const beforeRead = fs.readFileSync(path.join(store.rootDir, "jobs", `${job.id}.results-projection.json`));
    const projected = readResearchResultsProjectionReadOnly(job.id, store)?.projection.summary;
    expect(projected).toEqual(canonical);
    expect(projected?.counts).toEqual(canonical.counts);
    expect(projected?.cscvEvidence).toEqual(canonical.cscvEvidence);
    expect(projected?.clusters.map((cluster) => ({ ...cluster, memberIterations: [...cluster.memberIterations] })))
      .toEqual(canonical.clusters.map((cluster) => ({ ...cluster, memberIterations: [...cluster.memberIterations] })));
    expect(projected?.representatives.map((candidate) => ({
      iteration: candidate.iteration,
      candidateId: candidate.candidateId,
      paramsHash: candidate.paramsHash,
      netReturn: candidate.netReturn,
      maxDrawdown: candidate.maxDrawdown,
      profitFactor: candidate.profitFactor,
      tradeCount: candidate.tradeCount,
    }))).toEqual(canonical.representatives.map((candidate) => ({
      iteration: candidate.iteration,
      candidateId: candidate.candidateId,
      paramsHash: candidate.paramsHash,
      netReturn: candidate.netReturn,
      maxDrawdown: candidate.maxDrawdown,
      profitFactor: candidate.profitFactor,
      tradeCount: candidate.tradeCount,
    })));
    expect(projected?.top10.map((candidate) => candidate.paramsHash)).toEqual(canonical.top10.map((candidate) => candidate.paramsHash));
    expect(fs.readFileSync(path.join(store.rootDir, "jobs", `${job.id}.results-projection.json`))).toEqual(beforeRead);

    const refreshedTop10 = refreshLiveResearchTop10(job.id, store);
    expect(refreshedTop10?.entries.map((entry) => entry.strategyHash)).toEqual(canonical.top10.map((candidate) => candidate.paramsHash));
    expect(getResearchTop10(job.id, store)?.entries.map((entry) => entry.strategyHash)).toEqual(canonical.top10.map((candidate) => candidate.paramsHash));

    const baseCandidate = canonical.representatives[0]!;
    const measurements: Array<Record<string, unknown>> = [];
    const cases = [
      { candidateCount: 100, detailBytes: 24, includeTop10: true },
      { candidateCount: 1_000, detailBytes: 24, includeTop10: true },
      { candidateCount: 5_000, detailBytes: 24, includeTop10: true },
      { candidateCount: 20_000, detailBytes: 24, includeTop10: true },
      { candidateCount: 5_000, detailBytes: 2_048, includeTop10: false },
    ];
    for (const capacityCase of cases) {
      const representatives = Array.from({ length: capacityCase.candidateCount }, (_, index) => ({
        ...baseCandidate,
        iteration: index + 1,
        candidateId: `capacity-candidate-${index + 1}`,
        paramsHash: `capacity-params-${index + 1}`,
        roles: [],
        marketResults: [],
        sampleConfidenceDetail: "x".repeat(capacityCase.detailBytes),
      }));
      const capacitySummary = {
        ...canonical,
        counts: {
          ...canonical.counts,
          evaluatedStrategies: capacityCase.candidateCount,
          qualifiedStrategies: capacityCase.candidateCount,
          uniqueQualifiedStrategies: capacityCase.candidateCount,
          clusteredRepresentatives: capacityCase.candidateCount,
          top10Saved: capacityCase.includeTop10 ? Math.min(10, capacityCase.candidateCount) : 0,
        },
        representatives,
        top10: capacityCase.includeTop10 ? representatives.slice(0, 10) : [],
        backtestRecommendations: [],
        clusters: [],
      };
      const recordCount = countArrayRecords(JSON.parse(JSON.stringify(capacitySummary)) as unknown);
      const source = {
        jobId: completedJob!.id,
        ownerUserId: completedJob!.ownerUserId?.trim() || null,
        jobUpdatedAt: completedJob!.updatedAt,
        checkpointUpdatedAt: completedJob!.checkpoint.updatedAt,
        status: completedJob!.status,
        completedIterations: completedJob!.checkpoint.completedIterations,
        nextIteration: completedJob!.checkpoint.nextIteration,
      };
      const attemptedBytes = Buffer.byteLength(JSON.stringify({
        schemaVersion: 1,
        jobId: completedJob!.id,
        ownerUserId: source.ownerUserId,
        createdAt: "2026-12-21T00:00:00.000Z",
        source,
        sourceFingerprint: researchResultsProjectionSourceFingerprint(source),
        completeness: "complete",
        reason: null,
        recordCount,
        summary: capacitySummary,
      }));
      const writeResult = saveResearchResultsProjection({ job: completedJob!, summary: capacitySummary, completeness: "complete", options: store });
      const projectionRead = readResearchResultsProjectionReadOnly(job.id, store);
      const expectedReason = recordCount > RESEARCH_RESULTS_PROJECTION_MAX_RECORDS
        ? "record_limit_exceeded"
        : attemptedBytes > RESEARCH_RESULTS_PROJECTION_MAX_FILE_BYTES
          ? "byte_limit_exceeded"
          : null;
      expect(writeResult.reason).toBe(expectedReason);
      expect(projectionRead?.projection.completeness).toBe(expectedReason ? "unavailable" : "complete");
      expect(projectionRead?.projection.summary).toEqual(expectedReason ? null : capacitySummary);
      if (!expectedReason) expect(writeResult.bytesWritten).toBe(attemptedBytes);
      measurements.push({
        candidateCount: capacityCase.candidateCount,
        detailBytesPerCandidate: capacityCase.detailBytes,
        recordCount,
        attemptedBytes,
        persistedBytes: writeResult.bytesWritten,
        writeCompleteness: writeResult.completeness,
        reason: writeResult.reason,
        readCompleteness: projectionRead?.projection.completeness,
        bytesRead: projectionRead?.bytesRead,
      });
    }
    console.info("PHASE07JB_PROJECTION_CAPACITY_MEASUREMENTS", JSON.stringify(measurements));
    if (process.env.REXTORA_PHASE07JB_CAPACITY_EVIDENCE_FILE) {
      fs.writeFileSync(process.env.REXTORA_PHASE07JB_CAPACITY_EVIDENCE_FILE, JSON.stringify(measurements, null, 2));
    }
  }, 20_000);

  it("measures projection overhead against the pre-projection live Top-10 write lifecycle", () => {
    const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-projection-lifecycle-"));
    roots.push(rootDir);
    const isolatedStrategies = installIsolatedStrategyStore();
    cleanups.push(isolatedStrategies.cleanup);
    const store = { rootDir: path.join(rootDir, "strategy-search"), ownerUserId: "lifecycle-owner" };
    const config = {
      searchVersion: "1",
      strategyTemplateId: "projection-lifecycle-fixture",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataVersion: "isolated-fixture-v1",
      seed: 19,
      generatorType: "random" as const,
      maxIterations: 20,
      parameterRanges: [{ key: "ema_fast", min: 8, max: 30, step: 1, valueType: "integer" as const }],
      evaluationWindows: [{ id: "window-1", label: "fixture window", fromOpenTime: 1, toOpenTime: 2, requiredForPass: true }],
      passCriteria: { minTradeCount: 1, requireAllWindowsPass: true },
      costStress: { enabled: false, multipliers: [1] },
      jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
    };
    const createJob = () => {
      const job = createSearchJob(config, store);
      markSearchJobRunning(job.id, store);
      return job;
    };
    const createTrial = (jobId: string, iteration: number): StrategySearchTrial => ({
      jobId,
      iteration,
      candidateId: `lifecycle-candidate-${iteration}`,
      params: {
        ema_fast: 8 + iteration,
        ema_mid: 48,
        ema_slow: 96,
        rsi_period: 14,
        sl_atr_mult: 1.5 + iteration * 0.25,
        tp_atr_mult: 2.5,
        vol_ratio_min: 1.1,
        pullback_max_dist: 0.02,
      },
      paramsHash: `lifecycle-params-${iteration}`,
      generatorType: "random",
      parentCandidateIds: [],
      score: 0.2 - iteration / 100,
      passed: true,
      failureReasons: [],
      windowResults: [{ symbol: "BTCUSDT", windowId: "window-1", windowLabel: "fixture window", requestedFrom: 1, requestedTo: 2, requiredForPass: true, totalReturn: 0.2 - iteration / 100, mdd: -0.05, trades: 42, winRate: 0.55, profitFactor: 1.4, totalCost: 12 }],
      costStressResults: [],
      jitterResults: [],
      durationMs: 1,
      createdAt: new Date(Date.UTC(2026, 11, 22, 0, iteration)).toISOString(),
    });
    const baselineJob = createJob();
    const projectionJob = createJob();
    const baselineTrialDirectory = path.join(store.rootDir, "trials", baselineJob.id);
    const projectionTrialDirectory = path.join(store.rootDir, "trials", projectionJob.id);
    let baselineTrialDirectoryEnumerations = 0;
    let projectionTrialDirectoryEnumerations = 0;
    const originalReaddirSync = fs.readdirSync;
    const readdirSpy = vi.spyOn(fs, "readdirSync");
    readdirSpy.mockImplementation(((directory: fs.PathLike | number, options?: unknown) => {
      if (typeof directory !== "number") {
        const resolved = path.resolve(String(directory));
        if (resolved === baselineTrialDirectory) baselineTrialDirectoryEnumerations += 1;
        if (resolved === projectionTrialDirectory) projectionTrialDirectoryEnumerations += 1;
      }
      return originalReaddirSync(directory as never, options as never) as never;
    }) as typeof fs.readdirSync);

    let baselineTrialPersistenceMs = 0;
    let baselineRefreshMs = 0;
    let projectionTrialPersistenceMs = 0;
    const projectionRefreshDurationsMs: number[] = [];
    const projectionBytesAfterRefresh: number[] = [];
    let baselineFinalizationMs = 0;
    let projectionFinalizationMs = 0;
    let projectionPublicationMs = 0;
    let projectionPublicationBytes = 0;
    let projectionFileBytes = 0;
    let trialFilesBytes = 0;
    try {
      for (let iteration = 1; iteration <= 20; iteration += 1) {
        let started = performance.now();
        saveSearchTrial(createTrial(baselineJob.id, iteration), store);
        baselineTrialPersistenceMs += performance.now() - started;
        if (iteration % 5 === 0) {
          started = performance.now();
          const currentBaselineJob = getSearchJob(baselineJob.id, store);
          const baselineTrials = listSearchTrials(baselineJob.id, store);
          const baselineHasQualified = baselineTrials.some((trial) => trial.passed && Boolean(trial.paramsHash) && !trial.paramsHash.startsWith("invalid_"));
          if (currentBaselineJob && baselineHasQualified) buildResearchResultsSummary(baselineJob.id, store);
          baselineRefreshMs += performance.now() - started;
        }

        started = performance.now();
        saveSearchTrial(createTrial(projectionJob.id, iteration), store);
        projectionTrialPersistenceMs += performance.now() - started;
        if (iteration % 5 === 0) {
          started = performance.now();
          refreshLiveResearchTop10(projectionJob.id, store);
          projectionRefreshDurationsMs.push(performance.now() - started);
          projectionBytesAfterRefresh.push(fs.statSync(path.join(store.rootDir, "jobs", `${projectionJob.id}.results-projection.json`)).size);
        }
      }
      markSearchJobCompleted(baselineJob.id, store);
      markSearchJobCompleted(projectionJob.id, store);
      let started = performance.now();
      finalizeResearchTop10(baselineJob.id, store);
      baselineFinalizationMs = performance.now() - started;
      started = performance.now();
      const finalSummary = buildAndPersistResearchResultsProjection(projectionJob.id, store, "complete");
      projectionFinalizationMs = performance.now() - started;
      const completedJob = getSearchJob(projectionJob.id, { ...store, readOnly: true });
      if (!completedJob) throw new Error("isolated projection benchmark job disappeared");
      started = performance.now();
      const publication = saveResearchResultsProjection({ job: completedJob, summary: finalSummary, completeness: "complete", options: store });
      projectionPublicationMs = performance.now() - started;
      projectionPublicationBytes = publication.bytesWritten;
      projectionFileBytes = fs.statSync(path.join(store.rootDir, "jobs", `${projectionJob.id}.results-projection.json`)).size;
    } finally {
      readdirSpy.mockRestore();
    }
    const trialDirectoryEntries = fs.readdirSync(projectionTrialDirectory).filter((name) => /^\d{8}\.json$/.test(name));
    trialFilesBytes = trialDirectoryEntries.reduce((total, name) => total + fs.statSync(path.join(projectionTrialDirectory, name)).size, 0);

    expect(baselineTrialDirectoryEnumerations).toBe(8);
    expect(projectionTrialDirectoryEnumerations).toBe(9);
    expect(projectionRefreshDurationsMs).toHaveLength(4);
    expect(projectionBytesAfterRefresh).toHaveLength(4);
    expect(getResearchTop10(projectionJob.id, store)?.entries.length).toBeGreaterThan(0);
    const measurements = {
      syntheticPassedTrialCount: 20,
      liveRefreshCadencePassedTrials: 5,
      projectionWriteCount: projectionBytesAfterRefresh.length + 1,
      baselineTrialPersistenceDurationMs: baselineTrialPersistenceMs,
      projectionEnabledTrialPersistenceDurationMs: projectionTrialPersistenceMs,
      baselineLiveSummaryRefreshDurationMs: baselineRefreshMs,
      projectionEnabledLiveRefreshDurationMs: projectionRefreshDurationsMs.reduce((total, value) => total + value, 0),
      baselineFinalizationDurationMs: baselineFinalizationMs,
      projectionEnabledFinalizationDurationMs: projectionFinalizationMs,
      projectionGenerationDurationMs: projectionRefreshDurationsMs.reduce((total, value) => total + value, 0) + projectionFinalizationMs,
      projectionPublicationDurationMs: projectionPublicationMs,
      projectionPublicationBytes,
      projectionBytesAfterEachLiveRefresh: projectionBytesAfterRefresh,
      finalProjectionBytes: projectionFileBytes,
      trialFilesBytes,
      projectionStorageOverheadRatio: trialFilesBytes ? projectionFileBytes / trialFilesBytes : null,
      baselineTrialDirectoryEnumerationCount: baselineTrialDirectoryEnumerations,
      projectionEnabledTrialDirectoryEnumerationCount: projectionTrialDirectoryEnumerations,
      fullSummaryBuildsAtLiveRefresh: { baseline: 4, projectionEnabled: projectionRefreshDurationsMs.length },
      terminalProjectionFinalizationAddsOneSummaryBuild: true,
    };
    if (process.env.REXTORA_PHASE07JB_LIFECYCLE_EVIDENCE_FILE) {
      fs.writeFileSync(process.env.REXTORA_PHASE07JB_LIFECYCLE_EVIDENCE_FILE, JSON.stringify(measurements, null, 2));
    }
    expect(measurements.projectionWriteCount).toBe(5);
  });
});
