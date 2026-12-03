import {
  PROPOSED_ACTION_TTL_MS,
  createProposedAction,
  proposedActionToCardAction,
  type ProposedAction,
} from "@/src/lib/rextora/agent/proposedAction";
import type { AgentPlanDraft } from "@/src/lib/rextora/agent/planDrafts";
import { buildStrategySearchDraftHref } from "@/components/rextora/strategySearch/draftQuery";
import { getCommand } from "@/src/lib/rextora/agent/commandStore";
import { validateCommandSchema } from "@/src/lib/rextora/agent/typedCommand";
import { findLatestSessionApprovalReceipt, readApprovalExecutionReceipt } from "../approval/approvalExecutionStore";
import { findPlanV2, meaningfulPlanHash } from "../planner";
import { readTaskLedger } from "../tasks/taskStore";
import { getToolById } from "../tools/registry";
import type { LastExecutionRef, PersistedConversationTurn } from "./sessionTypes";

function text(value: unknown): string | null {
  return typeof value === "string" && value.trim() ? value.trim() : null;
}

function objectRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function firstToolRoute(toolId: string): {
  actionType: ProposedAction["actionType"];
  targetRoute: string;
} {
  if (toolId.startsWith("search.")) {
    return { actionType: "prepare_search_plan", targetRoute: "/strategy-search" };
  }
  if (toolId === "backtest.run") {
    return { actionType: "open_backtest", targetRoute: "/backtest" };
  }
  if (toolId.startsWith("paper.")) {
    return { actionType: "open_paper_approval", targetRoute: "/paper-trading" };
  }
  if (toolId.startsWith("results.")) {
    return { actionType: "open_results", targetRoute: "/results" };
  }
  return { actionType: "navigate", targetRoute: "/ai-desk" };
}

/** Rebuild the one displayable approval from the scoped plan/task stores. */
export function projectPendingSessionApproval(
  sessionId: string,
): ProposedAction | null {
  const task = [...readTaskLedger(sessionId).tasks]
    .reverse()
    .find((item) => item.state === "awaiting_approval");
  if (!task?.planId || !task.planHash) return null;

  const plan = findPlanV2(sessionId, task.planId);
  if (
    !plan || plan.sessionId !== sessionId || plan.status !== "awaiting_approval" ||
    !plan.approvalId || plan.planId !== task.planId ||
    plan.meaningfulHash !== task.planHash ||
    meaningfulPlanHash(plan) !== plan.meaningfulHash ||
    readApprovalExecutionReceipt({ sessionId, approvalId: plan.approvalId })
  ) return null;

  const firstStep = plan.steps.find((step) => step.requiresApproval);
  const definition = firstStep ? getToolById(firstStep.toolId) : null;
  if (!firstStep || !definition || !definition.requiresApproval) return null;

  const createdAtMs = Date.parse(plan.createdAt);
  if (!Number.isFinite(createdAtMs)) return null;
  const expiresAtMs = createdAtMs + PROPOSED_ACTION_TTL_MS;
  if (expiresAtMs <= Date.now()) return null;

  const toolPlan = plan.steps.map((step, index) => {
    const tool = getToolById(step.toolId);
    if (!tool || tool.requiresApproval !== step.requiresApproval) return null;
    return {
      stepId: step.stepId,
      toolId: step.toolId,
      arguments: step.arguments,
      dependsOn: [...step.dependsOn],
      purpose: tool.name,
      expectedResult: tool.description,
      requiresApproval: tool.requiresApproval,
      executionOrder: index + 1,
      onFailure: "abort" as const,
      status: "pending" as const,
    };
  });
  if (toolPlan.some((step) => step === null)) return null;

  const args = firstStep.arguments;
  const searchBody = args.createBody && typeof args.createBody === "object"
    ? args.createBody as Record<string, unknown>
    : null;
  const rawSymbols = searchBody?.symbols;
  const symbol = text(args.symbol) ?? text(searchBody?.symbol) ??
    (Array.isArray(rawSymbols) ? text(rawSymbols[0]) : text(rawSymbols));
  const timeframe = text(args.timeframe) ?? text(searchBody?.timeframe);
  const route = firstToolRoute(firstStep.toolId);
  const candidateRank = Number(args.candidateRank);
  const displayedSummary = firstStep.toolId === "results.promote" &&
      Number.isInteger(candidateRank) && candidateRank > 0
    ? `저장 보고서의 후보 ${candidateRank}를 전략으로 등록`
    : firstStep.toolId === "results.promote" && args.mode === "top"
      ? "저장된 최상위 탐색 후보를 전략으로 등록"
      : text(plan.display.conclusionKo) ?? definition.name;

  return {
    actionId: plan.approvalId,
    actionType: route.actionType,
    summary: displayedSummary,
    reason: "서버에 저장된 계획과 실행 조건을 확인해 승인할 수 있습니다.",
    targetRoute: route.targetRoute,
    strategyId: text(args.strategyId),
    jobId: text(args.jobId),
    runId: text(args.runId),
    symbol,
    timeframe,
    parameters: {
      planId: plan.planId,
      requestHash: plan.meaningfulHash,
      toolPlan,
    },
    requiresApproval: true,
    riskLevel: firstStep.toolId === "paper.prepare" ? "medium" : "low",
    blockedReason: null,
    createdAt: plan.createdAt,
    expiresAt: new Date(expiresAtMs).toISOString(),
  };
}

