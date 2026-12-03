/**
 * Reasoning artifact JSON schema parsing and normalization.
 */

import crypto from "node:crypto";
import type {
  ReasoningArtifact,
  ReasoningRiskLevel,
  ToolPlanItem,
  ToolPlanOnFailure,
  ToolPlanStepStatus,
  ResearchHypothesis,
} from "./reasoningTypes";

const RISK_LEVELS = new Set<ReasoningRiskLevel>([
  "low",
  "medium",
  "high",
  "blocked",
]);

const STEP_STATUSES = new Set<ToolPlanStepStatus>([
  "pending",
  "ready",
  "running",
  "succeeded",
  "failed",
  "skipped",
  "blocked",
]);

const ON_FAILURE = new Set<ToolPlanOnFailure>(["abort", "continue", "retry_once"]);

function asString(v: unknown, fallback = ""): string {
  return typeof v === "string" ? v.trim() : fallback;
}

function asNumber(v: unknown, fallback = 0): number {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : fallback;
}

function asStringArray(v: unknown): string[] {
  if (!Array.isArray(v)) return [];
  return v.map((x) => asString(x)).filter(Boolean);
}

function asRecord(v: unknown): Record<string, unknown> {
  if (!v || typeof v !== "object" || Array.isArray(v)) return {};
  return v as Record<string, unknown>;
}

export type ReasoningSchemaIssueCode =
  | "root_not_object"
  | "missing_goal"
  | "missing_decision"
  | "missing_decision_reason"
  | "missing_recommended_action"
  | "invalid_risk_level"
  | "research_hypotheses_not_array"
  | "research_hypotheses_over_limit"
  | "research_hypothesis_not_object"
  | "research_hypothesis_fields_invalid"
  | "tool_plan_item_invalid"
  | "other_schema_issue";

const REASONING_SCHEMA_ISSUE_CODES = new Set<ReasoningSchemaIssueCode>([
  "root_not_object",
  "missing_goal",
  "missing_decision",
  "missing_decision_reason",
  "missing_recommended_action",
  "invalid_risk_level",
  "research_hypotheses_not_array",
  "research_hypotheses_over_limit",
  "research_hypothesis_not_object",
  "research_hypothesis_fields_invalid",
  "tool_plan_item_invalid",
  "other_schema_issue",
]);

/** Reduce parser diagnostics to a small fixed vocabulary; never persist provider text. */
export function safeReasoningSchemaIssueCodes(
  issues: readonly unknown[],
): ReasoningSchemaIssueCode[] {
  const codes = new Set<ReasoningSchemaIssueCode>();
  for (const issue of issues.slice(0, 16)) {
    const text = typeof issue === "string" ? issue : "";
    const code: ReasoningSchemaIssueCode = text === "JSON 루트가 객체가 아닙니다."
      ? "root_not_object"
      : text === "goal 필수"
        ? "missing_goal"
        : text === "decision 필수"
          ? "missing_decision"
          : text === "decisionReason 필수"
            ? "missing_decision_reason"
            : text === "recommendedAction 필수"
              ? "missing_recommended_action"
              : text === "riskLevel 값이 유효하지 않음"
                ? "invalid_risk_level"
                : text === "researchHypotheses must be an array"
                  ? "research_hypotheses_not_array"
                  : text === "too_many_research_hypotheses"
                    ? "research_hypotheses_over_limit"
                    : /^researchHypotheses\[\d+\] must be an object$/.test(text)
                      ? "research_hypothesis_not_object"
                      : /^invalid_research_hypothesis:\d+$/.test(text)
                        ? "research_hypothesis_fields_invalid"
                        : /^toolPlan\[\d+\] 파싱 실패$/.test(text)
                          ? "tool_plan_item_invalid"
                          : "other_schema_issue";
    if (REASONING_SCHEMA_ISSUE_CODES.has(code)) codes.add(code);
    if (codes.size >= 8) break;
  }
  return [...codes];
}

export function isReasoningSchemaIssueCode(value: unknown): value is ReasoningSchemaIssueCode {
  return typeof value === "string" && REASONING_SCHEMA_ISSUE_CODES.has(value as ReasoningSchemaIssueCode);
}

