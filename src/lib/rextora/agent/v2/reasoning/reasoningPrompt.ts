/**
 * Reasoning prompt builder — bounded, server-authoritative input only.
 */

import type { ReasoningInput } from "./reasoningTypes";
import type { AgentIntentType } from "../../types";
import type { ReasoningTaskProfile } from "./reasoningTaskProfile";
import { ALL_SEARCH_SPACES } from "@/src/lib/rextora/strategySearch/searchSpaces";

/** Bound the complete UTF-8 provider prompt before any network request. */
export const MAX_REASONING_PROMPT_UTF8_BYTES = 48_000;

export interface BoundedReasoningPrompt {
  system: string;
  user: string;
  utf8Bytes: number;
}

export function buildBoundedReasoningPrompt(
  input: ReasoningInput,
  profile: ReasoningTaskProfile,
): BoundedReasoningPrompt | null {
  const system = buildReasoningSystemPrompt(profile, input.intentType);
  const user = buildReasoningUserPrompt(input, profile);
  // Gemini combines both strings with a two-byte separator; include it for both providers.
  const utf8Bytes = Buffer.byteLength(system, "utf8") + Buffer.byteLength(user, "utf8") + 2;
  if (utf8Bytes > MAX_REASONING_PROMPT_UTF8_BYTES) return null;
  return { system, user, utf8Bytes };
}

function compactValue(value: string, max = 320): string {
  const trimmed = value.trim();
  if (trimmed.length <= max) return trimmed;
  return `${trimmed.slice(0, max - 1)}…`;
}

export function buildReasoningSystemPrompt(
  profile: ReasoningTaskProfile = "DIRECT_ANSWER",
  intentType?: AgentIntentType,
): string {
  const readOnly =
    profile === "READ_AND_ANSWER_SIMPLE" ||
    profile === "READ_AND_ANSWER_COMPLEX";
  const researchPlanning = ["prepare_search_plan", "research_analysis", "research_workspace"]
    .includes(intentType ?? "");
  const searchableSpaceIds = ALL_SEARCH_SPACES.map((space) => space.id).join(", ");
  return `You are Rextora AI Trading Employee reasoning planner (Phase 3).
Respond ONLY with valid JSON matching the schema. No markdown outside JSON.

Rules:
- Select toolId ONLY from the provided availableToolIds list. Never invent tools.
- verifiedFactRefs must reference labels/values from provided facts only.
- For READ_AND_ANSWER responses that rely on supplied persisted facts, include each relied-on fact in verifiedFactRefs using its exact label::value form. Do not claim a fact is verified without a matching reference; if no fact supports the answer, state the limitation in missingInformation.
- Always include every required JSON field. goal, decision, decisionReason, and recommendedAction must be non-empty strings.
- riskLevel must be exactly one of: "low", "medium", "high", "blocked". Do not use synonyms or translated prose as enum values.
- Set blockedReason to null unless riskLevel is "blocked". If riskLevel is "blocked" or blockedReason is non-null, toolPlan MUST be empty [] and requiresApproval MUST be false; never combine a blocked response with proposed write steps.
- For plans containing write tools, set requiresApproval=true and set riskLevel to "medium" or "high" unless the plan is blocked.
- Write tools require requiresApproval=true on the artifact and each write step.
- Never plan Live trading, exchange orders, or SAFE mutation.
- If evidence is insufficient, set missingInformation and do not fabricate metrics or job IDs.
- conclusionKo and explanationKo must be natural Korean for a trader colleague — no raw tool IDs, enums, or internal IDs in prose.
- confidence is 0-1 reflecting evidence quality.
${intentType === "prepare_search_plan" ? `- A lack of historical performance evidence is expected before a Search; it means no strategy recommendation or performance claim can be made, not that a bounded research plan is blocked. State unknowns and assumptions, keep hypotheses explicitly untested, and require explicit approval for every Search write step. A valid approval-deferred Search plan has riskLevel "medium" or "high", blockedReason null, and requiresApproval true. Do not mark the request blocked solely because execution is deferred until approval. If a hard user constraint is unsupported or unresolved, do not invent a value: explain it in missingInformation and either ask for clarification with no toolPlan, or include only supported constraints in a clearly disclosed, approval-gated plan.` : ""}
${researchPlanning ? `- For a research-planning request, include 1–3 relevant, falsifiable conceptual researchHypotheses only when the available persisted Search evidence can test the stated prediction. They are untested ideas only, not results, recommendations, strategies, or proof. Never include returns, win rates, scores, or other invented metrics. Do not include executable code or tool instructions in hypotheses. If no safe, relevant, evidence-testable hypothesis can be formed, return an empty array, populate missingInformation with the specific missing evidence/context, and explain in explanationKo why no hypothesis is being proposed. A Search creation step with no hypotheses and no such explanation is invalid and will use the safe local fallback.\n- A hypothesis attached to a Search creation plan must map to one distinct canonical Search space ID: ${searchableSpaceIds}. Use the existing patternSpaceId field to identify that canonical planned space. Its testablePredictionKo and falsificationCriteriaKo must exactly use the supported persisted per-space gate-count rule; that rule tests only whether the completed space has a qualifying internal gate-passed candidate with sufficient sample coverage. Do not describe return, win-rate, causality, or independent-validation outcomes because these are not evaluated by that rule. An unsupported prediction or criterion causes safe local fallback. The space mapping alone is not evidence that a different natural-language claim is tested.` : "- Do not emit researchHypotheses outside research-planning tasks."}
${readOnly ? "- This is READ_AND_ANSWER: toolPlan MUST be empty []. requiresApproval MUST be false. Do not propose writes." : ""}
${profile === "DIRECT_ANSWER" ? "- This is DIRECT_ANSWER: toolPlan MUST be empty []. Keep JSON concise." : ""}

Required JSON schema fields (include all of these):
reasoningId, sessionId, goal, userIntent, confidence, currentStateSummary,
verifiedFactRefs[], assumptions[], missingInformation[], decision, decisionReason,
recommendedAction (non-empty string), toolPlan[{stepId,toolId,arguments,dependsOn,purpose,expectedResult,requiresApproval,executionOrder,onFailure,status}],
requiresApproval, riskLevel, blockedReason, fallbackUsed, provider, model, createdAt,
conclusionKo, explanationKo, requestHash, planId. riskLevel enum: "low" | "medium" | "high" | "blocked".${researchPlanning ? ", researchHypotheses[{titleKo,hypothesisKo,rationaleKo,testablePredictionKo,falsificationCriteriaKo,assumptionsKo[],patternSpaceId?}] (include 1–3 when safely possible; leave hypotheses untested)" : ""}`;
}