/** Rebuild a legacy typed-command plan from the owner's saved command record. */
export function projectPendingTypedCommandPlan(
  candidate: AgentPlanDraft | null | undefined,
  ownerUserId: string,
): AgentPlanDraft | null {
  const commandId = text(candidate?.typedCommand?.commandId);
  if (!commandId || !ownerUserId.trim()) return null;
  const command = getCommand(commandId, ownerUserId);
  const expiresAtMs = Date.parse(command?.expiresAt ?? "");
  if (
    !command || command.approvalStatus !== "pending_approval" ||
    command.executionStatus !== "not_started" ||
    !Number.isFinite(expiresAtMs) || expiresAtMs <= Date.now() ||
    !validateCommandSchema(command).ok
  ) return null;

  const kind = command.commandType === "create_strategy_search_job"
    ? "search_plan"
    : command.commandType === "run_backtest"
      ? "backtest_plan"
      : "paper_plan";
  const titleKo = command.commandType === "create_strategy_search_job"
    ? "탐색 계획"
    : command.commandType === "run_backtest"
      ? "백테스트 계획"
      : "모의매매 계획";
  const commandParameters = objectRecord(command.parameters) ?? {};
  const commandCreateBody = objectRecord(commandParameters.createBody);
  const commandOperatorPlan = objectRecord(commandCreateBody?.operatorPlan);
  const commandSymbols = Array.isArray(commandCreateBody?.symbols)
    ? commandCreateBody.symbols.filter((item): item is string => typeof item === "string")
    : [];
  const commandSpaces = Array.isArray(commandOperatorPlan?.selectedSpaceIds)
    ? commandOperatorPlan.selectedSpaceIds.filter((item): item is string => typeof item === "string")
    : [];
  const searchReviewRoute = commandCreateBody && command.commandType === "create_strategy_search_job"
    ? buildStrategySearchDraftHref({
        symbol: text(command.symbol) ?? commandSymbols[0] ?? "BTCUSDT",
        timeframe: text(command.timeframe) ?? text(commandCreateBody.timeframe) ?? "15m",
        spaces: commandSpaces,
        createBody: commandCreateBody,
      })
    : "/strategy-search";
  const action = command.commandType === "create_strategy_search_job"
    ? { actionType: "prepare_search_plan" as const, targetRoute: searchReviewRoute, summary: "탐색 계획 검토" }
    : command.commandType === "run_backtest"
      ? { actionType: "open_backtest" as const, targetRoute: "/backtest", summary: "백테스트 계획 검토" }
      : { actionType: "open_paper_approval" as const, targetRoute: "/paper-trading", summary: "모의매매 계획 검토" };
  const factKeys: Record<string, string> = {
    "분석 기간": "analysisPeriod",
    "비용 가정": "costAssumptions",
  };
  const facts = command.factsSnapshot.map((item, index) => ({
    key: factKeys[item.labelKo] ?? `saved_${index + 1}`,
    labelKo: item.labelKo,
    value: item.value,
  }));
  const summaryFields = facts.filter((item) => ["심볼", "조사 시장", "타임프레임", "패턴"].includes(item.labelKo));
  const summaryKo = summaryFields.map((item) => item.value).filter(Boolean).join(" · ") || action.summary;
  const proposedAction = createProposedAction({
    actionId: command.commandId,
    actionType: action.actionType,
    summary: action.summary,
    reason: "서버에 저장된 사용자 승인 명령을 확인해 주세요.",
    targetRoute: action.targetRoute,
    strategyId: command.strategyId,
    jobId: command.jobId,
    runId: command.runId,
    symbol: command.symbol,
    timeframe: command.timeframe,
    parameters: {
      typedCommandId: command.commandId,
      requestHash: command.requestHash,
    },
    requiresApproval: true,
    riskLevel: command.commandType === "prepare_paper_session" ? "medium" : "low",
    blockedReason: null,
    ttlMs: Math.max(1, expiresAtMs - Date.now()),
  });
  proposedAction.createdAt = command.createdAt;
  proposedAction.expiresAt = command.expiresAt;

  return {
    kind,
    titleKo,
    summaryKo,
    fields: facts,
    estimatedScopeKo: summaryKo,
    executionStarted: false,
    requiresApproval: true,
    validationOk: true,
    validationIssues: [],
    proposedAction,
    reviewRoute: action.targetRoute,
    openRoute: action.targetRoute,
    typedCommand: command,
  };
}

