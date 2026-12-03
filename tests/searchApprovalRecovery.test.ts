import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { afterEach, describe, expect, it, vi } from "vitest";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import {
  createStrategySearchJobApi,
  pauseStrategySearchJobApi,
  cancelStrategySearchJobApi,
  getSearchJob,
  listSearchJobs,
  listSearchTrials,
  markSearchJobInterrupted,
  markSearchJobRunning,
  setStrategySearchApiStoreOptionsForTests,
  startStrategySearchJobApi,
  updateSearchCheckpoint,
  waitForSearchJobExecution,
  resetSearchJobExecutionRegistryForTests,
} from "../src/lib/rextora/strategySearch";
import {
  findSearchJobByCreationIdempotencyKey,
  hasSearchCreationReservation,
} from "../src/lib/rextora/strategySearch/jobApiService";
import * as executionRegistry from "../src/lib/rextora/strategySearch/jobExecutionRegistry";
import { setDefaultSearchJobExecutionDepsForTests } from "../src/lib/rextora/strategySearch/jobExecutionRegistry";
import { getJobExecutionProfile } from "../src/lib/rextora/strategySearch/jobExecutionProfile";
import { buildPersistedCheckpoint, createInitialRunnerPayload } from "../src/lib/rextora/strategySearch/jobCheckpoint";
import { createEmptySearchPlan, getSearchPlan, markPlanInterrupted, saveSearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";
import { approvePlanV2, createPlanV2, savePlanV2 } from "../src/lib/rextora/agent/v2/planner";
import { createTaskFromPlan } from "../src/lib/rextora/agent/v2/orchestration/taskOrchestrator";
import { reconcileUnknownReasoningApproval } from "../src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { readTaskLedger } from "../src/lib/rextora/agent/v2/tasks/taskStore";
import { claimApprovalExecution, readApprovalExecutionReceipt, recordApprovalExecutionStep } from "../src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import { approvalStepIdempotencyKey } from "../src/lib/rextora/agent/v2/reasoning/reasoningExecution";
import { executeApprovedToolPlan } from "../src/lib/rextora/agent/v2/reasoning/reasoningExecution";
import { executeTool } from "../src/lib/rextora/agent/v2/tools/toolExecutor";
import { claimToolIdempotency, writeToolIdempotency } from "../src/lib/rextora/agent/v2/tools/toolIdempotency";
import { getToolById } from "../src/lib/rextora/agent/v2/tools/registry";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { okResult } from "../src/lib/rextora/agent/v2/tools/toolResult";
import { handleSearchStart } from "../src/lib/rextora/agent/v2/tools/execHandlers";

const FROM = Date.UTC(2024, 0, 1);
const TO = Date.UTC(2024, 0, 10);
const INTERVAL_MS = 15 * 60 * 1000;
const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR",
  "REXTORA_AGENT_TOOL_AUDIT_DIR",
  "REXTORA_AGENT_SESSIONS_DIR",
  "REXTORA_AGENT_TASKS_DIR",
  "REXTORA_AGENT_PLANS_DIR",
  "REXTORA_AGENT_APPROVAL_RECEIPTS_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
] as const;

let root = "";
let previousEnv: Partial<Record<(typeof ENV_KEYS)[number], string>> = {};

function setupIsolatedStores(rootOverride?: string): string {
  root = rootOverride
    ? path.resolve(rootOverride)
    : fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-approval-recovery-"));
  previousEnv = Object.fromEntries(ENV_KEYS.flatMap((key) =>
    process.env[key] == null ? [] : [[key, process.env[key]!]],
  ));
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
  process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "idempotency");
  process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "audit");
  process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "sessions");
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "tasks");
  process.env.REXTORA_AGENT_PLANS_DIR = path.join(root, "plans");
  process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = path.join(root, "approval-receipts");
  const searchRoot = path.join(root, "search");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = searchRoot;
  setStrategySearchApiStoreOptionsForTests({ rootDir: searchRoot });
  setDefaultSearchJobExecutionDepsForTests({
    storeOptions: { rootDir: searchRoot },
    evaluate: async (input) => {
      const candidate = input.candidate;
      return {
        candidateId: candidate.candidateId,
        paramsHash: candidate.paramsHash,
        baseEvaluation: {
          candidateId: candidate.candidateId,
          paramsHash: candidate.paramsHash,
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
          passed: true,
          requiredWindowCount: 1,
          passedRequiredWindowCount: 1,
          failedRequiredWindowCount: 0,
          issues: [],
        },
        baseScore: {
          finalScore: 5,
          breakdown: {
            returnReward: 5,
            mddPenalty: 0,
            profitFactorReward: 0,
            winRateReward: 0,
            tradeAdequacy: 0,
            negativeMonthPenalty: 0,
            consistency: 0,
            weightedReturn: 5,
            weightedMdd: 0,
            weightedProfitFactor: 0,
            weightedWinRate: 0,
            weightedTradeAdequacy: 0,
            weightedNegativeMonth: 0,
            weightedConsistency: 0,
          },
          weights: validCreateBody().scoreWeights,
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
          passRate: null,
          averageScore: null,
          minimumScore: null,
          maximumScore: null,
          averageScoreDropRatio: null,
          maximumObservedScoreDropRatio: null,
          baseScore: 5,
          samples: [],
        },
        finalPassed: true,
        startedAt: "2024-01-01T00:00:00.000Z",
        completedAt: "2024-01-01T00:00:01.000Z",
        durationMs: 1,
      } as never;
    },
    preloadedCandlesByKey: {
      "BTCUSDT|full": generateSyntheticCandlesForRange(FROM, TO, INTERVAL_MS),
    },
  });
  return searchRoot;
}

