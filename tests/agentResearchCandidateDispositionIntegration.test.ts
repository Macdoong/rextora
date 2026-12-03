import { spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const accessState = vi.hoisted(() => ({ userId: "disposition-owner" }));
const childMode = process.env.REXTORA_CANDIDATE_REVIEW_CHILD_MODE === "1";

vi.mock("@/src/lib/rextora/auth/requireSearchJobAccess", () => ({
  requireSearchJobAccess: () => ({ ok: true, user: { userId: accessState.userId } }),
}));

import { GET, POST } from "../app/api/rextora/strategy-search/[jobId]/candidate-review/route";
import {
  createSearchJob,
  getSearchJob,
  markSearchJobCompleted,
  markSearchJobRunning,
  saveSearchTrial,
  type StrategySearchStoreOptions,
} from "../src/lib/rextora/strategySearch/jobStore";
import {
  createEmptySearchPlan,
  saveSearchPlan,
} from "../src/lib/rextora/strategySearch/searchPlan";
import { buildResearchResultsSummary } from "../src/lib/rextora/strategySearch/researchResultsSummary";
import { ENGINE_COST_MODEL_SAFE, GROUP_SAFE } from "../src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { candidateReviewToken } from "../src/lib/rextora/strategySearch/candidateReviewIdentity";
import type { StrategySearchConfig, StrategySearchTrial } from "../src/lib/rextora/strategySearch/types";

const envKeys = [
  "REXTORA_STRATEGY_SEARCH_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_CANDIDATE_REVIEW_DIR",
] as const;
const previousEnv = new Map<string, string | undefined>();
const tempRoots: string[] = [];
let jobId = "";
let store: StrategySearchStoreOptions;
let selectedToken = "";
let secondSelectedToken = "";

beforeEach(() => {
  if (childMode) {
    const root = process.env.REXTORA_CANDIDATE_REVIEW_ROOT;
    const childJobId = process.env.REXTORA_CANDIDATE_REVIEW_JOB_ID;
    const childSelectedToken = process.env.REXTORA_CANDIDATE_REVIEW_TOKEN;
    if (!root || !childJobId || !childSelectedToken) throw new Error("Missing isolated candidate-review child inputs.");
    jobId = childJobId;
    selectedToken = childSelectedToken;
    store = { rootDir: root };
    accessState.userId = "disposition-owner";
    return;
  }
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-candidate-review-integration-"));
  tempRoots.push(root);
  for (const key of envKeys) previousEnv.set(key, process.env[key]);
  const searchRoot = path.join(root, "search");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_CANDIDATE_REVIEW_DIR = path.join(root, "reviews");
  fs.mkdirSync(process.env.REXTORA_STRATEGIES_DIR, { recursive: true });
  store = { rootDir: searchRoot };
  accessState.userId = "disposition-owner";

  const config: StrategySearchConfig = {
    searchVersion: "1",
    strategyTemplateId: "candidate-review-integration",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "isolated-v1",
    seed: 7,
    generatorType: "random",
    maxIterations: 2,
    parameterRanges: [{ key: "ema_fast", min: 10, max: 40, step: 1, valueType: "integer" }],
    evaluationWindows: [{ id: "w1", label: "window 1", fromOpenTime: 0, toOpenTime: 1, requiredForPass: true }],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: false },
    costStress: { enabled: false, multipliers: [] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
  const job = createSearchJob(config, { ...store, ownerUserId: accessState.userId });
  jobId = job.id;
  markSearchJobRunning(jobId, store);
  const trial: StrategySearchTrial = {
    jobId,
    iteration: 0,
    candidateId: "integration-candidate-1",
    params: { ema_fast: 20, ema_slow: 80, sl_atr_mult: 1.5, tp_atr_mult: 2.5 },
    paramsHash: "integration-params-hash-1",
    generatorType: "random",
    parentCandidateIds: [],
    score: 1,
    passed: true,
    failureReasons: [],
    windowResults: [{
      windowId: "w1",
      symbol: "BTCUSDT",
      totalReturn: 0.12,
      mdd: -0.04,
      trades: 40,
      profitFactor: 1.4,
      winRate: 0.6,
    }],
    costStressResults: [{ passed: true, multiplier: 1.5 }],
    jitterResults: [{ passed: true, sample: 1 }],
    durationMs: 5,
    createdAt: "2026-10-17T00:00:00.000Z",
    engineCostModel: ENGINE_COST_MODEL_SAFE,
    rankingCompatibilityGroup: GROUP_SAFE,
    rankingEligible: true,
    promotionEligible: true,
  };
  saveSearchTrial(trial, store);
  const secondTrial: StrategySearchTrial = {
    ...trial,
    iteration: 1,
    candidateId: "integration-candidate-2",
    params: { ema_fast: 21, ema_slow: 80, confirm_bull: true, sl_atr_mult: 1.5, tp_atr_mult: 2.5 },
    paramsHash: "integration-params-hash-2",
    score: 0.9,
  };
  saveSearchTrial(secondTrial, store);
  const plan = createEmptySearchPlan({
    searchName: "isolated review proof",
    depthProfile: "standard",
    qualificationProfile: "balanced",
    qualifiedTarget: 2,
    stopWhenQualifiedTarget: false,
    candidateBudget: 2,
    stageBatchSize: 1,
    maxRuntimeMs: null,
    spaces: [{ id: "integration", labelKo: "격리 통합" }],
  });
  plan.uniqueEvaluatedCount = 2;
  plan.qualifiedHashes = [trial.paramsHash, secondTrial.paramsHash];
  saveSearchPlan(jobId, plan, store);
  markSearchJobCompleted(jobId, store);
  selectedToken = candidateReviewToken(jobId, trial);
  secondSelectedToken = candidateReviewToken(jobId, secondTrial);
});

afterEach(() => {
  for (const key of envKeys) {
    const value = previousEnv.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnv.clear();
  for (const root of tempRoots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

function request(body?: unknown) {
  return new Request("http://localhost/api/rextora/strategy-search/candidate-review", {
    method: body === undefined ? "GET" : "POST",
    ...(body === undefined ? {} : {
      headers: { "content-type": "application/json" },
      body: JSON.stringify(body),
    }),
  });
}

const context = () => ({ params: Promise.resolve({ jobId }) });

describe("candidate review against real isolated Search persistence", () => {
  if (childMode) {
    it("child writes one synchronized candidate disposition through the API", async () => {
      const readyPath = process.env.REXTORA_CANDIDATE_REVIEW_READY_PATH;
      const releasePath = process.env.REXTORA_CANDIDATE_REVIEW_RELEASE_PATH;
      const resultPath = process.env.REXTORA_CANDIDATE_REVIEW_RESULT_PATH;
      const disposition = process.env.REXTORA_CANDIDATE_REVIEW_DISPOSITION;
      if (!readyPath || !releasePath || !resultPath || (disposition !== "excluded_from_review" && disposition !== "clear")) {
        throw new Error("Missing isolated candidate-review concurrency inputs.");
      }
      fs.writeFileSync(readyPath, String(process.pid));
      const deadline = Date.now() + 20_000;
      while (!fs.existsSync(releasePath)) {
        if (Date.now() >= deadline) throw new Error("Candidate-review concurrency barrier timed out.");
        await new Promise((resolve) => setTimeout(resolve, 5));
      }
      const response = await POST(request({
        reviewToken: selectedToken,
        disposition: disposition === "clear" ? null : disposition,
      }), context());
      fs.writeFileSync(resultPath, JSON.stringify({ status: response.status, body: await response.json() }));
    });
    return;
  }

  it("does not return a successful disposition view when persisted candle provenance is corrupt", async () => {
    const attemptId = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    const evidenceDir = path.join(store.rootDir, "jobs", `${jobId}.data-evidence`);
    fs.mkdirSync(evidenceDir, { recursive: true });
    fs.writeFileSync(path.join(evidenceDir, `${attemptId}.json`), JSON.stringify({
      schemaVersion: 1,
      jobId,
      attemptId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      source: "binance_historical",
      dataVersion: "isolated-v1",
      startedAt: "2026-10-17T00:00:00.000Z",
      updatedAt: "2026-10-17T00:00:01.000Z",
      status: "captured",
      windows: [],
    }));

    const response = await GET(request(), context());
    expect(response.status).toBe(409);
    expect(await response.json()).toMatchObject({
      ok: false,
      data: null,
      code: "INVALID_STATE",
      error: "저장된 시장 데이터 출처 근거를 검증할 수 없어 결과를 안전하게 표시하지 않았습니다.",
    });
  });

  it("reloads an owner-bound disposition while leaving the authoritative Top-10 identity and order unchanged", async () => {
    const job = getSearchJob(jobId, store);
    expect(job?.status).toBe("completed");
    const before = buildResearchResultsSummary(jobId, store).top10;
    expect(before.length).toBeGreaterThan(0);
    expect(before[0]).toMatchObject({
      candidateId: "integration-candidate-1",
      paramsHash: "integration-params-hash-1",
      sourceResearchJobId: jobId,
    });

    const saved = await POST(request({ reviewToken: selectedToken, disposition: "excluded_from_review" }), context());
    expect(saved.status).toBe(200);
    const reloaded = await GET(request(), context());
    expect((await reloaded.json()).data.dispositions).toMatchObject([
      { rank: 1, reviewToken: selectedToken, disposition: "excluded_from_review" },
    ]);

    const after = buildResearchResultsSummary(jobId, store).top10;
    expect(after.map(({ candidateId, iteration, paramsHash }) => ({ candidateId, iteration, paramsHash })))
      .toEqual(before.map(({ candidateId, iteration, paramsHash }) => ({ candidateId, iteration, paramsHash })));
  });

  it("serializes concurrent API exclusions for distinct candidates without losing either disposition", async () => {
    const root = path.dirname(store.rootDir);
    const authoritativeCandidates = buildResearchResultsSummary(jobId, store).top10;
    expect(authoritativeCandidates.map((candidate) => candidateReviewToken(jobId, candidate)))
      .toEqual(expect.arrayContaining([selectedToken, secondSelectedToken]));
    const barrierDir = path.join(root, "candidate-review-barrier");
    fs.mkdirSync(barrierDir, { recursive: true });
    const releasePath = path.join(barrierDir, "release");
    const workers = [selectedToken, secondSelectedToken].map((reviewToken, index) => {
      const readyPath = path.join(barrierDir, `worker-${index}.ready`);
      const resultPath = path.join(barrierDir, `worker-${index}.json`);
      const child = spawn(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run", "tests/agentResearchCandidateDispositionIntegration.test.ts",
        "--maxWorkers=1", "--no-file-parallelism", "-t", "child writes one synchronized candidate disposition",
      ], {
        cwd: process.cwd(),
        stdio: "ignore",
        env: {
          ...process.env,
          NODE_ENV: "test",
          VITEST: "true",
          REXTORA_TEST_USE_EXPLICIT_STORE_ROOT: "1",
          REXTORA_CANDIDATE_REVIEW_CHILD_MODE: "1",
          REXTORA_CANDIDATE_REVIEW_ROOT: store.rootDir,
          REXTORA_CANDIDATE_REVIEW_JOB_ID: jobId,
          REXTORA_CANDIDATE_REVIEW_TOKEN: reviewToken,
          REXTORA_CANDIDATE_REVIEW_DISPOSITION: "excluded_from_review",
          REXTORA_CANDIDATE_REVIEW_READY_PATH: readyPath,
          REXTORA_CANDIDATE_REVIEW_RELEASE_PATH: releasePath,
          REXTORA_CANDIDATE_REVIEW_RESULT_PATH: resultPath,
        },
      });
      return { child, readyPath, resultPath };
    });
    const waitForChildren = Promise.all(workers.map(({ child }) => new Promise<number | null>((resolve, reject) => {
      child.once("error", reject);
      child.once("close", resolve);
    })));
    const deadline = Date.now() + 30_000;
    while (workers.some(({ readyPath }) => !fs.existsSync(readyPath))) {
      if (Date.now() >= deadline) {
        for (const { child } of workers) child.kill("SIGKILL");
        throw new Error("Candidate-review child processes did not reach the barrier.");
      }
      await new Promise((resolve) => setTimeout(resolve, 10));
    }
    fs.writeFileSync(releasePath, "release");
    expect(await waitForChildren).toEqual([0, 0]);
    const workerResults = workers.map(({ resultPath }) => JSON.parse(fs.readFileSync(resultPath, "utf8")) as { status: number; body: unknown });
    expect(workerResults.map(({ status }) => status), JSON.stringify(workerResults)).toEqual([200, 200]);

    const reloaded = await GET(request(), context());
    expect(reloaded.status).toBe(200);
    expect((await reloaded.json()).data.dispositions).toEqual(expect.arrayContaining([
      expect.objectContaining({ rank: 1, reviewToken: selectedToken, disposition: "excluded_from_review" }),
      expect.objectContaining({ rank: 2, reviewToken: secondSelectedToken, disposition: "excluded_from_review" }),
    ]));
  }, 45_000);
});

