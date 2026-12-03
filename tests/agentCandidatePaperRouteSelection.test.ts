import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const routeMocks = vi.hoisted(() => ({
  executeTool: vi.fn(),
  strategyHash: vi.fn(() => "canonical-strategy-hash-fixture"),
}));

vi.mock("@/src/lib/rextora/agent/v2/tools/toolExecutor", () => ({
  executeTool: routeMocks.executeTool,
}));

vi.mock("@/src/lib/rextora/agent/strategyCommandIdentity", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/lib/rextora/agent/strategyCommandIdentity")>();
  return { ...actual, resolveExecutableStrategyHash: routeMocks.strategyHash };
});

vi.mock("@/src/lib/rextora/agent/agentDataFetcher", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/lib/rextora/agent/agentDataFetcher")>();
  return { ...actual, factsFromResearchReport: () => [] };
});

vi.mock("@/src/lib/rextora/agent/v2/research/researchReport", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/src/lib/rextora/agent/v2/research/researchReport")>();
  return { ...actual, projectCustomerResearchReport: () => null };
});

import { POST } from "@/app/api/rextora/agent/route";
import { ENGINE_COST_MODEL_EVENT_SEQUENCE_V1 } from "@/src/lib/rextora/strategySearch/researchEvaluationIdentity";
import { ensureTestUser, authedRequest } from "./helpers/authSession";

const environmentKeys = [
  "REXTORA_DATA_DIR",
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
  "REXTORA_REASONING_AUDIT_DIR",
  "AGENT_V2_REASONING_ENABLED",
  "AGENT_V2_REASONING_EMERGENCY_DISABLE",
  "OPENAI_API_KEY",
  "GEMINI_API_KEY",
  "GOOGLE_API_KEY",
] as const;
const originalEnvironment = new Map<string, string | undefined>();
let isolatedRoot = "";

const exactWindowReport = {
  schemaVersion: 1,
  reportId: "report_fixture_1",
  validation: {},
  experiments: {},
  source: { jobId: "search_selected_1", status: "completed", createdAt: "2026-01-01T00:00:00.000Z", finishedAt: "2026-01-01T00:01:00.000Z" },
  scope: {
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    evaluationWindows: [
      { id: "window-a", fromOpenTime: 100, toOpenTime: 200 },
      { id: "window-b", fromOpenTime: 300, toOpenTime: 400 },
    ],
    evaluationWindowIds: ["window-a", "window-b"],
  },
  recommendation: { status: "CANDIDATE_SHORTLIST", candidateEvidenceRefs: ["trial:42:params"] },
  candidateReviewPolicy: { eligibleCandidateEvidenceRefs: ["trial:42:params"] },
  candidates: [{
    evidenceRef: "trial:42:params",
    rank: 2,
    iteration: 42,
    paramsHash: "candidate-params-hash",
    symbol: "BTCUSDT",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    name: "Verified fixture candidate",
    status: "search_gate_qualified",
    engineCostModel: ENGINE_COST_MODEL_EVENT_SEQUENCE_V1,
    reviewEligibility: true,
  }],
  linkedBacktests: [
    {
      runId: "bt_window_a",
      strategyId: "strategy_owner_fixture",
      iteration: 42,
      paramsHash: "candidate-params-hash",
      status: "completed",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: 100,
      toOpenTime: 200,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: false,
      applySpread: true,
      spreadRate: 0.0001,
    },
    {
      runId: "bt_window_b",
      strategyId: "strategy_owner_fixture",
      iteration: 42,
      paramsHash: "candidate-params-hash",
      status: "completed",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      fromOpenTime: 300,
      toOpenTime: 400,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      fundingRate: 0.0001,
      applyFunding: false,
      applySpread: true,
      spreadRate: 0.0001,
    },
  ],
  costAssumptions: {
    feeRate: 0.0004,
    slippageRate: 0.0002,
    fundingRate: 0.0001,
    applyFunding: false,
    applySpread: true,
    spreadRate: 0.0001,
  },
} as never;

beforeEach(() => {
  routeMocks.executeTool.mockReset();
  routeMocks.strategyHash.mockReset().mockReturnValue("canonical-strategy-hash-fixture");
  isolatedRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-candidate-paper-route-"));
  for (const key of environmentKeys) originalEnvironment.set(key, process.env[key]);
  process.env.REXTORA_DATA_DIR = path.join(isolatedRoot, "data");
  process.env.REXTORA_STRATEGIES_DIR = path.join(isolatedRoot, "data", "strategies");
  process.env.REXTORA_STRATEGY_SEARCH_DIR = path.join(isolatedRoot, "data", "strategy-search");
  process.env.REXTORA_REASONING_AUDIT_DIR = path.join(isolatedRoot, "data", "audit");
  process.env.AGENT_V2_REASONING_ENABLED = "1";
  delete process.env.AGENT_V2_REASONING_EMERGENCY_DISABLE;
  delete process.env.OPENAI_API_KEY;
  delete process.env.GEMINI_API_KEY;
  delete process.env.GOOGLE_API_KEY;
});