function validCreateBody() {
  return {
    searchVersion: "phase6",
    strategyTemplateId: "template_search_base",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "synthetic-v1",
    seed: 101,
    generatorType: "random",
    maxIterations: 1,
    parameterRanges: [{ key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" }],
    evaluationWindows: [{ id: "full", label: "full", fromOpenTime: FROM, toOpenTime: TO, requiredForPass: true }],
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
    costStressScenarios: [{
      id: "s1",
      label: "s1",
      requiredForPass: true,
      feeMultiplier: 1,
      slippageMultiplier: 1,
      fundingMultiplier: 1,
      spreadMultiplier: 1,
      costGuardKMultiplier: 1,
    }],
    jitterConfig: {
      enabled: false,
      sampleCount: 1,
      mutationScale: 0.2,
      seed: 1,
      minimumPassRate: 0,
      maximumScoreDropRatio: 1,
      parameterRanges: [{ key: "ema_fast", min: 10, max: 30, step: 1, valueType: "integer" }],
    },
    dataRef: { source: "binance_historical", availableFrom: FROM, availableTo: TO },
  };
}

afterEach(() => {
  vi.restoreAllMocks();
  setStrategySearchApiStoreOptionsForTests(null);
  setDefaultSearchJobExecutionDepsForTests(null);
  if (root && process.env.REXTORA_SEARCH_START_BINDING_CHILD !== "1") {
    fs.rmSync(root, { recursive: true, force: true });
  }
  root = "";
  for (const key of ENV_KEYS) {
    const value = previousEnv[key];
    if (value == null) delete process.env[key];
    else process.env[key] = value;
  }
  previousEnv = {};
});

if (process.env.REXTORA_SEARCH_APPROVAL_RECOVERY_CHILD === "1") {
  it("child exits after the approved Search is running but before approval finalization", async () => {
    const childRoot = process.env.REXTORA_SEARCH_APPROVAL_RECOVERY_ROOT;
    const jobId = process.env.REXTORA_SEARCH_APPROVAL_RECOVERY_JOB_ID;
    const sessionId = process.env.REXTORA_SEARCH_APPROVAL_RECOVERY_SESSION_ID;
    const ownerUserId = process.env.REXTORA_SEARCH_APPROVAL_RECOVERY_OWNER_ID;
    const approvalId = process.env.REXTORA_SEARCH_APPROVAL_RECOVERY_APPROVAL_ID;
    if (!childRoot || !jobId || !sessionId || !ownerUserId || !approvalId) {
      throw new Error("Search approval process-recovery child inputs are incomplete.");
    }
    setupIsolatedStores(childRoot);
    const receiptFile = path.join(
      process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR!,
      `${sessionId}__${approvalId}.json`,
    );
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((source, destination) => {
      if (String(destination) === receiptFile) {
        const proposed = JSON.parse(fs.readFileSync(String(source), "utf8")) as {
          inFlight?: boolean;
          jobId?: string | null;
        };
        if (proposed.inFlight === false && proposed.jobId === jobId) {
          // The worker and step checkpoints are durable. Terminate this
          // isolated process at the exact terminal approval-receipt rename.
          process.reallyExit(86);
        }
      }
      return originalRename(source, destination);
    });
    const receipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!receipt) throw new Error("in-flight approval receipt is missing in child");
    await reconcileUnknownReasoningApproval(sessionId, receipt, ownerUserId, "operator");
    throw new Error("expected process loss before approval receipt finalization");
  });
}

if (process.env.REXTORA_SEARCH_JOB_SIDECAR_CHILD === "1") {
  it("child exits after the durable Search job record and jobs directory sync", async () => {
    const inputPath = process.env.REXTORA_SEARCH_JOB_SIDECAR_CRASH_INPUT;
    if (!inputPath) throw new Error("Search job sidecar crash input is missing.");
    const input = JSON.parse(fs.readFileSync(inputPath, "utf8")) as {
      root: string;
      planStep: Parameters<typeof executeApprovedToolPlan>[0]["plan"][number];
      sessionId: string;
      approvalId: string;
      ownerUserId: string;
      tracePath: string;
      crashAt: "job" | "execution";
    };
    const searchRoot = setupIsolatedStores(input.root);
    const jobsDirectory = path.join(searchRoot, "jobs");
    const originalRename = fs.renameSync.bind(fs);
    vi.spyOn(fs, "renameSync").mockImplementation((source, destination) => {
      originalRename(source, destination);
      const fileName = path.basename(String(destination));
      const jobRecord = /^search_[a-z0-9-]+\.json$/i.test(fileName);
      const executionProfile = fileName.endsWith(".execution.json");
      if (
        path.dirname(String(destination)) === jobsDirectory &&
        ((input.crashAt === "job" && jobRecord) ||
          (input.crashAt === "execution" && executionProfile))
      ) {
        const directoryFd = fs.openSync(jobsDirectory, "r");
        try {
          fs.fsyncSync(directoryFd);
        } finally {
          fs.closeSync(directoryFd);
        }
        fs.appendFileSync(input.tracePath, "job-directory-fsynced\n");
        process.reallyExit(86);
      }
    });
    await executeApprovedToolPlan({
      plan: [{
        ...input.planStep,
        executionOrder: 1,
        purpose: "create",
        expectedResult: "job",
        onFailure: "abort",
        status: "pending",
      }],
      sessionId: input.sessionId,
      approvalId: input.approvalId,
      userId: input.ownerUserId,
      userRole: "operator",
    });
    throw new Error("Expected process loss after the durable Search job record.");
  });
}

if (process.env.REXTORA_SEARCH_START_BINDING_CHILD === "1") {
  it("child recovers a Search start from its exact persisted approval binding", async () => {
    const childRoot = process.env.REXTORA_SEARCH_START_BINDING_ROOT;
    const sessionId = process.env.REXTORA_SEARCH_START_BINDING_SESSION_ID;
    const ownerUserId = process.env.REXTORA_SEARCH_START_BINDING_OWNER_ID;
    const approvalId = process.env.REXTORA_SEARCH_START_BINDING_APPROVAL_ID;
    if (!childRoot || !sessionId || !ownerUserId || !approvalId) {
      throw new Error("Search start-binding recovery child inputs are incomplete.");
    }
    setupIsolatedStores(childRoot);
    const receipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!receipt) throw new Error("in-flight approval receipt is missing in fresh process");
    await reconcileUnknownReasoningApproval(sessionId, receipt, ownerUserId, "operator");
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: expect.any(String),
      stepToolIds: ["search.start"],
    });
  });
}

