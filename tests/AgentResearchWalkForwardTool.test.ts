import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  assertAccess,
  canRun,
  getProtocol,
  getRunState,
  getExecutionProfile,
  createProtocol,
  saveProtocol,
  startRunner,
  validProtocol,
} = vi.hoisted(() => ({
  assertAccess: vi.fn(),
  canRun: vi.fn(),
  getProtocol: vi.fn(),
  getRunState: vi.fn(),
  getExecutionProfile: vi.fn(),
  createProtocol: vi.fn(),
  saveProtocol: vi.fn(),
  startRunner: vi.fn(),
  validProtocol: vi.fn(),
}));

vi.mock("../src/lib/rextora/agent/v2/tools/searchResourceAccess", () => ({
  assertAgentSearchJobAccess: assertAccess,
}));
vi.mock("../src/lib/rextora/auth/permissions", () => ({ roleHasPermission: canRun }));
vi.mock("../src/lib/rextora/strategySearch/walkForwardProtocolStore", () => ({
  getWalkForwardProtocol: getProtocol,
  saveWalkForwardProtocol: saveProtocol,
}));
vi.mock("../src/lib/rextora/strategySearch/jobExecutionProfile", () => ({
  getJobExecutionProfile: getExecutionProfile,
}));
vi.mock("../src/lib/rextora/strategySearch/walkForwardRunStore", () => ({
  getWalkForwardRunState: getRunState,
}));
vi.mock("../src/lib/rextora/strategySearch/walkForwardProtocol", () => ({
  createWalkForwardProtocol: createProtocol,
  isWalkForwardProtocolIntegrityValid: validProtocol,
}));
vi.mock("../src/lib/rextora/strategySearch/walkForwardRunner", () => ({
  startWalkForwardResearchInBackground: startRunner,
}));

import {
  handleResearchReserveWalkForward,
  handleResearchStartWalkForward,
} from "../src/lib/rextora/agent/v2/tools/execHandlers";
import { getToolById } from "../src/lib/rextora/agent/v2/tools/registry";
import { createToolContext } from "../src/lib/rextora/agent/v2/tools/toolContext";

