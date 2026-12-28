import { canReadStrategySearchResource, canWriteStrategySearchResource } from "@/src/lib/rextora/auth/searchResourceAccess";
import { getStrategySearchJobApi } from "@/src/lib/rextora/strategySearch/jobApiService";
import type { ToolContext } from "./toolContext";

export function assertAgentSearchJobAccess(
  jobId: string,
  context: ToolContext,
  mode: "read" | "write",
) {
  if (!context.userId) throw new Error("AGENT_ACTOR_REQUIRED");
  const job = getStrategySearchJobApi(jobId, mode === "read" ? { readOnly: true } : undefined);
  const actor = { userId: context.userId, role: context.userRole ?? undefined };
  const allowed = mode === "read"
    ? canReadStrategySearchResource(actor, job)
    : canWriteStrategySearchResource(actor, job);
  if (!allowed) throw new Error("SEARCH_JOB_ACCESS_DENIED");
  return job;
}
