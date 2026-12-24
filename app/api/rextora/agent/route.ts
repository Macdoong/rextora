import crypto from "node:crypto";
import { NextResponse } from "next/server";
import {
  factsFromResearchReport,
  fetchFactsForIntent,
} from "@/src/lib/rextora/agent/agentDataFetcher";
import {
  buildAgentResponse,
  buildLocalInterpretation,
} from "@/src/lib/rextora/agent/agentResponseBuilder";
import {
  checkIntentSafety,
  checkDataAuthenticity,
} from "@/src/lib/rextora/agent/safetyGuard";
import { callLLM } from "@/src/lib/rextora/agent/agentLLM";
import type {
  AgentLifecycleContext,
  AgentRequest,
  AgentErrorResponse,
  AgentResponse,
  AgentTurn,
  FactItem,
} from "@/src/lib/rextora/agent/types";
import type { EvidencePackage } from "@/src/lib/rextora/agent/llmTypes";
import {
  buildBoundedConversationContext,
  emptyEntityMemory,
  mergeEntityMemory,
  sanitizeHistory,
  type ConversationEntityMemory,
} from "@/src/lib/rextora/agent/conversationContext";
import {
  isProposedActionExpired,
  type ProposedAction,
} from "@/src/lib/rextora/agent/proposedAction";
import { buildDecisionContext } from "@/src/lib/rextora/agent/decisionContext";
import {
  buildSearchPlanDraft,
  resolveSearchPlanResearchObjective,
  searchPlanDraftToFacts,
  shouldSkipProviderForInvalidSearchPlan,
} from "@/src/lib/rextora/agent/searchPlanDraft";
import { applyReusableSearchContext } from "@/src/lib/rextora/agent/reusableSearchContext";
import {
  buildApprovalDraft,
  buildBacktestPlanDraft,
  buildPaperPlanDraft,
  buildRiskReviewDraft,
  planDraftToFacts,
  searchPlanToAgentPlan,
  attachSearchHypothesesToPlan,
  type AgentPlanDraft,
} from "@/src/lib/rextora/agent/planDrafts";
import { buildResearchWorkspaceSummary } from "@/src/lib/rextora/agent/researchWorkspace";
import { resolveExecutableStrategyHash } from "@/src/lib/rextora/agent/strategyCommandIdentity";
import { getReusableCompletedSearch } from "@/src/lib/rextora/agent/completedSearchReuse";
import {
  findCompletedSearchReplay,
  isExplicitResearchRetestRequest,
} from "@/src/lib/rextora/agent/completedSearchReplay";
import { projectCustomerResearchReport } from "@/src/lib/rextora/agent/v2/research/researchReport";
import {
  buildCandidateBacktestToolPlan,
  resolveCandidateBacktestBinding,
  type CandidateBacktestBinding,
} from "@/src/lib/rextora/agent/v2/research/candidateBacktestPlan";
import { buildSearchCreatePlanSteps } from "@/src/lib/rextora/agent/v2/reasoning/toolPlanBuilder";
import {
  buildCandidatePaperToolPlan,
  resolveCandidatePaperBinding,
  type CandidatePaperBinding,
} from "@/src/lib/rextora/agent/v2/research/candidatePaperPlan";
import { paperMonitoringFactsFromTool } from "@/src/lib/rextora/agent/paperMonitoringFacts";
import { paperFollowUpFactsFromTool } from "@/src/lib/rextora/agent/paperFollowUpFacts";
import { detectGoal } from "@/src/lib/rextora/agent/goalDetector";
import {
  extractExplicitSearchSymbol,
  extractExplicitSearchTimeframe,
} from "@/src/lib/rextora/agent/intentParser";
import { workingStateFromEntities } from "@/src/lib/rextora/agent/conversationState";
import {
  classifyExecutionRequest,
  isDirectExecutionRequest,
} from "@/src/lib/rextora/agent/executionRequestClassifier";
import {
  executeApprovedCommand,
  reconcileUnknownTypedSearchApproval,
} from "@/src/lib/rextora/agent/commandExecutor";
import { hashRequest, type TypedCommand } from "@/src/lib/rextora/agent/typedCommand";
import { cancelPendingCommand, getCommand, saveCommand } from "@/src/lib/rextora/agent/commandStore";
import { getSavedBacktest } from "@/src/lib/rextora/backtest/backtestStore";
import {
  BacktestResearchBasisError,
  loadBacktestResearchBasis,
} from "@/src/lib/rextora/strategySearch/backtestResearchBasis";
import { buildFollowUpResearch } from "@/src/lib/rextora/strategySearch/followUpResearch";
import {
  buildReasoningInput,
  buildResponseFromReasoning,
  executeApprovedToolPlan,
  isReasoningActive,
  isReasoningPrimary,
  runReasoningEngine,
  compareShadowReasoning,
  writeShadowAudit,
  type ReasoningEngineResult,
  type ToolPlanItem,
} from "@/src/lib/rextora/agent/v2/reasoning";
import { resolveReasoningTaskProfile } from "@/src/lib/rextora/agent/v2/reasoning/reasoningTaskProfile";
import { readArgumentsForConversationTool } from "@/src/lib/rextora/agent/v2/conversation/readToolArguments";
import { inferLifecycleStage } from "@/src/lib/rextora/agent/lifecycleStage";
import { buildMissionTimeline } from "@/src/lib/rextora/agent/missionTimeline";
import {
  cancelReasoningProposal,
  cancelReasoningProposalForTypedCommand,
  persistApprovedExecution,
  persistReasoningProposal,
  reconcileUnknownReasoningApproval,
  recordApprovalLifecycleEvent,
  resolveApprovedReasoningToolPlan,
} from "@/src/lib/rextora/agent/v2/orchestration";
import { latestPlanComparison, readPlanLedger } from "@/src/lib/rextora/agent/v2/planner";
import { findPlanV2 } from "@/src/lib/rextora/agent/v2/planner/planStore";
import { searchVerifiedMemory } from "@/src/lib/rextora/agent/v2/memory";
import {
  claimApprovalExecution,
  findLatestSessionApprovalReceipt,
  isApprovalAlreadyExecuted,
  readApprovalExecutionReceipt,
  recordApprovalExecutionStep,
  writeApprovalExecutionReceipt,
  type ApprovalExecutionReceipt,
} from "@/src/lib/rextora/agent/v2/approval/approvalExecutionStore";
import {
  getAgentSession,
  ensureAgentSession,
  persistAgentSessionPendingPlan,
} from "@/src/lib/rextora/agent/v2/session/sessionStore";
import { projectPendingTypedCommandPlan } from "@/src/lib/rextora/agent/v2/session/sessionApprovalProjection";
import {
  sanitizeSessionId,
  withAgentSessionWriteLock,
} from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import { executeTool } from "@/src/lib/rextora/agent/v2/tools/toolExecutor";
import { verifiedPendingSearchContext } from "@/src/lib/rextora/agent/verifiedPendingSearchContext";
import { getSearchTrial } from "@/src/lib/rextora/strategySearch/jobStore";
import { checkHeldOutValidationCandidatePreflight } from "@/src/lib/rextora/strategySearch/heldOutValidationService";
import { blockHeldOutValidationApprovalPlan } from "@/src/lib/rextora/agent/heldOutValidationPlanPreflight";
import { promotedStrategyReference } from "@/src/lib/rextora/agent/v2/reasoning/promotedStrategyReference";
import {
  denyUnlessPermitted,
  requireAuthenticatedUser,
} from "@/src/lib/rextora/auth/requireUser";
import { resolveOwnedAgentSessionId } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import { associateLegacyProviderUsageWithResearchJob } from "@/src/lib/rextora/agent/legacyProviderUsageAttribution";
import {
  associateProviderUsageWithPlan,
  associateProviderUsageWithResearchJob,
} from "@/src/lib/rextora/agent/v2/providers/providerUsageLedger";
import {
  buildConversationContextView,
  composeConversationResponse,
  deterministicConversationAnswer,
  isSimplificationFollowUp,
  routeConversationTurn,
  safeConversationalFallback,
  type ConversationRouteDecision,
  type ConversationTopic,
  type SelectedUiObject,
} from "@/src/lib/rextora/agent/v2/conversation";
import {
  createIsolatedDeterministicTestModel,
  isIsolatedDeterministicSdkEnabled,
} from "@/src/lib/rextora/agent/sdk/isolatedDeterministicModel";
import { dispatchReadOnlyAiSdkWithProvider } from "@/src/lib/rextora/agent/sdk/normalProviderBridge";

const ACTIVE_SDK_ATTEMPTS = new Map<string, number>();

const ABSENT_ID_SENTINELS = new Set([
  "없음",
  "null",
  "undefined",
  "None",
  "-",
]);

function pickEntityId(value: unknown, max = 120): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed || ABSENT_ID_SENTINELS.has(trimmed)) return null;
  return trimmed.slice(0, max);
}

function sanitizeContext(
  raw: AgentRequest["context"],
): AgentLifecycleContext | null {
  if (!raw || typeof raw !== "object") return null;
  return {
    route: pickEntityId(raw.route),
    strategyId: pickEntityId(raw.strategyId),
    runId: pickEntityId(raw.runId),
    jobId: pickEntityId(raw.jobId),
    paperSessionId: pickEntityId(raw.paperSessionId),
    symbol: pickEntityId(raw.symbol),
    timeframe: pickEntityId(raw.timeframe),
    compareLeftJobId: pickEntityId(raw.compareLeftJobId),
    compareRightJobId: pickEntityId(raw.compareRightJobId),
  };
}

function sanitizeEntityMemory(
  raw: AgentRequest["entityMemory"],
  pending: ProposedAction | null,
): ConversationEntityMemory {
  const base = emptyEntityMemory();
  if (!raw || typeof raw !== "object") {
    return mergeEntityMemory(base, null, { pendingProposedAction: pending });
  }
  const pick = (v: unknown, max = 120): string | null => pickEntityId(v, max);
  const pendingPlan =
    raw.pendingPlan && typeof raw.pendingPlan === "object"
      ? (raw.pendingPlan as AgentPlanDraft)
      : null;
  return mergeEntityMemory(base, null, {
    strategyId: pick(raw.strategyId),
    strategyLabel: pick(raw.strategyLabel),
    jobId: pick(raw.jobId),
    runId: pick(raw.runId),
    symbol: pick(raw.symbol),
    timeframe: pick(raw.timeframe),
    paperSessionId: pick(raw.paperSessionId),
    lifecycleStage: pick(raw.lifecycleStage),
    previousRecommendation: pick(raw.previousRecommendation, 200),
    previousConclusion: pick(raw.previousConclusion, 280),
    previousReason: pick(raw.previousReason, 280),
    pendingProposedAction: pending,
    pendingPlan,
    pinnedObjectiveKo: pick(raw.pinnedObjectiveKo, 200),
    pipelineStage: raw.pipelineStage ?? null,
  });
}

function sanitizePendingAction(
  raw: AgentRequest["pendingProposedAction"],
): ProposedAction | null {
  if (!raw || typeof raw !== "object") return null;
  if (typeof raw.actionId !== "string" || typeof raw.targetRoute !== "string") {
    return null;
  }
  if (isProposedActionExpired(raw as ProposedAction)) return null;
  return raw as ProposedAction;
}

function sanitizeApprovalCandidate(raw: unknown): ProposedAction | null {
  if (!raw || typeof raw !== "object") return null;
  const candidate = raw as Partial<ProposedAction>;
  if (
    typeof candidate.actionId !== "string" ||
    typeof candidate.targetRoute !== "string" ||
    typeof candidate.summary !== "string"
  ) {
    return null;
  }
  return candidate as ProposedAction;
}

function persistServerTypedDraft(
  plan: AgentPlanDraft,
  sessionId: string | null,
  ownerUserId: string,
): AgentPlanDraft {
  const command = plan.typedCommand;
  if (!command) return plan;
  if (!sessionId) return { ...plan, typedCommand: null };
  saveCommand(command, ownerUserId);
  persistAgentSessionPendingPlan(sessionId, plan);
  // The UI and approval request must use the same owner-projected command ID
  // that session persistence and the execution path treat as authoritative.
  return projectPendingTypedCommandPlan(plan, ownerUserId) ?? plan;
}

function sanitizeSelectedUiObject(
  raw: AgentRequest["selectedUiObject"],
): SelectedUiObject | null {
  if (!raw || typeof raw !== "object" || typeof raw.labelKo !== "string") {
    return null;
  }
  const allowed = new Set<SelectedUiObject["kind"]>([
    "product",
    "feature",
    "strategy",
    "search_job",
    "backtest",
    "paper_session",
    "approval",
    "assistant_statement",
    "unknown",
  ]);
  if (!allowed.has(raw.kind)) return null;
  return {
    kind: raw.kind,
    labelKo: raw.labelKo.trim().slice(0, 160),
    id:
      typeof raw.id === "string" && raw.id.trim()
        ? raw.id.trim().slice(0, 160)
        : null,
    descriptionKo:
      typeof raw.descriptionKo === "string" && raw.descriptionKo.trim()
        ? raw.descriptionKo.trim().slice(0, 280)
        : null,
  };
}

function attachConversationRoute(
  response: AgentResponse,
  route: ConversationRouteDecision,
  contextView: ReturnType<typeof buildConversationContextView>,
  originalEntities?: ConversationEntityMemory,
  sessionId?: string | null,
): AgentResponse {
  if (route.mode === "READ_AND_ANSWER") {
    response.proposedAction = null;
    response.plan = null;
    if (response.entityMemory) {
      const pending = originalEntities?.pendingProposedAction ?? null;
      const pendingId =
        typeof pending?.actionId === "string" ? pending.actionId.trim() : "";
      const alreadyExecuted = pendingId
        ? isApprovalAlreadyExecuted({
            sessionId: sessionId ?? null,
            approvalId: pendingId,
          })
        : null;
      const keepPending =
        pending && !pending.blockedReason && !alreadyExecuted ? pending : null;
      const keepPlan = keepPending
        ? (originalEntities?.pendingPlan ?? null)
        : null;
      response.entityMemory.pendingProposedAction = keepPending;
      response.entityMemory.pendingPlan = keepPlan;
      response.missionTimeline = buildMissionTimeline({
        entities: response.entityMemory,
        pendingAction: keepPending,
        pendingPlan: keepPlan,
      });
    }
  }
  response.conversationRoute = {
    mode: route.mode,
    topic: route.topic,
    confidence: route.confidence,
    resolvedReference: route.resolvedReference?.labelKo ?? null,
    needsWorkspaceFacts: route.needsWorkspaceFacts,
    requestedReadTools: route.requestedReadTools,
    requestedWriteTools: route.requestedWriteTools,
    requiresApproval: route.requiresApproval,
    providerExpected: route.providerExpected,
    lifecycleInfluencedRouting: route.lifecycleInfluencedRouting,
    reason: route.reason,
  };
  response.conversationContext = {
    currentTopic: contextView.currentTopic,
    previousTopic: contextView.previousTopic,
    clarificationState: contextView.clarificationState,
    confidence: contextView.confidence,
  };
  return response;
}

function extractPendingToolPlan(
  parameters: Record<string, unknown> | undefined,
): ToolPlanItem[] | null {
  if (!parameters || typeof parameters !== "object") return null;
  const raw = parameters.toolPlan;
  if (!Array.isArray(raw)) return null;
  const steps: ToolPlanItem[] = [];
  for (let i = 0; i < raw.length; i++) {
    const item = raw[i];
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
    if (typeof obj.toolId !== "string") continue;
    steps.push({
      stepId: typeof obj.stepId === "string" ? obj.stepId : `step_${i + 1}`,
      toolId: obj.toolId,
      arguments:
        obj.arguments && typeof obj.arguments === "object"
          ? (obj.arguments as Record<string, unknown>)
          : {},
      dependsOn: Array.isArray(obj.dependsOn)
        ? obj.dependsOn.map(String)
        : [],
      purpose: typeof obj.purpose === "string" ? obj.purpose : "",
      expectedResult:
        typeof obj.expectedResult === "string" ? obj.expectedResult : "",
      requiresApproval: Boolean(obj.requiresApproval),
      executionOrder:
        typeof obj.executionOrder === "number" ? obj.executionOrder : i + 1,
      onFailure:
        obj.onFailure === "continue" || obj.onFailure === "retry_once"
          ? obj.onFailure
          : "abort",
      status: (() => {
        const rawStatus =
          obj.status === "running" ||
          obj.status === "succeeded" ||
          obj.status === "failed" ||
          obj.status === "skipped" ||
          obj.status === "blocked"
            ? obj.status
            : "pending";
        // Never allow approval-gated write steps to arrive pre-skipped.
        if (
          Boolean(obj.requiresApproval) &&
          (rawStatus === "skipped" || rawStatus === "blocked")
        ) {
          return "pending";
        }
        return rawStatus;
      })(),
    });
  }
  return steps.length > 0 ? steps : null;
}

