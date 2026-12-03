import { beforeEach, describe, expect, it, vi } from "vitest";
import crypto from "node:crypto";

const mocks = vi.hoisted(() => ({
  createSearch: vi.fn(),
  startSearch: vi.fn(),
  findSearchJobByCreationIdempotencyKey: vi.fn(),
  getSearchJob: vi.fn(),
  resumeSearch: vi.fn(),
  searchWorkerActive: vi.fn(),
  runBacktest: vi.fn(),
  createBacktestExecutionJob: vi.fn(),
  runBacktestExecutionJob: vi.fn(),
  preparePaper: vi.fn(),
  resolvePaperResearchBasis: vi.fn(),
  resolveStrategyResearchBasis: vi.fn(),
  getStrategy: vi.fn(),
  findByIdempotencyKey: vi.fn(),
  getCommand: vi.fn(),
  saveCommand: vi.fn(),
  claims: new Map<string, {
    approvalId: string;
    sessionId: string | null;
    planId: string | null;
    ok: boolean;
    jobId: string | null;
    runId: string | null;
    paperSessionId: string | null;
    summaryKo: string;
    executedAt: string;
    stepToolIds: string[];
    inFlight?: boolean;
  }>(),
}));

vi.mock("../src/lib/rextora/strategySearch/jobApiService", () => ({
  createStrategySearchJobApi: mocks.createSearch,
  startStrategySearchJobApi: mocks.startSearch,
  findSearchJobByCreationIdempotencyKey: mocks.findSearchJobByCreationIdempotencyKey,
  getStrategySearchJobApi: mocks.getSearchJob,
  resumeStrategySearchJobApi: mocks.resumeSearch,
}));
vi.mock("../src/lib/rextora/strategySearch/jobExecutionRegistry", () => ({
  isSearchJobExecutionWorkerActive: mocks.searchWorkerActive,
}));
vi.mock("../src/lib/rextora/backtest/backtestRunner", () => ({
  runAndSaveBacktest: mocks.runBacktest,
}));
vi.mock("../src/lib/rextora/backtest/backtestExecutionJobStore", () => ({
  createBacktestExecutionJob: mocks.createBacktestExecutionJob,
}));
vi.mock("../src/lib/rextora/backtest/backtestExecutionJobRunner", () => ({
  runBacktestExecutionJob: mocks.runBacktestExecutionJob,
}));
vi.mock("../src/lib/rextora/paper/paperSessionService", () => ({
  preparePaperFromResults: mocks.preparePaper,
}));
vi.mock("../src/lib/rextora/strategy/strategyStore", () => ({
  getStrategyById: mocks.getStrategy,
}));
vi.mock("../src/lib/rextora/strategySearch/paperResearchBasis", () => ({
  resolvePaperResearchBasisForCreate: mocks.resolvePaperResearchBasis,
}));
vi.mock("../src/lib/rextora/strategySearch/strategyResearchBasis", () => ({
  resolveStrategyResearchBasisForCreate: mocks.resolveStrategyResearchBasis,
}));
vi.mock("../src/lib/rextora/agent/commandStore", () => ({
  findByIdempotencyKey: mocks.findByIdempotencyKey,
  getCommand: mocks.getCommand,
  saveCommand: mocks.saveCommand,
}));
vi.mock("../src/lib/rextora/agent/v2/approval/approvalExecutionStore", () => ({
  claimApprovalExecution: (input: { approvalId: string; sessionId: string | null; planId: string | null }) => {
    const existing = mocks.claims.get(input.approvalId);
    if (existing) return { claimed: false, receipt: existing };
    mocks.claims.set(input.approvalId, {
      ...input,
      ok: false,
      jobId: null,
      runId: null,
      paperSessionId: null,
      summaryKo: "실행 중",
      executedAt: new Date().toISOString(),
      stepToolIds: [],
      inFlight: true,
    });
    return { claimed: true };
  },
  writeApprovalExecutionReceipt: (receipt: { approvalId: string; sessionId: string | null; planId: string | null; ok: boolean; jobId: string | null; runId: string | null; paperSessionId: string | null; summaryKo: string; executedAt: string; stepToolIds: string[] }) => {
    mocks.claims.set(receipt.approvalId, { ...receipt, inFlight: false });
    return { ...receipt, inFlight: false };
  },
}));

import { createTypedCommand } from "../src/lib/rextora/agent/typedCommand";
import { executeApprovedCommand } from "../src/lib/rextora/agent/commandExecutor";
import { buildBacktestPlanDraft } from "../src/lib/rextora/agent/planDrafts";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";
import { handleBacktestRun } from "../src/lib/rextora/agent/v2/tools/execHandlers";

