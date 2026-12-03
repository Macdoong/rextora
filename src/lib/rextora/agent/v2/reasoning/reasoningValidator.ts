/**
 * Reasoning artifact validator — schema, facts, tools, arguments.
 */

import { getToolById } from "../tools/registry";
import { ALL_SEARCH_SPACES } from "@/src/lib/rextora/strategySearch/searchSpaces";
import { validateAgainstSchema } from "../tools/toolValidator";
import type {
  ReasoningArtifact,
  ReasoningInput,
  ReasoningValidationIssueCode,
  ReasoningValidationResult,
} from "./reasoningTypes";
import { evaluateReasoningPolicy } from "./reasoningPolicy";
import { isProviderBackedReadProfile } from "./reasoningTaskProfile";
import {
  matchesSearchFamilyGatePassHypothesis,
  SEARCH_FAMILY_LABELS_KO,
} from "../research/hypothesisOutcomeEvaluation";
import {
  OPERATOR_SUPPORTED_SYMBOLS,
  OPERATOR_SUPPORTED_TIMEFRAMES,
} from "@/src/lib/rextora/strategySearch/operatorProfiles";

const REASONING_VALIDATION_ISSUE_CODES = new Set<ReasoningValidationIssueCode>([
  "multiple_search_jobs_in_one_approval",
  "research_hypothesis_for_non_research_intent",
  "too_many_research_hypotheses",
  "invalid_research_hypothesis",
  "research_hypothesis_invalid_pattern_space",
  "research_hypothesis_unsupported_prediction",
  "research_hypothesis_duplicate_pattern_space",
  "research_hypothesis_absence_unexplained",
  "missing_goal",
  "missing_decision",
  "missing_recommended_action",
  "fabricated_fact_ref",
  "missing_verified_fact_reference",
  "invalid_args",
  "unsupported_search_symbol",
  "unsupported_search_timeframe",
  "approval_mismatch",
  "write_step_pre_skipped",
  "blocked_reason_present",
  "blocked_goal_pattern",
  "blocked_arguments",
  "confidence_below_threshold",
  "unknown_tool",
  "write_without_approval",
  "missing_required_tool",
  "backtest_without_strategy",
  "forbidden_tool",
]);

/** Persist only fixed issue categories, never model-provided refs, tool IDs, or arguments. */
export function safeReasoningValidationIssueCodes(
  issues: readonly unknown[],
): ReasoningValidationIssueCode[] {
  const codes = new Set<ReasoningValidationIssueCode>();
  const dynamicPrefixes: Array<[string, ReasoningValidationIssueCode]> = [
    ["fabricated_fact_ref:", "fabricated_fact_ref"],
    ["invalid_args:", "invalid_args"],
    ["approval_mismatch:", "approval_mismatch"],
    ["write_step_pre_skipped:", "write_step_pre_skipped"],
    ["confidence_below_threshold:", "confidence_below_threshold"],
    ["unknown_tool:", "unknown_tool"],
    ["write_without_approval:", "write_without_approval"],
    ["missing_required_tool:", "missing_required_tool"],
    ["forbidden_tool:", "forbidden_tool"],
  ];
  for (const issue of issues.slice(0, 32)) {
    if (typeof issue !== "string") continue;
    const direct = issue as ReasoningValidationIssueCode;
    const code = REASONING_VALIDATION_ISSUE_CODES.has(direct)
      ? direct
      : dynamicPrefixes.find(([prefix]) => issue.startsWith(prefix))?.[1];
    if (!code) continue;
    codes.add(code);
    if (codes.size >= 8) break;
  }
  return [...codes];
}

export function isReasoningValidationIssueCode(
  value: unknown,
): value is ReasoningValidationIssueCode {
  return typeof value === "string" &&
    REASONING_VALIDATION_ISSUE_CODES.has(value as ReasoningValidationIssueCode);
}

function factRefKey(labelKo: string, value: string): string {
  return `${labelKo}::${value}`;
}

export function buildFactRefIndex(
  facts: ReasoningInput["facts"],
): Set<string> {
  const set = new Set<string>();
  for (const f of facts) {
    set.add(factRefKey(f.labelKo, f.value));
    set.add(f.labelKo);
  }
  return set;
}

export function validateFactRefs(
  artifact: ReasoningArtifact,
  factIndex: Set<string>,
): string[] {
  const issues: string[] = [];
  for (const ref of artifact.verifiedFactRefs) {
    if (!ref.trim()) continue;
    const known =
      factIndex.has(ref) ||
      [...factIndex].some((k) => k.includes(ref) || ref.includes(k));
    if (!known) {
      issues.push(`fabricated_fact_ref:${ref}`);
    }
  }
  return issues;
}