function buildTerminalApprovalReplayResponse(input: {
  query: string;
  context: AgentLifecycleContext | null;
  entities: ConversationEntityMemory;
  receipt: ApprovalExecutionReceipt;
  ownerUserId: string;
}) {
  const receipt = input.receipt.sessionId
    ? readApprovalExecutionReceipt({
        sessionId: input.receipt.sessionId,
        approvalId: input.receipt.approvalId,
      }) ?? input.receipt
    : input.receipt;
  const outcomeUnknown = receipt.inFlight === true;
  const recoveryLocation = receipt.paperSessionId
    ? "모의매매 세션 상태와 실행 기록"
    : receipt.runId
      ? "백테스트 실행 결과와 실행 기록"
      : receipt.jobId
        ? "탐색 작업 목록과 실행 기록"
        : "승인된 작업의 상태와 실행 기록";
  const replaySummaryKo = outcomeUnknown
    ? `승인 실행의 시작 기록은 있지만 완료 결과를 확인하지 못했습니다. 중복 실행 위험 때문에 자동 재실행하지 않았습니다. ${recoveryLocation}을 확인한 뒤 다시 진행해 주세요.`
    : receipt.summaryKo;
  const savedBacktest = receipt.runId
    ? getSavedBacktest(receipt.runId)
    : null;
  const receiptStrategyId =
    savedBacktest?.ownerUserId === input.ownerUserId &&
    typeof savedBacktest.report?.strategyId === "string"
      ? savedBacktest.report.strategyId
      : null;
  const cleared = {
    ...input.entities,
    strategyId: receiptStrategyId ?? input.entities.strategyId,
    pendingProposedAction: null,
    pendingPlan: null,
    jobId: receipt.jobId ?? input.entities.jobId,
    runId: receipt.runId ?? input.entities.runId,
    paperSessionId: receipt.paperSessionId ?? input.entities.paperSessionId,
  };
  const response = buildAgentResponse(
    {
      type: "approve_pending",
      params: {},
      confidence: 1,
      rawQuery: input.query,
    },
    [
      {
        labelKo: "실행 상태",
        value: outcomeUnknown ? "outcome_unknown" : "skipped_idempotent",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      },
    ],
    {
      interpretationKo: replaySummaryKo,
      source: "local",
    },
    input.context,
    {
      entities: cleared,
      explicitProposedAction: null,
      explicitPlan: null,
      goal: "approve",
    },
  );
  // The durable receipt is authoritative for execution references. Do not let
  // stale conversation context route the customer to another job or session;
  // null receipt references intentionally clear any stale scope identifiers.
  response.scope = {
    ...response.scope,
    jobId: receipt.jobId,
    runId: receipt.runId,
    paperSessionId: receipt.paperSessionId,
  };
  response.executionResult = {
    commandId: `approval_receipt_${receipt.approvalId}`,
    commandType: "tool_plan",
    executionStatus: outcomeUnknown ? "outcome_unknown" : "skipped_idempotent",
    resultReference: null,
    jobId: receipt.jobId,
    runId: receipt.runId,
    alreadyExecuted: !outcomeUnknown,
    summaryKo: replaySummaryKo,
  };
  response.reasoningMeta = {
    reasoningId: `approval_replay_${receipt.approvalId}`,
    fallbackUsed: false,
    provider: "local",
    model: "approval_receipt_replay",
    validationOk: true,
    toolIds: [],
    verifiedFactRefs: [],
    requestHash: null,
    latencyMs: 0,
  };
  return response;
}

function buildEmptyApprovalResponse(input: {
  query: string;
  context: AgentLifecycleContext | null;
  entities: ConversationEntityMemory;
}) {
  const cleared = {
    ...input.entities,
    pendingProposedAction: null,
    pendingPlan: null,
  };
  const response = buildAgentResponse(
    {
      type: "approve_pending",
      params: {},
      confidence: 1,
      rawQuery: input.query,
    },
    [
      {
        labelKo: "대기 제안",
        value: "없음",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      },
    ],
    {
      interpretationKo:
        "승인할 대기 계획이 없습니다. 이미 실행된 승인을 다시 실행하지 않았습니다.",
      source: "local",
    },
    input.context,
    {
      entities: cleared,
      explicitProposedAction: null,
      explicitPlan: null,
      goal: "approve",
    },
  );
  response.reasoningMeta = {
    reasoningId: `approval_empty_${Date.now().toString(36)}`,
    fallbackUsed: false,
    provider: "local",
    model: "approval_empty",
    validationOk: true,
    toolIds: [],
    verifiedFactRefs: [],
    requestHash: null,
    latencyMs: 0,
  };
  return response;
}