/**
 * Approval-bearing drafts must come from an owner-scoped saved command.
 * Read-only informational drafts remain available for UI continuity.
 */
export function projectSessionPendingPlan(
  candidate: AgentPlanDraft | null | undefined,
  ownerUserId: string,
): AgentPlanDraft | null {
  if (!candidate) return null;
  if (candidate.typedCommand) {
    return projectPendingTypedCommandPlan(candidate, ownerUserId);
  }
  return candidate.requiresApproval ? null : candidate;
}

export function projectPendingSessionApprovalForOwner(input: {
  sessionId: string;
  ownerUserId: string;
  candidatePlan?: AgentPlanDraft | null;
}): ProposedAction | null {
  return projectPendingSessionApproval(input.sessionId) ??
    projectPendingTypedCommandPlan(input.candidatePlan, input.ownerUserId)?.proposedAction ??
    null;
}

/** The only durable execution display is a terminal owner-session receipt. */
export function projectLastSessionExecution(
  sessionId: string,
): LastExecutionRef | null {
  const receipt = findLatestSessionApprovalReceipt(sessionId);
  if (!receipt || receipt.inFlight) return null;
  return {
    commandId: `approval_receipt_${receipt.approvalId}`,
    commandType: receipt.stepToolIds.join(",") || "tool_plan",
    executionStatus: receipt.ok ? "succeeded" : "failed",
    jobId: receipt.jobId,
    runId: receipt.runId,
    summaryKo: receipt.summaryKo,
    executedAt: receipt.executedAt,
  };
}

/**
 * Remove client-authored approval/execution claims from a persisted turn.
 * Keep a plan action only when it matches the scoped server plan, and rebuild
 * a terminal result only from the matching durable approval receipt.
 */
