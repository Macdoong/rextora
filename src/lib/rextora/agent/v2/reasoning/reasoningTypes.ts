/**
 * Agent V2 Reasoning Engine types — structured planning artifact.
 */

import type {
  AgentIntentType,
  AgentTurn,
  FactItem,
  ProviderSpendBudgetEstimate,
} from "../../types";
import type { AgentGoal } from "../../goalDetector";
import type { AgentLifecycleContext } from "../../types";
import type { ConversationEntityMemory } from "../../conversationContext";
import type { PipelineLifecycleStage } from "../../lifecycleStage";
import type { AgentPlanDraft } from "../../planDrafts";
import type { ProposedAction } from "../../proposedAction";
import type { AgentWorkspaceSnapshot } from "../session/sessionTypes";
import type { ReasoningTaskProfile } from "./reasoningTaskProfile";
import type { ReasoningSchemaIssueCode } from "./reasoningSchema";

export type ReasoningRiskLevel = "low" | "medium" | "high" | "blocked";

/** Safe semantic validation diagnostics; dynamic provider-supplied suffixes are removed. */
export type ReasoningValidationIssueCode =
  | "multiple_search_jobs_in_one_approval"
  | "research_hypothesis_for_non_research_intent"
  | "too_many_research_hypotheses"
  | "invalid_research_hypothesis"
  | "research_hypothesis_invalid_pattern_space"
  | "research_hypothesis_unsupported_prediction"
  | "research_hypothesis_duplicate_pattern_space"
  | "research_hypothesis_absence_unexplained"
  | "missing_goal"
  | "missing_decision"
  | "missing_recommended_action"
  | "fabricated_fact_ref"
  | "missing_verified_fact_reference"
  | "invalid_args"
  | "unsupported_search_symbol"
  | "unsupported_search_timeframe"
  | "approval_mismatch"
  | "write_step_pre_skipped"
  | "blocked_reason_present"
  | "blocked_goal_pattern"
  | "blocked_arguments"
  | "confidence_below_threshold"
  | "unknown_tool"
  | "write_without_approval"
  | "missing_required_tool"
  | "backtest_without_strategy"
  | "forbidden_tool";

export interface ReasoningProviderUsage {
  inputTokens: number | null;
  outputTokens: number | null;
  totalTokens: number | null;
  /** Provider-reported cached portion of input tokens, when exposed. */
  cachedInputTokens?: number | null;
}

/** Safe, allowlisted provider failure labels; never contains provider response text. */
export type ReasoningProviderErrorCategory =
  | "provider_not_configured"
  | "provider_credential_missing"
  | "provider_timeout"
  | "provider_network_error"
  | "provider_response_parse_error"
  | "provider_authentication_failed"
  | "provider_rate_limited"
  | "provider_quota_or_billing"
  | "provider_request_rejected"
  | "provider_server_error"
  | "provider_http_error"
  | "provider_structured_output_invalid"
  | "provider_response_not_json"
  | "provider_output_schema_invalid"
  | "provider_output_incomplete"
  | "provider_model_not_supported"
  | "provider_model_catalog_unavailable"
  | "reasoning_input_budget_exceeded"
  | "provider_spend_budget_not_configured"
  | "provider_spend_budget_blocked"
  | "provider_research_spend_budget_blocked"
  | "provider_usage_unavailable"
  | "provider_output_validation_failed"
  | "provider_unknown";

export type ToolPlanStepStatus =
  | "pending"
  | "ready"
  | "running"
  | "succeeded"
  | "failed"
  | "skipped"
  | "blocked";

export type ToolPlanOnFailure = "abort" | "continue" | "retry_once";

export interface ToolPlanItem {
  stepId: string;
  toolId: string;
  arguments: Record<string, unknown>;
  dependsOn: string[];
  purpose: string;
  expectedResult: string;
  requiresApproval: boolean;
  executionOrder: number;
  onFailure: ToolPlanOnFailure;
  status: ToolPlanStepStatus;
}

export interface ResearchHypothesis {
  titleKo: string;
  hypothesisKo: string;
  rationaleKo: string;
  testablePredictionKo: string;
  falsificationCriteriaKo: string;
  assumptionsKo: string[];
  /** One canonical Search family; omission means the idea is not mapped to execution. */
  patternSpaceId?: string;
  /** Assigned by the server from the reasoning path; never trusted from provider output. */
  origin?: "provider_model" | "local_fallback";
  /** Always assigned by the local parser; provider output is never trusted. */
  status: "untested";
}

