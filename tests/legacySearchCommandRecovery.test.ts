import crypto from "node:crypto";
import { spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  createStrategySearchJobApi,
  resetSearchJobExecutionRegistryForTests,
  setDefaultSearchJobExecutionDepsForTests,
  setStrategySearchApiStoreOptionsForTests,
  waitForSearchJobExecution,
} from "../src/lib/rextora/strategySearch";
import { findSearchJobByCreationIdempotencyKey } from "../src/lib/rextora/strategySearch/jobApiService";
import { getSearchJob, listSearchJobs, listSearchTrials } from "../src/lib/rextora/strategySearch/jobStore";
import { getSearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";
import { generateSyntheticCandlesForRange } from "../src/lib/rextora/data/ohlcvTypes";
import { createTypedCommand, markApproved } from "../src/lib/rextora/agent/typedCommand";
import { executeApprovedCommand } from "../src/lib/rextora/agent/commandExecutor";
import { handleSearchCreate, handleSearchStart } from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { getCommand, saveCommand } from "../src/lib/rextora/agent/commandStore";
import { createStrategy } from "../src/lib/rextora/strategy/strategyStore";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";
import { loadStrategyResearchBasis } from "../src/lib/rextora/strategySearch/strategyResearchBasis";
import {
  claimApprovalExecution,
  readApprovalExecutionReceipt,
} from "../src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import {
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../components/rextora/strategySearch/formDefaults";

const FROM = Date.UTC(2024, 0, 1);
const TO = Date.UTC(2024, 0, 3);
const INTERVAL_MS = 15 * 60 * 1000;
const ENV_KEYS = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
  "REXTORA_AGENT_COMMANDS_DIR",
  "REXTORA_AGENT_APPROVAL_RECEIPTS_DIR",
  "REXTORA_AGENT_SESSIONS_DIR",
  "REXTORA_AGENT_TASKS_DIR",
  "REXTORA_AGENT_PLANS_DIR",
  "REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR",
  "REXTORA_AGENT_TOOL_AUDIT_DIR",
] as const;

type SavedEnvironment = Partial<Record<(typeof ENV_KEYS)[number], string>>;

function commandCreationKey(command: ReturnType<typeof createTypedCommand>, ownerUserId: string): string {
  const binding = `${ownerUserId.trim()}\0${command.idempotencyKey}\0${command.requestHash}`;
  return `agent-command-search:${crypto.createHash("sha256").update(binding).digest("hex")}`;
}

function evaluatorForFixture() {
  return async (input: { candidate: { candidateId: string; paramsHash: string } }) => ({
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
      passed: false,
      requiredWindowCount: 1,
      passedRequiredWindowCount: 0,
      failedRequiredWindowCount: 1,
      issues: [{ code: "FIXTURE_ONLY", message: "No market execution in recovery test." }],
    },
    baseScore: {
      finalScore: 0,
      breakdown: {
        returnReward: 0,
        mddPenalty: 0,
        profitFactorReward: 0,
        winRateReward: 0,
        tradeAdequacy: 0,
        negativeMonthPenalty: 0,
        consistency: 0,
        weightedReturn: 0,
        weightedMdd: 0,
        weightedProfitFactor: 0,
        weightedWinRate: 0,
        weightedTradeAdequacy: 0,
        weightedNegativeMonth: 0,
        weightedConsistency: 0,
      },
      weights: {
        returnWeight: 1,
        mddWeight: 0.5,
        profitFactorWeight: 0.25,
        winRateWeight: 0.25,
        tradeAdequacyWeight: 0.25,
        negativeMonthWeight: 0.1,
        consistencyWeight: 0.1,
      },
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
      baseScore: 0,
      samples: [],
    },
    finalPassed: false,
    startedAt: "2024-01-01T00:00:00.000Z",
    completedAt: "2024-01-01T00:00:01.000Z",
    durationMs: 1,
  } as never);
}

