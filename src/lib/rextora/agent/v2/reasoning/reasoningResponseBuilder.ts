/**
 * Map validated reasoning artifact → Agent response surfaces.
 */

import type {
  AgentResponse,
  AgentIntentType,
  ProviderSpendBudgetEstimate,
} from "../../types";
import type { AgentLifecycleContext } from "../../types";
import type { ConversationEntityMemory } from "../../conversationContext";
import type { FactItem } from "../../types";
import type { AgentPlanDraft } from "../../planDrafts";
import type { ProposedAction } from "../../proposedAction";
import { buildAgentResponse } from "../../agentResponseBuilder";
import type { ReasoningArtifact } from "./reasoningTypes";
import { fallbackPlanFromReasoning } from "./reasoningFallback";
import { createProposedAction } from "../../proposedAction";
import {
  sanitizePrimaryUserText,
  sanitizePrimaryUserParagraphs,
} from "./userVisibleSanitizer";

export function reasoningToProposedAction(
  artifact: ReasoningArtifact,
): ProposedAction | null {
  if (artifact.riskLevel === "blocked" || !artifact.requiresApproval) {
    return null;
  }
  const writeStep = artifact.toolPlan.find((s) => s.requiresApproval);
  const candidateBacktestStep = artifact.toolPlan.find(
    (step) => step.toolId === "backtest.run" &&
      artifact.toolPlan.some((prior) => prior.toolId === "results.promote"),
  );
  const toolId = writeStep?.toolId ?? "";
  const sanitizedRecommendation = sanitizePrimaryUserText(
    artifact.recommendedAction,
  );
  const args = writeStep?.arguments ?? {};
  const candidateRank = Number(args.candidateRank);
  const summary = candidateBacktestStep
    ? `저장된 후보 ${Number(writeStep?.arguments.candidateRank) || "선택"} 등록 후 백테스트`
    : toolId === "search.start"
    ? sanitizePrimaryUserText(writeStep?.purpose) || "중단된 탐색 재개 승인"
    : toolId === "results.promote" && Number.isInteger(candidateRank) && candidateRank > 0
    ? `저장 보고서의 후보 ${candidateRank}를 전략으로 등록`
    : toolId === "results.promote" && args.mode === "top"
      ? "저장된 최상위 탐색 후보를 전략으로 등록"
    : sanitizedRecommendation ||
      sanitizePrimaryUserText(writeStep?.purpose) ||
      "승인 후 진행";
  const actionType = candidateBacktestStep
    ? "open_backtest"
    : toolId.startsWith("search")
    ? "prepare_search_plan"
    : toolId === "backtest.run"
      ? "open_backtest"
      : toolId === "paper.prepare"
        ? "open_paper_approval"
        : toolId === "results.promote"
          ? "open_results"
          : "navigate";
  const targetRoute = candidateBacktestStep
    ? "/backtest"
    : toolId.startsWith("search")
    ? "/strategy-search"
    : toolId === "backtest.run"
      ? "/backtest"
      : toolId === "paper.prepare"
        ? "/paper-trading"
        : toolId === "results.promote"
          ? "/results"
          : "/dashboard";
  return createProposedAction({
    actionId: artifact.approvalId ?? undefined,
    actionType,
    summary,
    reason: sanitizePrimaryUserText(artifact.decisionReason),
    targetRoute,
    strategyId: typeof args.strategyId === "string" ? args.strategyId : null,
    jobId: typeof args.jobId === "string" ? args.jobId : null,
    runId: typeof args.runId === "string" ? args.runId : null,
    symbol: typeof args.symbol === "string" ? args.symbol : null,
    timeframe: typeof args.timeframe === "string" ? args.timeframe : null,
    parameters: {
      reasoningId: artifact.reasoningId,
      requestHash: artifact.requestHash,
      planId: artifact.planId,
      toolPlan: artifact.toolPlan,
    },
    requiresApproval: true,
    riskLevel: artifact.riskLevel === "high" ? "high" : "medium",
    blockedReason: null,
  });
}

