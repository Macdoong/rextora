import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { GET } from "../app/api/rextora/strategy-search/[jobId]/results-summary/route";
import { AUTH_SESSION_COOKIE } from "../src/lib/rextora/auth/authTypes";
import { createSession } from "../src/lib/rextora/auth/sessionStore";
import { createUser } from "../src/lib/rextora/auth/userStore";
import { createSearchJob, getSearchJob, markSearchJobRunning } from "../src/lib/rextora/strategySearch/jobStore";
import type { ResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";
import { ensurePartialResearchResultsProjection, saveResearchResultsProjection } from "../src/lib/rextora/strategySearch/resultsProjectionStore";
import { setStrategySearchApiStoreOptionsForTests } from "../src/lib/rextora/strategySearch/jobApiService";
import { invalidateJsonStoreCache } from "../src/lib/rextora/storage/jsonStore";

let dataRoot = "";
let searchRoot = "";
let originalEnv: Record<string, string | undefined> = {};

function makeRequest(jobId: string, token?: string): Request {
  return new Request(`http://localhost/api/rextora/strategy-search/${jobId}/results-summary`, {
    headers: token ? { Cookie: `${AUTH_SESSION_COOKIE}=${token}` } : {},
  });
}

function createFixtureJob(ownerUserId: string) {
  return createSearchJob({
    searchVersion: "1",
    strategyTemplateId: "projection-route-fixture",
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
  }, { rootDir: searchRoot, ownerUserId });
}

function makeSummary(jobId: string): ResearchResultsSummary {
  return {
    jobId,
    searchName: "projection route fixture",
    status: "completed",
    symbols: ["BTCUSDT"],
    symbol: "BTCUSDT",
    timeframe: "15m",
    outcome: { id: "complete", titleKo: "완료", detailKo: "fixture", isPresentedAsCompleted: true } as ResearchResultsSummary["outcome"],
    rankingObjective: "balanced_composite",
    rankingObjectiveLabelKo: "기본",
    cscvEvidence: {} as ResearchResultsSummary["cscvEvidence"],
    counts: { evaluatedStrategies: 1, qualifiedStrategies: 1, uniqueQualifiedStrategies: 1, clusteredRepresentatives: 1, duplicateOrNearDuplicateMembers: 0, promotedStrategies: 0, registeredStrategies: 0, recommendationEligibleStrategies: 0, backtestRecommendedStrategies: 0, top10Saved: 0, stageBasicQualified: 1, stageStabilityPassed: 0, stageCostPassed: 0, stageSampleOk: 0, stageOverfitOk: 0, stageFinalRecommendable: 0 },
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

function treeSnapshot(root: string): string {
  const files: Array<{ relative: string; bytes: string; mtimeMs: number }> = [];
  const visit = (directory: string) => {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const target = path.join(directory, entry.name);
      if (entry.isDirectory()) visit(target);
      else if (entry.isFile()) files.push({ relative: path.relative(root, target), bytes: fs.readFileSync(target).toString("base64"), mtimeMs: fs.statSync(target).mtimeMs });
    }
  };
  if (fs.existsSync(root)) visit(root);
  return JSON.stringify(files.sort((a, b) => a.relative.localeCompare(b.relative)));
}

beforeEach(() => {
  dataRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-projection-route-"));
  searchRoot = path.join(dataRoot, "strategy-search");
  for (const key of ["REXTORA_DATA_DIR", "REXTORA_STRATEGIES_DIR", "REXTORA_STRATEGY_SEARCH_DIR", "REXTORA_TEST_USE_EXPLICIT_STORE_ROOT"]) {
    originalEnv[key] = process.env[key];
  }
  process.env.REXTORA_DATA_DIR = dataRoot;
  process.env.REXTORA_STRATEGIES_DIR = path.join(dataRoot, "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  process.env.REXTORA_TEST_USE_EXPLICIT_STORE_ROOT = "1";
  invalidateJsonStoreCache();
  setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });
});

afterEach(() => {
  setStrategySearchApiStoreOptionsForTests(null);
  invalidateJsonStoreCache();
  for (const [key, value] of Object.entries(originalEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  originalEnv = {};
  fs.rmSync(dataRoot, { recursive: true, force: true });
});

describe("projection-backed Results summary route", () => {
  it("returns the stored projection through the actual read-only handler without fixture writes", async () => {
    const owner = await createUser({ username: "projection_route_owner", displayName: "projection owner", role: "operator", password: "projection-route-owner-password" });
    const session = createSession(owner.userId);
    const job = createFixtureJob(owner.userId);
    const storedJob = getSearchJob(job.id, { rootDir: searchRoot, readOnly: true });
    if (!storedJob) throw new Error("fixture job missing");
    const summary = makeSummary(job.id);
    saveResearchResultsProjection({ job: storedJob, summary, completeness: "complete", options: { rootDir: searchRoot } });
    const before = treeSnapshot(dataRoot);

    const response = await GET(makeRequest(job.id, session.token), { params: Promise.resolve({ jobId: job.id }) });
    const body = await response.json() as { ok: boolean; data?: ResearchResultsSummary; error?: string };
    expect(response.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.data?.jobId).toBe(job.id);
    expect(body.data?.counts.evaluatedStrategies).toBe(1);
    expect(body.data?.resultsProjection).toMatchObject({ schemaVersion: 1, status: "complete", fileCount: 1 });
    expect(treeSnapshot(dataRoot)).toBe(before);
  });

  it("returns unavailable for legacy jobs without projection and does not backfill", async () => {
    const owner = await createUser({ username: "projection_route_missing", displayName: "projection owner", role: "operator", password: "projection-route-missing-password" });
    const session = createSession(owner.userId);
    const job = createFixtureJob(owner.userId);
    const before = treeSnapshot(dataRoot);
    const response = await GET(makeRequest(job.id, session.token), { params: Promise.resolve({ jobId: job.id }) });
    const body = await response.json() as { ok: boolean; data?: { resultsProjection?: { status?: string; reason?: string }; summary?: unknown } };
    expect(response.status).toBe(200);
    expect(body.data?.resultsProjection).toMatchObject({ status: "unavailable", reason: "projection_not_generated_for_this_job" });
    expect(body.data?.summary).toBeNull();
    expect(treeSnapshot(dataRoot)).toBe(before);
  });

  it("returns partial without presenting summary data as complete or writing on read", async () => {
    const owner = await createUser({ username: "projection_route_partial", displayName: "partial owner", role: "operator", password: "projection-route-partial-password" });
    const session = createSession(owner.userId);
    const job = createFixtureJob(owner.userId);
    ensurePartialResearchResultsProjection(job.id, { rootDir: searchRoot });
    const before = treeSnapshot(dataRoot);
    const response = await GET(makeRequest(job.id, session.token), { params: Promise.resolve({ jobId: job.id }) });
    const body = await response.json() as { data?: { resultsProjection?: { status?: string }; summary?: unknown } };
    expect(response.status).toBe(200);
    expect(body.data).toMatchObject({ resultsProjection: { status: "partial" }, summary: null });
    expect(treeSnapshot(dataRoot)).toBe(before);
  });

  it("marks changed source jobs stale without repairing or rewriting their projection", async () => {
    const owner = await createUser({ username: "projection_route_stale", displayName: "stale owner", role: "operator", password: "projection-route-stale-password" });
    const session = createSession(owner.userId);
    const job = createFixtureJob(owner.userId);
    const storedJob = getSearchJob(job.id, { rootDir: searchRoot, readOnly: true });
    if (!storedJob) throw new Error("fixture job missing");
    saveResearchResultsProjection({ job: storedJob, summary: makeSummary(job.id), completeness: "complete", options: { rootDir: searchRoot } });
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    const before = treeSnapshot(dataRoot);
    const response = await GET(makeRequest(job.id, session.token), { params: Promise.resolve({ jobId: job.id }) });
    const body = await response.json() as { data?: { jobId?: string; counts?: { evaluatedStrategies?: number }; resultsProjection?: { status?: string } } };
    expect(response.status).toBe(200);
    expect(body.data?.resultsProjection?.status).toBe("stale");
    expect(body.data).toMatchObject({ jobId: job.id, counts: { evaluatedStrategies: 1 } });
    expect(treeSnapshot(dataRoot)).toBe(before);
  });

  it("hides cross-user projection access and rejects requests without authentication", async () => {
    const owner = await createUser({ username: "projection_route_owner2", displayName: "owner", role: "operator", password: "projection-route-owner2-password" });
    const other = await createUser({ username: "projection_route_other", displayName: "other", role: "operator", password: "projection-route-other-password" });
    const job = createFixtureJob(owner.userId);
    const storedJob = getSearchJob(job.id, { rootDir: searchRoot, readOnly: true });
    if (!storedJob) throw new Error("fixture job missing");
    saveResearchResultsProjection({ job: storedJob, summary: makeSummary(job.id), completeness: "complete", options: { rootDir: searchRoot } });

    const anonymous = await GET(makeRequest(job.id), { params: Promise.resolve({ jobId: job.id }) });
    const crossUser = await GET(makeRequest(job.id, createSession(other.userId).token), { params: Promise.resolve({ jobId: job.id }) });
    expect(anonymous.status).toBe(401);
    expect(crossUser.status).toBe(404);
  });
});