function parseResearchHypotheses(raw: unknown, issues: string[]): ResearchHypothesis[] {
  if (raw === undefined) return [];
  if (!Array.isArray(raw)) {
    issues.push("researchHypotheses must be an array");
    return [];
  }
  if (raw.length > 3) issues.push("too_many_research_hypotheses");
  const parsed: ResearchHypothesis[] = [];
  for (const [index, item] of raw.slice(0, 3).entries()) {
    const value = asRecord(item);
    if (!item || typeof item !== "object" || Array.isArray(item)) {
      issues.push(`researchHypotheses[${index}] must be an object`);
      continue;
    }
    const rawFields = [
      ["titleKo", 100],
      ["hypothesisKo", 500],
      ["rationaleKo", 400],
      ["testablePredictionKo", 400],
      ["falsificationCriteriaKo", 400],
    ] as const;
    const hasInvalidField = rawFields.some(([key, maxLength]) =>
      typeof value[key] !== "string" ||
      !(value[key] as string).trim() ||
      (value[key] as string).trim().length > maxLength,
    );
    const assumptionsRaw = value.assumptionsKo;
    const invalidAssumptions = assumptionsRaw !== undefined && (
      !Array.isArray(assumptionsRaw) ||
      assumptionsRaw.length > 3 ||
      assumptionsRaw.some((item) =>
        typeof item !== "string" || !item.trim() || item.trim().length > 240,
      )
    );
    const patternSpaceRaw = value.patternSpaceId;
    const invalidPatternSpace = patternSpaceRaw !== undefined && (
      typeof patternSpaceRaw !== "string" ||
      !patternSpaceRaw.trim() ||
      patternSpaceRaw.trim().length > 80
    );
    if (hasInvalidField || invalidAssumptions || invalidPatternSpace) {
      issues.push(`invalid_research_hypothesis:${index}`);
      continue;
    }
    const titleKo = asString(value.titleKo);
    const hypothesisKo = asString(value.hypothesisKo);
    const rationaleKo = asString(value.rationaleKo);
    const testablePredictionKo = asString(value.testablePredictionKo);
    const falsificationCriteriaKo = asString(value.falsificationCriteriaKo);
    parsed.push({
      titleKo,
      hypothesisKo,
      rationaleKo,
      testablePredictionKo,
      falsificationCriteriaKo,
      assumptionsKo: asStringArray(assumptionsRaw),
      ...(typeof patternSpaceRaw === "string"
        ? { patternSpaceId: asString(patternSpaceRaw) }
        : {}),
      status: "untested",
    });
  }
  return parsed;
}

function parseToolPlanItem(raw: unknown, index: number): ToolPlanItem | null {
  const obj = asRecord(raw);
  const toolId = asString(obj.toolId);
  if (!toolId) return null;
  const onFailureRaw = asString(obj.onFailure, "abort");
  const statusRaw = asString(obj.status, "pending");
  const requiresApproval = Boolean(obj.requiresApproval);
  // Providers must not pre-skip write steps. A skipped write in an approval
  // plan would otherwise approve with zero tool execution.
  const parsedStatus = STEP_STATUSES.has(statusRaw as ToolPlanStepStatus)
    ? (statusRaw as ToolPlanStepStatus)
    : "pending";
  const status =
    requiresApproval &&
    (parsedStatus === "skipped" || parsedStatus === "blocked")
      ? "pending"
      : parsedStatus;
  return {
    stepId: asString(obj.stepId, `step_${index + 1}`),
    toolId,
    arguments: asRecord(obj.arguments),
    dependsOn: Array.isArray(obj.dependsOn)
      ? obj.dependsOn.map((d) => asString(d)).filter(Boolean)
      : [],
    purpose: asString(obj.purpose),
    expectedResult: asString(obj.expectedResult),
    requiresApproval,
    executionOrder:
      typeof obj.executionOrder === "number"
        ? obj.executionOrder
        : index + 1,
    onFailure: ON_FAILURE.has(onFailureRaw as ToolPlanOnFailure)
      ? (onFailureRaw as ToolPlanOnFailure)
      : "abort",
    status,
  };
}