describe("approved Search create/start process-loss recovery", () => {
  it("starts only the owner- and approval-bound persisted job and restores terminal evidence", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_approval_recovery";
    const ownerUserId = "isolated-search-approval-owner";
    const approvalId = "approval_search_process_loss";
    const createBody = validCreateBody();
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "고정된 조건으로 후보 탐색",
      steps: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody },
          dependsOn: [],
          requiresApproval: true,
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
          requiresApproval: true,
        },
      ],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    const claim = claimApprovalExecution({ approvalId, sessionId, planId: plan.planId });
    expect(claim.claimed).toBe(true);

    // Simulate process loss after Search creation persisted but before the
    // approval receipt recorded create_search or invoked start_search.
    const job = createStrategySearchJobApi(createBody, {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    });
    expect(hasSearchCreationReservation({
      ownerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    })).toBe(true);
    expect(job.status).toBe("queued");
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);

    const receipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(receipt?.inFlight).toBe(true);
    if (!receipt) throw new Error("in-flight receipt fixture missing");
    await reconcileUnknownReasoningApproval(sessionId, receipt, ownerUserId, "operator");

    const terminal = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(terminal).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: job.id,
      stepToolIds: ["search.create", "search.start"],
      stepCheckpoints: [
        { stepId: "create_search", toolId: "search.create", ok: true, data: { jobId: job.id } },
        { stepId: "start_search", toolId: "search.start", ok: true, data: { jobId: job.id } },
      ],
    });
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
    await waitForSearchJobExecution(job.id);
    const completedJob = getSearchJob(job.id, { rootDir: searchRoot });
    expect(
      completedJob,
      `Search recovery ended as ${completedJob?.status}: ${completedJob?.failureMessage ?? "no persisted error"}`,
    ).toMatchObject({ status: "completed" });
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "monitoring",
      engineRefs: { searchJobId: job.id },
      steps: [
        { stepId: "create_search", status: "completed", resultRef: job.id },
        { stepId: "start_search", status: "completed", resultRef: job.id },
      ],
    });

    const startStep = plan.steps[1]!;
    const idempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, startStep);
    const replay = await executeTool({
      toolId: "search.start",
      input: { jobId: job.id },
      context: {
        sessionId,
        userId: ownerUserId,
        userRole: "operator",
        approved: true,
        approvalId,
        toolIdempotencyKey: idempotencyKey,
        lifecycleContext: null,
        entityMemory: null,
      },
      resolveTool: getToolById,
    });
    expect(replay).toMatchObject({ ok: true, data: { jobId: job.id, status: "running" } });
  });

  it("does not auto-run an existing-job resume plan without exact create/start lineage", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_resume_unknown";
    const ownerUserId = "isolated-search-resume-owner";
    const approvalId = "approval_search_resume_unknown";
    const job = createStrategySearchJobApi(validCreateBody(), {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:preexisting-search`,
    });
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "기존 탐색 재개",
      steps: [{
        stepId: "resume_search",
        toolId: "search.start",
        arguments: { jobId: job.id },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    const claim = claimApprovalExecution({ approvalId, sessionId, planId: plan.planId });
    expect(claim.claimed).toBe(true);
    const receipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!receipt) throw new Error("in-flight receipt fixture missing");

    await reconcileUnknownReasoningApproval(sessionId, receipt, ownerUserId, "operator");

    expect(getSearchJob(job.id, { rootDir: searchRoot })?.status).toBe("queued");
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })?.inFlight).toBe(true);
    expect(readTaskLedger(sessionId).tasks[0]?.state).toBe("outcome_unknown");
  });

  it("reconciles a one-step Search start only from its durable exact-result checkpoint", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_start_checkpoint_recovery";
    const ownerUserId = "isolated-search-start-checkpoint-owner";
    const approvalId = "approval_search_start_checkpoint_recovery";
    const job = createStrategySearchJobApi(validCreateBody(), {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:preexisting-search`,
    });
    expect(markSearchJobRunning(job.id)).toMatchObject({ status: "running" });
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "이미 저장된 Search 시작 결과 영수증 복구",
      steps: [{
        stepId: "start_existing_search",
        toolId: "search.start",
        arguments: { jobId: job.id },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);
    recordApprovalExecutionStep({
      approvalId,
      sessionId,
      planId: plan.planId,
      stepId: "start_existing_search",
      toolId: "search.start",
      result: okResult("search.start", { jobId: job.id, status: "running" }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId,
      }),
    });
    const inFlight = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!inFlight) throw new Error("in-flight checkpoint receipt missing");

    await reconcileUnknownReasoningApproval(sessionId, inFlight, ownerUserId, "operator");

    expect(getSearchJob(job.id, { rootDir: searchRoot })?.status).toBe("running");
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: job.id,
      stepToolIds: ["search.start"],
    });
  });

  it("recovers a Search start after process loss only from its exact persisted approval binding", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_start_operation_binding";
    const ownerUserId = "isolated-search-start-operation-owner";
    const approvalId = "approval_search_start_operation_binding";
    const job = createStrategySearchJobApi(validCreateBody(), {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:start-operation-binding`,
    });
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "정확한 승인 결속으로 Search 시작 복구",
      steps: [{
        stepId: "start_search",
        toolId: "search.start",
        arguments: { jobId: job.id },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);
    const step = plan.steps[0]!;
    const toolIdempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, step);
    if (!toolIdempotencyKey) throw new Error("Search start idempotency key missing");

    await handleSearchStart({ jobId: job.id }, createToolContext({
      sessionId,
      userId: ownerUserId,
      userRole: "operator",
      approved: true,
      approvalId,
      toolIdempotencyKey,
    }));
    await waitForSearchJobExecution(job.id);
    expect(getSearchJob(job.id, { rootDir: searchRoot })?.status).toBe("completed");

    const ownershipAudit = fs.readFileSync(
      path.join(searchRoot, "execution-ownership-audit.jsonl"),
      "utf8",
    ).trim().split("\n").map((line) => JSON.parse(line) as {
      jobId: string;
      event: string;
      agentStartCorrelation?: Record<string, unknown>;
    }).filter((entry) => entry.jobId === job.id);
    const ownership = ownershipAudit.at(-1);
    expect(ownership?.event).toBe("released");
    expect(ownership?.agentStartCorrelation).toMatchObject({
      ownerUserId,
      sessionId,
      approvalId,
      requestFingerprint: expect.stringMatching(/^[a-f0-9]{64}$/),
    });
    expect(ownership?.agentStartCorrelation).not.toHaveProperty("toolIdempotencyKey");

    const inFlight = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!inFlight) throw new Error("in-flight approval receipt missing");
    expect(inFlight.stepCheckpoints ?? []).toEqual([]);
    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run",
      "tests/searchApprovalRecovery.test.ts",
      "--config",
      path.join(process.cwd(), "vitest.config.ts"),
      "--reporter=dot",
      "-t",
      "child recovers a Search start from its exact persisted approval binding",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        REXTORA_SEARCH_START_BINDING_CHILD: "1",
        REXTORA_SEARCH_START_BINDING_ROOT: root,
        REXTORA_SEARCH_START_BINDING_SESSION_ID: sessionId,
        REXTORA_SEARCH_START_BINDING_OWNER_ID: ownerUserId,
        REXTORA_SEARCH_START_BINDING_APPROVAL_ID: approvalId,
      },
    });
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);

    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: job.id,
      stepToolIds: ["search.start"],
    });
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
  }, 60_000);

  it("does not recover a one-step Search start when its persisted approval binding differs", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_start_foreign_binding";
    const ownerUserId = "isolated-search-start-binding-owner";
    const approvalId = "approval_search_start_binding_original";
    const job = createStrategySearchJobApi(validCreateBody(), {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:foreign-binding`,
    });
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "다른 승인 결속으로는 Search 복구 금지",
      steps: [{
        stepId: "start_search",
        toolId: "search.start",
        arguments: { jobId: job.id },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);
    const toolIdempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, plan.steps[0]!);
    if (!toolIdempotencyKey) throw new Error("Search start idempotency key missing");
    await handleSearchStart({ jobId: job.id }, createToolContext({
      sessionId,
      userId: ownerUserId,
      userRole: "operator",
      approved: true,
      approvalId,
      toolIdempotencyKey,
    }));
    await waitForSearchJobExecution(job.id);

    const auditPath = path.join(searchRoot, "execution-ownership-audit.jsonl");
    const events = fs.readFileSync(auditPath, "utf8").trim().split("\n").map((line) =>
      JSON.parse(line) as { jobId: string; agentStartCorrelation?: { approvalId?: string } },
    );
    const lastEventIndex = events.findLastIndex((event) => event.jobId === job.id);
    expect(lastEventIndex).toBeGreaterThanOrEqual(0);
    events[lastEventIndex]!.agentStartCorrelation!.approvalId = "approval_from_another_request";
    fs.writeFileSync(auditPath, `${events.map((event) => JSON.stringify(event)).join("\n")}\n`);

    const inFlight = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!inFlight) throw new Error("in-flight approval receipt missing");
    await reconcileUnknownReasoningApproval(sessionId, inFlight, ownerUserId, "operator");
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })?.inFlight).toBe(true);
    expect(getSearchJob(job.id, { rootDir: searchRoot })?.status).toBe("completed");
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
  }, 60_000);

  it("does not recover an approved create/start receipt for a different owner", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_foreign_recovery_owner";
    const ownerUserId = "isolated-search-actual-owner";
    const foreignOwnerUserId = "isolated-search-foreign-owner";
    const approvalId = "approval_search_foreign_recovery_owner";
    const createBody = validCreateBody();
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "소유자가 다른 검색 복구 차단",
      steps: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody },
          dependsOn: [],
          requiresApproval: true,
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
          requiresApproval: true,
        },
      ],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);
    const job = createStrategySearchJobApi(createBody, {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    });
    expect(hasSearchCreationReservation({
      ownerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    })).toBe(true);
    expect(hasSearchCreationReservation({
      ownerUserId: foreignOwnerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    })).toBe(false);
    const receiptBefore = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!receiptBefore) throw new Error("in-flight foreign-owner receipt fixture missing");

    await reconcileUnknownReasoningApproval(sessionId, receiptBefore, foreignOwnerUserId, "operator");

    expect(getSearchJob(job.id, { rootDir: searchRoot })).toMatchObject({
      id: job.id,
      ownerUserId,
      status: "queued",
    });
    expect(listSearchJobs({ rootDir: searchRoot }).map(({ id, ownerUserId: owner }) => ({ id, owner })))
      .toEqual([{ id: job.id, owner: ownerUserId }]);
    expect(executionRegistry.isSearchJobExecutionActive(job.id)).toBe(false);
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toEqual(receiptBefore);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "outcome_unknown",
      engineRefs: { searchJobId: null },
    });
  });

  it("reconciles a cached running start receipt against an interrupted persisted job", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_stale_start_receipt";
    const ownerUserId = "isolated-stale-start-owner";
    const approvalId = "approval_search_stale_start_receipt";
    const createBody = validCreateBody();
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "중단된 승인 탐색 복구",
      steps: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody },
          dependsOn: [],
          requiresApproval: true,
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
          requiresApproval: true,
        },
      ],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);

    const job = createStrategySearchJobApi(createBody, {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    });
    const storeOptions = { rootDir: searchRoot };
    const interruptedAtMs = Date.now();
    saveSearchPlan(job.id, markPlanInterrupted({
      ...createEmptySearchPlan({
        searchName: job.searchName,
        depthProfile: "fast",
        qualificationProfile: "balanced",
        qualifiedTarget: 1,
        candidateBudget: 1,
        stageBatchSize: 1,
        maxRuntimeMs: 3 * 60 * 60 * 1_000,
        spaces: [{ id: "default", labelKo: "기본" }],
      }),
      campaignStartedAtMs: interruptedAtMs - 60_000,
    }, interruptedAtMs, interruptedAtMs), storeOptions);
    markSearchJobRunning(job.id, storeOptions);
    updateSearchCheckpoint(job.id, buildPersistedCheckpoint({
      completedIterations: 0,
      nextIteration: 0,
      payload: createInitialRunnerPayload({
        prng: { algorithm: "mulberry32", seed: 101, state: 101 },
        jobStatus: "running",
      }),
      bestCandidate: null,
      bestPassedCandidate: null,
      updatedAt: new Date(interruptedAtMs - 60_000).toISOString(),
    }), storeOptions);
    markSearchJobInterrupted(job.id, storeOptions);

    const startStep = plan.steps[1]!;
    const idempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, startStep);
    if (!idempotencyKey) throw new Error("start idempotency key missing");
    const startArguments = { jobId: job.id };
    expect(claimToolIdempotency({
      toolId: "search.start",
      sessionId,
      idempotencyKey,
      arguments: startArguments,
    })).toEqual({ kind: "claimed" });
    writeToolIdempotency({
      toolId: "search.start",
      sessionId,
      idempotencyKey,
      arguments: startArguments,
      data: { jobId: job.id, status: "running", name: job.searchName },
    });

    const startSpy = vi.spyOn(executionRegistry, "startSearchJobExecution").mockImplementation((jobId, deps = {}) => {
      markSearchJobRunning(jobId, deps.storeOptions);
      return { jobId, accepted: true, ownerId: "isolated-test-worker" };
    });

    const receipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!receipt) throw new Error("in-flight receipt fixture missing");
    await reconcileUnknownReasoningApproval(sessionId, receipt, ownerUserId, "operator");

    const recovered = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(recovered).toMatchObject({ inFlight: false, ok: true, jobId: job.id });
    expect(startSpy).toHaveBeenCalledTimes(1);
    expect(getSearchJob(job.id, { rootDir: searchRoot })?.status).toBe("running");
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "monitoring",
      engineRefs: { searchJobId: job.id },
    });
  });

  it("recovers an actually started approved Search after process loss before receipt finalization", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_start_receipt_process_loss";
    const ownerUserId = "isolated-search-start-recovery-owner";
    const approvalId = "approval_search_start_receipt_process_loss";
    const createBody = validCreateBody();
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "프로세스 손실 후 동일 승인 탐색 복구",
      steps: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody },
          dependsOn: [],
          requiresApproval: true,
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
          requiresApproval: true,
        },
      ],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);
    const job = createStrategySearchJobApi(createBody, {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    });
    expect(job.status).toBe("queued");

    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const child = spawnSync(process.execPath, [
      vitestBin,
      "run",
      "tests/searchApprovalRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child exits after the approved Search is running but before approval finalization",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        REXTORA_SEARCH_APPROVAL_RECOVERY_CHILD: "1",
        REXTORA_SEARCH_APPROVAL_RECOVERY_ROOT: root,
        REXTORA_SEARCH_APPROVAL_RECOVERY_JOB_ID: job.id,
        REXTORA_SEARCH_APPROVAL_RECOVERY_SESSION_ID: sessionId,
        REXTORA_SEARCH_APPROVAL_RECOVERY_OWNER_ID: ownerUserId,
        REXTORA_SEARCH_APPROVAL_RECOVERY_APPROVAL_ID: approvalId,
      },
    });
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
    expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);

    resetSearchJobExecutionRegistryForTests();
    const interruptedReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(interruptedReceipt).toMatchObject({
      approvalId,
      sessionId,
      planId: plan.planId,
      inFlight: true,
      jobId: job.id,
      stepToolIds: ["search.create", "search.start"],
      stepCheckpoints: [
        { stepId: "create_search", toolId: "search.create", ok: true, data: { jobId: job.id } },
        { stepId: "start_search", toolId: "search.start", ok: true, data: { jobId: job.id, status: "running" } },
      ],
    });
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
    const afterCrash = getSearchJob(job.id, { rootDir: searchRoot });
    expect(["running", "completed"]).toContain(afterCrash?.status);

    if (afterCrash?.status === "running") {
      const ownerFile = path.join(searchRoot, "owners", `${job.id}.owner.json`);
      const lease = JSON.parse(fs.readFileSync(ownerFile, "utf8")) as { heartbeatAt: string };
      lease.heartbeatAt = new Date(Date.now() - 2 * 60_000).toISOString();
      fs.writeFileSync(ownerFile, JSON.stringify(lease, null, 2), "utf8");
    }

    const persistedReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!persistedReceipt) throw new Error("persisted in-flight receipt disappeared");
    await reconcileUnknownReasoningApproval(sessionId, persistedReceipt, ownerUserId, "operator");
    await waitForSearchJobExecution(job.id);

    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
    expect(listSearchTrials(job.id, { rootDir: searchRoot })).toHaveLength(1);
    expect(getSearchJob(job.id, { rootDir: searchRoot })).toMatchObject({
      id: job.id,
      ownerUserId,
      status: "completed",
      checkpoint: { completedIterations: 1 },
    });
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      approvalId,
      sessionId,
      planId: plan.planId,
      inFlight: false,
      ok: true,
      jobId: job.id,
      stepToolIds: ["search.create", "search.start"],
    });
    expect(readTaskLedger(sessionId).tasks).toHaveLength(1);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      engineRefs: { searchJobId: job.id },
      steps: [
        { stepId: "create_search", status: "completed", resultRef: job.id },
        { stepId: "start_search", status: "completed", resultRef: job.id },
      ],
    });
  }, 30_000);

  it("recovers the exact approved Search when the process exits after the creation reservation is durable", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_reservation_process_loss";
    const ownerUserId = "isolated-search-reservation-recovery-owner";
    const approvalId = "approval_search_reservation_process_loss";
    const createBody = validCreateBody();
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "승인된 Search 예약 저장 경계 복구",
      steps: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody },
          dependsOn: [],
          requiresApproval: true,
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
          requiresApproval: true,
        },
      ],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);

    const tracePath = path.join(root, "search-reservation-crash-trace.txt");
    const childInput = path.join(root, "search-reservation-crash-input.json");
    const childSpec = path.join(process.cwd(), "tests", `.search-reservation-crash-${process.pid}.test.ts`);
    fs.writeFileSync(childInput, JSON.stringify({
      planStep: plan.steps[0],
      sessionId,
      approvalId,
      ownerUserId,
      tracePath,
    }), { mode: 0o600 });
    fs.writeFileSync(childSpec, `
      import fs from "node:fs";
      import { it } from "vitest";
      import { executeApprovedToolPlan } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/agent/v2/reasoning/reasoningExecution.ts"))};
      it("exits after the approval-bound Search reservation is fsynced", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_SEARCH_RESERVATION_CRASH_INPUT!, "utf8"));
        const open = fs.openSync.bind(fs);
        let reservationFd: number | null = null;
        fs.openSync = ((file: fs.PathLike, ...args: Parameters<typeof fs.openSync> extends [unknown, ...infer Rest] ? Rest : never) => {
          const fd = open(file as never, ...args as never[]);
          if (String(file).includes("agent-search-idempotency") && String(file).endsWith(".json")) reservationFd = fd;
          return fd;
        }) as typeof fs.openSync;
        const sync = fs.fsyncSync.bind(fs);
        fs.fsyncSync = ((fd: number) => {
          sync(fd);
          if (fd === reservationFd) {
            fs.appendFileSync(input.tracePath, "reservation-fsynced\\n");
            process.reallyExit(86);
          }
        }) as typeof fs.fsyncSync;
        await executeApprovedToolPlan({
          plan: [{ ...input.planStep, executionOrder: 1, purpose: "create", expectedResult: "job", onFailure: "abort", status: "pending" }],
          sessionId: input.sessionId,
          approvalId: input.approvalId,
          userId: input.ownerUserId,
          userRole: "operator",
        });
        throw new Error("Expected process loss at the reservation fsync boundary.");
      });
    `);
    try {
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run", childSpec, "--config", path.join(process.cwd(), "vitest.config.ts"), "--reporter=dot",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: {
          ...process.env,
          REXTORA_SEARCH_RESERVATION_CRASH_INPUT: childInput,
        },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).not.toBe(0);
      expect(fs.readFileSync(tracePath, "utf8")).toContain("reservation-fsynced");
    } finally {
      if (fs.existsSync(childSpec)) fs.unlinkSync(childSpec);
    }

    const approvalReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(approvalReceipt).toMatchObject({ inFlight: true, planId: plan.planId });
    expect(findSearchJobByCreationIdempotencyKey({
      ownerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    })).toBeNull();
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(0);

    await reconcileUnknownReasoningApproval(sessionId, approvalReceipt!, ownerUserId, "operator");
    const recovered = findSearchJobByCreationIdempotencyKey({
      ownerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    });
    expect(recovered).toMatchObject({ ownerUserId });
    await waitForSearchJobExecution(recovered!.id);
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
    expect(getSearchJob(recovered!.id, { rootDir: searchRoot })?.ownerUserId).toBe(ownerUserId);
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: recovered!.id,
      stepToolIds: ["search.create", "search.start"],
    });
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      engineRefs: { searchJobId: recovered!.id },
      steps: [
        { stepId: "create_search", status: "completed", resultRef: recovered!.id },
        { stepId: "start_search", status: "completed", resultRef: recovered!.id },
      ],
    });
  }, 60_000);

  it.each(["job", "execution"] as const)(
    "repairs a reserved Search job whose process exited after the %s record but before its plan sidecar",
    async (crashAt) => {
    const searchRoot = setupIsolatedStores();
    const sessionId = `agent_search_job_sidecar_process_loss_${crashAt}`;
    const ownerUserId = "isolated-search-job-sidecar-owner";
    const approvalId = `approval_search_job_sidecar_process_loss_${crashAt}`;
    const createBody = {
      ...validCreateBody(),
      operatorPlan: {
        depthProfile: "fast",
        qualificationProfile: "balanced",
        qualifiedTarget: 1,
        stopWhenQualifiedTarget: true,
        candidateBudget: 1,
        maxExperiments: 1,
        stageBatchSize: 1,
        maxRuntimeMs: 60_000,
        minScore: null,
        searchName: "Search sidecar crash recovery",
      },
    };
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "Search 작업과 실행 부가자료의 프로세스 종료 경계 복구",
      steps: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody },
          dependsOn: [],
          requiresApproval: true,
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
          requiresApproval: true,
        },
      ],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, "plan:" + plan.planId);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);

    const tracePath = path.join(root, "search-job-sidecar-crash-trace.txt");
    const childInput = path.join(root, "search-job-sidecar-crash-input.json");
    fs.writeFileSync(childInput, JSON.stringify({
      root,
      planStep: plan.steps[0],
      sessionId,
      approvalId,
      ownerUserId,
      tracePath,
      crashAt,
    }), { mode: 0o600 });
    const child = spawnSync(process.execPath, [
      path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
      "run",
      "tests/searchApprovalRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "child exits after the durable Search job record and jobs directory sync",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 60_000,
      env: {
        ...process.env,
        NODE_ENV: "test",
        VITEST: "true",
        REXTORA_SEARCH_JOB_SIDECAR_CHILD: "1",
        REXTORA_SEARCH_JOB_SIDECAR_CRASH_INPUT: childInput,
      },
    });
    expect(child.status, child.stdout + "\n" + child.stderr).not.toBe(0);
    expect(fs.existsSync(tracePath), child.stdout + "\n" + child.stderr).toBe(true);
    expect(fs.readFileSync(tracePath, "utf8")).toContain("job-directory-fsynced");

    const interrupted = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(interrupted).toMatchObject({ inFlight: true, planId: plan.planId });
    const reservedJob = findSearchJobByCreationIdempotencyKey({
      ownerUserId,
      idempotencyKey: sessionId + ":" + approvalId + ":search.create",
    });
    expect(reservedJob).toMatchObject({ ownerUserId });
    expect(getSearchJob(reservedJob!.id, { rootDir: searchRoot })).toMatchObject({
      id: reservedJob!.id,
      ownerUserId,
      status: "queued",
    });
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(crashAt === "job" ? 0 : 1);
    expect(fs.readdirSync(path.join(searchRoot, "jobs")).filter((name) => name.endsWith(".execution.json")))
      .toHaveLength(crashAt === "job" ? 0 : 1);
    expect(fs.readdirSync(path.join(searchRoot, "jobs")).filter((name) => name.endsWith(".plan.json")))
      .toHaveLength(0);

    const persistedConfig = getSearchJob(reservedJob!.id, { rootDir: searchRoot })!.config;
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: searchRoot },
      preloadedCandlesByKey: Object.fromEntries(persistedConfig.evaluationWindows.map((window) => [
        `${persistedConfig.symbols[0]}|${window.id}`,
        generateSyntheticCandlesForRange(window.fromOpenTime, window.toOpenTime, INTERVAL_MS),
      ])),
    });

    await reconcileUnknownReasoningApproval(sessionId, interrupted!, ownerUserId, "operator");
    await waitForSearchJobExecution(reservedJob!.id);
    const recoveredJob = getSearchJob(reservedJob!.id, { rootDir: searchRoot });
    const recoveredReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    const recoveredTask = readTaskLedger(sessionId).tasks[0];
    expect(listSearchJobs({ rootDir: searchRoot }), JSON.stringify({
      jobStatus: recoveredJob?.status,
      jobFailure: recoveredJob?.failureMessage,
      receiptInFlight: recoveredReceipt?.inFlight,
      receiptOk: recoveredReceipt?.ok,
      taskState: recoveredTask?.state,
      steps: recoveredTask?.steps.map((step) => ({ id: step.stepId, status: step.status })),
      executionProfileRepaired: Boolean(getJobExecutionProfile(reservedJob!.id, { rootDir: searchRoot })),
      searchPlanRepaired: Boolean(getSearchPlan(reservedJob!.id, { rootDir: searchRoot })),
    })).toHaveLength(1);
    expect(recoveredJob, JSON.stringify(recoveredJob)).toMatchObject({ status: "completed" });
    expect(recoveredReceipt).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: reservedJob!.id,
      stepToolIds: ["search.create", "search.start"],
    });
    expect(recoveredTask).toMatchObject({
      engineRefs: { searchJobId: reservedJob!.id },
      steps: [
        { stepId: "create_search", status: "completed", resultRef: reservedJob!.id },
        { stepId: "start_search", status: "completed", resultRef: reservedJob!.id },
      ],
    });
    },
    60_000,
  );

  it("keeps the Search task ledger consistent if the process exits after terminal approval receipt persistence", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_terminal_receipt_process_loss";
    const ownerUserId = "isolated-search-terminal-receipt-owner";
    const approvalId = "approval_search_terminal_receipt_process_loss";
    const createBody = validCreateBody();
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "완료 영수증과 Search 작업 장부의 원자성 확인",
      steps: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody },
          dependsOn: [],
          requiresApproval: true,
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
          requiresApproval: true,
        },
      ],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);
    const job = createStrategySearchJobApi(createBody, {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:${approvalId}:search.create`,
    });
    startStrategySearchJobApi(job.id);
    await waitForSearchJobExecution(job.id);
    expect(getSearchJob(job.id, { rootDir: searchRoot })?.status).toBe("completed");

    const receiptPath = path.join(process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR!, `${sessionId}__${approvalId}.json`);
    const tracePath = path.join(root, "terminal-receipt-crash-trace.txt");
    const childInput = path.join(root, "terminal-receipt-crash-input.json");
    const childSpec = path.join(process.cwd(), "tests", `.terminal-receipt-crash-${process.pid}.test.ts`);
    fs.writeFileSync(childInput, JSON.stringify({ sessionId, ownerUserId, approvalId, receiptPath, tracePath }), {
      mode: 0o600,
    });
    fs.writeFileSync(childSpec, `
      import fs from "node:fs";
      import { it } from "vitest";
      import { reconcileUnknownReasoningApproval } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge.ts"))};
      import { readApprovalExecutionReceipt } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/agent/v2/approval/approvalExecutionStore.ts"))};
      it("exits after the terminal approval receipt rename", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_SEARCH_TERMINAL_CRASH_INPUT!, "utf8"));
        const rename = fs.renameSync.bind(fs);
        fs.renameSync = ((source: fs.PathLike, target: fs.PathLike) => {
          const result = rename(source as never, target as never);
          if (String(target) === input.receiptPath) {
            const receipt = JSON.parse(fs.readFileSync(input.receiptPath, "utf8"));
            if (receipt.inFlight === false && receipt.jobId) {
              fs.appendFileSync(input.tracePath, "terminal-receipt-persisted\\n");
              process.reallyExit(87);
            }
          }
          return result;
        }) as typeof fs.renameSync;
        const receipt = readApprovalExecutionReceipt({ sessionId: input.sessionId, approvalId: input.approvalId });
        if (!receipt) throw new Error("In-flight approval receipt is missing.");
        await reconcileUnknownReasoningApproval(input.sessionId, receipt, input.ownerUserId, "operator");
        throw new Error("Expected process loss after terminal receipt persistence.");
      });
    `);
    try {
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run", childSpec, "--config", path.join(process.cwd(), "vitest.config.ts"), "--reporter=dot",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, REXTORA_SEARCH_TERMINAL_CRASH_INPUT: childInput },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).not.toBe(0);
      expect(fs.readFileSync(tracePath, "utf8")).toContain("terminal-receipt-persisted");
    } finally {
      if (fs.existsSync(childSpec)) fs.unlinkSync(childSpec);
    }

    const terminalReceipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    expect(terminalReceipt).toMatchObject({ inFlight: false, ok: true, jobId: job.id });
    await reconcileUnknownReasoningApproval(sessionId, terminalReceipt!, ownerUserId, "operator");
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "analyzing",
      engineRefs: { searchJobId: job.id },
      steps: [
        { stepId: "create_search", status: "completed", resultRef: job.id },
        { stepId: "start_search", status: "completed", resultRef: job.id },
      ],
    });
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
  }, 60_000);

  it.each([
    { toolId: "search.pause", terminalStatuses: ["pause_requested", "paused"] },
    { toolId: "search.cancel", terminalStatuses: ["cancel_requested", "cancelling", "cancelled"] },
  ])("recovers an approved $toolId after its Search state persisted before receipt finalization", async ({ toolId, terminalStatuses }) => {
    const searchRoot = setupIsolatedStores();
    const sessionId = `agent_${toolId.replace(".", "_")}_process_loss`;
    const ownerUserId = "isolated-search-control-recovery-owner";
    const approvalId = `approval_${toolId.replace(".", "_")}_process_loss`;
    const job = createStrategySearchJobApi(validCreateBody(), {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:create`,
    });
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: `프로세스 손실 후 승인된 ${toolId} 재조정`,
      steps: [{
        stepId: "control_search",
        toolId,
        arguments: { jobId: job.id },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);
    const step = plan.steps[0]!;
    const idempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, step);
    if (!idempotencyKey) throw new Error("Search control idempotency key missing");
    expect(claimToolIdempotency({
      toolId,
      sessionId,
      idempotencyKey,
      arguments: { jobId: job.id },
    })).toEqual({ kind: "claimed" });

    // Simulate hard process loss after the authoritative Search transition,
    // while both durable approval and tool receipts are still in flight.
    if (toolId === "search.pause") {
      pauseStrategySearchJobApi(job.id, { rootDir: searchRoot });
    } else {
      cancelStrategySearchJobApi(job.id, { rootDir: searchRoot });
    }
    const persistedState = getSearchJob(job.id, { rootDir: searchRoot })?.status;
    expect(terminalStatuses).toContain(persistedState);

    const receipt = readApprovalExecutionReceipt({ sessionId, approvalId });
    if (!receipt) throw new Error("in-flight Search control approval receipt missing");
    const childInput = path.join(root, `search-control-recovery-input-${process.pid}.json`);
    const childSpec = path.join(process.cwd(), "tests", `.search-control-recovery-child-${process.pid}.test.ts`);
    fs.writeFileSync(childInput, JSON.stringify({ sessionId, approvalId, ownerUserId }), { mode: 0o600 });
    fs.writeFileSync(childSpec, `
      import fs from "node:fs";
      import { it, expect } from "vitest";
      import { reconcileUnknownReasoningApproval } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge.ts"))};
      import { readApprovalExecutionReceipt } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/agent/v2/approval/approvalExecutionStore.ts"))};
      it("reconciles the persisted approved Search control in a fresh process", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_SEARCH_CONTROL_RECOVERY_INPUT!, "utf8"));
        const receipt = readApprovalExecutionReceipt({ sessionId: input.sessionId, approvalId: input.approvalId });
        if (!receipt) throw new Error("in-flight Search control receipt missing in fresh process");
        await reconcileUnknownReasoningApproval(input.sessionId, receipt, input.ownerUserId, "operator");
        expect(readApprovalExecutionReceipt({ sessionId: input.sessionId, approvalId: input.approvalId }))
          .toMatchObject({ inFlight: false, ok: true });
      });
    `);
    try {
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run", childSpec, "--config", path.join(process.cwd(), "vitest.config.ts"), "--reporter=dot",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, REXTORA_SEARCH_CONTROL_RECOVERY_INPUT: childInput },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
    } finally {
      if (fs.existsSync(childSpec)) fs.unlinkSync(childSpec);
      if (fs.existsSync(childInput)) fs.unlinkSync(childInput);
    }

    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      approvalId,
      sessionId,
      inFlight: false,
      ok: true,
      jobId: job.id,
      stepToolIds: [toolId],
      stepCheckpoints: [{ stepId: step.stepId, toolId, ok: true, data: { jobId: job.id, status: persistedState } }],
    });
    expect(getSearchJob(job.id, { rootDir: searchRoot })?.status).toBe(persistedState);
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      engineRefs: { searchJobId: job.id },
      steps: [{ stepId: step.stepId, toolId, status: "completed", resultRef: job.id }],
    });
    expect(listSearchJobs({ rootDir: searchRoot })).toHaveLength(1);
  }, 60_000);

  it.each(["search.pause", "search.cancel"] as const)("does not recover %s for a different owner", async (toolId) => {
    const searchRoot = setupIsolatedStores();
    const job = createStrategySearchJobApi(validCreateBody(), {
      rootDir: searchRoot,
      ownerUserId: "authoritative-owner",
      idempotencyKey: `owner-check:${toolId}`,
    });
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    if (toolId === "search.pause") pauseStrategySearchJobApi(job.id, { rootDir: searchRoot });
    else if (toolId === "search.cancel") cancelStrategySearchJobApi(job.id, { rootDir: searchRoot });
    const before = getSearchJob(job.id, { rootDir: searchRoot })?.status;
    const recovery = getToolById(toolId)?.recoverInFlight;
    expect(recovery).toBeTypeOf("function");
    await expect(recovery!({ jobId: job.id }, createToolContext({
      sessionId: "foreign-session",
      userId: "different-owner",
      userRole: "user",
      approved: true,
    }))).rejects.toThrow("SEARCH_JOB_ACCESS_DENIED");
    expect(getSearchJob(job.id, { rootDir: searchRoot })?.status).toBe(before);
  });

  it("reconciles a one-step Search start checkpoint in a fresh process without repeating the start", async () => {
    const searchRoot = setupIsolatedStores();
    const sessionId = "agent_search_start_only_process_loss";
    const ownerUserId = "isolated-search-start-only-owner";
    const approvalId = "approval_search_start_only_process_loss";
    const job = createStrategySearchJobApi(validCreateBody(), {
      rootDir: searchRoot,
      ownerUserId,
      idempotencyKey: `${sessionId}:create`,
    });
    markSearchJobRunning(job.id, { rootDir: searchRoot });
    const plan = approvePlanV2(createPlanV2({
      sessionId,
      goal: "프로세스 손실 후 승인된 Search 시작 복구",
      steps: [{
        stepId: "start_search",
        toolId: "search.start",
        arguments: { jobId: job.id },
        dependsOn: [],
        requiresApproval: true,
      }],
    }), approvalId);
    savePlanV2(plan);
    createTaskFromPlan(plan, `plan:${plan.planId}`);
    expect(claimApprovalExecution({ approvalId, sessionId, planId: plan.planId }).claimed).toBe(true);
    const step = plan.steps[0]!;
    const idempotencyKey = approvalStepIdempotencyKey({ sessionId, approvalId }, step);
    if (!idempotencyKey) throw new Error("Search start idempotency key missing");
    expect(claimToolIdempotency({
      toolId: "search.start",
      sessionId,
      idempotencyKey,
      arguments: { jobId: job.id },
    })).toEqual({ kind: "claimed" });
    recordApprovalExecutionStep({
      approvalId,
      sessionId,
      planId: plan.planId,
      stepId: step.stepId,
      toolId: step.toolId,
      result: okResult(step.toolId, { jobId: job.id, status: "running" }, {
        durationMs: 1,
        approved: true,
        requiresApproval: true,
        category: "search",
        executionMode: "write",
        sessionId,
      }),
    });

    const childInput = path.join(root, `search-start-recovery-input-${process.pid}.json`);
    const childSpec = path.join(process.cwd(), "tests", `.search-start-recovery-child-${process.pid}.test.ts`);
    fs.writeFileSync(childInput, JSON.stringify({ sessionId, approvalId, ownerUserId, jobId: job.id }), { mode: 0o600 });
    fs.writeFileSync(childSpec, `
      import fs from "node:fs";
      import { it, expect, vi } from "vitest";
      import * as executionRegistry from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/strategySearch/jobExecutionRegistry.ts"))};
      import { reconcileUnknownReasoningApproval } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge.ts"))};
      import { readApprovalExecutionReceipt } from ${JSON.stringify(path.join(process.cwd(), "src/lib/rextora/agent/v2/approval/approvalExecutionStore.ts"))};
      it("recovers only through the existing Search start service", async () => {
        const input = JSON.parse(fs.readFileSync(process.env.REXTORA_SEARCH_START_RECOVERY_INPUT!, "utf8"));
        const start = vi.spyOn(executionRegistry, "startSearchJobExecution").mockReturnValue({
          jobId: input.jobId, accepted: true, ownerId: "isolated-recovery-worker",
        });
        const receipt = readApprovalExecutionReceipt({ sessionId: input.sessionId, approvalId: input.approvalId });
        if (!receipt) throw new Error("in-flight Search start receipt missing in fresh process");
        await reconcileUnknownReasoningApproval(input.sessionId, receipt, input.ownerUserId, "operator");
        expect(start).not.toHaveBeenCalled();
        expect(readApprovalExecutionReceipt({ sessionId: input.sessionId, approvalId: input.approvalId }))
          .toMatchObject({ inFlight: false, ok: true, jobId: input.jobId });
      });
    `);
    try {
      const child = spawnSync(process.execPath, [
        path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs"),
        "run", childSpec, "--config", path.join(process.cwd(), "vitest.config.ts"), "--reporter=dot",
      ], {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 60_000,
        env: { ...process.env, REXTORA_SEARCH_START_RECOVERY_INPUT: childInput },
      });
      expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
    } finally {
      if (fs.existsSync(childSpec)) fs.unlinkSync(childSpec);
      if (fs.existsSync(childInput)) fs.unlinkSync(childInput);
    }

    expect(getSearchJob(job.id, { rootDir: searchRoot })?.status).toBe("running");
    expect(readApprovalExecutionReceipt({ sessionId, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: job.id,
      stepCheckpoints: [{ stepId: step.stepId, toolId: step.toolId, ok: true, data: { jobId: job.id, status: "running" } }],
    });
    expect(readTaskLedger(sessionId).tasks[0]).toMatchObject({
      state: "monitoring",
      engineRefs: { searchJobId: job.id },
      steps: [{ stepId: step.stepId, toolId: step.toolId, status: "completed", resultRef: job.id }],
    });
  }, 60_000);
});