export function buildResponseFromReasoning(input: {
  intentType: AgentIntentType;
  facts: FactItem[];
  artifact: ReasoningArtifact;
  context: AgentLifecycleContext | null;
  entities: ConversationEntityMemory;
  explicitPlan?: AgentPlanDraft | null;
  providerErrorKo?: string | null;
  providerErrorCategory?: string | null;
  providerSpendBudgetEstimate?: ProviderSpendBudgetEstimate | null;
  providerSchemaIssueCodes?: string[];
  providerHttpStatus?: number | null;
  usageRecordStatus?: "not_applicable" | "recorded" | "failed";
  executionSummaryKo?: string | null;
  validationOk?: boolean;
  latencyMs?: number;
  workspace?: AgentResponse["workspace"];
  researchReport?: AgentResponse["researchReport"];
}): AgentResponse {
  const conclusionKo = sanitizePrimaryUserText(
    input.executionSummaryKo ??
      input.artifact.conclusionKo ??
      input.artifact.decision,
  );
  const explanationKo = sanitizePrimaryUserText(
    input.executionSummaryKo
      ? null
      : input.artifact.explanationKo ?? input.artifact.decisionReason,
  );

  const proposedAction =
    input.executionSummaryKo || input.artifact.riskLevel === "blocked"
      ? null
      : input.explicitPlan?.typedCommand
        ? input.explicitPlan.proposedAction
        : reasoningToProposedAction(input.artifact);

  const plan =
    input.executionSummaryKo
      ? null
      : input.explicitPlan ?? fallbackPlanFromReasoning(
          input.artifact,
          input.facts,
          input.context,
          input.entities,
        );

  const response = buildAgentResponse(
    { type: input.intentType, params: {}, confidence: input.artifact.confidence, rawQuery: input.artifact.userIntent },
    input.facts,
    {
      interpretationKo: sanitizePrimaryUserParagraphs([conclusionKo, explanationKo]),
      source: input.artifact.fallbackUsed ? "local" : "llm",
      providerMeta: {
        provider: input.artifact.provider,
        model: input.artifact.model,
        latencyMs: 0,
        errorKo: input.providerErrorKo ?? undefined,
        errorCategory: input.providerErrorCategory ?? undefined,
        spendBudgetEstimate: input.providerSpendBudgetEstimate ?? undefined,
        httpStatus: input.providerHttpStatus ?? undefined,
        usageRecordStatus: input.usageRecordStatus ?? "not_applicable",
      },
    },
    input.context,
    {
      entities: input.entities,
      explicitProposedAction: proposedAction,
      explicitPlan: plan,
      safetyBlocked: input.artifact.riskLevel === "blocked",
      safetyReasonKo: input.artifact.blockedReason ?? undefined,
      goal: input.artifact.goal as AgentResponse["goal"],
      decisionOverride: {
        conclusionKo,
        explanationKo,
        recommendedActionKo: sanitizePrimaryUserText(input.artifact.recommendedAction),
        situationKo: undefined,
        uncertaintyKo:
          input.artifact.missingInformation.join(" ") || null,
      },
      researchReport: input.researchReport,
    },
  );
  if (input.workspace) response.workspace = input.workspace;

  const hypothesisIntent = [
    "prepare_search_plan",
    "research_analysis",
    "research_workspace",
  ].includes(input.intentType);
  if (hypothesisIntent && input.artifact.researchHypotheses?.length) {
    response.researchHypotheses = input.artifact.researchHypotheses.slice(0, 3);
  }

  response.reasoningMeta = {
    reasoningId: input.artifact.reasoningId,
    fallbackUsed: input.artifact.fallbackUsed,
    provider: input.artifact.provider,
    model: input.artifact.model,
    validationOk: input.validationOk ?? !input.artifact.fallbackUsed,
    toolIds: input.artifact.toolPlan.map((s) => s.toolId),
    verifiedFactRefs: input.artifact.verifiedFactRefs,
    requestHash: input.artifact.requestHash ?? null,
    latencyMs: input.latencyMs ?? 0,
    ...(input.providerSchemaIssueCodes?.length
      ? { schemaIssueCodes: input.providerSchemaIssueCodes.slice(0, 8) }
      : {}),
  };

  return response;
}