export function projectConversationApprovalClaims(
  turn: PersistedConversationTurn,
  sessionId: string,
  ownerUserId: string,
  options: { showExecutionReceipt?: boolean } = {},
): PersistedConversationTurn {
  const response = turn.response;
  if (!response) return turn;
  const hasApprovalClaim = Boolean(
    response.proposedAction || response.executionResult || response.plan?.requiresApproval,
  );
  if (!hasApprovalClaim) return turn;

  const clientApprovalId = text(response.proposedAction?.actionId);
  const clientExecutionId = text(response.executionResult?.commandId);
  const receiptId = clientApprovalId ?? (clientExecutionId?.startsWith("approval_receipt_")
    ? clientExecutionId.slice("approval_receipt_".length)
    : clientExecutionId);
  const receipt = receiptId
    ? readApprovalExecutionReceipt({ sessionId, approvalId: receiptId })
    : null;
  if (receipt && options.showExecutionReceipt === false) {
    const summary = "이 승인 실행의 결과는 이어지는 대화 응답에 표시됩니다.";
    return {
      ...turn,
      response: {
        ...response,
        conclusionKo: summary,
        explanationKo: "같은 승인 실행의 결과를 대화 기록에 중복 표시하지 않습니다.",
        interpretationKo: `${summary} 같은 실행 영수증은 한 번만 표시됩니다.`,
        facts: [],
        actions: [],
        proposedAction: null,
        plan: null,
        decision: null,
        researchReport: null,
        workspace: null,
        executionResult: null,
        scope: { route: null, jobId: null, runId: null },
      },
    };
  }
  const typedPlan = projectSessionPendingPlan(response.plan, ownerUserId);
  const pending = projectPendingSessionApprovalForOwner({
    sessionId,
    ownerUserId,
    candidatePlan: typedPlan,
  });
  const approvedAction = !receipt && pending && (
    pending.actionId === clientApprovalId ||
    pending.actionId === text(response.plan?.typedCommand?.commandId) ||
    (typedPlan?.typedCommand && typedPlan.typedCommand.commandId === clientApprovalId)
  ) ? pending : null;

  const executionResult = receipt
    ? {
        commandId: `approval_receipt_${receipt.approvalId}`,
        commandType: receipt.stepToolIds.join(",") || "tool_plan",
        executionStatus: receipt.inFlight
          ? "outcome_unknown"
          : receipt.ok
            ? "succeeded"
            : "failed",
        resultReference: null,
        jobId: receipt.jobId,
        runId: receipt.runId,
        alreadyExecuted: !receipt.inFlight,
        summaryKo: receipt.summaryKo,
      }
    : null;
  const cardAction = approvedAction
    ? proposedActionToCardAction(approvedAction)
    : null;
  const terminalSummary = receipt
    ? receipt.inFlight
      ? "승인 실행의 완료 여부를 확인할 수 없습니다. 저장된 실행 기록을 확인해 주세요."
      : receipt.summaryKo
    : "저장된 승인 계획을 확인할 수 없어 실행하지 않았습니다.";
  const conclusionKo = approvedAction?.summary ?? terminalSummary;
  const explanationKo = approvedAction
    ? approvedAction.reason
    : receipt
      ? "서버에 저장된 승인 실행 영수증의 상태입니다."
      : "클라이언트 기록만으로는 승인이나 실행이 확인되지 않습니다.";

  return {
    ...turn,
    response: {
      ...response,
      conclusionKo,
      explanationKo,
      interpretationKo: [conclusionKo, explanationKo].filter(Boolean).join(" "),
      facts: [],
      actions: cardAction ? [cardAction] : [],
      proposedAction: approvedAction,
      plan: approvedAction ? typedPlan : null,
      decision: null,
      researchReport: null,
      workspace: null,
      executionResult,
      scope: approvedAction
        ? {
            route: approvedAction.targetRoute,
            strategyId: approvedAction.strategyId,
            jobId: approvedAction.jobId,
            runId: approvedAction.runId,
            symbol: approvedAction.symbol,
            timeframe: approvedAction.timeframe,
          }
        : {
            route: null,
            strategyId: null,
            jobId: receipt?.jobId ?? null,
            runId: receipt?.runId ?? null,
            paperSessionId: receipt?.paperSessionId ?? null,
          },
    },
  };
}
