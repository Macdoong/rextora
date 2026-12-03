import { readApprovalExecutionReceipt } from "./v2/approval/approvalExecutionStore";
import { resolveOwnedAgentSessionId } from "./v2/session/sessionPersistence";
import { readPlanLedger } from "./v2/planner";
import {
  associateProviderUsageWithPlan,
  associateProviderUsageWithResearchJob,
} from "./v2/providers/providerUsageLedger";

/**
 * Link one legacy answer-generation usage record to a Search job only when the
 * authenticated session has exactly one successful approval receipt for that
 * exact job and persisted plan.
 */
export function associateLegacyProviderUsageWithResearchJob(input: {
  ownerUserId: string;
  sessionId: string;
  reasoningRequestId: string;
  jobId: string;
}): "linked" | "already_linked" | "not_found" | "ambiguous" {
  const sessionId = resolveOwnedAgentSessionId(input.sessionId, input.ownerUserId);
  if (sessionId !== input.sessionId) return "not_found";

  const planMatches = readPlanLedger(sessionId).plans.flatMap((plan) => {
    if (
      plan.sessionId !== sessionId ||
      !plan.approvalId ||
      !plan.steps.some((step) => step.toolId === "search.create")
    ) return [];
    const receipt = readApprovalExecutionReceipt({
      sessionId,
      approvalId: plan.approvalId,
    });
    if (
      !receipt ||
      receipt.sessionId !== sessionId ||
      receipt.approvalId !== plan.approvalId ||
      receipt.planId !== plan.planId ||
      receipt.inFlight === true ||
      receipt.ok !== true ||
      receipt.jobId !== input.jobId ||
      !receipt.stepToolIds.includes("search.create")
    ) return [];
    return [plan];
  });
  if (planMatches.length === 0) return "not_found";
  if (planMatches.length !== 1) return "ambiguous";

  const plan = planMatches[0]!;
  const planAssociation = associateProviderUsageWithPlan({
    ownerUserId: input.ownerUserId,
    sessionId,
    reasoningRequestId: input.reasoningRequestId,
    planId: plan.planId,
  });
  if (planAssociation === "not_found") return "not_found";

  return associateProviderUsageWithResearchJob({
    ownerUserId: input.ownerUserId,
    sessionId,
    planId: plan.planId,
    // This is one answer-generation request, so bind only its proven plan.
    // The plan's other spend-scope records are linked by the execution path.
    researchSpendScopeId: null,
    jobId: input.jobId,
  });
}