describe("typed Agent command ownership", () => {
  const owner = { userId: "owner-a", role: "operator" as const };
  const other = { userId: "owner-b", role: "operator" as const };

  beforeEach(() => {
    vi.clearAllMocks();
    mocks.claims.clear();
    mocks.findByIdempotencyKey.mockReturnValue(null);
    mocks.getCommand.mockReturnValue(null);
    mocks.findSearchJobByCreationIdempotencyKey.mockReturnValue(null);
    mocks.getSearchJob.mockReturnValue(null);
    mocks.resumeSearch.mockReset();
    mocks.searchWorkerActive.mockReturnValue(false);
    mocks.createSearch.mockReturnValue({ id: "job_owner_a", status: "queued" });
    mocks.startSearch.mockReturnValue({ id: "job_owner_a", status: "running" });
    mocks.getStrategy.mockReturnValue({
      id: "strategy_owner_a",
      ownerUserId: owner.userId,
      locked: false,
      timeframe: "15m",
      strategyHash: "a".repeat(64),
    });
    mocks.preparePaper.mockReturnValue({
      session: { id: "paper_owner_a", status: "pending_approval", exchangeCalled: false },
      paperApprovalDeepLink: "/paper-trading?sessionId=paper_owner_a",
    });
    mocks.resolvePaperResearchBasis.mockReturnValue(null);
    mocks.resolveStrategyResearchBasis.mockReturnValue(null);
    mocks.runBacktest.mockResolvedValue({ saved: { id: "run_owner_a", status: "completed" } });
    mocks.createBacktestExecutionJob.mockReturnValue({ job: { id: "btx_owner_a", status: "queued" }, created: true });
    mocks.runBacktestExecutionJob.mockResolvedValue({
      job: { id: "btx_owner_a", status: "completed" },
      run: { id: "run_owner_a", status: "completed" },
      recovered: false,
    });
  });

  it("fails closed when authenticated actor context is missing", async () => {
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: { symbol: "BTCUSDT" } },
    });

    await expect(
      executeApprovedCommand(command, null as never),
    ).rejects.toThrow("AGENT_ACTOR_REQUIRED");
    expect(mocks.createSearch).not.toHaveBeenCalled();
    expect(mocks.startSearch).not.toHaveBeenCalled();
  });

  it("persists the authenticated owner when creating and starting a search", async () => {
    const createBody = { symbol: "BTCUSDT", timeframe: "15m" };
    mocks.startSearch.mockImplementation((jobId: string) => {
      expect(mocks.saveCommand).toHaveBeenCalledWith(expect.objectContaining({
        jobId,
        resultReference: `job:${jobId}`,
        executionStatus: "running",
      }), owner.userId);
      return { id: jobId, status: "running" };
    });
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody },
    });

    const result = await executeApprovedCommand(command, owner);

    expect(result.command.executionStatus).toBe("succeeded");
    expect(mocks.createSearch).toHaveBeenCalledWith(createBody, expect.objectContaining({
      ownerUserId: owner.userId,
      idempotencyKey: expect.stringMatching(/^agent-command-search:[a-f0-9]{64}$/),
    }));
    expect(mocks.startSearch).toHaveBeenCalledWith("job_owner_a");
    expect(mocks.saveCommand).toHaveBeenCalledWith(
      expect.objectContaining({ executionStatus: "succeeded" }),
      owner.userId,
    );
  });

  it("carries server-verified Paper lineage through the legacy approved Search command", async () => {
    const paperResearchBasis = { source: "paper", paperSessionId: "paper_owner_session" };
    mocks.resolvePaperResearchBasis.mockReturnValue(paperResearchBasis);
    const createBody = {
      symbols: ["ETHUSDT"],
      timeframe: "1h",
      researchBasis: { source: "paper", paperSessionId: "paper_owner_session" },
    };
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody },
    });

    const result = await executeApprovedCommand(command, owner);

    expect(result.command.executionStatus).toBe("succeeded");
    expect(mocks.resolvePaperResearchBasis).toHaveBeenCalledWith(createBody, owner);
    expect(mocks.createSearch).toHaveBeenCalledWith(createBody, expect.objectContaining({
      ownerUserId: owner.userId,
      idempotencyKey: expect.stringMatching(/^agent-command-search:[a-f0-9]{64}$/),
      paperResearchBasis,
    }));
    expect(mocks.startSearch).toHaveBeenCalledWith("job_owner_a");
  });

  it("carries server-verified Strategy lineage through the legacy approved Search command", async () => {
    const strategyResearchBasis = {
      source: "strategy",
      strategyId: "strategy_owner_a",
      strategyHash: "a".repeat(64),
      paramsHash: "b".repeat(12),
      sourceOwnerUserId: owner.userId,
    };
    const createBody = {
      symbols: ["ETHUSDT"],
      timeframe: "1h",
      researchBasis: { source: "strategy", strategyId: "strategy_owner_a" },
    };
    mocks.resolveStrategyResearchBasis.mockReturnValue(strategyResearchBasis);
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody },
    });

    const result = await executeApprovedCommand(command, owner);

    expect(result.command.executionStatus).toBe("succeeded");
    expect(mocks.resolveStrategyResearchBasis).toHaveBeenCalledWith(createBody, owner);
    expect(mocks.createSearch).toHaveBeenCalledWith(createBody, expect.objectContaining({
      ownerUserId: owner.userId,
      strategyResearchBasis,
    }));
    expect(mocks.startSearch).toHaveBeenCalledWith("job_owner_a");
  });

  it("rejects a foreign-owned Backtest strategy before invoking the engine", async () => {
    const command = createTypedCommand({
      commandType: "run_backtest",
      strategyId: "strategy_owner_a",
      parameters: { strategyId: "strategy_owner_a" },
    });

    const result = await executeApprovedCommand(command, other);

    expect(result.command.executionStatus).toBe("failed");
    expect(result.command.errorMessage).toContain("STRATEGY_EXECUTION_ACCESS_DENIED");
    expect(mocks.runBacktestExecutionJob).not.toHaveBeenCalled();
  });

  it("passes the approved calendar date range through to the canonical Backtest runner", async () => {
    const fromOpenTime = Date.UTC(2025, 4, 1);
    const toOpenTime = Date.UTC(2025, 4, 30, 23, 59, 59, 999);

    const result = await handleBacktestRun({
      strategyId: "strategy_owner_a",
      symbol: "BTCUSDT",
      timeframe: "15m",
      startDate: "2025-05-01",
      endDate: "2025-05-30",
    }, createToolContext({
      userId: owner.userId,
      userRole: owner.role,
      approved: true,
      approvalId: "approval-backtest-date-range",
    }));

    expect(result).toMatchObject({ strategyId: "strategy_owner_a", status: "completed" });
    expect(mocks.createBacktestExecutionJob).toHaveBeenCalledWith(expect.objectContaining({
      ownerUserId: owner.userId,
      strategyHash: "a".repeat(64),
      config: expect.objectContaining({ fromOpenTime, toOpenTime }),
    }));
    expect(mocks.runBacktestExecutionJob).toHaveBeenCalledWith("btx_owner_a", owner.userId);
  });

  it("passes canonical approved candle open-time bounds through unchanged", async () => {
    const fromOpenTime = Date.UTC(2025, 5, 1, 0, 15);
    const toOpenTime = Date.UTC(2025, 5, 2, 12, 30);

    await handleBacktestRun({
      strategyId: "strategy_owner_a",
      fromOpenTime,
      toOpenTime,
    }, createToolContext({
      userId: owner.userId,
      userRole: owner.role,
      approved: true,
      approvalId: "approval-backtest-open-time",
    }));

    expect(mocks.createBacktestExecutionJob).toHaveBeenCalledWith(expect.objectContaining({
      ownerUserId: owner.userId,
      config: expect.objectContaining({ fromOpenTime, toOpenTime }),
    }));
  });

  it("passes approved cost assumptions through to the canonical Backtest execution job", async () => {
    const costInput = {
      feeRate: 0.0005,
      slippageRate: 0.0003,
      fundingRate: 0.0002,
      applyFunding: true,
      applySpread: true,
      spreadRate: 0.0004,
      costGuardK: 4,
      costStressMultipliers: [1, 1.25, 1.5],
    };

    await handleBacktestRun({
      strategyId: "strategy_owner_a",
      symbol: "BTCUSDT",
      timeframe: "15m",
      fromOpenTime: Date.UTC(2025, 5, 1),
      toOpenTime: Date.UTC(2025, 5, 2),
      ...costInput,
    }, createToolContext({
      userId: owner.userId,
      userRole: owner.role,
      approved: true,
      approvalId: "approval-backtest-costs",
    }));

    expect(mocks.createBacktestExecutionJob).toHaveBeenCalledWith(expect.objectContaining({
      config: expect.objectContaining(costInput),
    }));
  });

  it("rejects invalid approved cost assumptions instead of silently substituting defaults", async () => {
    await expect(handleBacktestRun({
      strategyId: "strategy_owner_a",
      applySpread: "true",
    } as unknown as Record<string, unknown>, createToolContext({
      userId: owner.userId,
      userRole: owner.role,
      approved: true,
      approvalId: "approval-backtest-invalid-costs",
    }))).rejects.toThrow("BACKTEST_COST_ARGUMENT_INVALID");

    expect(mocks.createBacktestExecutionJob).not.toHaveBeenCalled();
  });

  it("rejects partial or conflicting Backtest date bounds instead of silently using defaults", async () => {
    const ctx = createToolContext({ userId: owner.userId, userRole: owner.role, approved: true });

    await expect(handleBacktestRun({
      strategyId: "strategy_owner_a",
      fromOpenTime: Date.UTC(2025, 0, 1),
    }, ctx)).rejects.toThrow("BACKTEST_DATE_RANGE_INVALID");
    await expect(handleBacktestRun({
      strategyId: "strategy_owner_a",
      fromOpenTime: Date.UTC(2025, 0, 1),
      toOpenTime: Date.UTC(2025, 1, 1),
      startDate: "2025-01-01",
      endDate: "2025-01-31",
    }, ctx)).rejects.toThrow("BACKTEST_DATE_RANGE_AMBIGUOUS");
    await expect(handleBacktestRun({
      strategyId: "strategy_owner_a",
      startDate: "2025-01-01",
      endDate: "2999-01-31",
    }, ctx)).rejects.toThrow("BACKTEST_DATE_RANGE_INVALID:FUTURE_DATA_BLOCKED");
    expect(mocks.runBacktestExecutionJob).not.toHaveBeenCalled();
  });

  it("passes the authenticated actor to Paper preparation", async () => {
    const command = createTypedCommand({
      commandType: "prepare_paper_session",
      strategyId: "strategy_owner_a",
      strategyHash: "a".repeat(64),
      parameters: {
        strategyId: "strategy_owner_a",
        strategyHash: "a".repeat(64),
        backtestRunId: "run_owner_a",
      },
    });

    const result = await executeApprovedCommand(command, owner);

    expect(result.command.executionStatus).toBe("succeeded");
    expect(mocks.preparePaper).toHaveBeenCalledWith(
      expect.objectContaining({ strategyId: "strategy_owner_a" }),
      { actor: owner },
    );
    expect(mocks.preparePaper).toHaveBeenCalledWith(
      expect.objectContaining({ expectedStrategyHash: "a".repeat(64) }),
      { actor: owner },
    );
  });

  it("rejects a Paper approval whose strategy hash changed after planning", async () => {
    const command = createTypedCommand({
      commandType: "prepare_paper_session",
      strategyId: "strategy_owner_a",
      strategyHash: "strategy-hash-old",
      parameters: {
        strategyId: "strategy_owner_a",
        strategyHash: "strategy-hash-old",
      },
    });

    const result = await executeApprovedCommand(command, owner);

    expect(result.command.executionStatus).toBe("failed");
    expect(result.command.errorMessage).toContain("STRATEGY_CHANGED_AFTER_APPROVAL");
    expect(mocks.preparePaper).not.toHaveBeenCalled();
  });

  it("claims a canonical owner-scoped idempotency key before duplicate concurrent execution", async () => {
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: { symbol: "BTCUSDT", timeframe: "15m" } },
    });

    const results = await Promise.all([
      executeApprovedCommand(command, owner),
      executeApprovedCommand(command, owner),
    ]);

    expect(mocks.createSearch).toHaveBeenCalledTimes(1);
    expect(mocks.startSearch).toHaveBeenCalledTimes(1);
    expect(mocks.createSearch).toHaveBeenCalledWith(expect.anything(), expect.objectContaining({
      ownerUserId: owner.userId,
      idempotencyKey: expect.stringMatching(/^agent-command-search:[a-f0-9]{64}$/),
    }));
    expect(mocks.saveCommand).toHaveBeenCalledWith(expect.objectContaining({
      jobId: "job_owner_a",
      resultReference: "job:job_owner_a",
      executionStatus: "running",
    }), owner.userId);
    expect(results.filter((result) => result.alreadyExecuted)).toHaveLength(1);
    expect(mocks.claims.size).toBe(1);
  });

  it("treats a competing Search start as success only with persisted worker evidence", async () => {
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: { symbol: "BTCUSDT", timeframe: "15m" } },
    });
    mocks.startSearch.mockImplementation(() => {
      throw new Error("ALREADY_RUNNING");
    });
    mocks.getSearchJob.mockReturnValue({
      id: "job_owner_a",
      ownerUserId: owner.userId,
      status: "running",
      searchName: "동일 승인 탐색",
    });
    mocks.searchWorkerActive.mockReturnValue(true);

    const result = await executeApprovedCommand(command, owner);

    expect(result.command).toMatchObject({
      executionStatus: "succeeded",
      jobId: "job_owner_a",
      resultReference: "job:job_owner_a",
    });
    expect(mocks.startSearch).toHaveBeenCalledTimes(1);
  });

  it("does not treat a running Search without a worker as recovered success", async () => {
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: { symbol: "BTCUSDT", timeframe: "15m" } },
    });
    mocks.startSearch.mockImplementation(() => {
      throw new Error("ALREADY_RUNNING");
    });
    mocks.getSearchJob.mockReturnValue({
      id: "job_owner_a",
      ownerUserId: owner.userId,
      status: "running",
      searchName: "동일 승인 탐색",
    });

    const result = await executeApprovedCommand(command, owner);

    expect(result.command.executionStatus).toBe("failed");
    expect(result.command.jobId).toBe("job_owner_a");
    expect(mocks.claims.get(`cmdexec_${crypto.createHash("sha256")
      .update(`${owner.userId}\0${command.idempotencyKey}`)
      .digest("hex")}`)).toMatchObject({ ok: false, inFlight: false, jobId: "job_owner_a" });
  });

  it("recovers only the owner/request-bound persisted Search after command process loss", async () => {
    const draft = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: { symbol: "BTCUSDT", timeframe: "15m" } },
    });
    const command = {
      ...draft,
      approvalStatus: "approved" as const,
      approvedAt: new Date().toISOString(),
      executionStatus: "running" as const,
    };
    mocks.getCommand.mockReturnValue(command);
    const approvalId = `cmdexec_${crypto.createHash("sha256")
      .update(`${owner.userId}\0${command.idempotencyKey}`)
      .digest("hex")}`;
    mocks.claims.set(approvalId, {
      approvalId,
      sessionId: null,
      planId: null,
      ok: false,
      jobId: null,
      runId: null,
      paperSessionId: null,
      summaryKo: "실행 중",
      executedAt: new Date().toISOString(),
      stepToolIds: [],
      inFlight: true,
    });
    const job = {
      id: "job_recovered_owner_a",
      ownerUserId: owner.userId,
      status: "interrupted",
      searchName: "승인 탐색 복구",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
    };
    mocks.findSearchJobByCreationIdempotencyKey.mockReturnValue(job);
    mocks.resumeSearch.mockReturnValue({ ...job, status: "running" });
    mocks.getSearchJob.mockReturnValue({ ...job, status: "running" });
    mocks.searchWorkerActive.mockReturnValue(true);

    const result = await executeApprovedCommand(command, owner);

    expect(mocks.findSearchJobByCreationIdempotencyKey).toHaveBeenCalledWith({
      ownerUserId: owner.userId,
      idempotencyKey: `agent-command-search:${crypto.createHash("sha256")
        .update(`${owner.userId}\0${command.idempotencyKey}\0${command.requestHash}`)
        .digest("hex")}`,
    });
    expect(mocks.resumeSearch).toHaveBeenCalledWith(job.id);
    expect(mocks.startSearch).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      alreadyExecuted: true,
      command: { executionStatus: "succeeded", jobId: job.id, resultReference: `job:${job.id}` },
    });
    expect(mocks.claims.get(approvalId)).toMatchObject({ inFlight: false, ok: true, jobId: job.id });
  });

  it("does not resume an owner-mismatched creation receipt during approval recovery", async () => {
    const draft = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: { symbol: "BTCUSDT", timeframe: "15m" } },
    });
    const command = {
      ...draft,
      approvalStatus: "approved" as const,
      approvedAt: new Date().toISOString(),
      executionStatus: "running" as const,
    };
    mocks.getCommand.mockReturnValue(command);
    const approvalId = `cmdexec_${crypto.createHash("sha256")
      .update(`${owner.userId}\0${command.idempotencyKey}`)
      .digest("hex")}`;
    mocks.claims.set(approvalId, {
      approvalId,
      sessionId: null,
      planId: null,
      ok: false,
      jobId: null,
      runId: null,
      paperSessionId: null,
      summaryKo: "실행 중",
      executedAt: new Date().toISOString(),
      stepToolIds: [],
      inFlight: true,
    });
    mocks.findSearchJobByCreationIdempotencyKey.mockReturnValue({
      id: "job_other_owner",
      ownerUserId: other.userId,
      status: "interrupted",
      searchName: "다른 사용자 탐색",
    });

    const result = await executeApprovedCommand(command, owner);

    expect(result.summaryKo).toContain("중복 실행하지 않았습니다");
    expect(mocks.resumeSearch).not.toHaveBeenCalled();
    expect(mocks.startSearch).not.toHaveBeenCalled();
    expect(mocks.claims.get(approvalId)).toMatchObject({ inFlight: true, jobId: null });
  });

  it("does not share idempotency claims across different owners", async () => {
    const command = createTypedCommand({
      commandType: "create_strategy_search_job",
      parameters: { createBody: { symbol: "ETHUSDT", timeframe: "1h" } },
    });

    await Promise.all([
      executeApprovedCommand(command, owner),
      executeApprovedCommand(command, other),
    ]);

    expect(mocks.createSearch).toHaveBeenCalledTimes(2);
    expect(mocks.claims.size).toBe(2);
  });

  it("shows the approved Backtest assumptions and executes those exact values", async () => {
    const fromOpenTime = Date.UTC(2025, 0, 1);
    const toOpenTime = Date.UTC(2025, 2, 1);
    const plan = buildBacktestPlanDraft({
      strategyId: "strategy_owner_a",
      strategyLabel: "격리 테스트 전략",
      symbol: "BTCUSDT",
      timeframe: "15m",
      fromOpenTime,
      toOpenTime,
    });
    const executionParameters = plan.typedCommand?.parameters;

    expect(plan.fields).toEqual(expect.arrayContaining([
      expect.objectContaining({ key: "balance", labelKo: "초기 잔고", value: "10,000 USDT" }),
      expect.objectContaining({ key: "costRates", labelKo: "수수료 · 슬리피지 설정" }),
      expect.objectContaining({ key: "costModel", labelKo: "비용 모델 · 데이터" }),
    ]));
    expect(executionParameters).toMatchObject({
      strategyId: "strategy_owner_a",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime,
      toOpenTime,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: false,
      applySpread: false,
      spreadRate: 0.0001,
      costStressMultipliers: [1, 1.5, 2],
      costGuardK: 3,
      dataMode: "binance",
    });

    await executeApprovedCommand(plan.typedCommand!, owner);

    expect(mocks.createBacktestExecutionJob).toHaveBeenCalledWith(expect.objectContaining({
      ownerUserId: owner.userId,
      strategyHash: "a".repeat(64),
      config: expect.objectContaining({
        strategyId: "strategy_owner_a",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        fromOpenTime,
        toOpenTime,
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        fundingRate: 0.0001,
        applyFunding: false,
        applySpread: false,
        spreadRate: 0.0001,
        costStressMultipliers: [1, 1.5, 2],
        costGuardK: 3,
        dataMode: "binance",
      }),
    }));
    expect(mocks.runBacktestExecutionJob).toHaveBeenCalledWith("btx_owner_a", owner.userId);
    expect(mocks.runBacktest).not.toHaveBeenCalled();
    expect(mocks.saveCommand).toHaveBeenCalledWith(expect.objectContaining({
      executionStatus: "running",
      jobId: "btx_owner_a",
      strategyHash: "a".repeat(64),
    }), owner.userId);
  });

  it("rejects a typed Backtest when its approved strategy hash is stale", async () => {
    const command = createTypedCommand({
      commandType: "run_backtest",
      strategyId: "strategy_owner_a",
      strategyHash: "b".repeat(64),
      parameters: {
        strategyId: "strategy_owner_a",
        symbol: "BTCUSDT",
        timeframe: "15m",
        fromOpenTime: Date.UTC(2025, 0, 1),
        toOpenTime: Date.UTC(2025, 1, 1),
      },
    });

    const result = await executeApprovedCommand(command, owner);

    expect(result.command.executionStatus).toBe("failed");
    expect(result.command.errorMessage).toContain("STRATEGY_CHANGED_AFTER_APPROVAL");
    expect(mocks.createBacktestExecutionJob).not.toHaveBeenCalled();
    expect(mocks.runBacktestExecutionJob).not.toHaveBeenCalled();
    expect(mocks.runBacktest).not.toHaveBeenCalled();
  });
});