afterEach(() => {
  for (const key of environmentKeys) {
    const value = originalEnvironment.get(key);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  originalEnvironment.clear();
  if (isolatedRoot) fs.rmSync(isolatedRoot, { recursive: true, force: true });
  isolatedRoot = "";
});

describe("candidate-specific Paper route run selection", () => {
  it("blocks Paper preparation for NO_RECOMMENDATION even when stale strategy context exists", async () => {
    const owner = await ensureTestUser("ceo");
    const noRecommendationReport = {
      ...exactWindowReport,
      recommendation: { status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] },
      candidateReviewPolicy: { eligibleCandidateEvidenceRefs: [] },
    };
    routeMocks.executeTool.mockImplementation(async ({ toolId }: { toolId: string }) => {
      if (toolId === "paper.status") {
        return { ok: true, data: { activeStatus: null, sessionCount: 0 } };
      }
      if (toolId === "research.summary") {
        return { ok: true, data: { report: noRecommendationReport } };
      }
      return { ok: false, error: "unexpected_tool" };
    });

    const response = await POST(await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "후보 2 모의매매 계획 준비해줘",
        selectedBacktestRunId: "bt_window_b",
        sessionId: "agent_candidatepaper_norec01",
        turnId: "candidate_paper_no_recommendation_0001",
        history: [],
        entityMemory: {
          strategyId: "stale_unrelated_strategy",
          strategyLabel: "stale unrelated strategy",
          jobId: "search_selected_1",
          runId: "bt_window_a",
        },
      }),
    }));
    const body = await response.json() as {
      safetyBlocked?: boolean;
      safetyReasonKo?: string;
      recommendedActionKo?: string;
      conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
      scope?: { strategyId?: string | null; runId?: string | null; jobId?: string | null };
      plan?: unknown;
      proposedAction?: unknown;
      executionResult?: unknown;
    };

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.safetyBlocked).toBe(true);
    expect(body.conversationRoute?.mode).toBe("DIRECT_ANSWER");
    expect(body.conversationRoute?.requestedWriteTools).toEqual([]);
    expect(body.plan ?? null).toBeNull();
    expect(body.proposedAction ?? null).toBeNull();
    expect(body.executionResult).toBeUndefined();
    expect(body.scope).toMatchObject({ strategyId: null, runId: null, jobId: null });
    expect(body.recommendedActionKo).toContain("모의매매 준비를 보류");
    expect(body.recommendedActionKo).not.toContain("승인");
    expect(routeMocks.executeTool.mock.calls.map(([input]) => input.toolId).sort()).toEqual([
      "paper.status",
      "research.summary",
    ]);
    expect(routeMocks.executeTool.mock.calls.map(([input]) => input.toolId)).not.toContain("paper.prepare");
    expect(body.safetyReasonKo).toContain("근거");
  });

  it("re-resolves the explicitly selected exact-window run and persists only a pending approval plan", async () => {
    const owner = await ensureTestUser("ceo");
    routeMocks.executeTool.mockImplementation(async ({ toolId }: { toolId: string }) => {
      if (toolId === "paper.status") {
        return { ok: true, data: { activeStatus: null, sessionCount: 0 } };
      }
      if (toolId === "research.summary") {
        return { ok: true, data: { report: exactWindowReport } };
      }
      return { ok: false, error: "unexpected_tool" };
    });

    const response = await POST(await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "후보 2 모의매매 계획 준비해줘",
        selectedBacktestRunId: "bt_window_b",
        sessionId: "agent_candidatepaperroute01",
        turnId: "candidate_paper_route_selection_turn_0001",
        history: [],
        entityMemory: {
          strategyId: "stale_unrelated_strategy",
          strategyLabel: "stale unrelated strategy",
          jobId: "search_selected_1",
          runId: "bt_window_a",
        },
      }),
    }));
    const body = await response.json() as {
      conversationRoute?: { mode?: string; requestedWriteTools?: string[] };
      plan?: {
        typedCommand?: { parameters?: Record<string, unknown> } | null;
        proposedAction?: { parameters?: Record<string, unknown> };
      } | null;
      executionResult?: unknown;
      safetyBlocked?: boolean;
    };

    expect(response.status, JSON.stringify(body)).toBe(200);
    expect(body.conversationRoute, JSON.stringify(body)).toMatchObject({ mode: "PLAN_AND_APPROVE", requestedWriteTools: ["paper.prepare"] });
    expect(body.safetyBlocked).not.toBe(true);
    expect(body.executionResult).toBeUndefined();
    expect(routeMocks.executeTool).toHaveBeenCalledWith(expect.objectContaining({
      toolId: "research.summary",
      context: expect.objectContaining({ userId: owner.user.userId }),
    }));
    expect(body.plan).toMatchObject({
      requiresApproval: true,
      executionStarted: false,
      typedCommand: {
        commandType: "prepare_paper_session",
        parameters: {
        strategyId: "strategy_owner_fixture",
        strategyHash: "canonical-strategy-hash-fixture",
        backtestRunId: "bt_window_b",
        sourceResearchJobId: "search_selected_1",
        sourceTrialIteration: 42,
      },
      },
    });
    expect(JSON.stringify(body.plan)).not.toContain("stale_unrelated_strategy");

    const tamperedResponse = await POST(await authedRequest("http://localhost/api/rextora/agent", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        query: "후보 2 모의매매 계획 준비해줘",
        selectedBacktestRunId: "bt_unrelated_period",
        sessionId: "agent_candidatepaperroute02",
        turnId: "candidate_paper_route_selection_turn_0002",
        history: [],
        entityMemory: {
          strategyId: "stale_unrelated_strategy",
          strategyLabel: "stale unrelated strategy",
          jobId: "search_selected_1",
          runId: "bt_window_a",
        },
      }),
    }));
    const tamperedBody = await tamperedResponse.json() as {
      safetyBlocked?: boolean;
      plan?: { typedCommand?: unknown } | null;
      proposedAction?: unknown;
      executionResult?: unknown;
    };
    expect(tamperedResponse.status).toBe(200);
    expect(tamperedBody.safetyBlocked).toBe(true);
    expect(tamperedBody.plan?.typedCommand ?? null).toBeNull();
    expect(tamperedBody.proposedAction ?? null).toBeNull();
    expect(tamperedBody.executionResult).toBeUndefined();
    expect(routeMocks.executeTool.mock.calls.map(([input]) => input.toolId))
      .not.toContain("paper.prepare");
  });
});