describe("legacy Search command process-loss recovery", () => {
  let root = "";
  let priorEnv: SavedEnvironment = {};
  const owner = { userId: "legacy-search-recovery-owner", role: "operator" as const };

  beforeEach(() => {
    if (process.env.REXTORA_LEGACY_SEARCH_RECOVERY_WORKER === "1") return;
    root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-legacy-search-recovery-"));
    priorEnv = Object.fromEntries(ENV_KEYS.flatMap((key) =>
      process.env[key] == null ? [] : [[key, process.env[key]!]],
    )) as SavedEnvironment;
    process.env.REXTORA_DATA_DIR = root;
    process.env.REXTORA_STRATEGIES_DIR = path.join(root, "strategies");
    process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(root, "strategy-search");
    process.env.REXTORA_AGENT_COMMANDS_DIR = path.join(root, "commands");
    process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = path.join(root, "approval-receipts");
    process.env.REXTORA_AGENT_SESSIONS_DIR = path.join(root, "agent-sessions");
    process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "agent-tasks");
    process.env.REXTORA_AGENT_PLANS_DIR = path.join(root, "agent-plans");
    process.env.REXTORA_AGENT_TOOL_IDEMPOTENCY_DIR = path.join(root, "tool-idempotency");
    process.env.REXTORA_AGENT_TOOL_AUDIT_DIR = path.join(root, "tool-audit");
    setStrategySearchApiStoreOptionsForTests({ rootDir: path.join(root, "strategy-search") });
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: path.join(root, "strategy-search") },
      preloadedCandlesByKey: {
        "BTCUSDT|full": generateSyntheticCandlesForRange(FROM, TO, INTERVAL_MS),
      },
      evaluate: evaluatorForFixture(),
    });
    resetSearchJobExecutionRegistryForTests();
  });

  afterEach(() => {
    if (process.env.REXTORA_LEGACY_SEARCH_RECOVERY_WORKER === "1") return;
    resetSearchJobExecutionRegistryForTests();
    setDefaultSearchJobExecutionDepsForTests(null);
    setStrategySearchApiStoreOptionsForTests(null);
    if (root) fs.rmSync(root, { recursive: true, force: true });
    for (const key of ENV_KEYS) {
      const prior = priorEnv[key];
      if (prior == null) delete process.env[key];
      else process.env[key] = prior;
    }
    priorEnv = {};
    root = "";
  });

  it("recovers the same owner-bound Search after process loss before command jobId persistence", async () => {
    const form = createDefaultOperatorFormState();
    form.symbol = "BTCUSDT";
    form.timeframe = "15m";
    form.periodPreset = "custom";
    form.availableFromDate = "2024-01-01";
    form.availableToDate = "2024-01-02";
    form.depthProfile = "fast";
    form.candidateBudgetOverride = "1";
    form.maxExperimentsOverride = "1";
    form.maxRuntimeMinutesOverride = "1";
    const sourceStrategy = createStrategy({
      name: "Canonical source recovery fixture",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      definition: defaultDefinition({
        strategyId: "legacy-recovery-source-fixture",
        strategyName: "Canonical source recovery fixture",
        strategyType: "condition_builder",
        timeframe: "1h",
        symbols: ["ETHUSDT", "SOLUSDT"],
      }),
    });
    const sourceBasis = loadStrategyResearchBasis(sourceStrategy.id, owner);
    const createBody = {
      ...operatorFormToCreateBody(form),
      researchBasis: {
        source: "strategy",
        strategyId: sourceBasis.strategyId,
        strategyHash: sourceBasis.strategyHash,
        paramsHash: sourceBasis.paramsHash,
      },
    };
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody },
    });
    const runningCommand = { ...markApproved(command), executionStatus: "running" as const };
    saveCommand(runningCommand, owner.userId);

    const creationKey = commandCreationKey(command, owner.userId);
    const job = createStrategySearchJobApi(createBody, {
      ownerUserId: owner.userId,
      idempotencyKey: creationKey,
      strategyResearchBasis: sourceBasis,
    });
    expect(job.status).toBe("queued");
    expect(job.ownerUserId).toBe(owner.userId);
    expect(listSearchJobs({ rootDir: path.join(root, "strategy-search") })).toHaveLength(1);

    const approvalId = `cmdexec_${crypto.createHash("sha256")
      .update(`${owner.userId}\0${command.idempotencyKey}`)
      .digest("hex")}`;
    expect(claimApprovalExecution({ approvalId, sessionId: null, planId: null }).claimed).toBe(true);
    expect(readApprovalExecutionReceipt({ sessionId: null, approvalId })).toMatchObject({
      approvalId,
      inFlight: true,
      jobId: null,
    });

    const creationLookup = findSearchJobByCreationIdempotencyKey({
      ownerUserId: owner.userId,
      idempotencyKey: creationKey,
    });
    expect(creationLookup).toMatchObject({ id: job.id, ownerUserId: owner.userId });

    // Recover from the persisted command and receipt in a fresh OS process;
    // process-local registries and injected dependencies do not cross restart.
    resetSearchJobExecutionRegistryForTests();
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const child = spawnSync(
      process.execPath,
      [vitestBin, "run", "tests/legacySearchCommandRecovery.test.ts", "--maxWorkers=1", "--no-file-parallelism", "-t", "worker process recovers persisted Search command"],
      {
        cwd: process.cwd(),
        encoding: "utf8",
        timeout: 120_000,
        env: {
          ...process.env,
          REXTORA_LEGACY_SEARCH_RECOVERY_WORKER: "1",
          REXTORA_LEGACY_SEARCH_RECOVERY_COMMAND_ID: command.commandId,
          REXTORA_LEGACY_SEARCH_RECOVERY_OWNER_ID: owner.userId,
        },
      },
    );
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(0);
    const completed = getSearchJob(job.id, { rootDir: path.join(root, "strategy-search") });
    expect(completed, `Search fixture failed: ${completed?.failureMessage ?? "no failure message"}`)
      .toMatchObject({ id: job.id, ownerUserId: owner.userId, status: "completed" });
    expect(listSearchTrials(job.id, { rootDir: path.join(root, "strategy-search") })).toHaveLength(1);
    expect(getCommand(command.commandId, owner.userId), `${child.stdout}\n${child.stderr}`).toMatchObject({
      executionStatus: "succeeded",
      jobId: job.id,
      resultReference: `job:${job.id}`,
    });
    expect(readApprovalExecutionReceipt({ sessionId: null, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: job.id,
      stepToolIds: ["create_strategy_search_job"],
    });
    expect(listSearchJobs({ rootDir: path.join(root, "strategy-search") })).toHaveLength(1);
    expect(getSearchPlan(job.id, { rootDir: path.join(root, "strategy-search") })?.strategyResearchBasis)
      .toMatchObject({
        source: "strategy",
        strategyId: sourceStrategy.id,
        strategyHash: sourceBasis.strategyHash,
        paramsHash: sourceBasis.paramsHash,
        sourceOwnerUserId: owner.userId,
        strategyType: "condition_builder",
        timeframe: "1h",
        symbols: ["ETHUSDT", "SOLUSDT"],
      });

    const exactReplay = await executeApprovedCommand(runningCommand, owner);
    expect(exactReplay.alreadyExecuted).toBe(true);
    expect(exactReplay.command.jobId).toBe(job.id);
    expect(listSearchJobs({ rootDir: path.join(root, "strategy-search") })).toHaveLength(1);
    expect(listSearchTrials(job.id, { rootDir: path.join(root, "strategy-search") })).toHaveLength(1);
  }, 15_000);

  it("worker process recovers persisted Search command", async () => {
    if (process.env.REXTORA_LEGACY_SEARCH_RECOVERY_WORKER !== "1") return;
    const commandId = process.env.REXTORA_LEGACY_SEARCH_RECOVERY_COMMAND_ID;
    const ownerUserId = process.env.REXTORA_LEGACY_SEARCH_RECOVERY_OWNER_ID;
    if (!commandId || !ownerUserId) throw new Error("Search recovery worker identity is missing.");

    const storeRoot = process.env.REXTORA_STRATEGY_SEARCH_DIR;
    if (!storeRoot) throw new Error("Search recovery worker store root is missing.");
    setStrategySearchApiStoreOptionsForTests({ rootDir: storeRoot });
    setDefaultSearchJobExecutionDepsForTests({
      storeOptions: { rootDir: storeRoot },
      preloadedCandlesByKey: {
        "BTCUSDT|full": generateSyntheticCandlesForRange(FROM, TO, INTERVAL_MS),
      },
      evaluate: evaluatorForFixture(),
    });
    resetSearchJobExecutionRegistryForTests();

    const command = getCommand(commandId, ownerUserId);
    if (!command) throw new Error("Persisted Search command was not available after restart.");
    const recovered = await executeApprovedCommand(command, { userId: ownerUserId, role: "operator" });
    if (!recovered.command.jobId) throw new Error("Recovered command did not retain its Search job identity.");
    await waitForSearchJobExecution(recovered.command.jobId);
    const completed = getSearchJob(recovered.command.jobId, { rootDir: storeRoot });
    if (completed?.status !== "completed") {
      throw new Error(`Recovered Search did not complete: ${completed?.status ?? "missing"}`);
    }
  });

  it("worker terminates after approval receipt claim and before running-command persistence", async () => {
    if (process.env.REXTORA_LEGACY_SEARCH_RECOVERY_TERMINATE_WORKER !== "1") return;
    const commandId = process.env.REXTORA_LEGACY_SEARCH_RECOVERY_COMMAND_ID;
    const ownerUserId = process.env.REXTORA_LEGACY_SEARCH_RECOVERY_OWNER_ID;
    if (!commandId || !ownerUserId) throw new Error("Search claim-loss worker identity is missing.");
    const command = getCommand(commandId, ownerUserId);
    if (!command) throw new Error("Persisted approved Search command was not available.");
    const commandFile = path.join(process.env.REXTORA_AGENT_COMMANDS_DIR!, `${commandId}.json`);
    const originalRename = fs.renameSync.bind(fs);
    const renameSpy = vi.spyOn(fs, "renameSync").mockImplementation((oldPath, newPath) => {
      if (String(newPath) === commandFile) {
        const pending = JSON.parse(fs.readFileSync(String(oldPath), "utf8")) as {
          approvalStatus?: string;
          executionStatus?: string;
        };
        const approvalId = `cmdexec_${crypto.createHash("sha256")
          .update(`${ownerUserId}\0${command.idempotencyKey}`)
          .digest("hex")}`;
        const receipt = readApprovalExecutionReceipt({ sessionId: null, approvalId });
        if (pending.approvalStatus === "approved" && pending.executionStatus === "running" &&
            receipt?.inFlight === true && receipt.jobId === null) {
          process.reallyExit(86);
        }
      }
      return originalRename(oldPath, newPath);
    });

    await executeApprovedCommand(command, { userId: ownerUserId, role: "operator" });
    renameSpy.mockRestore();
    throw new Error("Worker unexpectedly returned instead of simulating process loss.");
  });

  it("recovers an exact approved Search when process loss follows receipt claim before job creation", async () => {
    const form = createDefaultOperatorFormState();
    form.symbol = "BTCUSDT";
    form.timeframe = "15m";
    form.periodPreset = "custom";
    form.availableFromDate = "2024-01-01";
    form.availableToDate = "2024-01-02";
    form.depthProfile = "fast";
    form.candidateBudgetOverride = "1";
    form.maxExperimentsOverride = "1";
    form.maxRuntimeMinutesOverride = "1";
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: operatorFormToCreateBody(form) },
    });
    const approvedCommand = markApproved(command);
    saveCommand(approvedCommand, owner.userId);
    const approvalId = `cmdexec_${crypto.createHash("sha256")
      .update(`${owner.userId}\0${command.idempotencyKey}`)
      .digest("hex")}`;
    expect(getCommand(command.commandId, owner.userId)).toMatchObject({ approvalStatus: "approved", executionStatus: "not_started" });
    const vitestBin = path.join(process.cwd(), "node_modules", "vitest", "vitest.mjs");
    const child = spawnSync(process.execPath, [
      vitestBin,
      "run",
      "tests/legacySearchCommandRecovery.test.ts",
      "--maxWorkers=1",
      "--no-file-parallelism",
      "-t",
      "worker terminates after approval receipt claim and before running-command persistence",
    ], {
      cwd: process.cwd(),
      encoding: "utf8",
      timeout: 30_000,
      env: {
        ...process.env,
        REXTORA_LEGACY_SEARCH_RECOVERY_WORKER: "1",
        REXTORA_LEGACY_SEARCH_RECOVERY_TERMINATE_WORKER: "1",
        REXTORA_LEGACY_SEARCH_RECOVERY_COMMAND_ID: command.commandId,
        REXTORA_LEGACY_SEARCH_RECOVERY_OWNER_ID: owner.userId,
      },
    });
    expect(child.status, `${child.stdout}\n${child.stderr}`).toBe(1);
    expect(`${child.stdout}\n${child.stderr}`).toMatch(/Worker (?:forks|threads) emitted error/);
    const commandPath = path.join(process.env.REXTORA_AGENT_COMMANDS_DIR!, `${command.commandId}.json`);
    expect(fs.existsSync(commandPath)).toBe(false);
    expect(fs.existsSync(`${commandPath}.bak`)).toBe(true);
    expect(fs.existsSync(`${commandPath}.tmp`)).toBe(true);
    expect(getCommand(command.commandId, owner.userId), `${child.stdout}\n${child.stderr}`).toMatchObject({
      approvalStatus: "approved",
      executionStatus: "not_started",
      jobId: null,
    });
    expect(listSearchJobs({ rootDir: path.join(root, "strategy-search") })).toEqual([]);
    expect(readApprovalExecutionReceipt({ sessionId: null, approvalId })).toMatchObject({
      inFlight: true,
      jobId: null,
      runId: null,
    });

    const recovered = await executeApprovedCommand(approvedCommand, owner);
    expect(recovered.command.executionStatus).toBe("succeeded");
    expect(recovered.command.jobId).toBeTruthy();
    await waitForSearchJobExecution(recovered.command.jobId!);
    const completed = getSearchJob(recovered.command.jobId!, { rootDir: path.join(root, "strategy-search") });
    expect(completed).toMatchObject({ id: recovered.command.jobId, ownerUserId: owner.userId, status: "completed" });
    expect(listSearchJobs({ rootDir: path.join(root, "strategy-search") })).toHaveLength(1);
    expect(listSearchTrials(recovered.command.jobId!, { rootDir: path.join(root, "strategy-search") })).toHaveLength(1);
    expect(getCommand(command.commandId, owner.userId)).toMatchObject({
      executionStatus: "succeeded",
      jobId: recovered.command.jobId,
      resultReference: `job:${recovered.command.jobId}`,
    });
    expect(readApprovalExecutionReceipt({ sessionId: null, approvalId })).toMatchObject({
      inFlight: false,
      ok: true,
      jobId: recovered.command.jobId,
      stepToolIds: ["create_strategy_search_job"],
    });
  }, 15_000);

  it("persists equivalent owner-bound Search inputs through legacy and V2 entry paths", async () => {
    const form = createDefaultOperatorFormState();
    form.symbol = "BTCUSDT";
    form.timeframe = "15m";
    form.periodPreset = "custom";
    form.availableFromDate = "2024-01-01";
    form.availableToDate = "2024-01-02";
    form.depthProfile = "fast";
    form.candidateBudgetOverride = "1";
    form.maxExperimentsOverride = "1";
    form.maxRuntimeMinutesOverride = "1";
    const sourceStrategy = createStrategy({
      name: "Canonical source parity fixture",
      ownerUserId: owner.userId,
      strategyType: "safe_params",
      definition: defaultDefinition({
        strategyId: "legacy-parity-source-fixture",
        strategyName: "Canonical source parity fixture",
        strategyType: "condition_builder",
        timeframe: "1h",
        symbols: ["ETHUSDT", "SOLUSDT"],
      }),
    });
    const sourceBasis = loadStrategyResearchBasis(sourceStrategy.id, owner);
    const createBody = {
      ...operatorFormToCreateBody(form),
      researchBasis: {
        source: "strategy",
        strategyId: sourceBasis.strategyId,
        strategyHash: sourceBasis.strategyHash,
        paramsHash: sourceBasis.paramsHash,
      },
    };
    const legacyCommand = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody },
    });
    const legacyResult = await executeApprovedCommand(markApproved(legacyCommand), owner);
    expect(legacyResult.command.jobId).toBeTruthy();
    await waitForSearchJobExecution(legacyResult.command.jobId!);

    const v2Context = createToolContext({
      sessionId: "v2-search-parity-session",
      userId: owner.userId,
      userRole: owner.role,
      approved: true,
      approvalId: "v2-search-parity-approval",
    });
    const v2Created = await handleSearchCreate({ createBody }, v2Context);
    const v2JobId = String(v2Created.jobId);
    const v2Started = await handleSearchStart({ jobId: v2JobId }, v2Context);
    expect(v2Started.jobId).toBe(v2JobId);
    await waitForSearchJobExecution(v2JobId);

    const store = { rootDir: path.join(root, "strategy-search") };
    const legacyJob = getSearchJob(legacyResult.command.jobId!, store)!;
    const v2Job = getSearchJob(v2JobId, store)!;
    expect(legacyJob).toMatchObject({ ownerUserId: owner.userId, status: "completed" });
    expect(v2Job).toMatchObject({ ownerUserId: owner.userId, status: "completed" });
    const persistedContract = (job: typeof legacyJob) => ({
      searchName: job.searchName,
      symbols: job.symbols,
      timeframe: job.timeframe,
      config: job.config,
      costConfig: job.costConfig,
      availableFromMs: job.availableFromMs,
      availableToMs: job.availableToMs,
      ownerUserId: job.ownerUserId,
      status: job.status,
    });
    expect(persistedContract(v2Job)).toEqual(persistedContract(legacyJob));

    const legacyPlan = getSearchPlan(legacyJob.id, store);
    const v2Plan = getSearchPlan(v2Job.id, store);
    expect(legacyPlan).toBeTruthy();
    expect(v2Plan).toBeTruthy();
    expect(v2Plan).toMatchObject({
      candidateBudget: legacyPlan!.candidateBudget,
      maxExperiments: legacyPlan!.maxExperiments,
      maxRuntimeMs: legacyPlan!.maxRuntimeMs,
      spaces: legacyPlan!.spaces,
    });
    const persistedStrategyBasis = {
      source: "strategy",
      strategyId: sourceStrategy.id,
      strategyHash: sourceBasis.strategyHash,
      paramsHash: sourceBasis.paramsHash,
      sourceOwnerUserId: owner.userId,
      strategyType: "condition_builder",
      timeframe: "1h",
      symbols: ["ETHUSDT", "SOLUSDT"],
    };
    expect(legacyPlan?.strategyResearchBasis).toMatchObject(persistedStrategyBasis);
    expect(v2Plan?.strategyResearchBasis).toMatchObject(persistedStrategyBasis);
    expect(listSearchTrials(legacyJob.id, store)).toHaveLength(1);
    expect(listSearchTrials(v2Job.id, store)).toHaveLength(1);
    expect(listSearchJobs(store)).toHaveLength(2);
  }, 20_000);
});
