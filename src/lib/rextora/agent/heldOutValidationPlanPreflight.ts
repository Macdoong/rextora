import type { ConversationRouteDecision } from "@/src/lib/rextora/agent/v2/conversation/conversationTypes";

/** Keep route metadata aligned when a validation request fails read-only preflight. */
export function blockHeldOutValidationApprovalPlan(
  route: ConversationRouteDecision,
  reason: string,
): ConversationRouteDecision {
  return {
    ...route,
    requestedWriteTools: [],
    requiresApproval: false,
    reason,
  };
}