export function newReasoningId(): string {
  return `rsn_${crypto.randomBytes(8).toString("hex")}`;
}

export function parseReasoningJson(
  raw: unknown,
  defaults: {
    sessionId: string | null;
    userIntent: string;
    provider: string;
    model: string;
    fallbackUsed?: boolean;
  },
): { artifact: ReasoningArtifact | null; issues: string[] } {
  const issues: string[] = [];
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { artifact: null, issues: ["JSON 루트가 객체가 아닙니다."] };
  }
  const obj = raw as Record<string, unknown>;

  const goal = asString(obj.goal);
  const decision = asString(obj.decision);
  const decisionReason = asString(obj.decisionReason);
  const recommendedAction = asString(obj.recommendedAction);
  const currentStateSummary = asString(obj.currentStateSummary);

  if (!goal) issues.push("goal 필수");
  if (!decision) issues.push("decision 필수");
  if (!decisionReason) issues.push("decisionReason 필수");
  if (!recommendedAction) issues.push("recommendedAction 필수");

  const confidence = Math.min(1, Math.max(0, asNumber(obj.confidence, 0)));
  const riskRaw = asString(obj.riskLevel, "medium");
  const riskLevel = RISK_LEVELS.has(riskRaw as ReasoningRiskLevel)
    ? (riskRaw as ReasoningRiskLevel)
    : "medium";
  if (!RISK_LEVELS.has(riskRaw as ReasoningRiskLevel)) {
    issues.push("riskLevel 값이 유효하지 않음");
  }

  const toolPlanRaw = Array.isArray(obj.toolPlan) ? obj.toolPlan : [];
  const toolPlan: ToolPlanItem[] = [];
  toolPlanRaw.forEach((item, i) => {
    const parsed = parseToolPlanItem(item, i);
    if (parsed) toolPlan.push(parsed);
    else issues.push(`toolPlan[${i}] 파싱 실패`);
  });

  if (issues.length > 0 && !goal && !decision) {
    return { artifact: null, issues };
  }

  const artifact: ReasoningArtifact = {
    reasoningId: asString(obj.reasoningId, newReasoningId()),
    sessionId: asString(obj.sessionId) || defaults.sessionId,
    goal,
    userIntent: asString(obj.userIntent, defaults.userIntent),
    confidence,
    currentStateSummary,
    verifiedFactRefs: asStringArray(obj.verifiedFactRefs),
    assumptions: asStringArray(obj.assumptions),
    missingInformation: asStringArray(obj.missingInformation),
    decision,
    decisionReason,
    recommendedAction,
    toolPlan,
    researchHypotheses: parseResearchHypotheses(obj.researchHypotheses, issues),
    requiresApproval: Boolean(obj.requiresApproval),
    riskLevel,
    blockedReason: asString(obj.blockedReason) || null,
    fallbackUsed: Boolean(obj.fallbackUsed ?? defaults.fallbackUsed),
    provider: asString(obj.provider, defaults.provider),
    model: asString(obj.model, defaults.model),
    createdAt: asString(obj.createdAt, new Date().toISOString()),
    conclusionKo: asString(obj.conclusionKo) || undefined,
    explanationKo: asString(obj.explanationKo) || undefined,
    requestHash: asString(obj.requestHash) || null,
    planId: asString(obj.planId) || null,
  };

  return { artifact, issues };
}

export function extractJsonFromText(text: string): unknown | null {
  const trimmed = text.trim();
  if (!trimmed) return null;
  try {
    return JSON.parse(trimmed);
  } catch {
    // fenced ```json block
    const fence = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fence?.[1]) {
      try {
        return JSON.parse(fence[1].trim());
      } catch {
        return null;
      }
    }
    const start = trimmed.indexOf("{");
    const end = trimmed.lastIndexOf("}");
    if (start >= 0 && end > start) {
      try {
        return JSON.parse(trimmed.slice(start, end + 1));
      } catch {
        return null;
      }
    }
    return null;
  }
}
