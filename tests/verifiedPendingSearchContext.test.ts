import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { saveCommand } from "@/src/lib/rextora/agent/commandStore";
import { searchPlanToAgentPlan } from "@/src/lib/rextora/agent/planDrafts";
import { buildSearchPlanDraft } from "@/src/lib/rextora/agent/searchPlanDraft";
import { createPlanV2, savePlanV2 } from "@/src/lib/rextora/agent/v2/planner";
import { projectPendingTypedCommandPlan } from "@/src/lib/rextora/agent/v2/session/sessionApprovalProjection";
import { verifiedPendingSearchContext } from "@/src/lib/rextora/agent/verifiedPendingSearchContext";

const previousCommandsRoot = process.env.REXTORA_AGENT_COMMANDS_DIR;
const previousPlansRoot = process.env.REXTORA_AGENT_PLANS_DIR;
const roots: string[] = [];

afterEach(() => {
  process.env.REXTORA_AGENT_COMMANDS_DIR = previousCommandsRoot;
  process.env.REXTORA_AGENT_PLANS_DIR = previousPlansRoot;
  for (const root of roots.splice(0)) {
    fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("owner-verified pending Search context recovery", () => {
  it("recovers the exact persisted guardrails from an approval action when the session plan projection is absent", () => {
    const commandRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-pending-search-context-"));
    roots.push(commandRoot);
    process.env.REXTORA_AGENT_COMMANDS_DIR = commandRoot;
    const ownerUserId = "usr_pending_search_context_owner";
    const objectiveKo = "BTCUSDT 15분봉에서 최대 낙폭 12% 이하, 최소 거래 30회 이상, 최소 수익률 5% 이상으로 탐색 계획을 준비해 주세요.";
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objectiveKo,
    });
    const plan = searchPlanToAgentPlan(draft);
    const command = plan.typedCommand;
    saveCommand(command!, ownerUserId);
    const projected = projectPendingTypedCommandPlan(plan, ownerUserId);
    const action = projected?.proposedAction;
    expect(command?.commandType).toBe("create_strategy_search_job");
    expect(projected).not.toBeNull();
    expect(action?.actionType).toBe("prepare_search_plan");

    const recovered = verifiedPendingSearchContext(null, ownerUserId, action);
    expect(recovered?.objectiveKo).toBe(objectiveKo);
    expect(recovered?.createBody).toEqual(command!.parameters.createBody);
    expect(verifiedPendingSearchContext(null, "usr_different_owner", action)).toBeNull();
    expect(verifiedPendingSearchContext(null, ownerUserId, {
      ...action!,
      parameters: { ...action!.parameters, requestHash: "tampered" },
    })).toBeNull();
  });

  it("recovers a typed Search only through its exact pending V2 approval and linked command", () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-pending-search-v2-context-"));
    roots.push(root);
    const commandRoot = path.join(root, "commands");
    const plansRoot = path.join(root, "plans");
    process.env.REXTORA_AGENT_COMMANDS_DIR = commandRoot;
    process.env.REXTORA_AGENT_PLANS_DIR = plansRoot;
    const ownerUserId = "usr_pending_search_v2_owner";
    const sessionId = "agent_pending_search_v2_context";
    const objectiveKo = "BTCUSDT 15분봉 조건으로 탐색 계획을 준비해 주세요.";
    const typedPlan = searchPlanToAgentPlan(buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objectiveKo,
    }));
    const command = typedPlan.typedCommand!;
    saveCommand(command, ownerUserId);

    const createBody = command.parameters.createBody as Record<string, unknown>;
    const v2Plan = createPlanV2({
      sessionId,
      goal: objectiveKo,
      parameters: {
        typedCommandId: command.commandId,
        // The V2 reasoning artifact hash and typed-command hash have distinct
        // domains; the owner-scoped command ID and canonical payload link them.
        requestHash: "reasoning_artifact_hash_v2",
      },
      steps: [
        {
          stepId: "create_search",
          toolId: "search.create",
          arguments: { createBody, researchObjectiveKo: objectiveKo },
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
    });
    v2Plan.status = "awaiting_approval";
    v2Plan.approvalId = "pa_pending_search_v2_approval";
    savePlanV2(v2Plan);
    const projectedAction = {
      actionId: v2Plan.approvalId,
      actionType: "prepare_search_plan" as const,
      summary: "Review pending Search",
      reason: "Review the persisted approval.",
      targetRoute: "/strategy-search",
      strategyId: null,
      jobId: null,
      runId: null,
      symbol: "BTCUSDT",
      timeframe: "15m",
      parameters: { planId: v2Plan.planId, requestHash: v2Plan.meaningfulHash },
      requiresApproval: true,
      riskLevel: "low" as const,
      blockedReason: null,
      createdAt: v2Plan.createdAt,
      expiresAt: new Date(Date.now() + 60_000).toISOString(),
    };

    const recovered = verifiedPendingSearchContext(null, ownerUserId, projectedAction, sessionId);
    expect(recovered).toEqual({ objectiveKo, createBody });
    expect(verifiedPendingSearchContext(null, "usr_different_owner", projectedAction, sessionId)).toBeNull();
    expect(verifiedPendingSearchContext(null, ownerUserId, {
      ...projectedAction,
      parameters: { ...projectedAction.parameters, requestHash: "tampered" },
    }, sessionId)).toBeNull();
    expect(verifiedPendingSearchContext(null, ownerUserId, projectedAction, "agent_another_session")).toBeNull();
  });
});
