import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { getReusableCompletedSearch } from "../src/lib/rextora/agent/completedSearchReuse";
import {
  findCompletedSearchReplay,
  isExplicitResearchRetestRequest,
} from "../src/lib/rextora/agent/completedSearchReplay";
import { computeParamsHash } from "../src/lib/rextora/strategy/strategyHash";
import { createStrategySearchJobApi } from "../src/lib/rextora/strategySearch/jobApiService";
import {
  createJobDataEvidenceAttempt,
  listJobDataEvidenceAttempts,
  saveJobDataEvidenceAttempt,
} from "../src/lib/rextora/strategySearch/jobDataEvidence";
import {
  getSearchPlan,
  saveSearchPlan,
} from "../src/lib/rextora/strategySearch/searchPlan";
import {
  getSearchJob,
  markSearchJobCompleted,
  markSearchJobRunning,
  saveSearchTrial,
  type StrategySearchTrial,
} from "../src/lib/rextora/strategySearch/jobStore";
import { buildSearchPlanDraft } from "../src/lib/rextora/agent/searchPlanDraft";

const roots: string[] = [];
afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

async function completedSearchFixture(options: { omitEvidence?: boolean } = {}) {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-replay-"));
  roots.push(rootDir);
  const ownerUserId = "replay-owner";
  const objectiveKo = "BTCUSDT 15분봉에서 한 주 구간을 최대 1회 실험합니다.";
  const draft = buildSearchPlanDraft({
    requestedSymbol: "BTCUSDT",
    requestedTimeframe: "15m",
    researchObjectiveKo: objectiveKo,
  });
  const body = structuredClone(draft.createBody) as Record<string, unknown>;
  const operatorPlan = body.operatorPlan as Record<string, unknown>;
  operatorPlan.candidateBudget = 1;
  operatorPlan.maxExperiments = 1;
  operatorPlan.stageBatchSize = 1;
  operatorPlan.maxRuntimeMs = 60_000;
  body.maxIterations = 1;

  const job = createStrategySearchJobApi(body, {
    rootDir,
    ownerUserId,
    researchObjectiveKo: objectiveKo,
  });
  const searchPlan = getSearchPlan(job.id, { rootDir });
  if (!searchPlan) throw new Error("search plan missing from fixture");
  saveSearchPlan(job.id, {
    ...searchPlan,
    uniqueEvaluatedCount: 1,
    candidateBudgetUsed: 1,
    completionReason: "MAX_CANDIDATE_BUDGET",
  }, { rootDir });
  markSearchJobRunning(job.id, { rootDir });
  markSearchJobCompleted(job.id, { rootDir });

  const params = { ema_fast: 12 };
  const trial: StrategySearchTrial = {
    jobId: job.id,
    iteration: 0,
    candidateId: "isolated-replay-candidate",
    params,
    paramsHash: computeParamsHash(params),
    generatorType: "random",
    parentCandidateIds: [],
    score: null,
    passed: false,
    failureReasons: [{ code: "EVALUATION_FAILED_GATES", message: "fixture rejection" }],
    windowResults: [],
    costStressResults: [],
    jitterResults: [],
    durationMs: 10,
    createdAt: new Date().toISOString(),
  };
  saveSearchTrial(trial, { rootDir });

  const storedJob = getSearchJob(job.id, { rootDir });
  if (!storedJob) throw new Error("job missing from fixture");
  const dataEvidence = createJobDataEvidenceAttempt({
    jobId: job.id,
    attemptId: "3d343c93-5d26-4a45-8aa0-06b3434233b6",
    source: "binance_historical",
    dataVersion: storedJob.config.dataVersion,
  });
  dataEvidence.status = "captured";
  dataEvidence.windows = storedJob.config.symbols.flatMap((symbol) =>
    storedJob.config.evaluationWindows.map((window) => ({
      symbol,
      timeframe: storedJob.config.timeframe,
      windowId: window.id,
      requestedFromUtc: new Date(window.fromOpenTime).toISOString(),
      requestedToUtc: new Date(window.toOpenTime).toISOString(),
      actualFirstCandleUtc: new Date(window.fromOpenTime).toISOString(),
      actualLastCandleUtc: new Date(window.toOpenTime).toISOString(),
      candleCount: 100,
      candleSha256: "a".repeat(64),
      pagesFetched: 1,
      expectedBars: 100,
      paginationTerminatedBy: "fixture_complete",
    })),
  );
  if (!options.omitEvidence) saveJobDataEvidenceAttempt(dataEvidence, { rootDir });

  const source = getReusableCompletedSearch({ jobId: job.id, ownerUserId, store: { rootDir } });
  if (!source) throw new Error("completed search was not reusable");
  return { rootDir, ownerUserId, jobId: job.id, objectiveKo, sourceBody: source.body };
}