export function validateToolPlanArguments(
  artifact: ReasoningArtifact,
): string[] {
  const issues: string[] = [];
  for (const step of artifact.toolPlan) {
    const tool = getToolById(step.toolId);
    if (!tool) {
      issues.push(`unknown_tool:${step.toolId}`);
      continue;
    }
    const validation = validateAgainstSchema(tool.inputSchema, step.arguments);
    if (!validation.ok) {
      issues.push(
        `invalid_args:${step.toolId}:${validation.issues.map((i) => i.path).join(",")}`,
      );
    }
    if (step.toolId === "search.create") {
      const createBody = step.arguments.createBody;
      if (createBody && typeof createBody === "object" && !Array.isArray(createBody)) {
        const body = createBody as Record<string, unknown>;
        const symbols = Array.isArray(body.symbols)
          ? body.symbols
          : typeof body.symbols === "string"
            ? [body.symbols]
            : [];
        for (const symbol of symbols) {
          if (
            typeof symbol === "string" &&
            !OPERATOR_SUPPORTED_SYMBOLS.includes(
              symbol.toUpperCase() as (typeof OPERATOR_SUPPORTED_SYMBOLS)[number],
            )
          ) {
            issues.push("unsupported_search_symbol");
          }
        }
        if (
          typeof body.timeframe === "string" &&
          !OPERATOR_SUPPORTED_TIMEFRAMES.includes(
            body.timeframe as (typeof OPERATOR_SUPPORTED_TIMEFRAMES)[number],
          )
        ) {
          issues.push("unsupported_search_timeframe");
        }
      }
    }
    if (tool.requiresApproval !== step.requiresApproval) {
      // normalize expectation — write tools must require approval on step
      if (tool.requiresApproval && !step.requiresApproval) {
        issues.push(`approval_mismatch:${step.toolId}`);
      }
    }
    if (
      (tool.requiresApproval || step.requiresApproval) &&
      (step.status === "skipped" || step.status === "blocked")
    ) {
      issues.push(`write_step_pre_skipped:${step.toolId}`);
    }
  }
  return issues;
}

