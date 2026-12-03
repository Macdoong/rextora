/**
 * Tool execution context — session-scoped, no secrets.
 */

import type { ConversationEntityMemory } from "../../conversationContext";
import type { AgentLifecycleContext } from "../../types";
import type { RextoraRole } from "../../../auth/authTypes";

export interface ToolContext {
  sessionId: string | null;
  /** Authenticated actor for owner-scoped resource access. */
  userId: string | null;
  userRole: RextoraRole | null;
  /** Explicit approval grant for write tools. */
  approved: boolean;
  /** Optional approval ticket / command id for audit. */
  approvalId: string | null;
  /** Internal per-approved-step receipt key; never part of tool arguments. */
  toolIdempotencyKey: string | null;
  lifecycleContext: AgentLifecycleContext | null;
  entityMemory: ConversationEntityMemory | null;
  /** Wall-clock now override for tests. */
  now?: () => Date;
}

export function createToolContext(
  partial: Partial<ToolContext> = {},
): ToolContext {
  return {
    sessionId: partial.sessionId ?? null,
    userId: partial.userId ?? null,
    userRole: partial.userRole ?? null,
    approved: partial.approved ?? false,
    approvalId: partial.approvalId ?? null,
    toolIdempotencyKey: partial.toolIdempotencyKey ?? null,
    lifecycleContext: partial.lifecycleContext ?? null,
    entityMemory: partial.entityMemory ?? null,
    now: partial.now,
  };
}
