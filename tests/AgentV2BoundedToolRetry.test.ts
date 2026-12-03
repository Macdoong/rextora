import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ToolPlanItem } from "../src/lib/rextora/agent/v2/reasoning/reasoningTypes";
import type { ToolResult } from "../src/lib/rextora/agent/v2/tools/toolResult";

const mocks = vi.hoisted(() => ({ executeTool: vi.fn() }));

vi.mock("../src/lib/rextora/agent/v2/tools/toolExecutor", () => ({
  executeTool: mocks.executeTool,
}));
vi.mock("../src/lib/rextora/agent/v2/lifecycle", () => ({
  recordToolResultLifecycle: vi.fn(),
}));

import { executeApprovedToolPlan } from "../src/lib/rextora/agent/v2/reasoning/reasoningExecution";

function planStep(overrides: Partial<ToolPlanItem> = {}): ToolPlanItem {
  return {
    stepId: "read_status",
    toolId: "search.status",
    arguments: { jobId: "isolated-job" },
    dependsOn: [],
    purpose: "isolated retry fixture",
    expectedResult: "read result",
    requiresApproval: false,
    executionOrder: 1,
    onFailure: "retry_once",
    status: "pending",
    ...overrides,
  };
}

function result(input: {
  ok: boolean;
  executionMode: "read" | "write";
  message?: string;
  data?: Record<string, unknown> | null;
}): ToolResult {
  return {
    ok: input.ok,
    status: input.ok ? "ok" : "execution_error",
    toolId: input.executionMode === "read" ? "search.status" : "search.create",
    data: input.ok ? input.data ?? { status: "completed" } : null,
    errorCode: input.ok ? null : "FIXTURE_FAILURE",
    errorMessage: input.ok ? null : input.message ?? "fixture failure",
    durationMs: 0,
    approved: true,
    requiresApproval: input.executionMode === "write",
    audited: true,
    meta: {
      category: input.executionMode === "read" ? "search" : "search",
      executionMode: input.executionMode,
      sessionId: "isolated-session",
    },
  };
}

const context = {
  plan: [] as ToolPlanItem[],
  sessionId: "isolated-session",
  approvalId: "isolated-approval",
  userId: "isolated-user",
  userRole: "operator" as const,
};

describe("Agent V2 bounded tool-plan retry", () => {
  beforeEach(() => mocks.executeTool.mockReset());
  afterEach(() => vi.restoreAllMocks());

  it("retries a failed read exactly once and succeeds when the retry succeeds", async () => {
    mocks.executeTool
      .mockResolvedValueOnce(result({ ok: false, executionMode: "read" }))
      .mockResolvedValueOnce(result({ ok: true, executionMode: "read" }));

    const execution = await executeApprovedToolPlan({
      ...context,
      plan: [planStep()],
    });

    expect(mocks.executeTool).toHaveBeenCalledTimes(2);
    expect(execution.ok).toBe(true);
    expect(execution.steps).toHaveLength(1);
    expect(execution.steps[0]?.result.ok).toBe(true);
  });

  it("stops after one failed read retry and does not execute dependent writes", async () => {
    mocks.executeTool.mockResolvedValue(
      result({ ok: false, executionMode: "read" }),
    );

    const execution = await executeApprovedToolPlan({
      ...context,
      plan: [
        planStep(),
        planStep({
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody: {} },
          dependsOn: ["read_status"],
          requiresApproval: true,
          executionOrder: 2,
          onFailure: "abort",
        }),
      ],
    });

    expect(mocks.executeTool).toHaveBeenCalledTimes(2);
    expect(mocks.executeTool.mock.calls.map(([call]) => call.toolId)).toEqual([
      "search.status",
      "search.status",
    ]);
    expect(execution.ok).toBe(false);
    expect(execution.steps).toHaveLength(1);
    expect(execution.steps[0]?.result.errorCode).toBe("FIXTURE_FAILURE");
  });

  it("never automatically retries a write and aborts its dependent plan", async () => {
    mocks.executeTool.mockResolvedValue(
      result({ ok: false, executionMode: "write", message: "outcome unknown" }),
    );

    const execution = await executeApprovedToolPlan({
      ...context,
      plan: [
        planStep({
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody: {} },
          requiresApproval: true,
          onFailure: "retry_once",
        }),
        planStep({
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
          requiresApproval: true,
          executionOrder: 2,
          onFailure: "abort",
        }),
      ],
    });

    expect(mocks.executeTool).toHaveBeenCalledTimes(1);
    expect(execution.ok).toBe(false);
    expect(execution.steps).toHaveLength(1);
    expect(execution.steps[0]?.result.errorMessage).toBe("outcome unknown");
  });

  it("does not create a replacement while cancellation is only requested", async () => {
    mocks.executeTool.mockImplementation(async () =>
      result({
        ok: true,
        executionMode: "write",
        data: { jobId: "old-job", status: "cancel_requested" },
      })
    );

    const execution = await executeApprovedToolPlan({
      ...context,
      plan: [
        planStep({
          stepId: "cancel_running",
          toolId: "search.cancel",
          arguments: { jobId: "old-job" },
          requiresApproval: true,
          executionOrder: 1,
          onFailure: "abort",
        }),
        planStep({
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody: {} },
          dependsOn: ["cancel_running"],
          requiresApproval: true,
          executionOrder: 2,
          onFailure: "abort",
        }),
        planStep({
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["cancel_running", "create_search"],
          requiresApproval: true,
          executionOrder: 3,
          onFailure: "abort",
        }),
      ],
    });

    expect(mocks.executeTool.mock.calls.map(([call]) => call.toolId)).toEqual([
      "search.cancel",
    ]);
    expect(execution.ok).toBe(false);
    expect(execution.steps).toHaveLength(1);
    expect(execution.steps[0]?.result.errorCode).toBe("CANCELLATION_PENDING");
    expect(execution.steps[0]?.result.data).toEqual({
      jobId: "old-job",
      status: "cancel_requested",
    });
  });

  it("accepts an approved standalone cancellation request while the job transitions", async () => {
    mocks.executeTool.mockResolvedValue(
      result({
        ok: true,
        executionMode: "write",
        data: { jobId: "old-job", status: "cancel_requested" },
      }),
    );

    const execution = await executeApprovedToolPlan({
      ...context,
      plan: [
        planStep({
          stepId: "cancel_search",
          toolId: "search.cancel",
          arguments: { jobId: "old-job" },
          requiresApproval: true,
          onFailure: "abort",
        }),
      ],
    });

    expect(mocks.executeTool).toHaveBeenCalledTimes(1);
    expect(execution.ok).toBe(true);
    expect(execution.steps[0]?.result.data).toEqual({
      jobId: "old-job",
      status: "cancel_requested",
    });
    expect(execution.jobId).toBe("old-job");
  });
});
