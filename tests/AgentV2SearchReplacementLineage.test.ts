import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  readApprovalExecutionReceipt,
  writeApprovalExecutionReceipt,
  claimApprovalExecution,
} from "../src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import {
  persistApprovedExecution,
  persistReasoningProposal,
} from "../src/lib/rextora/agent/v2/orchestration/reasoningTaskBridge";
import { findPlanV2, readPlanLedger } from "../src/lib/rextora/agent/v2/planner";
import { readTaskLedger } from "../src/lib/rextora/agent/v2/tasks";

const sessionId = "agent_search_replacement_lineage";
let root = "";
let oldEnvironment: Record<string, string | undefined> = {};

function proposal(input: {
  reasoningId: string;
  steps: Array<{
    stepId: string;
    toolId: string;
    arguments: Record<string, unknown>;
    dependsOn: string[];
  }>;
}) {
  return {
    reasoningId: input.reasoningId,
    sessionId,
    goal: "AI Desk Search lifecycle",
    decision: "검증된 Search 계획 검토",
    conclusionKo: "승인 후 기존 Search 서비스를 사용합니다.",
    requiresApproval: true,
    toolPlan: input.steps.map((step, index) => ({
      ...step,
      purpose: step.toolId,
      expectedResult: "persisted Search receipt",
      requiresApproval: true,
      executionOrder: index + 1,
      onFailure: "abort" as const,
      status: "pending" as const,
    })),
  } as Parameters<typeof persistReasoningProposal>[1];
}

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-search-lineage-"));
  oldEnvironment = Object.fromEntries([
    "REXTORA_DATA_DIR",
    "REXTORA_AGENT_TASKS_DIR",
    "REXTORA_AGENT_PLANS_DIR",
    "REXTORA_AGENT_APPROVAL_RECEIPTS_DIR",
  ].map((key) => [key, process.env[key]]));
  process.env.REXTORA_DATA_DIR = root;
  process.env.REXTORA_AGENT_TASKS_DIR = path.join(root, "agent-tasks");
  process.env.REXTORA_AGENT_PLANS_DIR = path.join(root, "agent-plans-v2");
  process.env.REXTORA_AGENT_APPROVAL_RECEIPTS_DIR = path.join(root, "approval-receipts");
});

afterEach(() => {
  for (const [key, value] of Object.entries(oldEnvironment)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  fs.rmSync(root, { recursive: true, force: true });
});

describe("persisted AI Search replacement lineage", () => {
  it("reconstructs old and replacement Search IDs after the approved replacement is reloaded", () => {
    const firstProposal = proposal({
      reasoningId: "lineage_first_search",
      steps: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody: { symbols: ["BTCUSDT"], timeframe: "15m" } },
          dependsOn: [],
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["create_search"],
        },
      ],
    });
    expect(persistReasoningProposal(sessionId, firstProposal)).toBe(true);
    expect(firstProposal.planId).toBeTruthy();
    expect(firstProposal.approvalId).toBeTruthy();

    const firstPlanId = firstProposal.planId!;
    const firstApprovalId = firstProposal.approvalId!;
    persistApprovedExecution({
      sessionId,
      planId: firstPlanId,
      approvalId: firstApprovalId,
      ok: true,
      jobId: "search_lineage_old",
      runId: null,
      paperSessionId: null,
    });
    writeApprovalExecutionReceipt({
      sessionId,
      planId: firstPlanId,
      approvalId: firstApprovalId,
      ok: true,
      jobId: "search_lineage_old",
      runId: null,
      paperSessionId: null,
      summaryKo: "기존 Search 생성·시작 확인",
      executedAt: "2026-10-26T00:00:00.000Z",
      stepToolIds: ["search.create", "search.start"],
    });

    const replacementProposal = proposal({
      reasoningId: "lineage_replacement_search",
      steps: [
        {
          stepId: "cancel_search",
          toolId: "search.cancel",
          arguments: { jobId: "search_lineage_old" },
          dependsOn: [],
        },
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: {
            createBody: { symbols: ["BTCUSDT"], timeframe: "1h" },
            researchObjectiveKo: "BTCUSDT 1h 대체 연구",
          },
          dependsOn: ["cancel_search"],
        },
        {
          stepId: "start_search",
          toolId: "search.start",
          arguments: { jobId: "$create_search.jobId" },
          dependsOn: ["cancel_search", "create_search"],
        },
      ],
    });
    expect(persistReasoningProposal(sessionId, replacementProposal)).toBe(true);
    expect(replacementProposal.planId).toBeTruthy();
    expect(replacementProposal.approvalId).toBeTruthy();

    const replacementPlanId = replacementProposal.planId!;
    const replacementApprovalId = replacementProposal.approvalId!;
    const previousPlan = findPlanV2(sessionId, firstPlanId);
    const replacementPlan = findPlanV2(sessionId, replacementPlanId);
    expect(previousPlan).toMatchObject({
      status: "superseded",
      supersededByPlanId: replacementPlanId,
    });
    expect(replacementPlan).toMatchObject({
      status: "awaiting_approval",
      supersedesPlanId: firstPlanId,
      steps: expect.arrayContaining([expect.objectContaining({
        toolId: "search.cancel",
        arguments: { jobId: "search_lineage_old" },
      })]),
    });

    persistApprovedExecution({
      sessionId,
      planId: replacementPlanId,
      approvalId: replacementApprovalId,
      ok: true,
      jobId: "search_lineage_new",
      runId: null,
      paperSessionId: null,
    });
    writeApprovalExecutionReceipt({
      sessionId,
      planId: replacementPlanId,
      approvalId: replacementApprovalId,
      ok: true,
      jobId: "search_lineage_new",
      runId: null,
      paperSessionId: null,
      summaryKo: "대체 Search 생성·시작 확인",
      executedAt: "2026-10-26T00:01:00.000Z",
      stepToolIds: ["search.cancel", "search.create", "search.start"],
    });

    // Read all correlation records back from their persisted stores.
    const reloadedPlans = readPlanLedger(sessionId).plans;
    const reloadedTask = readTaskLedger(sessionId).tasks[0];
    const oldReceipt = readApprovalExecutionReceipt({ sessionId, approvalId: firstApprovalId });
    const newReceipt = readApprovalExecutionReceipt({ sessionId, approvalId: replacementApprovalId });
    expect(reloadedPlans.find((plan) => plan.planId === replacementPlanId)?.supersedesPlanId)
      .toBe(firstPlanId);
    expect(reloadedTask).toMatchObject({
      planId: replacementPlanId,
      state: "monitoring",
      engineRefs: { searchJobId: "search_lineage_new" },
    });
    expect(oldReceipt).toMatchObject({ planId: firstPlanId, jobId: "search_lineage_old" });
    expect(newReceipt).toMatchObject({ planId: replacementPlanId, jobId: "search_lineage_new" });

    const duplicateApproval = claimApprovalExecution({
      sessionId,
      approvalId: replacementApprovalId,
      planId: replacementPlanId,
    });
    expect(duplicateApproval.claimed).toBe(false);
    if (!duplicateApproval.claimed) {
      expect(duplicateApproval.receipt).toMatchObject({
        planId: replacementPlanId,
        jobId: "search_lineage_new",
      });
    }
    expect(findPlanV2("agent_another_session", firstPlanId)).toBeNull();
    expect(readApprovalExecutionReceipt({
      sessionId: "agent_another_session",
      approvalId: replacementApprovalId,
    })).toBeNull();
  });
});
