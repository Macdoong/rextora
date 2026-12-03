import { getCommand } from "./commandStore";
import type { AgentPlanDraft } from "./planDrafts";
import type { ProposedAction } from "./proposedAction";
import { validateCommandSchema } from "./typedCommand";
import { validateCreateSearchJobBody } from "../strategySearch/jobApiValidation";
import { canonicalizeForHash } from "./canonicalCommandPayload";
import { findPlanV2, meaningfulPlanHash } from "./v2/planner";

export type VerifiedPendingSearchContext = {
  objectiveKo: string | null;
  createBody: Record<string, unknown> | null;
};

/**
 * Resolve guardrails only from a live, owner-scoped, persisted Search command.
 * A projected approval card can recover a missing session-plan projection, but
 * its ID and hash must still match the authoritative command record.
 */
export function verifiedPendingSearchContext(
  plan: AgentPlanDraft | null | undefined,
  ownerUserId: string,
  pendingAction?: ProposedAction | null,
  sessionId?: string | null,
): VerifiedPendingSearchContext | null {
  const draft = plan?.typedCommand;
  const actionCommandId = pendingAction?.actionType === "prepare_search_plan" &&
      typeof pendingAction.parameters?.typedCommandId === "string"
    ? pendingAction.parameters.typedCommandId
    : null;
  const actionRequestHash = pendingAction?.actionType === "prepare_search_plan" &&
      typeof pendingAction.parameters?.requestHash === "string"
    ? pendingAction.parameters.requestHash
    : null;
  const canRecoverFromPendingAction = !draft && Boolean(
    actionCommandId && pendingAction?.actionId === actionCommandId && actionRequestHash,
  );
  const v2PlanId = pendingAction?.actionType === "prepare_search_plan" &&
      typeof pendingAction.parameters?.planId === "string"
    ? pendingAction.parameters.planId
    : null;
  const v2ApprovalPlan = !draft && !canRecoverFromPendingAction && sessionId &&
      v2PlanId && pendingAction?.actionId && actionRequestHash
    ? findPlanV2(sessionId, v2PlanId)
    : null;
  const v2CreateSteps = v2ApprovalPlan?.steps.filter((step) => step.toolId === "search.create") ?? [];
  const v2CreateBody = v2CreateSteps[0]?.arguments.createBody;
  const v2Objective = v2CreateSteps[0]?.arguments.researchObjectiveKo;
  const v2SearchSequence = v2ApprovalPlan?.steps ?? [];
  const hasCanonicalSearchSequence = v2SearchSequence.length === 1 || (
    v2SearchSequence.length === 2 &&
    v2SearchSequence[1]?.toolId === "search.start" &&
    v2SearchSequence[1]?.stepId === "start_search" &&
    v2SearchSequence[1]?.requiresApproval === true &&
    v2SearchSequence[1]?.dependsOn.length === 1 &&
    v2SearchSequence[1]?.dependsOn[0] === "create_search" &&
    v2SearchSequence[1]?.arguments.jobId === "$create_search.jobId"
  );
  const canRecoverFromV2Approval = Boolean(
    v2ApprovalPlan &&
    v2ApprovalPlan.status === "awaiting_approval" &&
    v2ApprovalPlan.planId === v2PlanId &&
    v2ApprovalPlan.approvalId === pendingAction?.actionId &&
    v2ApprovalPlan.meaningfulHash === actionRequestHash &&
    meaningfulPlanHash(v2ApprovalPlan) === v2ApprovalPlan.meaningfulHash &&
    v2ApprovalPlan.parameters.typedCommandId &&
    v2ApprovalPlan.parameters.requestHash &&
    hasCanonicalSearchSequence &&
    v2SearchSequence[0]?.toolId === "search.create" &&
    v2SearchSequence[0]?.stepId === "create_search" &&
    v2CreateSteps[0]?.requiresApproval === true &&
    v2CreateBody && typeof v2CreateBody === "object" && !Array.isArray(v2CreateBody)
  );
  const commandId = draft?.commandId ??
    (canRecoverFromPendingAction ? actionCommandId : null) ??
    (canRecoverFromV2Approval ? String(v2ApprovalPlan?.parameters.typedCommandId) : null);
  if (!commandId || (draft && draft.commandType !== "create_strategy_search_job")) return null;

  const saved = getCommand(commandId, ownerUserId);
  if (
    !saved ||
    saved.commandType !== "create_strategy_search_job" ||
    (draft && (
      saved.commandId !== draft.commandId ||
      saved.requestHash !== draft.requestHash ||
      saved.idempotencyKey !== draft.idempotencyKey
    )) ||
    (canRecoverFromPendingAction && (
      saved.commandId !== pendingAction?.actionId ||
      saved.requestHash !== actionRequestHash
    )) ||
    (canRecoverFromV2Approval && (
      saved.commandId !== v2ApprovalPlan?.parameters.typedCommandId ||
      JSON.stringify(canonicalizeForHash(saved.parameters.createBody)) !==
        JSON.stringify(canonicalizeForHash(v2CreateBody)) ||
      saved.parameters.researchObjectiveKo !== v2Objective
    )) ||
    !validateCommandSchema(saved).ok ||
    saved.approvalStatus !== "pending_approval" ||
    saved.executionStatus !== "not_started" ||
    !Number.isFinite(Date.parse(saved.expiresAt)) ||
    Date.parse(saved.expiresAt) <= Date.now()
  ) return null;

  const objective = saved.parameters.researchObjectiveKo;
  const candidateBody = saved.parameters.createBody;
  if (!candidateBody || typeof candidateBody !== "object" || Array.isArray(candidateBody)) return null;
  try {
    validateCreateSearchJobBody(candidateBody);
  } catch {
    return null;
  }
  return {
    objectiveKo: typeof objective === "string" ? objective : null,
    createBody: candidateBody as Record<string, unknown>,
  };
}