/** POST /api/rextora/agent — AI Agent Control Plane entry point (read-only). */
export async function POST(request: Request) {
  const denied = await denyUnlessPermitted(request, "agent:operate");
  if (denied) return denied;
  const auth = requireAuthenticatedUser(request);
  if (!auth.ok) return auth.response;
  let body: AgentRequest;
  try {
    body = await request.json();
  } catch {
    const err: AgentErrorResponse = {
      error: true,
      messageKo: "요청 형식이 올바르지 않습니다.",
    };
    return NextResponse.json(err, { status: 400 });
  }

  const query = typeof body?.query === "string" ? body.query.trim() : "";
  if (!query) {
    const err: AgentErrorResponse = {
      error: true,
      messageKo: "질문을 입력해 주세요.",
    };
    return NextResponse.json(err, { status: 400 });
  }

  if (query.length > 500) {
    const err: AgentErrorResponse = {
      error: true,
      messageKo: "질문이 너무 깁니다. 500자 이내로 입력해 주세요.",
    };
    return NextResponse.json(err, { status: 400 });
  }

  const clientTurnId =
    typeof body.turnId === "string" &&
    body.turnId.trim().length > 0 &&
    body.turnId.trim().length <= 200
      ? body.turnId.trim()
      : null;
  const clientRequestAttemptId =
    typeof body.requestAttemptId === "string" &&
    /^[A-Za-z0-9_-]{1,200}$/.test(body.requestAttemptId.trim())
      ? body.requestAttemptId.trim()
      : null;

  const context = sanitizeContext(body.context);
  const pendingFromClient = sanitizePendingAction(
    body.pendingProposedAction ?? body.entityMemory?.pendingProposedAction,
  );
  const entities = sanitizeEntityMemory(body.entityMemory, pendingFromClient);
  const history: AgentTurn[] = sanitizeHistory(
    Array.isArray(body?.history) ? body.history : [],
  );
  const clientSessionId =
    typeof body.sessionId === "string" && body.sessionId.trim()
      ? body.sessionId.trim()
      : null;
  let requestSessionId: string | null = null;
  if (clientSessionId) {
    try {
      requestSessionId = resolveOwnedAgentSessionId(
        clientSessionId,
        auth.user.userId,
      );
    } catch {
      const err: AgentErrorResponse = {
        error: true,
        messageKo: "대화 세션을 확인할 수 없습니다.",
      };
      return NextResponse.json(err, { status: 400 });
    }
  }
  const serverSession = (() => {
    if (!requestSessionId) return null;
    try {
      return getAgentSession(requestSessionId);
    } catch {
      return null;
    }
  })();
  // Authoritative workspace facts fill gaps left by stale client entityMemory.
  if (serverSession?.workspace) {
    entities.jobId =
      entities.jobId ??
      pickEntityId(serverSession.workspace.currentSearchJobId);
    entities.runId =
      entities.runId ??
      pickEntityId(serverSession.workspace.currentBacktestRunId);
    entities.paperSessionId =
      entities.paperSessionId ??
      pickEntityId(serverSession.workspace.currentPaperSessionId);
    entities.strategyId =
      entities.strategyId ??
      pickEntityId(serverSession.workspace.currentStrategyId);
  }
  if (context?.jobId && !entities.jobId) entities.jobId = context.jobId;
  // On the Backtest page, the currently selected saved run (including an
  // explicit absence of one) takes precedence over stale conversation memory.
  // The downstream read tools still verify run and strategy ownership.
  if (context?.route === "/backtest" || context?.route?.startsWith("/backtest/")) {
    entities.runId = context.runId ?? null;
    entities.strategyId = context.strategyId ?? null;
    entities.symbol = context.symbol ?? null;
    entities.timeframe = context.timeframe ?? null;
  }
  // Explicit page context represents the currently selected Paper session,
  // which may differ from the last session mentioned in the conversation.
  if (context?.paperSessionId) {
    entities.paperSessionId = context.paperSessionId;
  }

  const rawProviderSelection = (
    body as AgentRequest & {
      providerSelection?: { provider?: string; model?: string };
    }
  ).providerSelection;
  const sessionSelection =
    rawProviderSelection &&
    (rawProviderSelection.provider === "openai" ||
      rawProviderSelection.provider === "gemini") &&
    typeof rawProviderSelection.model === "string" &&
    rawProviderSelection.model.trim()
      ? {
          provider: rawProviderSelection.provider as "openai" | "gemini",
          model: rawProviderSelection.model.trim(),
        }
      : null;

  const clientApprovalCandidates = [
    ...(Array.isArray(body.pendingApprovals) ? body.pendingApprovals : []),
    body.pendingProposedAction,
    body.entityMemory?.pendingProposedAction,
  ]
    .map(sanitizeApprovalCandidate)
    .filter((candidate): candidate is ProposedAction => Boolean(candidate))
    .filter(
      (candidate, index, all) =>
        all.findIndex((other) => other.actionId === candidate.actionId) === index,
    )
    .filter(
      (candidate) =>
        !isApprovalAlreadyExecuted({
          sessionId: requestSessionId,
          approvalId: candidate.actionId,
        }),
    );
  // The desktop presents one exact pending action. If that client snapshot has
  // exactly one live target, unrelated stale workspace entries must not make
  // that visible approval ambiguous. Multi-action client snapshots still fail
  // closed and require clarification; owner-scoped plan/command checks remain
  // authoritative at execution.
  const exactClientApproval =
    clientApprovalCandidates.length === 1 ? clientApprovalCandidates[0] : null;
  const serverApprovalCandidates =
    serverSession?.workspace.pendingApprovals.filter((candidate) =>
      !exactClientApproval || candidate.actionId === exactClientApproval.actionId,
    ) ?? [];
  const approvalCandidates = [...clientApprovalCandidates, ...serverApprovalCandidates]
    .filter(
      (candidate, index, all) =>
        all.findIndex((other) => other.actionId === candidate.actionId) === index,
    );
  const selectedUiObject = sanitizeSelectedUiObject(body.selectedUiObject);
  const priorConversationTopic =
    typeof body.conversationContext?.currentTopic === "string"
      ? (body.conversationContext.currentTopic as ConversationTopic)
      : typeof serverSession?.reasoningContext?.currentTopic === "string"
        ? (serverSession.reasoningContext.currentTopic as ConversationTopic)
        : null;

  buildBoundedConversationContext({
    query,
    history,
    lifecycle: context,
    priorEntities: entities,
  });

  const conversationContextView = buildConversationContextView({
    query,
    history,
    selectedUiObject,
    priorTopic: priorConversationTopic,
  });
  let conversationRoute = routeConversationTurn({
    query,
    history,
    entities,
    lifecycleStage: entities.pipelineStage,
    pendingApprovals: approvalCandidates,
    selectedUiObject,
    priorConversationTopic,
    lifecycleContext: context,
  });

  // Exactly-once replay for bare "진행해" after an approval already finished.
  // Must NOT steal a fresh pending approval (e.g. cancel-replace) that has a
  // different actionId and has not been executed yet.
  const approvalReplayIntent =
    /^(그럼\s*)?(진행해|실행해|그렇게\s*해|승인|승인할게|해줘|가자|ok|okay|yes)$/i.test(
      query.trim(),
    ) || /^(진행|실행|승인)\s*(해|하자|할게|해줘)/i.test(query.trim());
  if (approvalReplayIntent && requestSessionId) {
    const freshPendingId =
      typeof pendingFromClient?.actionId === "string" &&
      pendingFromClient.actionId.trim()
        ? pendingFromClient.actionId.trim()
        : null;
    const freshPendingReceipt = freshPendingId
      ? isApprovalAlreadyExecuted({
          sessionId: requestSessionId,
          approvalId: freshPendingId,
        })
      : null;
    const shouldReplayLatest =
      !freshPendingId || Boolean(freshPendingReceipt);
    if (shouldReplayLatest) {
      const terminalReceipt =
        freshPendingReceipt ??
        findLatestSessionApprovalReceipt(requestSessionId);
      if (terminalReceipt) {
        await reconcileUnknownTypedSearchApproval({
          sessionId: requestSessionId,
          receipt: terminalReceipt,
          actor: { userId: auth.user.userId, role: auth.user.role },
        });
        await reconcileUnknownReasoningApproval(requestSessionId, terminalReceipt, auth.user.userId, auth.user.role);
        const replayRoute = {
          ...conversationRoute,
          mode: "APPROVAL_CONTROL" as const,
          legacyIntent: "approve_pending" as const,
        };
        return NextResponse.json(
          attachConversationRoute(
            buildTerminalApprovalReplayResponse({
              query,
              context,
              entities,
              receipt: terminalReceipt,
              ownerUserId: auth.user.userId,
            }),
            replayRoute,
            conversationContextView,
            entities,
          ),
        );
      }
    }
  }

  // Canonical read-only Vercel AI SDK (ai@7.1.18) execution bridge (PHASE 16-D).
  // In operating runtime `createIsolatedDeterministicTestModel` unconditionally returns null,
  // ensuring the deterministic test model is never selectable or reachable by client input.
  if (
    isIsolatedDeterministicSdkEnabled() &&
    conversationRoute.mode !== "APPROVAL_CONTROL" &&
    !approvalReplayIntent
  ) {
    const attemptKey = clientRequestAttemptId ? `${auth.user.userId}:${clientRequestAttemptId}` : null;
    if (attemptKey && ACTIVE_SDK_ATTEMPTS.has(attemptKey)) {
      const err: AgentErrorResponse = {
        error: true,
        messageKo: "동일한 요청이 이미 처리 중입니다. 중복 실행이 차단되었습니다.",
      };
      return NextResponse.json(err, { status: 409 });
    }
    if (attemptKey) ACTIVE_SDK_ATTEMPTS.set(attemptKey, Date.now());
    const correlationId = crypto.randomUUID();
    try {
      const localTestModel = createIsolatedDeterministicTestModel(query);
      const sdkRes = await dispatchReadOnlyAiSdkWithProvider({
        correlationId,
        actor: auth.user,
        prompt: query,
        sessionSelection,
        isolatedTestModel: localTestModel ?? undefined,
        signal: request.signal,
      });
      const toolsSummary = sdkRes.auditLog.map((rec) => ({
        toolId: rec.toolId,
        status: rec.status,
        provenance: rec.provenance ?? null,
        durationMs: rec.durationMs,
      }));
      const anyDenied = sdkRes.auditLog.some((rec) => rec.status === "denied");
      const nowIso = new Date().toISOString();
      const lines = sdkRes.ok ? sdkRes.text.split("\n").map((l) => l.trim()).filter(Boolean) : [];
      const conclusionKo = sdkRes.ok
        ? (lines[0] ?? sdkRes.text)
        : sdkRes.errorKo;
      const explanationKo = sdkRes.ok
        ? (lines.slice(1).join(" · ") || "허용된 읽기 전용 로컬 도구 검증을 마쳤습니다.")
        : `외부 AI 호출 및 변경 작업은 수행되지 않았습니다. (코드: ${sdkRes.code})`;
      const facts: FactItem[] = sdkRes.auditLog.map((rec) => ({
        labelKo: `도구 ${rec.toolId}`,
        value: `${rec.status}${rec.provenance ? ` · ${rec.provenance}` : ""}${rec.reason ? ` (${rec.reason})` : ""}`,
        source: "system_status" as const,
        fetchedAt: rec.timestamp,
      }));
      const sdkResponse: AgentResponse = {
        intentType: conversationRoute.legacyIntent,
        conclusionKo,
        explanationKo,
        facts,
        interpretationKo: sdkRes.ok ? sdkRes.text : sdkRes.errorKo,
        interpretationSource: "local",
        actions: [],
        proposedAction: null,
        plan: null,
        decision: null,
        entityMemory: entities,
        safetyBlocked: anyDenied,
        safetyReasonKo: anyDenied
          ? "보안 정책에 의해 금지된 작업 시도가 서버 계층에서 차단되었습니다."
          : undefined,
        respondedAt: nowIso,
        sdkTrace: {
          correlationId: sdkRes.correlationId,
          sdkInvoked: true,
          sdkPackage: "ai@7.1.18",
          mode: sdkRes.ok ? sdkRes.mode : sdkRes.code,
          sdkSteps: sdkRes.ok ? sdkRes.sdkSteps : 0,
          toolCallsAttempted: sdkRes.counts.toolCallsAttempted,
          toolHandlersInvoked: sdkRes.counts.toolHandlersInvoked,
          deniedBusinessActionCount: sdkRes.counts.deniedBusinessActionCount,
          externalRequests: 0,
          auditPersisted: sdkRes.auditPersisted,
          tools: toolsSummary,
        },
      };
      return NextResponse.json(
        attachConversationRoute(
          sdkResponse,
          conversationRoute,
          conversationContextView,
          entities,
          requestSessionId,
        ),
        {
          status: sdkRes.ok ? 200 : sdkRes.code === "CANCELLED" ? 499 : 503,
          headers: { "x-rextora-correlation-id": sdkRes.correlationId },
        },
      );
    } finally {
      if (attemptKey) ACTIVE_SDK_ATTEMPTS.delete(attemptKey);
    }
  }

  if (
    conversationRoute.mode === "DIRECT_ANSWER" ||
    conversationRoute.mode === "CLARIFY_REFERENCE" ||
    conversationRoute.mode === "SAFE_REFUSAL"
  ) {
    const latestExecutionReceipt =
      conversationRoute.answerIntent === "execution_report" && requestSessionId
        ? findLatestSessionApprovalReceipt(requestSessionId)
        : null;
    const grounded = deterministicConversationAnswer({
      query,
      route: conversationRoute,
      latestExecution: latestExecutionReceipt
        ? {
            summaryKo: latestExecutionReceipt.summaryKo,
            jobId: latestExecutionReceipt.jobId,
            runId: latestExecutionReceipt.runId,
            ok: latestExecutionReceipt.ok,
            executedAt: latestExecutionReceipt.executedAt,
            stepToolIds: latestExecutionReceipt.stepToolIds,
          }
        : null,
    });
    let answer = grounded;
    let providerMeta: AgentResponse["providerMeta"] | undefined;
    let interpretationSource: "local" | "llm" = "local";

    // Provider-backed primary path for ordinary DIRECT_ANSWER.
    // productKnowledge remains grounding context, not final authority.
    // CLARIFY_REFERENCE / SAFE_REFUSAL stay deterministic.
    // Persisted execution reports must not be overwritten by a provider that
    // lacks the receipt and fabricates a "did nothing" answer.
    const mayCallProvider =
      conversationRoute.mode === "DIRECT_ANSWER" &&
      conversationRoute.providerExpected &&
      conversationRoute.answerIntent !== "execution_report" &&
      !(conversationRoute.topic === "rextora_product" && isSimplificationFollowUp(query)) &&
      isReasoningActive();

    if (mayCallProvider) {
      const groundingFacts = grounded
        ? [
            {
              labelKo: "제품 지식 근거",
              value: grounded.conclusionKo,
              source: "system_status" as const,
              fetchedAt: new Date().toISOString(),
            },
            {
              labelKo: "제품 지식 보충",
              value: grounded.explanationKo,
              source: "system_status" as const,
              fetchedAt: new Date().toISOString(),
            },
          ].filter((fact) => Boolean(fact.value?.trim()))
        : [];
      const conversationalEntities: ConversationEntityMemory = {
        ...entities,
        pendingProposedAction: null,
        pendingPlan: null,
        pipelineStage: null,
        lifecycleStage: null,
      };
      const conversationalReasoning = await runReasoningEngine(
        buildReasoningInput({
          query,
          userId: auth.user.userId,
          sessionId: requestSessionId,
          intentType: "unknown",
          goal: null,
          facts: groundingFacts,
          history,
          context,
          entities: conversationalEntities,
          lifecycleStage: null,
          pendingPlan: null,
          pendingProposedAction: null,
          allowedToolIds: [],
          conversationMode: conversationRoute.mode,
          taskProfile: "DIRECT_ANSWER",
        }),
        {
          turnId: clientTurnId,
          requestAttemptId: clientRequestAttemptId,
          sessionSelection,
        },
      );
      const artifact = conversationalReasoning.artifact;
      if (
        !artifact.fallbackUsed &&
        artifact.toolPlan.length === 0 &&
        !artifact.requiresApproval &&
        artifact.riskLevel !== "blocked" &&
        (artifact.conclusionKo?.trim() || artifact.decision.trim())
      ) {
        answer = {
          conclusionKo: artifact.conclusionKo ?? artifact.decision,
          explanationKo:
            artifact.explanationKo ?? artifact.decisionReason,
          recommendedActionKo: null,
        };
        interpretationSource = "llm";
        providerMeta = {
          provider: artifact.provider,
          model: artifact.model,
          latencyMs: conversationalReasoning.providerLatencyMs ?? 0,
          errorKo: conversationalReasoning.providerErrorKo ?? undefined,
          errorCategory: conversationalReasoning.providerErrorCategory ?? undefined,
          httpStatus: conversationalReasoning.providerHttpStatus ?? undefined,
        };
      } else if (artifact.fallbackUsed) {
        providerMeta = {
          provider: artifact.provider,
          model: artifact.model,
          latencyMs: conversationalReasoning.providerLatencyMs ?? 0,
          errorKo: conversationalReasoning.providerErrorKo ?? undefined,
          errorCategory: conversationalReasoning.providerErrorCategory ?? undefined,
          httpStatus: conversationalReasoning.providerHttpStatus ?? undefined,
        };
        // Keep grounded/local answer when provider falls back.
        answer = grounded ?? answer;
        interpretationSource = "local";
      }
    }

    const response = composeConversationResponse({
      route: conversationRoute,
      answer:
        answer ?? safeConversationalFallback(query, conversationRoute),
      entities,
      contextView: conversationContextView,
      interpretationSource,
      providerMeta,
    });
    if (latestExecutionReceipt) {
      response.executionResult = {
        commandId: latestExecutionReceipt.approvalId,
        commandType: "tool_plan",
        executionStatus: latestExecutionReceipt.ok ? "succeeded" : "failed",
        resultReference: null,
        jobId: latestExecutionReceipt.jobId,
        runId: latestExecutionReceipt.runId,
        alreadyExecuted: true,
        summaryKo: latestExecutionReceipt.summaryKo,
      };
    }
    return NextResponse.json(
      attachConversationRoute(
        response,
        conversationRoute,
        conversationContextView,
        entities,
      ),
    );
  }

  const detected = detectGoal({
    query,
    entities,
    lifecycleStage: null,
  });
  const selectedBacktestRunId =
    typeof body.selectedBacktestRunId === "string" &&
    body.selectedBacktestRunId.trim().length <= 160
      ? body.selectedBacktestRunId.trim() || null
      : null;
  let intent = {
    ...detected.intent,
    type: conversationRoute.legacyIntent,
  };
  if (intent.type === "prepare_paper_plan" && selectedBacktestRunId) {
    intent = {
      ...intent,
      params: { ...intent.params, backtestRunId: selectedBacktestRunId },
    };
  }
  let goal =
    conversationRoute.mode === "APPROVAL_CONTROL"
      ? conversationRoute.legacyIntent === "approve_pending"
        ? ("approve" as const)
        : ("cancel" as const)
      : detected.goal;

  // Defence-in-depth: never build plans/commands for direct Live/real-order requests.
  const execClass = classifyExecutionRequest(query);
  if (execClass.kind === "blocked") {
    intent = {
      type: execClass.intentType,
      params: {},
      confidence: 0.99,
      rawQuery: query,
    };
    goal =
      execClass.intentType === "start_live" ? "blocked_live" : "blocked_execute";
  }

  const priorWorkingState = workingStateFromEntities(entities);

  const safetyCheck = checkIntentSafety(intent.type);
  if (!safetyCheck.allowed) {
    const response = buildAgentResponse(
      intent,
      [],
      {
        interpretationKo: safetyCheck.reasonKo ?? "허용되지 않는 작업입니다.",
        source: "local",
      },
      context,
      {
        entities,
        safetyBlocked: true,
        safetyReasonKo: safetyCheck.reasonKo,
        goal,
        priorWorkingState,
      },
    );
    return NextResponse.json(
      attachConversationRoute(
        response,
        conversationRoute,
        conversationContextView,
        entities,
      ),
    );
  }

  if (
    intent.type === "prepare_backtest_plan" &&
    intent.params.candidateRank &&
    (!isReasoningActive() || !isReasoningPrimary())
  ) {
    const unavailableRoute: ConversationRouteDecision = {
      ...conversationRoute,
      mode: "DIRECT_ANSWER",
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "candidate_backtest_requires_reasoning_primary",
      reason: "candidate registration and Backtest chaining is available only in the validated reasoning-primary flow",
    };
    const response = buildAgentResponse(
      intent,
      [],
      {
        interpretationKo: "후보 등록과 백테스트를 하나의 identity-bound 승인으로 연결할 수 없어 계획을 만들지 않았습니다. 이전에 선택된 전략으로 대체하지 않았습니다.",
        source: "local",
      },
      context,
      {
        entities,
        safetyBlocked: true,
        safetyReasonKo: "후보 identity를 보존하는 승인 실행 경로가 현재 활성화되어 있지 않습니다.",
        goal,
        priorWorkingState,
      },
    );
    return NextResponse.json(
      attachConversationRoute(response, unavailableRoute, conversationContextView, entities),
    );
  }
  if (
    intent.type === "prepare_paper_plan" &&
    intent.params.candidateRank &&
    (!isReasoningActive() || !isReasoningPrimary())
  ) {
    const unavailableRoute: ConversationRouteDecision = {
      ...conversationRoute,
      mode: "DIRECT_ANSWER",
      requestedReadTools: [],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "candidate_paper_requires_reasoning_primary",
      reason: "candidate-bound Paper preparation is available only in the validated reasoning-primary flow",
    };
    const response = buildAgentResponse(
      intent,
      [],
      {
        interpretationKo: "후보 출처와 저장 백테스트를 Paper 준비 승인에 고정할 수 없어 계획을 만들지 않았습니다. 현재 선택된 다른 전략으로 대체하지 않았습니다.",
        source: "local",
      },
      context,
      {
        entities,
        safetyBlocked: true,
        safetyReasonKo: "후보 identity를 보존하는 Paper 준비 승인 경로가 현재 활성화되어 있지 않습니다.",
        goal,
        priorWorkingState,
      },
    );
    return NextResponse.json(
      attachConversationRoute(response, unavailableRoute, conversationContextView, entities),
    );
  }

  let researchReportFacts: ReturnType<typeof factsFromResearchReport> = [];
  let researchComparisonFacts: FactItem[] = [];
  let customerResearchReport: AgentResponse["researchReport"] = null;
  let customerResearchJobId: string | null = null;
  let promotionEvidenceAvailable = false;
  let promotionCandidateBinding: {
    candidateRank: number;
    iteration: number;
    paramsHash: string;
  } | null = null;
  let validationCandidateBinding: {
    candidateRank: number;
    iteration: number;
    paramsHash: string;
  } | null = null;
  let validationCandidateBlockReasonKo: string | null = null;
  let candidateBacktestBinding: CandidateBacktestBinding | null = null;
  let candidatePaperBinding: CandidatePaperBinding | null = null;
  let candidatePaperStrategyHash: string | null = null;
  const paperFollowUpFacts: FactItem[] = [];
  let paperFollowUpCreateBody: Record<string, unknown> | null = null;
  let paperMonitoringFacts: FactItem[] | null = null;
  if (conversationRoute.mode === "READ_AND_ANSWER" || conversationRoute.reason === "Search plan uses owner-verified Paper evidence and remains approval-gated") {
    const readToolIds = conversationRoute.mode === "READ_AND_ANSWER"
      ? conversationRoute.requestedReadTools
      : conversationRoute.requestedReadTools.filter((toolId) => toolId === "paper.follow_up_proposal");
    for (const toolId of readToolIds) {
      const toolResult = await executeTool({
        toolId,
        input: readArgumentsForConversationTool(toolId, entities, context, query),
        context: {
          sessionId: requestSessionId,
          userId: auth.user.userId,
          userRole: auth.user.role,
          approved: false,
          approvalId: null,
          lifecycleContext: context,
          entityMemory: entities,
        },
      });
      if (toolId === "paper.status" || toolId === "paper.session") {
        paperMonitoringFacts = paperMonitoringFactsFromTool(
          toolId,
          toolResult.ok ? toolResult.data : null,
        );
      }
      if (toolId === "research.summary" && toolResult.ok && toolResult.data && typeof toolResult.data === "object") {
        const report = (toolResult.data as { report?: unknown }).report;
        if (report && typeof report === "object" && "validation" in report && "experiments" in report) {
          const typedReport = report as Parameters<typeof factsFromResearchReport>[0];
          researchReportFacts = factsFromResearchReport(typedReport);
          customerResearchReport = projectCustomerResearchReport(typedReport);
          customerResearchJobId = typedReport.source.jobId;
        }
      }
      if ((toolId === "research.compare_jobs" || toolId === "research.compare_candidates") && toolResult.ok && toolResult.data && typeof toolResult.data === "object") {
        const toolFacts = (toolResult.data as { facts?: unknown }).facts;
        if (Array.isArray(toolFacts)) {
          researchComparisonFacts = toolFacts.filter((fact): fact is FactItem => {
            if (!fact || typeof fact !== "object") return false;
            const row = fact as Partial<FactItem>;
            return typeof row.labelKo === "string" && typeof row.value === "string" &&
              (row.source === "strategy_search_jobs" || row.source === "system_status") &&
              typeof row.fetchedAt === "string";
          });
        }
      }
      if (
        toolId === "paper.follow_up_proposal" &&
        !toolResult.ok
      ) {
        paperFollowUpFacts.push({
          labelKo: "후속 탐색 근거 상태",
          value: "선택한 저장 세션을 검증하지 못해 Paper 성과를 제안에 사용하지 않았습니다.",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        });
      }
      if (
        toolId === "paper.follow_up_proposal" &&
        toolResult.ok &&
        toolResult.data &&
        typeof toolResult.data === "object"
      ) {
        paperFollowUpFacts.push(...paperFollowUpFactsFromTool(toolResult.data));
        const proposal = toolResult.data as {
          suggestedCreateJobBody?: unknown;
          researchBasis?: { source?: unknown; strategyId?: unknown };
          evidence?: { source?: unknown; sessionId?: unknown; strategyId?: unknown };
        };
        const createBody = proposal.suggestedCreateJobBody;
        const bodyRecord = createBody && typeof createBody === "object" && !Array.isArray(createBody)
          ? createBody as Record<string, unknown>
          : null;
        const bodyBasis = bodyRecord?.researchBasis && typeof bodyRecord.researchBasis === "object"
          ? bodyRecord.researchBasis as Record<string, unknown>
          : null;
        if (
          bodyRecord &&
          proposal.evidence?.source === "persisted_paper_session" &&
          proposal.evidence.sessionId === entities.paperSessionId &&
          proposal.evidence.strategyId &&
          proposal.researchBasis?.source === "paper" &&
          proposal.researchBasis.strategyId === proposal.evidence.strategyId &&
          bodyBasis?.source === "paper" &&
          bodyBasis.strategyId === proposal.evidence.strategyId
        ) {
          paperFollowUpCreateBody = bodyRecord;
        }
      }
    }
  }

  // The conversational router is the authority for read-only status turns.
  // Keep legacy goal detection (which treats any mention of Paper as a start
  // request) from turning a status lookup into start-oriented copy.
  if (
    conversationRoute.mode === "READ_AND_ANSWER" &&
    conversationRoute.requestedWriteTools.length === 0 &&
    conversationRoute.requestedReadTools.some(
      (toolId) => toolId === "paper.status" || toolId === "paper.session",
    )
  ) {
    intent = { ...intent, type: "paper_status" };
  }

  const dataViewer = { userId: auth.user.userId, role: auth.user.role };
  const factContext = context?.jobId || !entities.jobId
    ? context
    : { ...context, jobId: entities.jobId };
  let facts = await fetchFactsForIntent(intent.type, intent.params, factContext, dataViewer);
  let selectedSearchLifecycleFact = facts.find(
    (item) => item.labelKo === "선택 탐색 실행 상태",
  );
  if (researchReportFacts.length) {
    facts = selectedSearchLifecycleFact
      ? [...researchReportFacts, selectedSearchLifecycleFact]
      : researchReportFacts;
  }
  if (researchComparisonFacts.length) {
    facts = [...facts, ...researchComparisonFacts];
  }
  if (
    conversationRoute.requestedReadTools.includes("research.summary") &&
    entities.jobId
  ) {
    const selectedJobFacts = await fetchFactsForIntent(
      "research_analysis",
      {},
      { ...factContext, jobId: entities.jobId },
      dataViewer,
    );
    selectedSearchLifecycleFact = selectedJobFacts.find(
      (item) => item.labelKo === "선택 탐색 실행 상태",
    ) ?? selectedSearchLifecycleFact;
    if (selectedSearchLifecycleFact) {
      facts = [
        ...facts.filter((item) => item.labelKo !== "선택 탐색 실행 상태"),
        selectedSearchLifecycleFact,
      ];
    }
  }
  if (
    intent.type === "results_promote_request" &&
    conversationRoute.mode === "PLAN_AND_APPROVE"
  ) {
    // A promotion approval must be grounded in the same owner-scoped persisted
    // research evidence the customer will review. PLAN_AND_APPROVE does not
    // otherwise execute requested read tools, so preflight the summary before
    // presenting the write approval.
    const summaryResult = await executeTool({
      toolId: "research.summary",
      input: readArgumentsForConversationTool("research.summary", entities),
      context: {
        sessionId: requestSessionId,
        userId: auth.user.userId,
        userRole: auth.user.role,
        approved: false,
        approvalId: null,
        lifecycleContext: context,
        entityMemory: entities,
      },
    });
    if (summaryResult.ok && summaryResult.data && typeof summaryResult.data === "object") {
      const report = (summaryResult.data as { report?: unknown }).report;
      if (report && typeof report === "object" && "validation" in report && "experiments" in report) {
        const persistedReport = report as Parameters<typeof factsFromResearchReport>[0];
        facts = factsFromResearchReport(persistedReport);
        customerResearchReport = projectCustomerResearchReport(persistedReport);
        customerResearchJobId = persistedReport.source.jobId;
        const rankMatch = query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|(?:candidate|result)\s*#?\s*(\d+)/i);
        const requestedRank = Number(
          intent.params.candidateRank ?? rankMatch?.[1] ?? rankMatch?.[2] ?? rankMatch?.[3],
        );
        const hasRequestedRank = Number.isSafeInteger(requestedRank) && requestedRank > 0;
        const selectedCandidate = hasRequestedRank
          ? persistedReport.candidates.find((candidate) => candidate.rank === requestedRank)
          : persistedReport.candidates[0];
        const bindingIsValid = Boolean(
          entities.jobId &&
          persistedReport.source.jobId === entities.jobId &&
          selectedCandidate &&
          Number.isSafeInteger(selectedCandidate.iteration) &&
          selectedCandidate.iteration >= 0 &&
          selectedCandidate.paramsHash.trim(),
        );
        promotionEvidenceAvailable = bindingIsValid;
        promotionCandidateBinding = bindingIsValid && selectedCandidate
          ? {
              candidateRank: selectedCandidate.rank,
              iteration: selectedCandidate.iteration,
              paramsHash: selectedCandidate.paramsHash,
            }
          : null;
      }
    }
  }
  if (
    intent.type === "results_promote_request" &&
    conversationRoute.mode === "PLAN_AND_APPROVE" &&
    !promotionEvidenceAvailable
  ) {
    const blockedRoute: ConversationRouteDecision = {
      ...conversationRoute,
      mode: "DIRECT_ANSWER",
      requestedReadTools: ["research.summary"],
      requestedWriteTools: [],
      requiresApproval: false,
      answerIntent: "research_analysis",
      reason: "verified persisted candidate evidence is unavailable",
    };
    const response = buildAgentResponse(
      intent,
      [],
      {
        interpretationKo:
          "선택한 탐색의 저장 후보 근거를 확인하지 못해 전략 등록 승인을 만들지 않았습니다. 완료된 탐색과 후보 결과를 먼저 확인해 주세요.",
        source: "local",
      },
      context,
      {
        entities,
        goal,
        priorWorkingState,
        safetyBlocked: true,
        decisionOverride: {
          situationKo: "등록할 저장 후보 근거 확인 불가",
          meaningKo: "선택한 탐색에 연결된 후보 증거를 확인하지 못했습니다.",
          whyMattersKo: "후보를 확인하지 못한 상태에서는 전략 등록 승인을 만들지 않습니다.",
          recommendedActionKo: "완료된 탐색 결과를 확인한 뒤 다시 요청하세요.",
          whyBetterThanAlternativesKo: "근거 없는 후보를 선택하거나 등록하지 않습니다.",
          uncertaintyKo: "저장된 후보 보고서가 없거나 선택한 탐색과 일치하지 않습니다.",
          conclusionKo:
            "선택한 탐색의 저장 후보 근거를 확인하지 못해 전략 등록 승인을 만들지 않았습니다.",
          explanationKo:
            "완료된 탐색과 후보 결과를 확인한 뒤 다시 요청해 주세요.",
          evidenceKeys: [],
        },
      },
    );
    return NextResponse.json(
      attachConversationRoute(
        response,
        blockedRoute,
        conversationContextView,
        entities,
        requestSessionId,
      ),
    );
  }
  if (
    intent.type === "research_validation_request" &&
    conversationRoute.mode === "PLAN_AND_APPROVE"
  ) {
    // Validation planning needs the same owner-scoped, persisted candidate facts
    // that approval will later re-check. PLAN_AND_APPROVE turns do not normally
    // execute their requested read tools, so explicitly preflight this single
    // read-only tool before asking the operator to approve the write.
    const summaryResult = await executeTool({
      toolId: "research.summary",
      input: readArgumentsForConversationTool("research.summary", entities),
      context: {
        sessionId: requestSessionId,
        userId: auth.user.userId,
        userRole: auth.user.role,
        approved: false,
        approvalId: null,
        lifecycleContext: context,
        entityMemory: entities,
      },
    });
    if (summaryResult.ok && summaryResult.data && typeof summaryResult.data === "object") {
      const report = (summaryResult.data as { report?: unknown }).report;
      if (report && typeof report === "object" && "validation" in report && "experiments" in report) {
        const persistedReport = report as Parameters<typeof factsFromResearchReport>[0];
        facts = factsFromResearchReport(persistedReport);
        customerResearchReport = projectCustomerResearchReport(persistedReport);
        customerResearchJobId = persistedReport.source.jobId;
        const rankMatch = query.match(/(?:후보\s*(?:#|번호)?\s*(\d+)|(\d+)\s*번\s*후보)|candidate\s*#?\s*(\d+)/i);
        const requestedRank = Number(
          intent.params.candidateRank ?? rankMatch?.[1] ?? rankMatch?.[2] ?? rankMatch?.[3],
        );
        const selectedCandidate = persistedReport.candidates.find(
          (candidate) => candidate.rank === requestedRank && candidate.status === "search_gate_qualified",
        );
        if (
          entities.jobId && persistedReport.source.jobId === entities.jobId &&
          Number.isSafeInteger(requestedRank) && requestedRank > 0 &&
          selectedCandidate && Number.isSafeInteger(selectedCandidate.iteration) &&
          selectedCandidate.iteration >= 0 && selectedCandidate.paramsHash.trim()
        ) {
          const persistedTrial = getSearchTrial(entities.jobId, selectedCandidate.iteration);
          if (
            persistedTrial &&
            selectedCandidate.evidenceRef === `trial:${entities.jobId}#${selectedCandidate.iteration}` &&
            persistedTrial.paramsHash === selectedCandidate.paramsHash
          ) {
            const frozenCandidate = checkHeldOutValidationCandidatePreflight(entities.jobId, {
              candidateId: persistedTrial.candidateId,
              iteration: selectedCandidate.iteration,
              paramsHash: selectedCandidate.paramsHash,
            });
            if (frozenCandidate.eligible) {
              validationCandidateBinding = {
                candidateRank: selectedCandidate.rank,
                iteration: selectedCandidate.iteration,
                paramsHash: selectedCandidate.paramsHash,
              };
            } else if (frozenCandidate.code === "NO_QUALIFIED_CANDIDATE") {
              validationCandidateBlockReasonKo =
                `후보 ${requestedRank}는 탐색 그룹의 고정된 합격 후보가 아니므로 예약 독립 검증 대상이 아닙니다. 그룹별 고정 후보를 선택하세요.`;
            } else {
              validationCandidateBlockReasonKo =
                "저장된 탐색 후보의 실행 근거가 일치하지 않아 독립 검증 계획을 만들지 않았습니다.";
            }
          } else {
            validationCandidateBlockReasonKo =
              "저장된 탐색 후보의 실행 근거가 일치하지 않아 독립 검증 계획을 만들지 않았습니다.";
          }
        }
      }
    }
  }
  if (
    intent.type === "prepare_backtest_plan" &&
    intent.params.candidateRank &&
    conversationRoute.mode === "PLAN_AND_APPROVE"
  ) {
    // Candidate identity is resolved from the owner's persisted report before
    // approval. The approved plan will bind both registration and Backtest to
    // this exact candidate; it must never fall back to a previously selected
    // strategy when the report or rank is unavailable.
    const summaryResult = await executeTool({
      toolId: "research.summary",
      input: readArgumentsForConversationTool("research.summary", entities),
      context: {
        sessionId: requestSessionId,
        userId: auth.user.userId,
        userRole: auth.user.role,
        approved: false,
        approvalId: null,
        lifecycleContext: context,
        entityMemory: entities,
      },
    });
    if (summaryResult.ok && summaryResult.data && typeof summaryResult.data === "object") {
      const report = (summaryResult.data as { report?: unknown }).report;
      if (report && typeof report === "object" && "validation" in report && "experiments" in report) {
        const persistedReport = report as Parameters<typeof factsFromResearchReport>[0];
        facts = factsFromResearchReport(persistedReport);
        customerResearchReport = projectCustomerResearchReport(persistedReport);
        customerResearchJobId = persistedReport.source.jobId;
        candidateBacktestBinding = resolveCandidateBacktestBinding({
          report: persistedReport,
          expectedJobId: entities.jobId,
          candidateRank: Number(intent.params.candidateRank),
        });
      }
    }
  }
  if (
    intent.type === "research_walk_forward_request" &&
    conversationRoute.mode === "PLAN_AND_APPROVE"
  ) {
    // A Walk-Forward approval may only be proposed from the selected owner's
    // persisted immutable protocol. PLAN_AND_APPROVE does not otherwise run
    // read tools, so preflight the same owner-scoped report that approval will
    // revalidate. Missing/invalid protocols remain a no-plan result.
    const summaryResult = await executeTool({
      toolId: "research.summary",
      input: readArgumentsForConversationTool("research.summary", entities),
      context: {
        sessionId: requestSessionId,
        userId: auth.user.userId,
        userRole: auth.user.role,
        approved: false,
        approvalId: null,
        lifecycleContext: context,
        entityMemory: entities,
      },
    });
    if (summaryResult.ok && summaryResult.data && typeof summaryResult.data === "object") {
      const report = (summaryResult.data as { report?: unknown }).report;
      if (report && typeof report === "object" && "validation" in report && "experiments" in report) {
        const persistedReport = report as Parameters<typeof factsFromResearchReport>[0];
        facts = factsFromResearchReport(persistedReport);
        customerResearchReport = projectCustomerResearchReport(persistedReport);
        customerResearchJobId = persistedReport.source.jobId;
      }
    }
  }
  if (
    intent.type === "prepare_paper_plan" &&
    intent.params.candidateRank &&
    conversationRoute.mode === "PLAN_AND_APPROVE"
  ) {
    // Candidate Paper preparation is bound to the selected owner's persisted
    // report; current conversation strategy context is never a fallback.
    const summaryResult = await executeTool({
      toolId: "research.summary",
      input: readArgumentsForConversationTool("research.summary", entities),
      context: {
        sessionId: requestSessionId,
        userId: auth.user.userId,
        userRole: auth.user.role,
        approved: false,
        approvalId: null,
        lifecycleContext: context,
        entityMemory: entities,
      },
    });
    if (summaryResult.ok && summaryResult.data && typeof summaryResult.data === "object") {
      const report = (summaryResult.data as { report?: unknown }).report;
      if (report && typeof report === "object" && "validation" in report && "experiments" in report) {
        const persistedReport = report as Parameters<typeof factsFromResearchReport>[0];
        facts = factsFromResearchReport(persistedReport);
        customerResearchReport = projectCustomerResearchReport(persistedReport);
        customerResearchJobId = persistedReport.source.jobId;
        candidatePaperBinding = resolveCandidatePaperBinding({
          report: persistedReport,
          expectedJobId: entities.jobId,
          candidateRank: Number(intent.params.candidateRank),
          backtestRunId: intent.params.backtestRunId ?? null,
        });
      }
    }
  }
  if (selectedSearchLifecycleFact) {
    facts = [
      ...facts.filter((item) => item.labelKo !== "선택 탐색 실행 상태"),
      selectedSearchLifecycleFact,
    ];
  }
  if (intent.type === "paper_status" && paperMonitoringFacts) {
    facts = paperMonitoringFacts;
  }
  if (paperFollowUpFacts.length) facts = [...paperFollowUpFacts, ...facts];
  if (intent.type === "compare_plans") {
    const comparison = requestSessionId
      ? latestPlanComparison(requestSessionId)
      : null;
    facts = [{
      labelKo: "계획 차이 요약",
      value: comparison?.summaryKo ?? "비교할 서버 계획을 찾지 못했습니다.",
      source: "system_status",
      fetchedAt: new Date().toISOString(),
    }];
  }
  if (intent.type === "memory_recall") {
    const entries = requestSessionId
      ? searchVerifiedMemory(requestSessionId, query, 5)
      : [];
    facts = entries.flatMap((entry) => [
      {
        labelKo: "검증된 기억",
        value: entry.statementKo,
        source: "system_status" as const,
        fetchedAt: new Date().toISOString(),
      },
      {
        labelKo: "증거 참조",
        value: entry.evidenceRefs.map((ref) => `${ref.type}:${ref.id}`).join(", "),
        source: "system_status" as const,
        fetchedAt: new Date().toISOString(),
      },
    ]);
  }
  let explicitProposedAction: ProposedAction | null = null;
  let explicitPlan: AgentPlanDraft | null = null;
  let explicitSearchDraft: ReturnType<typeof buildSearchPlanDraft> | null = null;
  let objectiveValidationSafetyReason: string | null = null;
  let workspace = null;

  if (intent.type === "prepare_search_plan") {
    if (isDirectExecutionRequest(query)) {
      const blocked = checkIntentSafety(
        execClass.kind === "blocked" ? execClass.intentType : "start_live",
      );
      return NextResponse.json(
        buildAgentResponse(
          intent,
          [],
          {
            interpretationKo: blocked.reasonKo ?? "허용되지 않는 작업입니다.",
            source: "local",
          },
          context,
          {
            entities,
            safetyBlocked: true,
            safetyReasonKo: blocked.reasonKo,
            goal,
            priorWorkingState,
          },
        ),
      );
    }
    if (
      conversationRoute.reason === "Search plan uses owner-verified Paper evidence and remains approval-gated" &&
      !paperFollowUpCreateBody
    ) {
      const clarificationQuestionKo = "선택한 모의매매 세션의 후속 탐색 근거를 확인하지 못했습니다. 기본값으로 계획을 만들지 않았습니다. 저장 세션의 소유권·전략 연결을 확인한 뒤 다시 요청해 주세요.";
      const clarificationRoute: ConversationRouteDecision = {
        ...conversationRoute,
        mode: "CLARIFY_REFERENCE",
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "paper_follow_up_evidence_required",
        reason: "owner-verified Paper follow-up proposal unavailable; plan not created",
        clarificationQuestionKo,
      };
      const clarificationResponse = buildAgentResponse(
        intent,
        [],
        { interpretationKo: clarificationQuestionKo, source: "local" },
        context,
        {
          entities,
          safetyBlocked: true,
          safetyReasonKo: "모의매매 근거를 확인하지 못해 탐색 계획을 만들지 않았습니다.",
          goal,
          priorWorkingState,
        },
      );
      return NextResponse.json(
        attachConversationRoute(
          clarificationResponse,
          clarificationRoute,
          conversationContextView,
          entities,
          requestSessionId,
        ),
      );
    }
    let backtestFollowUpCreateBody: Record<string, unknown> | null = null;
    let backtestFollowUpRunId: string | null = null;
    let backtestFollowUpStrategyId: string | null = null;
    if (
      conversationRoute.reason ===
      "Backtest-based Search is bound to the selected persisted run and requires explicit approval"
    ) {
      backtestFollowUpRunId = context?.runId ?? entities.runId;
      let snapshot: ReturnType<typeof loadBacktestResearchBasis>["snapshot"] | null = null;
      try {
        if (!backtestFollowUpRunId) throw new Error("missing selected Backtest run");
        snapshot = loadBacktestResearchBasis(backtestFollowUpRunId, auth.user).snapshot;
      } catch (error) {
        const message = error instanceof BacktestResearchBasisError
          ? error.message
          : "선택한 저장 백테스트 근거를 확인할 수 없습니다.";
        const clarificationRoute: ConversationRouteDecision = {
          ...conversationRoute,
          mode: "CLARIFY_REFERENCE",
          requestedReadTools: [],
          requestedWriteTools: [],
          requiresApproval: false,
          answerIntent: "backtest_follow_up_evidence_required",
          reason: "selected Backtest evidence could not be revalidated; no Search plan was created",
          clarificationQuestionKo: message,
        };
        return NextResponse.json(attachConversationRoute(
          buildAgentResponse(intent, [], { interpretationKo: message, source: "local" }, context, {
            entities,
            safetyBlocked: true,
            safetyReasonKo: "저장된 백테스트 근거를 확인할 수 없어 후속 탐색 계획을 만들지 않았습니다.",
            goal,
            priorWorkingState,
          }),
          clarificationRoute,
          conversationContextView,
          entities,
          requestSessionId,
        ));
      }
      const requestedSymbol = extractExplicitSearchSymbol(query);
      const requestedTimeframe = extractExplicitSearchTimeframe(query);
      if (
        (requestedSymbol && requestedSymbol.toUpperCase() !== snapshot.symbol) ||
        (requestedTimeframe && requestedTimeframe !== snapshot.timeframe)
      ) {
        const message = "이 후속 탐색은 선택한 백테스트와 같은 심볼·타임프레임만 사용할 수 있습니다. 다른 시장을 연구하려면 새 탐색을 별도로 준비해 주세요.";
        const clarificationRoute: ConversationRouteDecision = {
          ...conversationRoute,
          mode: "CLARIFY_REFERENCE",
          requestedReadTools: [],
          requestedWriteTools: [],
          requiresApproval: false,
          answerIntent: "backtest_follow_up_market_mismatch",
          reason: "requested Search market differs from the selected Backtest basis",
          clarificationQuestionKo: message,
        };
        return NextResponse.json(attachConversationRoute(
          buildAgentResponse(intent, [], { interpretationKo: message, source: "local" }, context, {
            entities,
            safetyBlocked: true,
            safetyReasonKo: message,
            goal,
            priorWorkingState,
          }),
          clarificationRoute,
          conversationContextView,
          entities,
          requestSessionId,
        ));
      }
      backtestFollowUpStrategyId = snapshot.strategyId;
      backtestFollowUpCreateBody = buildFollowUpResearch({
        source: "backtest",
        strategyId: snapshot.strategyId,
        strategyName: snapshot.strategyName,
        backtestRunId: snapshot.backtestRunId,
        symbol: snapshot.symbol,
        timeframe: snapshot.timeframe,
      }).suggestedCreateJobBody;
    }
    const explicitSearchSymbol = extractExplicitSearchSymbol(query);
    const explicitSearchTimeframe = extractExplicitSearchTimeframe(query);
    const pendingSearchContext = verifiedPendingSearchContext(
      serverSession?.pendingPlan ?? entities.pendingPlan,
      auth.user.userId,
      entities.pendingProposedAction,
      requestSessionId,
    );
    const completedSearchContext = pendingSearchContext
      ? null
      : getReusableCompletedSearch({ jobId: entities.jobId, ownerUserId: auth.user.userId });
    const reusableSearchContext = pendingSearchContext ?? (completedSearchContext
      ? { objectiveKo: completedSearchContext.objectiveKo, createBody: completedSearchContext.body as unknown as Record<string, unknown> }
      : null);
    const priorSearchObjective = reusableSearchContext?.objectiveKo ?? null;
    const resolvedResearchObjective = resolveSearchPlanResearchObjective(
      query,
      priorSearchObjective,
    );
    if (
      resolvedResearchObjective.isFollowUp &&
      !resolvedResearchObjective.objective &&
      !backtestFollowUpCreateBody
    ) {
      const clarificationQuestionKo =
        "유지할 이전 탐색 조건을 확인할 수 없습니다. 이전 계획을 다시 불러오거나 조건을 요청에 적어 주세요.";
      const clarificationRoute: ConversationRouteDecision = {
        ...conversationRoute,
        mode: "CLARIFY_REFERENCE",
        requestedReadTools: [],
        requestedWriteTools: [],
        requiresApproval: false,
        answerIntent: "follow_up_context_required",
        reason: "same-conditions follow-up has no owner-verified persisted Search configuration",
        clarificationQuestionKo,
      };
      const clarificationResponse = buildAgentResponse(
        intent,
        [],
        {
          interpretationKo: clarificationQuestionKo,
          source: "local",
        },
        context,
        {
          entities,
          safetyBlocked: true,
          safetyReasonKo: "이전 조건을 확인하지 못해 기본값으로 새 계획을 만들지 않았습니다.",
          goal,
        },
      );
      return NextResponse.json(
        attachConversationRoute(
          clarificationResponse,
          clarificationRoute,
          conversationContextView,
          entities,
          requestSessionId,
        ),
      );
    }
    const priorSearchSymbols = Array.isArray(reusableSearchContext?.createBody?.symbols)
      ? reusableSearchContext.createBody.symbols
      : [];
    const priorSearchSymbol = typeof priorSearchSymbols[0] === "string"
      ? priorSearchSymbols[0]
      : null;
    const draft = buildSearchPlanDraft({
      researchObjectiveKo: resolvedResearchObjective.objective,
      requestedSymbol:
        explicitSearchSymbol ?? intent.params.symbol ??
          (backtestFollowUpCreateBody
            ? (Array.isArray(backtestFollowUpCreateBody.symbols) &&
                typeof backtestFollowUpCreateBody.symbols[0] === "string"
                ? backtestFollowUpCreateBody.symbols[0]
                : null)
            : priorSearchSymbol ?? context?.symbol ?? entities.symbol),
      requestedSymbolSource:
        !explicitSearchSymbol && !intent.params.symbol && Boolean(
          backtestFollowUpCreateBody || priorSearchSymbol || context?.symbol || entities.symbol,
        )
          ? "context"
          : undefined,
      requestedTimeframe:
        explicitSearchTimeframe ?? (backtestFollowUpCreateBody
          ? (typeof backtestFollowUpCreateBody.timeframe === "string"
              ? backtestFollowUpCreateBody.timeframe
              : null)
          : context?.timeframe ?? entities.timeframe),
      requestedTimeframeSource:
        !explicitSearchTimeframe && Boolean(
          backtestFollowUpCreateBody || context?.timeframe || entities.timeframe,
        )
          ? "context"
          : undefined,
      missingSymbolHint:
        explicitSearchSymbol ??
        intent.params.symbol ??
        (entities.symbol === "BTC" || entities.symbol === "BTCUSDT"
          ? "ETH"
          : null),
    });
    if (resolvedResearchObjective.isFollowUp && reusableSearchContext?.createBody) {
      applyReusableSearchContext({
        draft,
        sourceBody: reusableSearchContext.createBody,
        objectiveKo: resolvedResearchObjective.objective,
        followUpRequestKo: query,
        explicitSymbol: explicitSearchSymbol,
        explicitTimeframe: explicitSearchTimeframe,
      });
    }
    if (paperFollowUpCreateBody) {
      applyReusableSearchContext({
        draft,
        sourceBody: paperFollowUpCreateBody,
        sourceKind: "paper",
        sourceLabelKo: "저장된 Paper 기록",
        objectiveKo: resolvedResearchObjective.objective,
        followUpRequestKo: query,
        explicitSymbol: explicitSearchSymbol,
        explicitTimeframe: explicitSearchTimeframe,
      });
    }
    if (backtestFollowUpCreateBody) {
      applyReusableSearchContext({
        draft,
        sourceBody: backtestFollowUpCreateBody,
        sourceKind: "backtest",
        sourceLabelKo: "선택한 저장 백테스트",
        objectiveKo: resolvedResearchObjective.objective,
        followUpRequestKo: query,
        explicitSymbol: null,
        explicitTimeframe: null,
      });
      const createBody = draft.createBody as Record<string, unknown>;
      const sourceBasis = backtestFollowUpCreateBody.researchBasis as Record<string, unknown>;
      createBody.researchBasis = {
        source: "backtest",
        backtestRunId: backtestFollowUpRunId,
        strategyId: backtestFollowUpStrategyId ?? sourceBasis.strategyId,
      };
    }
    if (
      resolvedResearchObjective.isFollowUp &&
      completedSearchContext &&
      entities.jobId &&
      !isExplicitResearchRetestRequest(query) &&
      !entities.pendingProposedAction &&
      !entities.pendingPlan
    ) {
      const replay = findCompletedSearchReplay({
        sourceJobId: entities.jobId,
        ownerUserId: auth.user.userId,
        sourceBody: completedSearchContext.body,
        proposedBody: draft.createBody,
        sourceObjectiveKo: completedSearchContext.objectiveKo,
        proposedObjectiveKo: resolvedResearchObjective.objective,
      });
      if (replay) {
        let reportView: AgentResponse["researchReport"] = null;
        let reportFacts: FactItem[] = [];
        const summaryResult = await executeTool({
          toolId: "research.summary",
          input: readArgumentsForConversationTool("research.summary", entities),
          context: {
            sessionId: requestSessionId,
            userId: auth.user.userId,
            userRole: auth.user.role,
            approved: false,
            approvalId: null,
            lifecycleContext: context,
            entityMemory: entities,
          },
        });
        if (summaryResult.ok && summaryResult.data && typeof summaryResult.data === "object") {
          const rawReport = (summaryResult.data as { report?: unknown }).report;
          if (rawReport && typeof rawReport === "object" && "validation" in rawReport && "experiments" in rawReport) {
            const persistedReport = rawReport as Parameters<typeof factsFromResearchReport>[0];
            reportFacts = factsFromResearchReport(persistedReport);
            reportView = projectCustomerResearchReport(persistedReport);
          }
        }
        const duplicateMessage = reportView
          ? `같은 목표·실행 설정·분석 구간의 완료 탐색이 이미 있어 새 탐색을 만들지 않았습니다. 기존 저장 결과에는 실제 평가 ${replay.evaluatedCount}회와 캔들 근거 ${replay.dataSnapshotCount}개가 연결되어 있습니다. 저장된 결과를 먼저 확인하세요. 기간이나 실행 조건을 바꾸거나 재검증 사유를 명시하면 새 계획을 준비할 수 있습니다.`
          : "같은 목표·실행 설정·분석 구간의 완료 탐색이 이미 있어 새 탐색을 만들지 않았습니다. 기존 저장 결과를 확인할 수 없는 상태에서는 중복 실행을 만들지 않습니다. 저장 결과를 복구하거나 기간·실행 조건을 바꾼 뒤 다시 요청하세요.";
        const duplicateRoute: ConversationRouteDecision = {
          ...conversationRoute,
          mode: "READ_AND_ANSWER",
          requestedReadTools: ["research.summary"],
          requestedWriteTools: [],
          requiresApproval: false,
          providerExpected: false,
          answerIntent: "research_analysis",
          reason: "owner-scoped completed Search has an exact same-settings replay; reuse persisted evidence",
        };
        const duplicateResponse = buildAgentResponse(
          intent,
          reportFacts,
          { interpretationKo: duplicateMessage, source: "local" },
          context,
          {
            entities,
            researchReport: reportView,
            goal,
            priorWorkingState,
            decisionOverride: {
              situationKo: "완료된 동일 조건 탐색을 확인했습니다.",
              meaningKo: reportView
                ? "저장된 실행 근거를 재사용할 수 있어 동일 탐색을 다시 실행하지 않았습니다."
                : "실행 근거를 보여 줄 수 없어 새 탐색 생성도 보류했습니다.",
              whyMattersKo: "동일한 기간과 설정을 반복 실행해도 독립된 새 근거가 되지 않을 수 있습니다.",
              recommendedActionKo: reportView
                ? "저장된 결과를 검토하거나 실행 조건을 바꿔 후속 탐색을 요청하세요."
                : "저장된 결과를 복구하거나 실행 조건을 바꿔 다시 요청하세요.",
              whyBetterThanAlternativesKo: "완료된 근거를 다시 보여 주고, 새 실행은 설정이 달라질 때만 준비합니다.",
              uncertaintyKo: reportView ? null : "저장된 상세 보고서를 현재 읽을 수 없습니다.",
              conclusionKo: duplicateMessage,
              explanationKo: "새 Search 승인이나 실행은 생성하지 않았습니다.",
              evidenceKeys: reportFacts.map((fact) => fact.labelKo),
            },
          },
        );
        return NextResponse.json(
          attachConversationRoute(
            duplicateResponse,
            duplicateRoute,
            conversationContextView,
            entities,
            requestSessionId,
          ),
        );
      }
    }
    const plan = buildApprovalDraft(searchPlanToAgentPlan(draft));
    facts = [...paperFollowUpFacts, ...searchPlanDraftToFacts(draft), ...planDraftToFacts(plan)];
    explicitProposedAction = draft.proposedAction;
    // Reasoning may add hypotheses; bind them before the typed approval is persisted.
    explicitPlan = plan;
    explicitSearchDraft = draft;
    if (!draft.validationOk) {
      // A statically classified research request is not an approval request
      // until its objective is representable by the canonical Search contract.
      // Keep the local validation explanation, but do not expose write tools or
      // an approval affordance for a plan that cannot be executed faithfully.
      conversationRoute = {
        ...conversationRoute,
        mode: "READ_AND_ANSWER",
        requestedWriteTools: [],
        requiresApproval: false,
        providerExpected: false,
        reason: "Search objective did not validate against the supported execution contract",
      };
      objectiveValidationSafetyReason = draft.validationIssues[0] ??
        "탐색 목표를 지원되는 실행 조건으로 확인할 수 없어 승인 계획을 만들지 않았습니다.";
    }
  } else if (intent.type === "prepare_backtest_plan" && !intent.params.candidateRank) {
    if (isDirectExecutionRequest(query)) {
      const blocked = checkIntentSafety("start_live");
      return NextResponse.json(
        buildAgentResponse(
          { type: "start_live", params: {}, confidence: 0.99, rawQuery: query },
          [],
          {
            interpretationKo: blocked.reasonKo ?? "허용되지 않는 작업입니다.",
            source: "local",
          },
          context,
          {
            entities,
            safetyBlocked: true,
            safetyReasonKo: blocked.reasonKo,
            goal: "blocked_live",
            priorWorkingState,
          },
        ),
      );
    }
    const plan = buildApprovalDraft(
      buildBacktestPlanDraft({
        strategyId: context?.strategyId ?? entities.strategyId,
        strategyLabel: entities.strategyLabel,
        symbol: intent.params.symbol ?? entities.symbol ?? context?.symbol,
        timeframe: entities.timeframe ?? context?.timeframe,
        runId: context?.runId ?? entities.runId,
      }),
    );
    facts = [...facts, ...planDraftToFacts(plan)];
    explicitProposedAction = plan.proposedAction;
    explicitPlan = persistServerTypedDraft(plan, requestSessionId, auth.user.userId);
  } else if (intent.type === "prepare_paper_plan") {
    if (isDirectExecutionRequest(query)) {
      const blocked = checkIntentSafety("start_live");
      return NextResponse.json(
        buildAgentResponse(
          { type: "start_live", params: {}, confidence: 0.99, rawQuery: query },
          [],
          {
            interpretationKo: blocked.reasonKo ?? "허용되지 않는 작업입니다.",
            source: "local",
          },
          context,
          {
            entities,
            safetyBlocked: true,
            safetyReasonKo: blocked.reasonKo,
            goal: "blocked_live",
            priorWorkingState,
          },
        ),
      );
    }
    const paperStatusResult = await executeTool({
      toolId: "paper.status",
      input: {},
      context: {
        sessionId: requestSessionId,
        userId: auth.user.userId,
        userRole: auth.user.role,
        approved: false,
        approvalId: null,
        lifecycleContext: context,
        entityMemory: entities,
      },
    });
    const paperStatusData =
      paperStatusResult.ok && paperStatusResult.data &&
      typeof paperStatusResult.data === "object"
        ? paperStatusResult.data as { activeStatus?: unknown; sessionCount?: unknown }
        : null;
    const paperStatusKnown =
      paperStatusData &&
      (paperStatusData.activeStatus === null ||
        typeof paperStatusData.activeStatus === "string") &&
      typeof paperStatusData.sessionCount === "number" &&
      Number.isFinite(paperStatusData.sessionCount);
    if (!paperStatusKnown || paperStatusData.activeStatus !== null) {
      const currentStatus = typeof paperStatusData?.activeStatus === "string"
        ? paperStatusData.activeStatus
        : null;
      const statusKo: Record<string, string> = {
        pending_approval: "승인 대기",
        ready: "시작 승인 대기",
        active: "실행 중",
        paused: "일시 정지",
        risk_halted: "위험 한도로 정지",
      };
      const conclusionKo = paperStatusKnown
        ? "기존 Paper 세션이 있어 새 세션 준비를 보류했습니다."
        : "현재 Paper 세션 슬롯을 확인할 수 없어 새 세션 준비를 보류했습니다.";
      const explanationKo = paperStatusKnown
        ? `현재 세션은 ${statusKo[currentStatus!] ?? "상태 확인 필요"}입니다. 새 세션 준비가 기존 Paper 세션을 교체할 수 있으므로, 현재 세션을 먼저 검토하고 교체 여부를 직접 결정해 주세요.`
        : "세션 상태가 확인되지 않은 상황에서 준비를 진행하면 기존 Paper 상태에 영향을 줄 수 있습니다. Paper 화면에서 상태를 확인한 뒤 다시 요청해 주세요.";
      const safeRoute: ConversationRouteDecision = {
        ...conversationRoute,
        mode: "READ_AND_ANSWER",
        requestedReadTools: ["paper.status"],
        requestedWriteTools: [],
        requiresApproval: false,
        providerExpected: false,
        answerIntent: "paper_prepare_slot_preflight",
        reason: "Paper preparation can replace the current single-slot session; require verified empty slot",
      };
      const response = buildAgentResponse(
        intent,
        [{
          labelKo: "Paper 세션 슬롯",
          value: paperStatusKnown
            ? `기존 세션 있음 · ${statusKo[currentStatus!] ?? "상태 확인 필요"}`
            : "상태 확인 불가 · 준비 보류",
          source: "paper_session_store",
          fetchedAt: new Date().toISOString(),
        }],
        { interpretationKo: `${conclusionKo}\n\n${explanationKo}`, source: "local" },
        context,
        {
          entities,
          goal,
          priorWorkingState,
          decisionOverride: {
            conclusionKo,
            explanationKo,
            recommendedActionKo: paperStatusKnown
              ? "현재 세션을 확인하고, 교체하려면 먼저 명시적으로 종료한 뒤 다시 준비하세요."
              : "Paper 화면에서 세션 상태를 확인한 뒤 다시 요청하세요.",
            situationKo: "Paper 단일 실행 슬롯을 확인했습니다.",
          },
        },
      );
      return NextResponse.json(
        attachConversationRoute(
          response,
          safeRoute,
          conversationContextView,
          entities,
          requestSessionId,
        ),
      );
    }
    if (intent.params.candidateRank && !candidatePaperBinding) {
      const blockedRoute: ConversationRouteDecision = {
        ...conversationRoute,
        mode: "DIRECT_ANSWER",
        requestedReadTools: ["research.summary"],
        requestedWriteTools: [],
        requiresApproval: false,
        providerExpected: false,
        answerIntent: "candidate_paper_evidence_unavailable",
        reason: "the selected report candidate lacks an exact reviewed candidate and completed linked Backtest",
      };
      const response = buildAgentResponse(
        intent,
        facts.filter((fact) => fact.source === "strategy_search_jobs" || fact.source === "backtest_store"),
        {
          interpretationKo: "선택한 탐색 보고서에서 사용자 검토 목록에 포함된 후보, 정확히 연결된 완료 백테스트, 등록 전략을 함께 확인하지 못해 Paper 준비를 만들지 않았습니다. 기존 대화의 다른 전략으로 대체하지 않았습니다.",
          source: "local",
        },
        context,
        {
          entities,
          safetyBlocked: true,
          safetyReasonKo: "저장된 후보·백테스트·전략 출처의 일치 근거가 부족합니다.",
          goal,
          priorWorkingState,
          decisionOverride: {
            situationKo: "요청한 후보의 검증 근거가 부족합니다.",
            meaningKo: "Paper 사용자 검토 기준을 충족한 후보와 정확히 연결된 완료 백테스트를 확인하지 못했습니다.",
            whyMattersKo: "근거가 부족한 후보로 Paper 준비나 실행 승인을 진행하면 안 됩니다.",
            recommendedActionKo: "사용자 검토 기준을 충족한 후보가 확보될 때까지 Paper 준비를 보류하세요.",
            whyBetterThanAlternativesKo: "이전 대화의 다른 전략으로 대체하지 않고, 근거가 확인된 후보만 다시 검토합니다.",
            uncertaintyKo: "후보의 독립 검증·백테스트·전략 출처 일치를 확인할 수 없습니다.",
            conclusionKo: "선택한 후보는 Paper 사용자 검토 기준을 충족하지 않아 준비하지 않았습니다.",
            explanationKo: "추천 적격 후보와 정확히 연결된 완료 백테스트 근거를 확인하지 못했습니다. 이 요청으로 Paper 준비안이나 승인 절차를 만들지 않았습니다.",
          },
        },
      );
      return NextResponse.json(
        attachConversationRoute(response, blockedRoute, conversationContextView, entities, requestSessionId),
      );
    }
    const paperStrategyId = candidatePaperBinding?.strategyId ?? context?.strategyId ?? entities.strategyId;
    const paperStrategyHash = resolveExecutableStrategyHash(
      paperStrategyId,
      { userId: auth.user.userId, role: auth.user.role },
    );
    candidatePaperStrategyHash = paperStrategyHash;
    if (candidatePaperBinding && !paperStrategyHash) {
      const blockedRoute: ConversationRouteDecision = {
        ...conversationRoute,
        mode: "DIRECT_ANSWER",
        requestedReadTools: ["research.summary"],
        requestedWriteTools: [],
        requiresApproval: false,
        providerExpected: false,
        answerIntent: "candidate_paper_strategy_unavailable",
        reason: "the exact linked strategy is not available to the authenticated owner",
      };
      const response = buildAgentResponse(
        intent,
        [],
        { interpretationKo: "보고서의 저장 백테스트와 연결된 전략을 현재 사용자 권한으로 확인할 수 없어 Paper 준비를 보류했습니다.", source: "local" },
        context,
        { entities, safetyBlocked: true, safetyReasonKo: "소유자 전략 identity/hash를 확인할 수 없습니다.", goal, priorWorkingState },
      );
      return NextResponse.json(
        attachConversationRoute(response, blockedRoute, conversationContextView, entities, requestSessionId),
      );
    }
    const plan = buildApprovalDraft(
      buildPaperPlanDraft({
        strategyId: paperStrategyId,
        strategyHash: paperStrategyHash,
        strategyLabel:
          candidatePaperBinding?.name ??
          entities.strategyLabel ??
          facts.find((f) => f.labelKo === "후보 전략")?.value,
        symbol: candidatePaperBinding?.symbol ?? entities.symbol ?? context?.symbol,
        timeframe: candidatePaperBinding?.timeframe ?? entities.timeframe ?? context?.timeframe,
        backtestRunId: candidatePaperBinding?.backtestRunId ?? entities.runId ?? context?.runId,
        sourceResearchJobId: candidatePaperBinding?.sourceResearchJobId,
        sourceTrialIteration: candidatePaperBinding?.iteration,
      }),
    );
    facts = [...facts, ...planDraftToFacts(plan)];
    explicitProposedAction = plan.proposedAction;
    explicitPlan = persistServerTypedDraft(plan, requestSessionId, auth.user.userId);
  } else if (
    intent.type === "risk_summary" &&
    conversationRoute.mode !== "READ_AND_ANSWER"
  ) {
    const plan = buildRiskReviewDraft({
      mdd: facts.find((f) => f.labelKo === "최대 낙폭(MDD)")?.value,
      totalReturn: facts.find((f) => f.labelKo === "총 수익률")?.value,
      symbol: facts.find((f) => f.labelKo === "심볼")?.value ?? entities.symbol,
      strategyLabel: entities.strategyLabel,
    });
    facts = [...facts, ...planDraftToFacts(plan)];
    explicitProposedAction = plan.proposedAction;
    explicitPlan = persistServerTypedDraft(plan, requestSessionId, auth.user.userId);
  } else if (
    intent.type === "research_workspace" ||
    intent.type === "recommend_next" ||
    intent.type === "first_run_help" ||
    intent.type === "continue_session"
  ) {
    workspace = await buildResearchWorkspaceSummary({ context, entities, viewer: dataViewer });
    if (
      intent.type === "research_workspace" &&
      conversationRoute.mode === "PLAN_AND_APPROVE"
    ) {
      facts = [...facts, ...planDraftToFacts(workspace.plan)];
      explicitProposedAction = workspace.plan.proposedAction;
      workspace = {
        ...workspace,
        plan: persistServerTypedDraft(workspace.plan, requestSessionId, auth.user.userId),
      };
      explicitPlan = workspace.plan;
    }
    if (intent.type === "continue_session") {
      explicitPlan = entities.pendingPlan;
      explicitProposedAction = entities.pendingProposedAction;
    }
  } else if (intent.type === "follow_up_why" || intent.type === "explain_waiting") {
    if (facts.length === 0) {
      facts = await fetchFactsForIntent("recommend_next", {}, context, dataViewer);
    }
    explicitPlan = entities.pendingPlan;
    explicitProposedAction = entities.pendingProposedAction;
  } else if (intent.type === "explain_approval") {
    const pa = entities.pendingProposedAction;
    if (!pa && !entities.pendingPlan) {
      facts = [
        {
          labelKo: "대기 제안",
          value: "없음",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "실행 여부",
          value: "시작되지 않음",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
      ];
    } else {
      const action = pa ?? entities.pendingPlan?.proposedAction;
      facts = [
        {
          labelKo: "대기 제안",
          value: action?.summary ?? entities.pendingPlan?.titleKo ?? "승인 대기",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "계획 종류",
          value: entities.pendingPlan?.titleKo ?? action?.summary ?? "제안",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "권장 다음 작업",
          value: action?.summary ?? "계획 검토",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "권장 이동 경로",
          value:
            action?.targetRoute ??
            entities.pendingPlan?.reviewRoute ??
            "/dashboard",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "실행 여부",
          value: "시작되지 않음 · 승인 시 화면만 열림",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "승인 결과",
          value:
            "화면 이동만 수행합니다. Search/Backtest/Paper/Live 엔진은 자동 실행되지 않습니다.",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
      ];
      explicitProposedAction = action ?? null;
      explicitPlan = entities.pendingPlan;
    }
  } else if (intent.type === "approve_pending") {
    if (!entities.pendingProposedAction && !entities.pendingPlan?.typedCommand) {
      facts = [
        {
          labelKo: "대기 제안",
          value: "없음",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
      ];
    } else {
      const pa = entities.pendingProposedAction;
      const typed = entities.pendingPlan?.typedCommand ?? null;
      facts = [
        {
          labelKo: "대기 제안",
          value: pa?.summary ?? entities.pendingPlan?.titleKo ?? "승인 대기",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "권장 다음 작업",
          value: pa?.summary ?? entities.pendingPlan?.titleKo ?? "승인",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "권장 사유",
          value:
            pa?.reason ??
            (typed
              ? "승인된 명령을 기존 API로 실행합니다."
              : "화면만 엽니다."),
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "권장 이동 경로",
          value:
            pa?.targetRoute ??
            entities.pendingPlan?.openRoute ??
            "/dashboard",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
        {
          labelKo: "실행 여부",
          value: typed
            ? "승인 시 기존 API 실행 (Live/실주문 없음)"
            : "시작되지 않음 · 화면만 열림",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        },
      ];
      explicitProposedAction = pa;
      explicitPlan = entities.pendingPlan;
    }
  } else if (intent.type === "cancel_pending") {
    const pendingAction = entities.pendingProposedAction;
    const approvalId = typeof pendingAction?.actionId === "string"
      ? pendingAction.actionId
      : null;
    const planId = typeof pendingAction?.parameters?.planId === "string"
      ? pendingAction.parameters.planId
      : null;
    const claimedReceipt = requestSessionId && approvalId
      ? isApprovalAlreadyExecuted({ sessionId: requestSessionId, approvalId })
      : null;
    if (claimedReceipt && requestSessionId) {
      await reconcileUnknownReasoningApproval(requestSessionId, claimedReceipt, auth.user.userId, auth.user.role);
      return NextResponse.json(
        attachConversationRoute(
          buildTerminalApprovalReplayResponse({
            query,
            context,
            entities,
            receipt: claimedReceipt,
            ownerUserId: auth.user.userId,
          }),
          conversationRoute,
          conversationContextView,
          entities,
          requestSessionId,
        ),
      );
    }
    let persistedPlanCancelled = false;
    let cancellationStatusKo: string | null = null;
    const typedCommand = entities.pendingPlan?.typedCommand ?? null;
    const typedCommandId = typedCommand?.commandId ?? null;
    if (
      requestSessionId && approvalId && typedCommandId &&
      approvalId === typedCommandId
    ) {
      const saved = getCommand(typedCommandId, auth.user.userId);
      if (
        saved?.approvalStatus === "pending_approval" &&
        saved.executionStatus === "not_started"
      ) {
        // Share the approval receipt boundary with the typed-command path so
        // cancellation and approval cannot both claim the same action.
        const claim = claimApprovalExecution({
          approvalId: typedCommandId,
          sessionId: requestSessionId,
          planId: null,
        });
        if (claim.claimed) {
          try {
            const cancelled = cancelPendingCommand(typedCommandId, auth.user.userId);
            const taskCancelled = cancelled
              ? cancelReasoningProposalForTypedCommand(requestSessionId, typedCommandId)
              : false;
            persistedPlanCancelled = Boolean(cancelled && taskCancelled);
            cancellationStatusKo = persistedPlanCancelled
              ? "승인 대기 명령과 연결 작업이 취소되어 실행되지 않았습니다."
              : cancelled
                ? "승인 명령은 취소되어 실행이 차단됐지만 연결된 작업 상태를 확인하지 못했습니다. 새 계획을 준비하기 전에 작업 상태를 확인하세요."
                : "취소 상태 저장을 확인하지 못해 실행하지 않았습니다. 현재 승인 상태를 다시 확인하세요.";
          } catch {
            cancellationStatusKo = "취소 저장을 확인하지 못했습니다. 실행은 승인 영수증으로 차단됐으며 상태 확인이 필요합니다.";
          }
          writeApprovalExecutionReceipt({
            approvalId: typedCommandId,
            sessionId: requestSessionId,
            planId: null,
            ok: false,
            jobId: null,
            runId: null,
            paperSessionId: null,
            summaryKo: cancellationStatusKo ?? "사용자가 실행 전에 승인을 취소했습니다.",
            executedAt: new Date().toISOString(),
            stepToolIds: ["typed_command.cancel"],
          });
        } else {
          cancellationStatusKo = "승인 실행이 이미 접수됐거나 상태를 확인할 수 없어 취소하지 않았습니다. 저장된 실행 상태를 확인하세요.";
        }
      }
    } else if (requestSessionId && approvalId && planId) {
      const persistedPlan = findPlanV2(requestSessionId, planId);
      const linkedCommandId = typeof persistedPlan?.parameters.typedCommandId === "string"
        ? persistedPlan.parameters.typedCommandId
        : null;
      persistedPlanCancelled = cancelReasoningProposal({ sessionId: requestSessionId, planId, approvalId });
      if (persistedPlanCancelled && linkedCommandId) {
        const linkedCommand = getCommand(linkedCommandId, auth.user.userId);
        if (
          linkedCommand?.approvalStatus === "cancelled" &&
          linkedCommand.executionStatus === "not_started"
        ) {
          // Retry after a partially completed cancellation is idempotent.
          persistedPlanCancelled = true;
        } else if (
          linkedCommand?.approvalStatus === "pending_approval" &&
          linkedCommand.executionStatus === "not_started"
        ) {
          persistedPlanCancelled = Boolean(
            cancelPendingCommand(linkedCommandId, auth.user.userId),
          );
        } else {
          persistedPlanCancelled = false;
        }
        if (!persistedPlanCancelled) {
          cancellationStatusKo = "승인 대기 계획은 취소됐지만 연결 명령의 취소 상태를 확인하지 못했습니다. 실행 전 상태를 확인하세요.";
        }
      }
    }
    facts = [
      {
        labelKo: "대기 제안",
        value: persistedPlanCancelled
          ? "취소됨"
          : cancellationStatusKo ?? pendingAction?.summary ?? "없음",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      },
      {
        labelKo: "실행 여부",
        value: "시작되지 않음",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      },
    ];
  }

  const skipAuth =
    intent.type === "unknown" ||
    intent.type === "market_status" ||
    intent.type === "approve_pending" ||
    intent.type === "cancel_pending" ||
    intent.type === "follow_up_why" ||
    intent.type === "explain_approval" ||
    intent.type === "explain_waiting" ||
    intent.type === "continue_session";

  if (!skipAuth) {
    const authCheck = checkDataAuthenticity(facts.length);
    if (!authCheck.allowed) {
      // Authenticity failure → still try lifecycle recommend rather than dead-end
      const fallbackFacts = await fetchFactsForIntent(
        "recommend_next",
        {},
        context,
        dataViewer,
      );
      workspace = await buildResearchWorkspaceSummary({ context, entities, viewer: dataViewer });
      const response = buildAgentResponse(
        {
          type: "recommend_next",
          params: {},
          confidence: 0.4,
          rawQuery: query,
        },
        fallbackFacts,
        {
          interpretationKo:
            authCheck.reasonKo ?? "데이터를 가져올 수 없습니다.",
          source: "local",
        },
        context,
        {
          entities,
          workspace,
          goal: "lifecycle_fallback",
          priorWorkingState,
        },
      );
      return NextResponse.json(
        attachConversationRoute(
          response,
          conversationRoute,
          conversationContextView,
          entities,
        ),
      );
    }
  }

  let executionSummaryKo: string | null = null;
  let executedCommand: TypedCommand | null = null;
  let executedPaperSessionId: string | null = null;
  let toolPlanExec: Awaited<ReturnType<typeof executeApprovedToolPlan>> | null =
    null;
  let reasoningResult: ReasoningEngineResult | null = null;

  const turnId = clientTurnId;

  const pendingToolPlan = extractPendingToolPlan(
    entities.pendingProposedAction?.parameters,
  );
  const approvalId =
    typeof entities.pendingProposedAction?.actionId === "string"
      ? entities.pendingProposedAction.actionId
      : null;

  // Terminal approval ledger — authoritative before any provider/tool path.
  if (intent.type === "approve_pending") {
    let priorReceipt = isApprovalAlreadyExecuted({
      sessionId: requestSessionId,
      approvalId,
    });
    if (!priorReceipt && !approvalId?.trim()) {
      priorReceipt = findLatestSessionApprovalReceipt(requestSessionId);
    }
    if (priorReceipt) {
      await reconcileUnknownReasoningApproval(requestSessionId, priorReceipt, auth.user.userId, auth.user.role);
      return NextResponse.json(
        attachConversationRoute(
          buildTerminalApprovalReplayResponse({
            query,
            context,
            entities,
            receipt: priorReceipt,
            ownerUserId: auth.user.userId,
          }),
          conversationRoute,
          conversationContextView,
          entities,
        ),
      );
    }
    if (!pendingToolPlan && !entities.pendingPlan?.typedCommand) {
      return NextResponse.json(
        attachConversationRoute(
          buildEmptyApprovalResponse({ query, context, entities }),
          conversationRoute,
          conversationContextView,
          entities,
        ),
      );
    }
  }

  // Approval executes first — no provider round-trip before tool execution.
  if (intent.type === "approve_pending" && pendingToolPlan) {
    const pendingPlanId = entities.pendingProposedAction?.parameters?.planId;
    const planId = typeof pendingPlanId === "string" ? pendingPlanId : null;
    const pendingHash = entities.pendingProposedAction?.parameters?.requestHash;
    const requestHash = typeof pendingHash === "string" ? pendingHash : null;
    const approvalReservation = requestSessionId
      ? withAgentSessionWriteLock(requestSessionId, () => {
          const resolved = resolveApprovedReasoningToolPlan({
            sessionId: requestSessionId,
            planId,
            approvalId,
            requestHash,
            requestedPlan: pendingToolPlan,
          });
          const reasoningPrimary = isReasoningPrimary();
          const claim = resolved && reasoningPrimary && approvalId
            ? claimApprovalExecution({
              approvalId,
              sessionId: requestSessionId,
              planId,
            })
            : null;
          return { resolved, claim, reasoningPrimary };
        })
      : { resolved: null, claim: null, reasoningPrimary: false };
    const approvedPlan = approvalReservation.resolved;
    const approvalClaim = approvalReservation.claim;
    if (!approvedPlan) {
      return NextResponse.json(
        {
          error: true,
          messageKo: "저장된 승인 계획과 요청이 일치하지 않아 실행하지 않았습니다. 계획을 새로 준비해 주세요.",
        },
        { status: 409 },
      );
    }
    if (!approvalReservation.reasoningPrimary) {
      return NextResponse.json(
        {
          error: true,
          messageKo: "승인 실행 서비스를 사용할 수 없어 실행하지 않았습니다. 서비스를 확인한 뒤 새 계획을 준비해 주세요.",
        },
        { status: 409 },
      );
    }
    if (approvalClaim && !approvalClaim.claimed) {
      await reconcileUnknownReasoningApproval(requestSessionId, approvalClaim.receipt, auth.user.userId, auth.user.role);
      return NextResponse.json(
        attachConversationRoute(
          buildTerminalApprovalReplayResponse({
            query,
            context,
            entities,
            receipt: approvalClaim.receipt,
            ownerUserId: auth.user.userId,
          }),
          conversationRoute,
          conversationContextView,
          entities,
        ),
      );
    }
    if (approvalClaim?.claimed && requestSessionId && planId && approvalId) {
      recordApprovalLifecycleEvent({
        sessionId: requestSessionId,
        planId,
        approvalId,
        type: "approval.approved",
      });
    }
    const exec = await executeApprovedToolPlan({
      plan: approvedPlan,
      sessionId: requestSessionId,
      approvalId,
      userId: auth.user.userId,
      userRole: auth.user.role,
      onStepCompleted: approvalId && requestSessionId
        ? ({ stepId, toolId, result }) => {
            recordApprovalExecutionStep({
              approvalId,
              sessionId: requestSessionId,
              planId,
              stepId,
              toolId,
              result,
            });
          }
        : undefined,
    });
    toolPlanExec = exec;
    if (exec.jobId) entities.jobId = exec.jobId;
    if (exec.runId) entities.runId = exec.runId;
    if (exec.sessionId) entities.paperSessionId = exec.sessionId;
    const promotedStrategy = exec.ok
      ? promotedStrategyReference(exec.steps)
      : null;
    if (promotedStrategy) {
      // Promotion was explicitly approved; retain only its single resulting
      // strategy as conversation context. This is not recommendation or Paper
      // authorization and does not alter Live eligibility/selection.
      entities.strategyId = promotedStrategy.strategyId;
      entities.strategyLabel = promotedStrategy.strategyName;
      if (context) context.strategyId = promotedStrategy.strategyId;
    }
    if (requestSessionId) {
      persistApprovedExecution({
        sessionId: requestSessionId,
        planId,
        approvalId,
        ok: exec.ok,
        jobId: exec.jobId,
        runId: exec.runId,
        paperSessionId: exec.sessionId,
        executedSteps: exec.steps,
      });
    }
    if (approvalId) {
      writeApprovalExecutionReceipt({
        approvalId,
        sessionId: requestSessionId,
        planId,
        ok: exec.ok,
        jobId: exec.jobId,
        runId: exec.runId,
        paperSessionId: exec.sessionId,
        summaryKo: exec.summaryKo,
        executedAt: new Date().toISOString(),
        stepToolIds: exec.steps.map((step) => step.toolId),
      });
    }
    const attributedResearchJobIds = new Set(
      exec.steps.flatMap((step) => {
        if (
          !step.result.ok ||
          !(step.toolId.startsWith("search.") ||
            step.toolId === "research.validate_candidate" ||
            step.toolId === "research.start_walk_forward")
        ) return [];
        const data = step.result.data as Record<string, unknown> | null;
        return typeof data?.jobId === "string" && data.jobId.trim()
          ? [data.jobId.trim()]
          : [];
      }),
    );
    if (requestSessionId && planId && attributedResearchJobIds.size === 1) {
      try {
        const association = associateProviderUsageWithResearchJob({
          ownerUserId: auth.user.userId,
          sessionId: requestSessionId,
          planId,
          researchSpendScopeId: (() => {
            const persistedPlan = readPlanLedger(requestSessionId).plans.find((plan) => plan.planId === planId);
            const scopeId = persistedPlan?.parameters.researchSpendScopeId;
            return typeof scopeId === "string" ? scopeId : null;
          })(),
          jobId: [...attributedResearchJobIds][0]!,
        });
        if (association === "not_found") {
          facts.push({
            labelKo: "AI 모델 사용량 연결",
            value: "승인 실행 기록은 저장되었지만 탐색별 사용량 연결 근거를 찾지 못했습니다. 비용을 0으로 간주하지 마세요.",
            source: "system_status",
            fetchedAt: new Date().toISOString(),
          });
        }
      } catch {
        facts.push({
          labelKo: "AI 모델 사용량 연결",
          value: "승인 실행 기록은 저장되었지만 탐색별 사용량 연결을 확인할 수 없습니다. 비용을 0으로 간주하지 마세요.",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        });
      }
    } else if (attributedResearchJobIds.size > 1) {
      facts.push({
        labelKo: "AI 모델 사용량 연결",
        value: "한 승인 계획에서 여러 탐색 ID가 확인되어 사용량을 특정 탐색에 배분하지 않았습니다.",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      });
    }
    executionSummaryKo = exec.summaryKo;
    facts = [
      ...facts,
      {
        labelKo: "실행 상태",
        value: exec.ok ? "succeeded" : "failed",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      },
    ];
    if (promotedStrategy) {
      facts.push({
        labelKo: "등록한 전략",
        value: promotedStrategy.strategyName,
        source: "strategy_store",
        fetchedAt: new Date().toISOString(),
      });
    }
    if (exec.jobId) {
      facts.push({
        labelKo: "작업 ID",
        value: exec.jobId,
        source: "strategy_search_jobs",
        fetchedAt: new Date().toISOString(),
      });
    }
    if (exec.runId) {
      facts.push({
        labelKo: "실행 ID",
        value: exec.runId,
        source: "backtest_store",
        fetchedAt: new Date().toISOString(),
      });
    }
    explicitPlan = null;
    explicitProposedAction = null;
  }

  // Explicit approval → typed command (V1 path) before any provider call.
  if (
    intent.type === "approve_pending" &&
    !pendingToolPlan &&
    entities.pendingPlan?.typedCommand
  ) {
    const draft = entities.pendingPlan.typedCommand;
    if (!/^cmd_[a-f0-9]{16}$/i.test(draft.commandId)) {
      return NextResponse.json(
        { ok: false, error: "INVALID_COMMAND_ID" },
        { status: 400 },
      );
    }
    const savedDraft = requestSessionId
      ? getCommand(draft.commandId, auth.user.userId)
      : null;
    let requestedCommandHash: string | null = null;
    try {
      requestedCommandHash = hashRequest(draft.parameters, draft.commandType);
    } catch {
      requestedCommandHash = null;
    }
    if (
      !savedDraft ||
      savedDraft.commandType !== draft.commandType ||
      savedDraft.requestHash !== draft.requestHash ||
      savedDraft.idempotencyKey !== draft.idempotencyKey ||
      savedDraft.strategyId !== draft.strategyId ||
      savedDraft.strategyHash !== draft.strategyHash ||
      requestedCommandHash !== savedDraft.requestHash
    ) {
      return NextResponse.json(
        {
          error: true,
          messageKo: "저장된 사용자 승인 계획을 확인할 수 없습니다. 새 계획을 준비해 주세요.",
        },
        { status: 409 },
      );
    }
    const typedApprovalId =
      approvalId ??
      (typeof draft.commandId === "string" ? draft.commandId : null);
    if (typedApprovalId) {
      const claim = claimApprovalExecution({
        approvalId: typedApprovalId,
        sessionId: requestSessionId,
        planId: null,
      });
      if (!claim.claimed) {
        return NextResponse.json(
          attachConversationRoute(
            buildTerminalApprovalReplayResponse({
              query,
              context,
              entities,
              receipt: claim.receipt,
              ownerUserId: auth.user.userId,
            }),
            conversationRoute,
            conversationContextView,
            entities,
          ),
        );
      }
    }
    // Never clobber a prior succeeded command with the pending draft —
    // that would break idempotency on repeated approval of the same plan.
    const ownedDraft = savedDraft;
    const result = await executeApprovedCommand(ownedDraft, {
      userId: auth.user.userId,
      role: auth.user.role,
    });
    executedCommand = result.command;
    if (
      requestSessionId &&
      result.command.commandType === "create_strategy_search_job" &&
      (result.command.executionStatus === "succeeded" ||
        result.command.executionStatus === "skipped_idempotent") &&
      result.command.jobId
    ) {
      try {
        const matchingPlans = readPlanLedger(requestSessionId).plans.filter((plan) =>
          plan.parameters.typedCommandId === draft.commandId &&
          plan.steps.some((step) => step.toolId === "search.create"),
        );
        if (matchingPlans.length === 1) {
          const association = associateProviderUsageWithResearchJob({
            ownerUserId: auth.user.userId,
            sessionId: requestSessionId,
            planId: matchingPlans[0]!.planId,
            researchSpendScopeId: typeof matchingPlans[0]!.parameters.researchSpendScopeId === "string"
              ? matchingPlans[0]!.parameters.researchSpendScopeId as string
              : null,
            jobId: result.command.jobId,
          });
          if (association === "not_found") {
            facts.push({
              labelKo: "AI 모델 사용량 연결",
              value: "탐색 실행은 저장되었지만 추론 사용량 연결 근거를 찾지 못했습니다. 비용을 0으로 간주하지 마세요.",
              source: "system_status",
              fetchedAt: new Date().toISOString(),
            });
          }
        } else {
          facts.push({
            labelKo: "AI 모델 사용량 연결",
            value: matchingPlans.length === 0
              ? "탐색은 실행되었지만 승인된 추론 계획을 확인할 수 없어 사용량을 연결하지 않았습니다. 비용을 0으로 간주하지 마세요."
              : "실행된 탐색과 계획을 하나로 확인할 수 없어 사용량을 연결하지 않았습니다. 비용을 0으로 간주하지 마세요.",
            source: "system_status",
            fetchedAt: new Date().toISOString(),
          });
        }
      } catch {
        facts.push({
          labelKo: "AI 모델 사용량 연결",
          value: "탐색 실행은 저장되었지만 추론 사용량 연결을 확인할 수 없습니다. 비용을 0으로 간주하지 마세요.",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        });
      }
    }
    if (
      result.command.commandType === "prepare_paper_session" &&
      result.command.executionStatus === "succeeded" &&
      typeof result.command.resultReference === "string"
    ) {
      const match = result.command.resultReference.match(/^paper:(paper_[a-z0-9-]+)$/i);
      if (match?.[1]) {
        executedPaperSessionId = match[1];
        entities.paperSessionId = match[1];
      }
    }
    executionSummaryKo = result.summaryKo;
    if (typedApprovalId) {
      writeApprovalExecutionReceipt({
        approvalId: typedApprovalId,
        sessionId: requestSessionId,
        planId: null,
        ok:
          result.command.executionStatus === "succeeded" ||
          result.command.executionStatus === "skipped_idempotent",
        jobId: result.command.jobId,
        runId: result.command.runId,
        paperSessionId: executedPaperSessionId,
        summaryKo: result.summaryKo ?? "승인 실행 완료",
        executedAt: new Date().toISOString(),
        stepToolIds: [result.command.commandType],
      });
    }
    facts = [
      ...facts,
      {
        labelKo: "명령 유형",
        value: result.command.commandType,
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      },
      {
        labelKo: "실행 상태",
        value: result.command.executionStatus,
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      },
      {
        labelKo: "결과 참조",
        value: result.command.resultReference ?? "없음",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      },
      {
        labelKo: "멱등성",
        value: result.alreadyExecuted ? "기존 결과 재사용" : "신규 실행",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      },
    ];
    if (result.command.jobId) {
      facts.push({
        labelKo: "작업 ID",
        value: result.command.jobId,
        source: "strategy_search_jobs",
        fetchedAt: new Date().toISOString(),
      });
    }
    if (result.command.runId) {
      facts.push({
        labelKo: "실행 ID",
        value: result.command.runId,
        source: "backtest_store",
        fetchedAt: new Date().toISOString(),
      });
    }
    // Clear pending plan after approval attempt — force re-plan for changes.
    explicitPlan = null;
    explicitProposedAction = null;
  }

  const completedBacktest = toolPlanExec?.ok && toolPlanExec.runId
    ? getSavedBacktest(toolPlanExec.runId)
    : null;
  const verifiedExecutedStrategyId =
    completedBacktest?.ownerUserId === auth.user.userId &&
    typeof completedBacktest.report?.strategyId === "string"
      ? completedBacktest.report.strategyId
      : executedCommand?.executionStatus === "succeeded"
        ? executedCommand.strategyId
        : null;
  const verifiedExecutedRunId =
    toolPlanExec?.ok && toolPlanExec.runId
      ? toolPlanExec.runId
      : executedCommand?.executionStatus === "succeeded"
        ? executedCommand.runId
        : null;
  const verifiedExecutedJobId =
    executedCommand?.executionStatus === "succeeded"
      ? executedCommand.jobId
      : toolPlanExec?.jobId;
  const responseEntities = verifiedExecutedStrategyId
    ? {
        ...entities,
        strategyId: verifiedExecutedStrategyId,
        ...(verifiedExecutedJobId ? { jobId: verifiedExecutedJobId } : {}),
        ...(verifiedExecutedRunId ? { runId: verifiedExecutedRunId } : {}),
      }
    : verifiedExecutedRunId
      ? {
          ...entities,
          ...(verifiedExecutedJobId ? { jobId: verifiedExecutedJobId } : {}),
          runId: verifiedExecutedRunId,
        }
      : verifiedExecutedJobId
        ? { ...entities, jobId: verifiedExecutedJobId }
      : entities;
  const reasoningEntities =
    conversationRoute.mode === "READ_AND_ANSWER"
      ? {
          ...responseEntities,
          pendingPlan: null,
          pendingProposedAction: null,
        }
      : responseEntities;
  const searchPlanSpendEligible = conversationRoute.mode === "PLAN_AND_APPROVE" &&
    conversationRoute.requestedWriteTools.includes("search.create");
  const requestedExistingPlanId = entities.pendingProposedAction?.parameters?.planId;
  let trustedResearchSpendScopeId: string | null = null;
  let trustedResearchPlanId: string | null = null;
  let researchSpendScopeUnavailable = false;
  if (searchPlanSpendEligible && typeof requestedExistingPlanId === "string") {
    if (!requestSessionId) {
      researchSpendScopeUnavailable = true;
    } else {
      try {
        const persistedPlan = readPlanLedger(requestSessionId).plans.find((plan) =>
          plan.planId === requestedExistingPlanId &&
          (plan.status === "draft" || plan.status === "awaiting_approval") &&
          plan.steps.some((step) => step.toolId === "search.create"),
        );
        if (persistedPlan) {
          const persistedScopeId = persistedPlan.parameters.researchSpendScopeId;
          if (persistedScopeId === undefined) {
            // Compatibility for plans created before explicit research scope
            // metadata existed; this plan id becomes the new bounded scope.
            trustedResearchSpendScopeId = persistedPlan.planId;
            trustedResearchPlanId = persistedPlan.planId;
          } else if (
            typeof persistedScopeId === "string" &&
            persistedScopeId.trim().length > 0 &&
            persistedScopeId.length <= 160 &&
            !/[\u0000-\u001f\u007f]/.test(persistedScopeId)
          ) {
            trustedResearchSpendScopeId = persistedScopeId;
            trustedResearchPlanId = persistedPlan.planId;
          } else {
            researchSpendScopeUnavailable = true;
          }
        } else researchSpendScopeUnavailable = true;
      } catch {
        researchSpendScopeUnavailable = true;
      }
    }
    if (researchSpendScopeUnavailable) {
      facts.push({
        labelKo: "연구 비용 한도",
        value: "기존 연구 계획과 예약 예산을 확인할 수 없어 외부 모델 요청을 보내지 않았습니다. 저장된 계획 상태를 확인한 뒤 다시 시도하세요.",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      });
    }
  }
  const reasoningInput = buildReasoningInput({
    query,
    userId: auth.user.userId,
    sessionId: requestSessionId,
    intentType: intent.type,
    goal,
    facts,
    history,
    context,
    entities: reasoningEntities,
    lifecycleStage: inferLifecycleStage(facts),
    pendingPlan:
      conversationRoute.mode === "READ_AND_ANSWER"
        ? null
        : explicitPlan ?? entities.pendingPlan,
    pendingProposedAction:
      conversationRoute.mode === "READ_AND_ANSWER"
        ? null
        : explicitProposedAction ?? entities.pendingProposedAction,
    allowedToolIds:
      conversationRoute.mode === "READ_AND_ANSWER"
        ? conversationRoute.requestedReadTools
        : conversationRoute.mode === "PLAN_AND_APPROVE"
          ? [...new Set([
              ...conversationRoute.requestedReadTools,
              ...conversationRoute.requestedWriteTools,
            ])]
          : undefined,
    conversationMode: conversationRoute.mode,
    taskProfile: resolveReasoningTaskProfile({
      conversationMode: conversationRoute.mode,
      factCount: facts.length,
      readToolCount: conversationRoute.requestedReadTools.length,
    }),
    researchBudgetScopeEligible: searchPlanSpendEligible && !researchSpendScopeUnavailable,
  });

  if (isReasoningActive()) {
    // Approvals never call providers — terminal ledger + local fast path only.
    reasoningResult = await runReasoningEngine(reasoningInput, {
      turnId,
      requestAttemptId: clientRequestAttemptId,
      sessionSelection,
      skipProvider:
        researchSpendScopeUnavailable ||
        toolPlanExec != null ||
        executedCommand != null ||
        shouldSkipProviderForInvalidSearchPlan({
          intentType: intent.type,
          validationOk: explicitPlan?.validationOk,
        }) ||
        intent.type === "approve_pending" ||
        (intent.type === "results_promote_request" && Boolean(intent.params.candidateRank)) ||
        (intent.type === "prepare_paper_plan" && Boolean(intent.params.candidateRank)),
      ...(trustedResearchSpendScopeId
        ? {
            researchSpendScopeId: trustedResearchSpendScopeId,
            researchPlanId: trustedResearchPlanId,
          }
        : {}),
    });
    if (intent.type === "results_promote_request" && conversationRoute.mode === "PLAN_AND_APPROVE") {
      const promotionStep = reasoningResult.artifact.toolPlan.find(
        (step) => step.toolId === "results.promote",
      );
      if (promotionStep) {
        if (!promotionCandidateBinding) {
          reasoningResult.artifact.toolPlan = reasoningResult.artifact.toolPlan.filter(
            (step) => step.toolId !== "results.promote",
          );
          reasoningResult.artifact.requiresApproval = false;
          reasoningResult.artifact.riskLevel = "blocked";
          reasoningResult.artifact.blockedReason = "저장 보고서의 정확한 후보 identity를 승인 대상에 연결할 수 없습니다.";
          reasoningResult.artifact.decision = "후보 identity를 확인할 수 없어 전략 등록 승인을 만들지 않았습니다.";
          reasoningResult.artifact.conclusionKo = reasoningResult.artifact.decision;
        } else {
          promotionStep.arguments = {
            ...promotionStep.arguments,
            mode: "single",
            candidateRank: promotionCandidateBinding.candidateRank,
            expectedIteration: promotionCandidateBinding.iteration,
            expectedParamsHash: promotionCandidateBinding.paramsHash,
            idempotencyKey: `results:${entities.jobId}:promote:${promotionCandidateBinding.iteration}:${promotionCandidateBinding.paramsHash}`,
          };
          promotionStep.purpose = `저장 보고서 후보 ${promotionCandidateBinding.candidateRank} · 반복 ${promotionCandidateBinding.iteration} 등록`;
        }
      }
    }
    if (intent.type === "research_validation_request" && conversationRoute.mode === "PLAN_AND_APPROVE") {
      const validationStep = reasoningResult.artifact.toolPlan.find(
        (step) => step.toolId === "research.validate_candidate",
      );
      if (validationStep) {
        if (!validationCandidateBinding) {
          reasoningResult.artifact.toolPlan = reasoningResult.artifact.toolPlan.filter(
            (step) => step.toolId !== "research.validate_candidate",
          );
          reasoningResult.artifact.requiresApproval = false;
          reasoningResult.artifact.riskLevel = "blocked";
          const blockReason = validationCandidateBlockReasonKo ??
            "저장 보고서에서 독립 검증할 후보 identity를 확인할 수 없습니다.";
          conversationRoute = blockHeldOutValidationApprovalPlan(conversationRoute, blockReason);
          reasoningResult.artifact.blockedReason = blockReason;
          reasoningResult.artifact.decision = `${blockReason} 승인 요청은 만들지 않았습니다.`;
          reasoningResult.artifact.conclusionKo = reasoningResult.artifact.decision;
        } else {
          validationStep.arguments = {
            ...validationStep.arguments,
            candidateRank: validationCandidateBinding.candidateRank,
            expectedIteration: validationCandidateBinding.iteration,
            expectedParamsHash: validationCandidateBinding.paramsHash,
          };
          validationStep.purpose = `저장 보고서 후보 ${validationCandidateBinding.candidateRank} · 반복 ${validationCandidateBinding.iteration}의 독립 검증`;
        }
      }
    }
    if (
      intent.type === "prepare_paper_plan" &&
      intent.params.candidateRank &&
      conversationRoute.mode === "PLAN_AND_APPROVE"
    ) {
      const paperStep = reasoningResult.artifact.toolPlan.find(
        (step) => step.toolId === "paper.prepare",
      );
      if (!candidatePaperBinding || !candidatePaperStrategyHash || !paperStep) {
        reasoningResult.artifact.toolPlan = [];
        reasoningResult.artifact.requiresApproval = false;
        reasoningResult.artifact.riskLevel = "blocked";
        reasoningResult.artifact.blockedReason = "선택한 후보의 저장 근거를 정확한 Paper 준비 승인에 연결할 수 없습니다.";
        reasoningResult.artifact.decision = "후보와 연결된 Paper 준비 계획을 만들지 않았습니다.";
        reasoningResult.artifact.conclusionKo = reasoningResult.artifact.decision;
        reasoningResult.artifact.explanationKo = "선택 탐색 보고서의 검토 목록, 완료 백테스트, 소유자 전략 identity가 모두 일치하는지 확인하지 못했습니다. 기존 대화의 다른 전략으로 대체하지 않았습니다.";
      } else {
        reasoningResult.artifact.toolPlan = buildCandidatePaperToolPlan({
          binding: candidatePaperBinding,
          strategyHash: candidatePaperStrategyHash,
        });
        reasoningResult.artifact.requiresApproval = true;
        reasoningResult.artifact.riskLevel = "medium";
        reasoningResult.artifact.blockedReason = null;
        reasoningResult.artifact.decision = "저장된 사용자 검토 후보와 백테스트를 고정한 Paper 준비 승인 초안을 만들었습니다.";
        reasoningResult.artifact.conclusionKo = `후보 ${candidatePaperBinding.candidateRank}의 기존 백테스트 근거를 연결해 Paper 준비 초안을 만들었습니다. 이 승인으로는 대기 세션만 준비되며, Paper 시작은 별도 승인 전에는 실행되지 않습니다.`;
        reasoningResult.artifact.explanationKo = "승인 시 기존 Paper 서비스가 전략 소유권, 탐색 출처, 후보 정의 해시, 완료 백테스트, Paper 슬롯을 다시 검증합니다. 이 단계는 독립 검증 통과나 추천을 뜻하지 않고, Live 또는 실주문 동작을 포함하지 않습니다.";
      }
    }
    if (
      intent.type === "prepare_backtest_plan" &&
      intent.params.candidateRank &&
      conversationRoute.mode === "PLAN_AND_APPROVE"
    ) {
      const candidateBacktestDraft = candidateBacktestBinding
        ? buildBacktestPlanDraft({
            strategyLabel: candidateBacktestBinding.name,
            symbol: candidateBacktestBinding.symbol,
            timeframe: candidateBacktestBinding.timeframe,
            fromOpenTime: candidateBacktestBinding.evaluationWindows[0]?.fromOpenTime,
            toOpenTime: candidateBacktestBinding.evaluationWindows[0]?.toOpenTime,
          })
        : null;
      const draftParameters = candidateBacktestDraft?.proposedAction?.parameters;
      if (!candidateBacktestBinding || !entities.jobId || !draftParameters) {
        reasoningResult.artifact.toolPlan = [];
        reasoningResult.artifact.requiresApproval = false;
        reasoningResult.artifact.riskLevel = "blocked";
        reasoningResult.artifact.blockedReason = "선택한 저장 보고서의 정확한 통과 후보 identity를 확인할 수 없습니다.";
        reasoningResult.artifact.decision = "후보 근거를 확인할 수 없어 백테스트 승인을 만들지 않았습니다.";
        reasoningResult.artifact.conclusionKo = reasoningResult.artifact.decision;
        reasoningResult.artifact.explanationKo = "선택한 탐색의 저장 보고서에서 번호·반복·정의 해시가 일치하는 조건 통과 후보를 확인한 뒤 다시 요청해 주세요. 이전에 선택된 다른 전략으로 대체하지 않았습니다.";
      } else {
        const backtestArguments = Object.fromEntries(
          Object.entries(draftParameters).filter(([key]) =>
            key !== "planKind" && key !== "strategyLabel",
          ),
        );
        reasoningResult.artifact.toolPlan = buildCandidateBacktestToolPlan({
          jobId: entities.jobId,
          binding: candidateBacktestBinding,
          backtestArguments,
        });
        reasoningResult.artifact.requiresApproval = true;
        reasoningResult.artifact.riskLevel = "medium";
        reasoningResult.artifact.blockedReason = null;
        reasoningResult.artifact.decision = "저장 보고서의 선택 후보를 등록한 뒤 탐색 평가 구간별로 기존 백테스트 엔진에서 평가하는 계획을 준비했습니다.";
        reasoningResult.artifact.conclusionKo = `저장된 조건 통과 후보 ${candidateBacktestBinding.candidateRank}를 등록한 뒤 ${candidateBacktestBinding.evaluationWindows.length}개 탐색 평가 구간을 ${candidateBacktestBinding.symbol} · ${candidateBacktestBinding.timeframe}으로 백테스트합니다. 모든 실행 단계는 이 승인 전에는 시작되지 않습니다.`;
        reasoningResult.artifact.explanationKo = "승인 시 먼저 정확한 후보 identity를 다시 검증해 전략으로 등록하고, 등록된 그 전략 ID만 기존 Backtest 서비스에 전달합니다. 각 백테스트는 저장된 탐색의 개별 평가 구간을 그대로 사용합니다. 등록 또는 한 구간의 실행이 실패하면 뒤 구간은 시작하지 않으며, 실제 시장 주문이나 Live 동작은 포함되지 않습니다.";
      }
    }
    if (
      intent.type === "prepare_search_plan" &&
      explicitPlan?.typedCommand?.commandType === "create_strategy_search_job"
    ) {
      const searchCreateHypotheses = reasoningResult.artifact.toolPlan.find(
        (step) => step.toolId === "search.create",
      )?.arguments.researchHypotheses;
      explicitPlan = attachSearchHypothesesToPlan(
        explicitPlan,
        reasoningResult.artifact.researchHypotheses ?? searchCreateHypotheses,
      );
    }
    if (
      intent.type === "prepare_search_plan" &&
      explicitSearchDraft &&
      explicitPlan?.typedCommand?.commandType === "create_strategy_search_job"
    ) {
      const authoritativeSearchSteps = buildSearchCreatePlanSteps(explicitSearchDraft);
      const approvedCreateBody = explicitPlan.typedCommand.parameters.createBody;
      const createStep = authoritativeSearchSteps.find((step) => step.toolId === "search.create");
      if (
        explicitPlan.validationOk &&
        createStep &&
        approvedCreateBody &&
        typeof approvedCreateBody === "object" &&
        !Array.isArray(approvedCreateBody)
      ) {
        createStep.arguments.createBody = approvedCreateBody;
        const approvedObjective = explicitPlan.typedCommand.parameters.researchObjectiveKo;
        if (typeof approvedObjective === "string") {
          createStep.arguments.researchObjectiveKo = approvedObjective;
        }
        const approvedResearchHypotheses = explicitPlan.typedCommand.parameters.researchHypotheses;
        if (Array.isArray(approvedResearchHypotheses)) {
          createStep.arguments.researchHypotheses = approvedResearchHypotheses;
        }
        const approvedSettingSourceSnapshot = explicitPlan.typedCommand.parameters.settingSourceSnapshot;
        if (Array.isArray(approvedSettingSourceSnapshot)) {
          createStep.arguments.settingSourceSnapshot = approvedSettingSourceSnapshot;
        }
        reasoningResult.artifact.toolPlan = authoritativeSearchSteps;
        reasoningResult.artifact.requiresApproval = true;
        reasoningResult.artifact.riskLevel = "medium";
        reasoningResult.artifact.blockedReason = null;
      } else {
        reasoningResult.artifact.toolPlan = [];
        reasoningResult.artifact.requiresApproval = false;
        reasoningResult.artifact.riskLevel = "blocked";
        reasoningResult.artifact.blockedReason = "승인 화면의 탐색 설정을 안전한 실행 계획에 연결하지 못했습니다.";
        reasoningResult.artifact.decision = "승인 화면과 실행 계획의 탐색 설정을 일치시킬 수 없어 실행 승인을 만들지 않았습니다.";
        reasoningResult.artifact.conclusionKo = reasoningResult.artifact.decision;
      }
    }
    if (conversationRoute.mode === "READ_AND_ANSWER") {
      const allowedReads = new Set(conversationRoute.requestedReadTools);
      reasoningResult.artifact.toolPlan =
        reasoningResult.artifact.toolPlan
          .filter(
            (step) =>
              allowedReads.has(step.toolId) && step.requiresApproval === false,
          )
          .map((step) => ({ ...step, requiresApproval: false }));
      reasoningResult.artifact.requiresApproval = false;
      reasoningResult.artifact.blockedReason = null;
    }
    if (
      reasoningInput.sessionId &&
      conversationRoute.mode === "PLAN_AND_APPROVE" &&
      intent.type !== "approve_pending" &&
      intent.type !== "cancel_pending"
    ) {
      try {
        const sid = sanitizeSessionId(reasoningInput.sessionId);
        ensureAgentSession(sid);
        const proposalPersisted = persistReasoningProposal(
          sid,
          reasoningResult.artifact,
          explicitPlan?.typedCommand?.commandId ?? null,
          reasoningResult.artifact.toolPlan.some((step) => step.toolId === "search.create")
            ? trustedResearchSpendScopeId ?? reasoningResult.artifact.reasoningId
            : null,
        );
        if (!proposalPersisted) {
          return NextResponse.json(
            {
              error: true,
              messageKo: "이전 승인 작업이 아직 검토 중입니다. 저장된 실행 결과를 먼저 확인한 뒤 새 계획을 준비해 주세요.",
            },
            { status: 409 },
          );
        }
        if (
          reasoningResult.providerAttempted &&
          reasoningResult.artifact.planId &&
          reasoningResult.artifact.reasoningId
        ) {
          try {
            const association = associateProviderUsageWithPlan({
              ownerUserId: auth.user.userId,
              sessionId: sid,
              reasoningRequestId: reasoningResult.artifact.reasoningId,
              planId: reasoningResult.artifact.planId,
            });
            if (association === "not_found") {
              facts.push({
                labelKo: "AI 모델 사용량 연결",
                value: "계획은 저장되었지만 해당 추론 요청의 사용량 기록이 없어 비용 연결을 확인할 수 없습니다.",
                source: "system_status",
                fetchedAt: new Date().toISOString(),
              });
            }
          } catch {
            facts.push({
              labelKo: "AI 모델 사용량 연결",
              value: "계획은 저장되었지만 사용량과의 연결을 확인할 수 없습니다. 비용을 0으로 간주하지 마세요.",
              source: "system_status",
              fetchedAt: new Date().toISOString(),
            });
          }
        }
      } catch (err) {
        if (!(err instanceof Error && err.message === "INVALID_SESSION_ID")) {
          throw err;
        }
      }
    }
  }

  if (
    intent.type === "prepare_search_plan" &&
    explicitPlan?.typedCommand?.commandType === "create_strategy_search_job"
  ) {
    explicitPlan = persistServerTypedDraft(explicitPlan, requestSessionId, auth.user.userId);
  }
  if (explicitPlan?.kind === "search_plan" && reasoningResult?.artifact.planId) {
    const proposedAction: ProposedAction = {
      ...explicitPlan.proposedAction,
      parameters: {
        ...explicitPlan.proposedAction.parameters,
        planId: reasoningResult.artifact.planId,
      },
    };
    if (!explicitPlan.typedCommand) {
      proposedAction.actionId =
        reasoningResult.artifact.approvalId ?? proposedAction.actionId;
      proposedAction.parameters.requestHash = reasoningResult.artifact.requestHash;
      proposedAction.parameters.toolPlan = reasoningResult.artifact.toolPlan;
    }
    explicitPlan = {
      ...explicitPlan,
      proposedAction,
    };
  }

  const localInterpretation = executionSummaryKo
    ? executionSummaryKo
    : buildLocalInterpretation(intent, facts, entities);
  const decision = buildDecisionContext(intent.type, facts, entities);
  const hasPersistedCandidateComparison =
    conversationRoute.mode === "READ_AND_ANSWER" &&
    intent.type === "compare_strategies" &&
    facts.some((fact) => fact.labelKo === "비교 범위") &&
    facts.some((fact) => fact.labelKo === "탐색 내 비교 결과");
  if (hasPersistedCandidateComparison && reasoningResult?.artifact) {
    reasoningResult.artifact.conclusionKo = decision.conclusionKo;
    reasoningResult.artifact.explanationKo = decision.explanationKo;
    reasoningResult.artifact.decision = decision.conclusionKo;
    reasoningResult.artifact.decisionReason = decision.explanationKo;
    reasoningResult.artifact.recommendedAction = decision.recommendedActionKo;
  }
  if (executionSummaryKo) {
    decision.conclusionKo = executionSummaryKo.split("\n\n")[0] ?? executionSummaryKo;
    decision.explanationKo =
      executionSummaryKo.split("\n\n").slice(1).join("\n\n") ||
      (toolPlanExec?.ok
        ? "요청한 작업이 완료되었습니다."
        : "명령 실행에 실패했습니다. 상태를 확인하세요.");
    decision.recommendedActionKo =
      executedCommand?.jobId || toolPlanExec?.jobId
        ? "탐색 상태를 확인하세요."
        : executedCommand?.runId || toolPlanExec?.runId
          ? "백테스트 화면에서 저장된 실행을 확인하세요."
          : executedCommand?.commandType === "prepare_paper_session" ||
              toolPlanExec?.sessionId
            ? "모의매매 화면에서 별도 활성화 승인을 확인하세요."
            : decision.recommendedActionKo;
    decision.situationKo = "";
  }

  const evidencePackage: EvidencePackage = {
    intentType: intent.type,
    query,
    facts,
    history: history.slice(-6),
    decisionContext: {
      conclusionKo: decision.conclusionKo,
      explanationKo: decision.explanationKo,
      recommendedActionKo: decision.recommendedActionKo,
      whyBetterThanAlternativesKo: decision.whyBetterThanAlternativesKo,
      uncertaintyKo: decision.uncertaintyKo,
    },
  };

  const legacyReasoningRequestId = `legacy-agent-${crypto.randomUUID()}`;
  const llmResult =
    executionSummaryKo || (isReasoningPrimary() && reasoningResult?.artifact)
    ? {
        interpretationKo: executionSummaryKo
          ? `${decision.conclusionKo}\n\n${decision.explanationKo}`
          : `${reasoningResult?.artifact.conclusionKo ?? reasoningResult?.artifact.decision ?? ""}\n\n${reasoningResult?.artifact.explanationKo ?? reasoningResult?.artifact.decisionReason ?? ""}`,
        source: "local" as const,
      }
    : await callLLM(evidencePackage, localInterpretation, {
        ownerUserId: auth.user.userId,
        turnId,
        sessionId: requestSessionId,
        reasoningRequestId: legacyReasoningRequestId,
      });

  if (
    customerResearchJobId && requestSessionId &&
    llmResult.providerMeta?.cached !== true &&
    (llmResult.providerMeta?.usageRecordStatus === "recorded" ||
      llmResult.providerMeta?.usageRecordStatus === "failed")
  ) {
    try {
      const association = associateLegacyProviderUsageWithResearchJob({
        ownerUserId: auth.user.userId,
        sessionId: requestSessionId,
        reasoningRequestId: legacyReasoningRequestId,
        jobId: customerResearchJobId,
      });
      if (association !== "linked" && association !== "already_linked") {
        facts.push({
          labelKo: "AI 모델 사용량 연결",
          value: association === "ambiguous"
            ? "이 대화에 연결된 승인 탐색이 둘 이상 일치해 이번 답변의 사용량을 특정 탐색에 연결하지 않았습니다."
            : "이번 답변의 사용량을 현재 탐색의 승인 실행 근거와 일치시킬 수 없어 탐색 비용에 합산하지 않았습니다.",
          source: "system_status",
          fetchedAt: new Date().toISOString(),
        });
      }
    } catch {
      facts.push({
        labelKo: "AI 모델 사용량 연결",
        value: "이번 답변의 모델 사용량 저장은 확인됐지만 탐색별 연결을 확인할 수 없습니다. 탐색 비용을 0으로 간주하지 마세요.",
        source: "system_status",
        fetchedAt: new Date().toISOString(),
      });
    }
  }

  if (
    isReasoningPrimary() &&
    reasoningResult?.artifact &&
    intent.type !== "cancel_pending"
  ) {
    const reasoningResponse = buildResponseFromReasoning({
      intentType: intent.type,
      facts,
      artifact: reasoningResult.artifact,
      context,
      entities: responseEntities,
      explicitPlan: explicitPlan ?? undefined,
      providerErrorKo: reasoningResult.providerErrorKo,
      providerErrorCategory: reasoningResult.providerErrorCategory,
      providerSpendBudgetEstimate: reasoningResult.providerSpendBudgetEstimate,
      providerSchemaIssueCodes: reasoningResult.providerSchemaIssueCodes,
      providerHttpStatus: reasoningResult.providerHttpStatus,
      usageRecordStatus: reasoningResult.usageRecordStatus,
      executionSummaryKo: executionSummaryKo ?? undefined,
      validationOk: reasoningResult.validation.ok,
      latencyMs: reasoningResult.providerLatencyMs ?? 0,
      workspace,
      researchReport: customerResearchReport,
    });
    if (objectiveValidationSafetyReason) {
      reasoningResponse.safetyBlocked = true;
      reasoningResponse.safetyReasonKo = objectiveValidationSafetyReason;
      reasoningResponse.proposedAction = null;
      reasoningResponse.plan = null;
    }
    reasoningResponse.researchReport = customerResearchReport;
    if (customerResearchReport && customerResearchJobId) {
      reasoningResponse.scope = {
        ...reasoningResponse.scope,
        route: "/strategy-search",
        jobId: customerResearchJobId,
      };
    }
    if (executedCommand) {
      reasoningResponse.executionResult = {
        commandId: executedCommand.commandId,
        commandType: executedCommand.commandType,
        executionStatus: executedCommand.executionStatus,
        resultReference: executedCommand.resultReference,
        jobId: executedCommand.jobId,
        runId: executedCommand.runId,
        alreadyExecuted:
          executedCommand.executionStatus === "skipped_idempotent",
        summaryKo: executionSummaryKo,
      };
    } else if (toolPlanExec) {
      reasoningResponse.executionResult = {
        // Session restoration rehydrates execution claims only by the durable
        // approval receipt. Use its exact key instead of the unrelated
        // reasoning request ID so the completed result survives reload.
        commandId: approvalId
          ? `approval_receipt_${approvalId}`
          : reasoningResult.artifact.reasoningId,
        commandType: "tool_plan",
        executionStatus: toolPlanExec.ok ? "succeeded" : "failed",
        resultReference: null,
        jobId: toolPlanExec.jobId,
        runId: toolPlanExec.runId,
        alreadyExecuted: false,
        summaryKo: executionSummaryKo,
      };
    }
    return NextResponse.json(
      attachConversationRoute(
        reasoningResponse,
        conversationRoute,
        conversationContextView,
        responseEntities,
        requestSessionId,
      ),
    );
  }

  if (isReasoningActive() && !isReasoningPrimary() && reasoningResult) {
    const v1Tools =
      explicitPlan?.typedCommand?.commandType === "create_strategy_search_job"
        ? ["search.create", "search.start"]
        : explicitPlan?.typedCommand?.commandType === "run_backtest"
          ? ["backtest.run"]
          : explicitPlan?.typedCommand?.commandType === "prepare_paper_session"
            ? ["paper.prepare"]
            : [];
    writeShadowAudit(
      compareShadowReasoning({
        query,
        v1Intent: intent.type,
        v1Goal: goal,
        v1RequiresApproval: Boolean(explicitPlan?.requiresApproval),
        v1Tools,
        v2: reasoningResult.artifact,
      }),
    );
  }

  const response = buildAgentResponse(intent, facts, llmResult, context, {
    entities,
    explicitProposedAction,
    explicitPlan,
    safetyBlocked: objectiveValidationSafetyReason !== null,
    safetyReasonKo: objectiveValidationSafetyReason ?? undefined,
    workspace,
    researchReport: customerResearchReport,
    goal,
    priorWorkingState,
    decisionOverride: executionSummaryKo
      ? {
          conclusionKo: decision.conclusionKo,
          explanationKo: decision.explanationKo,
          recommendedActionKo: decision.recommendedActionKo,
          situationKo: "승인된 명령 실행 결과",
        }
      : null,
  });
  if (objectiveValidationSafetyReason) {
    response.safetyBlocked = true;
    response.safetyReasonKo = objectiveValidationSafetyReason;
  }
  if (customerResearchReport && customerResearchJobId) {
    response.scope = {
      ...response.scope,
      route: "/strategy-search",
      jobId: customerResearchJobId,
    };
  }
  if (executedCommand) {
    response.executionResult = {
      commandId: executedCommand.commandId,
      commandType: executedCommand.commandType,
      executionStatus: executedCommand.executionStatus,
      resultReference: executedCommand.resultReference,
      jobId: executedCommand.jobId,
      runId: executedCommand.runId,
      alreadyExecuted:
        executedCommand.executionStatus === "skipped_idempotent",
      summaryKo: executionSummaryKo,
    };
  }
  return NextResponse.json(
    attachConversationRoute(
      response,
      conversationRoute,
      conversationContextView,
      responseEntities,
      requestSessionId,
    ),
  );
}