export interface ReasoningArtifact {
  reasoningId: string;
  sessionId: string | null;
  goal: string;
  userIntent: string;
  confidence: number;
  currentStateSummary: string;
  verifiedFactRefs: string[];
  assumptions: string[];
  missingInformation: string[];
  decision: string;
  decisionReason: string;
  recommendedAction: string;
  toolPlan: ToolPlanItem[];
  /** Conceptual, pre-execution proposals only; never evidence or strategy code. */
  researchHypotheses?: ResearchHypothesis[];
  requiresApproval: boolean;
  riskLevel: ReasoningRiskLevel;
  blockedReason: string | null;
  fallbackUsed: boolean;
  provider: string;
  model: string;
  createdAt: string;
  /** Conversational Korean prose for the operator (validated). */
  conclusionKo?: string;
  explanationKo?: string;
  /** Canonical hash for plan idempotency / approval invalidation. */
  requestHash?: string | null;
  planId?: string | null;
  /** Server-generated approval token bound to the persisted PlanV2; never provider supplied. */
  approvalId?: string | null;
}

export interface ReasoningInput {
  /** Authenticated owner; used only for server-side usage accounting. */
  userId?: string | null;
  query: string;
  sessionId: string | null;
  intentType: AgentIntentType;
  goal: AgentGoal | null;
  facts: FactItem[];
  history: AgentTurn[];
  context: AgentLifecycleContext | null;
  entities: ConversationEntityMemory;
  workspace: AgentWorkspaceSnapshot | null;
  lifecycleStage: PipelineLifecycleStage | null;
  availableToolIds: string[];
  toolMetadata: Array<{
    id: string;
    description: string;
    requiresApproval: boolean;
    executionMode: "read" | "write";
  }>;
  pendingPlan: AgentPlanDraft | null;
  pendingProposedAction: ProposedAction | null;
  policiesKo: string[];
  /** Bounded task profile for provider token/timeout policy. */
  taskProfile?: ReasoningTaskProfile;
  /** Server-only eligibility flag: this turn may create an approved Search plan. */
  researchBudgetScopeEligible?: boolean;
}

export interface ReasoningValidationResult {
  ok: boolean;
  artifact: ReasoningArtifact | null;
  issues: string[];
  blocked: boolean;
  blockedReason: string | null;
}

export interface ReasoningEngineResult {
  artifact: ReasoningArtifact;
  validation: ReasoningValidationResult;
  usedFallback: boolean;
  providerErrorKo: string | null;
  providerErrorCategory: ReasoningProviderErrorCategory | null;
  providerHttpStatus: number | null;
  providerLatencyMs: number | null;
  providerAttempted: boolean;
  providerUsed: string | null;
  providerModel: string | null;
  providerUsage: ReasoningProviderUsage | null;
  providerSpendBudgetEstimate?: ProviderSpendBudgetEstimate | null;
  /** Safe allowlisted schema failure codes only; never provider response text. */
  providerSchemaIssueCodes?: ReasoningSchemaIssueCode[];
  /** Safe semantic validation codes only; never provider response text or arguments. */
  providerValidationIssueCodes?: ReasoningValidationIssueCode[];
  usageRecordStatus: "not_applicable" | "recorded" | "failed";
}

export interface PlanDiffField {
  key: string;
  labelKo: string;
  before: string;
  after: string;
}

export interface PlanDiff {
  planId: string;
  previousHash: string;
  nextHash: string;
  fields: PlanDiffField[];
  summaryKo: string;
}

export interface ShadowComparisonRecord {
  at: string;
  query: string;
  v1Intent: string;
  v1Goal: string | null;
  v2Goal: string;
  v1RequiresApproval: boolean;
  v2RequiresApproval: boolean;
  v1Tools: string[];
  v2Tools: string[];
  safetyAgreement: boolean;
  v2Blocked: boolean;
  v2FallbackUsed: boolean;
  v2Provider: string | null;
  v2Model: string | null;
  v2RecommendationKo: string | null;
  differences: string[];
}