export function validateReasoningArtifact(
  artifact: ReasoningArtifact,
  input: ReasoningInput,
): ReasoningValidationResult {
  const issues: string[] = [];

  // One research objective is represented by one bounded Search job. That job
  // can cover multiple hypotheses/candidates; independent Search jobs require
  // a separately reviewed approval instead of multiplying the per-job budget.
  if (artifact.toolPlan.filter((step) => step.toolId === "search.create").length > 1) {
    issues.push("multiple_search_jobs_in_one_approval");
  }

  const hypotheses = artifact.researchHypotheses ?? [];
  const hasSearchCreate = artifact.toolPlan.some((step) => step.toolId === "search.create");
  const researchPlanIntent = [
    "prepare_search_plan",
    "research_analysis",
    "research_workspace",
  ].includes(input.intentType);
  const hypothesisDisclosureIntent =
    input.intentType === "prepare_search_plan" ||
    input.intentType === "research_workspace" ||
    (input.intentType === "research_analysis" && hasSearchCreate);
  // Search-family gate counts are the only supported persisted hypothesis
  // outcome contract. Requiring it for every research hypothesis prevents a
  // no-create analysis plan from presenting arbitrary prose as testable.
  const hypothesesMustBeSearchTestable = researchPlanIntent;
  if (hypotheses.length > 0 && ![
    "prepare_search_plan",
    "research_analysis",
    "research_workspace",
  ].includes(input.intentType)) {
    issues.push("research_hypothesis_for_non_research_intent");
  }
  if (hypotheses.length > 3) issues.push("too_many_research_hypotheses");
  for (const hypothesis of hypotheses) {
    if (
      !hypothesis.titleKo.trim() ||
      !hypothesis.hypothesisKo.trim() ||
      !hypothesis.rationaleKo.trim() ||
      !hypothesis.testablePredictionKo.trim() ||
      !hypothesis.falsificationCriteriaKo.trim() ||
      hypothesis.status !== "untested"
    ) {
      issues.push("invalid_research_hypothesis");
      break;
    }
    const supportedSpaceIds = new Set(ALL_SEARCH_SPACES.map((space) => space.id));
    if (hypothesis.patternSpaceId && !supportedSpaceIds.has(hypothesis.patternSpaceId)) {
      issues.push("research_hypothesis_invalid_pattern_space");
      break;
    }
    if (
      hypothesesMustBeSearchTestable &&
      (!hypothesis.patternSpaceId ||
        !matchesSearchFamilyGatePassHypothesis({
          patternSpaceLabelKo: SEARCH_FAMILY_LABELS_KO[hypothesis.patternSpaceId] ?? "",
          hypothesisKo: hypothesis.hypothesisKo,
          testablePredictionKo: hypothesis.testablePredictionKo,
          falsificationCriteriaKo: hypothesis.falsificationCriteriaKo,
        }))
    ) {
      issues.push("research_hypothesis_unsupported_prediction");
      break;
    }
  }
  if (
    hypothesisDisclosureIntent &&
    hypotheses.length === 0 &&
    (!artifact.missingInformation.some((item) => item.trim()) ||
      !artifact.explanationKo?.trim())
  ) {
    issues.push("research_hypothesis_absence_unexplained");
  }
  const linkedHypothesisSpaceIds = hypotheses
    .map((hypothesis) => hypothesis.patternSpaceId)
    .filter((spaceId): spaceId is string => Boolean(spaceId));
  if (new Set(linkedHypothesisSpaceIds).size !== linkedHypothesisSpaceIds.length) {
    issues.push("research_hypothesis_duplicate_pattern_space");
  }

  if (!artifact.goal) issues.push("missing_goal");
  if (!artifact.decision) issues.push("missing_decision");
  const conversationalProfile =
    input.taskProfile === "DIRECT_ANSWER" ||
    isProviderBackedReadProfile(input.taskProfile);
  if (
    !artifact.recommendedAction &&
    !(conversationalProfile && (artifact.conclusionKo?.trim() || artifact.decision.trim()))
  ) {
    issues.push("missing_recommended_action");
  }

  const factIndex = buildFactRefIndex(input.facts);
  issues.push(...validateFactRefs(artifact, factIndex));
  const providerBackedRead =
    input.taskProfile === "DIRECT_ANSWER" ||
    isProviderBackedReadProfile(input.taskProfile);
  const hasExactVerifiedFactReference = artifact.verifiedFactRefs.some((reference) =>
    input.facts.some((fact) => reference === `${fact.labelKo}::${fact.value}`),
  );
  if (
    input.intentType === "research_analysis" &&
    providerBackedRead &&
    input.facts.length > 0 &&
    artifact.toolPlan.length === 0 &&
    !artifact.requiresApproval &&
    !hasExactVerifiedFactReference
  ) {
    issues.push("missing_verified_fact_reference");
  }
  issues.push(...validateToolPlanArguments(artifact));

  const policy = evaluateReasoningPolicy(artifact, input);
  if (policy.blocked) {
    return {
      ok: false,
      artifact: {
        ...artifact,
        riskLevel: "blocked",
        blockedReason: policy.blockedReason,
        toolPlan: [],
        requiresApproval: false,
      },
      issues: [...issues, ...policy.issues],
      blocked: true,
      blockedReason: policy.blockedReason,
    };
  }

  issues.push(...policy.issues);

  const hasFabrication = issues.some((i) => i.startsWith("fabricated_fact_ref"));
  const hasUnknownTool = issues.some((i) => i.startsWith("unknown_tool"));
  const hasInvalidArgs = issues.some((i) => i.startsWith("invalid_args"));
  const lowConfidence = issues.some((i) => i.startsWith("confidence_below"));
  const missingVerifiedFactReference = issues.includes("missing_verified_fact_reference");
  const hasApprovalViolation = issues.some(
    (issue) =>
      issue.startsWith("approval_mismatch") ||
      issue.startsWith("write_without_approval"),
  );
  const hasInvalidHypothesis = issues.some((issue) =>
    issue.startsWith("research_hypothesis_") || issue.startsWith("too_many_research_hypotheses") || issue === "invalid_research_hypothesis",
  );
  const hasMultipleSearchJobs = issues.includes("multiple_search_jobs_in_one_approval");

  const ok =
    policy.allow &&
    !hasFabrication &&
    !hasUnknownTool &&
    !hasInvalidArgs &&
    !hasApprovalViolation &&
    !hasInvalidHypothesis &&
    !hasMultipleSearchJobs &&
    !missingVerifiedFactReference &&
    !lowConfidence;

  return {
    ok,
    artifact: ok ? artifact : null,
    issues,
    blocked: false,
    blockedReason: null,
  };
}