describe("completed Search replay preflight", () => {
  it("identifies a fully evidenced owner-scoped exact same-settings replay", async () => {
    const fixture = await completedSearchFixture();
    const proposedObjective = `후속 요청: 같은 조건으로 탐색 계획을 이어서 준비해 주세요. 기존 목표의 조건 유지: ${fixture.objectiveKo}`;
    expect(findCompletedSearchReplay({
      sourceJobId: fixture.jobId,
      ownerUserId: fixture.ownerUserId,
      sourceBody: fixture.sourceBody,
      proposedBody: structuredClone(fixture.sourceBody),
      sourceObjectiveKo: fixture.objectiveKo,
      proposedObjectiveKo: proposedObjective,
      store: { rootDir: fixture.rootDir },
    })).toEqual({ jobId: fixture.jobId, evaluatedCount: 1, dataSnapshotCount: 1 });
  });

  it("does not block changed windows, objective, or owner", async () => {
    const fixture = await completedSearchFixture();
    const changedWindow = structuredClone(fixture.sourceBody) as Record<string, unknown>;
    const windows = changedWindow.evaluationWindows as Array<Record<string, unknown>>;
    windows[0]!.fromOpenTime = Number(windows[0]!.fromOpenTime) + 15 * 60_000;
    const call = (overrides: Record<string, unknown> = {}) => findCompletedSearchReplay({
      sourceJobId: fixture.jobId,
      ownerUserId: fixture.ownerUserId,
      sourceBody: fixture.sourceBody,
      proposedBody: fixture.sourceBody,
      sourceObjectiveKo: fixture.objectiveKo,
      proposedObjectiveKo: fixture.objectiveKo,
      store: { rootDir: fixture.rootDir },
      ...overrides,
    });
    expect(call({ proposedBody: changedWindow })).toBeNull();
    expect(call({ proposedObjectiveKo: `${fixture.objectiveKo} 비용 스트레스 포함` })).toBeNull();
    expect(call({
      proposedObjectiveKo: `후속 요청: 슬리피지 영향을 새로 조사해 주세요. 기존 목표의 조건 유지: ${fixture.objectiveKo}`,
    })).toBeNull();
    expect(call({ ownerUserId: "another-owner" })).toBeNull();
  });

  it("fails open when captured-input evidence is missing", async () => {
    const fixture = await completedSearchFixture({ omitEvidence: true });
    expect(findCompletedSearchReplay({
      sourceJobId: fixture.jobId,
      ownerUserId: fixture.ownerUserId,
      sourceBody: fixture.sourceBody,
      proposedBody: fixture.sourceBody,
      sourceObjectiveKo: fixture.objectiveKo,
      proposedObjectiveKo: fixture.objectiveKo,
      store: { rootDir: fixture.rootDir },
    })).toBeNull();
  });

  it("fails open when captured input cites a different data version", async () => {
    const fixture = await completedSearchFixture();
    const [attempt] = listJobDataEvidenceAttempts(fixture.jobId, { rootDir: fixture.rootDir });
    if (!attempt) throw new Error("captured data evidence missing from fixture");
    saveJobDataEvidenceAttempt({ ...attempt, dataVersion: "different-version" }, { rootDir: fixture.rootDir });
    expect(findCompletedSearchReplay({
      sourceJobId: fixture.jobId,
      ownerUserId: fixture.ownerUserId,
      sourceBody: fixture.sourceBody,
      proposedBody: fixture.sourceBody,
      sourceObjectiveKo: fixture.objectiveKo,
      proposedObjectiveKo: fixture.objectiveKo,
      store: { rootDir: fixture.rootDir },
    })).toBeNull();
  });

  it("requires explicit retest language to bypass duplicate-replay handling", () => {
    expect(isExplicitResearchRetestRequest("같은 조건으로 탐색 계획을 이어서 준비해 주세요.")).toBe(false);
    expect(isExplicitResearchRetestRequest("같은 조건을 재검증하기 위해 다시 탐색해 주세요.")).toBe(true);
  });
});