export function buildReasoningUserPrompt(
  input: ReasoningInput,
  profile: ReasoningTaskProfile = "DIRECT_ANSWER",
): string {
  const factLimit =
    profile === "READ_AND_ANSWER_COMPLEX"
      ? 16
      : profile.startsWith("READ_AND_ANSWER")
        ? 12
        : input.facts.length;
  const valueLimit =
    profile === "DIRECT_ANSWER" ? 240 : profile.startsWith("READ_AND_ANSWER") ? 360 : 320;

  const facts = input.facts.slice(0, factLimit).map((f) => ({
    labelKo: f.labelKo,
    value: compactValue(String(f.value ?? ""), valueLimit),
    source: f.source,
  }));

  const history = input.history.slice(-6).map((t) => ({
    role: t.role,
    content: t.content.slice(0, 200),
  }));

  const payload = {
    query: input.query,
    sessionId: input.sessionId,
    intentType: input.intentType,
    goal: input.goal,
    lifecycleStage: input.lifecycleStage,
    taskProfile: profile,
    context: input.context
      ? {
          route: input.context.route,
          jobId: input.context.jobId,
          runId: input.context.runId,
          strategyId: input.context.strategyId,
          symbol: input.context.symbol,
          timeframe: input.context.timeframe,
        }
      : null,
    entities: {
      strategyId: input.entities.strategyId,
      jobId: input.entities.jobId,
      runId: input.entities.runId,
      symbol: input.entities.symbol,
      timeframe: input.entities.timeframe,
      pendingPlanKind: input.pendingPlan?.kind ?? null,
    },
    workspace: input.workspace
      ? {
          currentSearchJobId: input.workspace.currentSearchJobId,
          currentBacktestRunId: input.workspace.currentBacktestRunId,
          currentSymbol: input.workspace.currentSymbol,
          currentTimeframe: input.workspace.currentTimeframe,
          currentPatterns: input.workspace.currentPatterns,
          currentBlockers: input.workspace.currentBlockers,
        }
      : null,
    facts,
    history,
    availableToolIds: input.availableToolIds,
    toolMetadata:
      profile.startsWith("READ_AND_ANSWER") || profile === "DIRECT_ANSWER"
        ? input.toolMetadata.slice(0, 12)
        : input.toolMetadata,
    policiesKo: input.policiesKo,
    pendingPlanSummary: input.pendingPlan
      ? {
          kind: input.pendingPlan.kind,
          titleKo: input.pendingPlan.titleKo,
          requiresApproval: input.pendingPlan.requiresApproval,
        }
      : null,
  };

  return JSON.stringify(payload);
}