describe("approval-gated AI Walk-Forward start tool", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    canRun.mockReturnValue(true);
    assertAccess.mockReturnValue({ id: "search_owned", status: "queued", startedAt: null });
    getExecutionProfile.mockReturnValue({
      dataRef: { source: "binance_historical", availableFrom: 1_000, availableTo: 10_000 },
    });
    createProtocol.mockImplementation((input: Record<string, unknown>) => ({
      ...input,
      protocolId: "protocol-private",
      folds: [{}, {}],
      executionBudget: {
        maxExperimentsPerFold: 2,
        maxRuntimeMsPerFold: 60_000,
        maxConcurrency: 1,
        maxRetries: 0,
      },
    }));
    saveProtocol.mockImplementation((protocol: unknown) => protocol);
    getProtocol.mockReturnValue({
      sourceJobId: "search_owned",
      ownerUserId: "owner",
      protocolId: "private-protocol-id",
      recommendationEligible: false,
      executionBudget: { maxTotalExperiments: 2, maxConcurrency: 1, maxRetries: 0 },
    });
    validProtocol.mockReturnValue(true);
    getRunState.mockReturnValue(null);
    startRunner.mockReturnValue({
      alreadyRunning: false,
      state: {
        status: "queued",
        folds: [{ status: "pending" }, { status: "pending" }],
        recommendationEligible: false,
      },
    });
  });

  it("registers protocol reservation as a separate approval-required write capability", () => {
    expect(getToolById("research.reserve_walk_forward")).toMatchObject({
      category: "research",
      executionMode: "write",
      requiresApproval: true,
      capabilities: ["reserve"],
    });
  });

  it("requires explicit approval and research permission before protocol reservation", async () => {
    const input = {
      jobId: "search_owned",
      protocolRequest: {
        rankingCompatibilityGroup: "event_sequence_execution_price_v1",
        folds: [], acceptance: {}, executionBudget: {},
      },
    };
    await expect(handleResearchReserveWalkForward(
      input,
      createToolContext({ userId: "owner", userRole: "operator", approved: false }),
    )).rejects.toThrow("WALK_FORWARD_APPROVAL_REQUIRED");
    expect(assertAccess).not.toHaveBeenCalled();

    canRun.mockReturnValue(false);
    await expect(handleResearchReserveWalkForward(
      input,
      createToolContext({ userId: "owner", userRole: "viewer", approved: true, approvalId: "approval-1" }),
    )).rejects.toThrow("WALK_FORWARD_PERMISSION_DENIED");
    expect(assertAccess).not.toHaveBeenCalled();
  });

  it("derives protocol identity and data bounds from the approved owner's queued job, then persists before start", async () => {
    const job = {
      id: "search_owned",
      status: "queued",
      createdAt: "2026-01-01T00:00:00.000Z",
      startedAt: null,
      checkpoint: { completedIterations: 0 },
      config: { symbols: ["BTCUSDT"], timeframe: "15m" },
    };
    assertAccess.mockReturnValue(job);
    const protocolRequest = {
      rankingCompatibilityGroup: "event_sequence_execution_price_v1",
      folds: [{ id: "fold-1" }, { id: "fold-2" }],
      acceptance: { minimumTradesPerSymbolPerFold: 12, maximumDrawdown: -0.25 },
      executionBudget: { maxExperimentsPerFold: 2, maxRuntimeMsPerFold: 60_000 },
    };
    const ctx = createToolContext({
      userId: "owner", userRole: "operator", approved: true, approvalId: "approval-reserve-1",
    });

    const result = await handleResearchReserveWalkForward({ jobId: job.id, protocolRequest }, ctx);

    expect(assertAccess).toHaveBeenCalledWith(job.id, ctx, "write");
    expect(getExecutionProfile).toHaveBeenCalledWith(job.id);
    expect(createProtocol).toHaveBeenCalledWith({
      ...protocolRequest,
      createdAt: job.createdAt,
      ownerUserId: "owner",
      sourceJobId: job.id,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      dataAvailable: { fromOpenTime: 1_000, toOpenTime: 10_000 },
    });
    expect(saveProtocol).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      jobId: job.id,
      status: "reserved",
      foldCount: 2,
      maxExperimentsPerFold: 2,
      maxRuntimeMsPerFold: 60_000,
      recommendationEligible: false,
    });
    expect(JSON.stringify(result)).not.toContain("protocol-private");
  });

  it("fails closed if source job is no longer queued or persistence fails", async () => {
    assertAccess.mockReturnValue({
      id: "search_owned", status: "running", startedAt: new Date().toISOString(),
      createdAt: "2026-01-01T00:00:00.000Z",
      checkpoint: { completedIterations: 1 }, config: { symbols: ["BTCUSDT"], timeframe: "15m" },
    });
    const input = {
      jobId: "search_owned",
      protocolRequest: {
        rankingCompatibilityGroup: "event_sequence_execution_price_v1",
        folds: [], acceptance: {}, executionBudget: {},
      },
    };
    const ctx = createToolContext({ userId: "owner", userRole: "operator", approved: true, approvalId: "approval-2" });
    await expect(handleResearchReserveWalkForward(input, ctx)).rejects.toThrow("WALK_FORWARD_PROTOCOL_STATE_MISMATCH");
    expect(saveProtocol).not.toHaveBeenCalled();

    assertAccess.mockReturnValue({
      id: "search_owned", status: "queued", startedAt: null,
      createdAt: "2026-01-01T00:00:00.000Z",
      checkpoint: { completedIterations: 0 }, config: { symbols: ["BTCUSDT"], timeframe: "15m" },
    });
    saveProtocol.mockImplementation(() => { throw new Error("PERSISTENCE_FAILURE"); });
    await expect(handleResearchReserveWalkForward(input, ctx)).rejects.toThrow("PERSISTENCE_FAILURE");
  });

  it("is registered as an approval-required write tool", () => {
    expect(getToolById("research.start_walk_forward")).toMatchObject({
      category: "research",
      executionMode: "write",
      requiresApproval: true,
      capabilities: ["run"],
      intents: ["research_walk_forward_request"],
    });
  });

  it("refuses execution before ownership or runner access without explicit approval", async () => {
    await expect(handleResearchStartWalkForward(
      { jobId: "search_owned" },
      createToolContext({ userId: "owner", userRole: "operator", approved: false }),
    )).rejects.toThrow("WALK_FORWARD_APPROVAL_REQUIRED");
    expect(assertAccess).not.toHaveBeenCalled();
    expect(startRunner).not.toHaveBeenCalled();
  });

  it("requires research-run permission and an intact owner protocol", async () => {
    canRun.mockReturnValue(false);
    await expect(handleResearchStartWalkForward(
      { jobId: "search_owned" },
      createToolContext({ userId: "owner", userRole: "viewer", approved: true, approvalId: "approval-1" }),
    )).rejects.toThrow("WALK_FORWARD_PERMISSION_DENIED");
    expect(assertAccess).not.toHaveBeenCalled();
    expect(startRunner).not.toHaveBeenCalled();

    canRun.mockReturnValue(true);
    getProtocol.mockReturnValue(null);
    await expect(handleResearchStartWalkForward(
      { jobId: "search_owned" },
      createToolContext({ userId: "owner", userRole: "operator", approved: true, approvalId: "approval-2" }),
    )).rejects.toThrow("WALK_FORWARD_PROTOCOL_NOT_FOUND");
    expect(startRunner).not.toHaveBeenCalled();
  });

  it("starts only the existing owner's saved protocol and returns no internal IDs", async () => {
    const ctx = createToolContext({
      userId: "owner",
      userRole: "operator",
      approved: true,
      approvalId: "approval-walk-forward-1",
    });
    const result = await handleResearchStartWalkForward({ jobId: "search_owned" }, ctx);
    expect(assertAccess).toHaveBeenCalledWith("search_owned", ctx, "write");
    expect(getProtocol).toHaveBeenCalledWith("search_owned", "owner");
    expect(validProtocol).toHaveBeenCalled();
    expect(startRunner).toHaveBeenCalledWith("search_owned", "owner");
    expect(result).toMatchObject({
      jobId: "search_owned",
      status: "queued",
      foldCount: 2,
      completedFoldCount: 0,
      recommendationEligible: false,
      alreadyRunning: false,
    });
    expect(JSON.stringify(result)).not.toContain("private-protocol-id");
  });

  it("does not re-run an already terminal persisted state", async () => {
    getRunState.mockReturnValue({
      status: "no_recommendation",
      recommendationEligible: false,
      folds: [{ status: "no_candidate" }],
    });
    const result = await handleResearchStartWalkForward({ jobId: "search_owned" }, createToolContext({
      userId: "owner", userRole: "operator", approved: true, approvalId: "approval-walk-forward-2",
    }));
    expect(result).toMatchObject({ status: "no_recommendation", alreadyTerminal: true, recommendationEligible: false });
    expect(startRunner).not.toHaveBeenCalled();
  });
});
