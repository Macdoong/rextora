import type { ConversationEntityMemory } from "@/src/lib/rextora/agent/conversationContext";
import type { AgentLifecycleContext } from "@/src/lib/rextora/agent/types";
import { parseExplicitCandidatePair } from "../research/candidatePairSelection";

export function readArgumentsForConversationTool(
  toolId: string,
  entities: ConversationEntityMemory,
  lifecycleContext?: AgentLifecycleContext | null,
  rawQuery?: string,
): Record<string, unknown> {
  if (toolId === "research.compare_jobs") {
    const leftJobId = lifecycleContext?.compareLeftJobId;
    const rightJobId = lifecycleContext?.compareRightJobId;
    return leftJobId && rightJobId ? { leftJobId, rightJobId } : {};
  }
  if (toolId === "research.compare_candidates") {
    const jobId = lifecycleContext?.jobId ?? entities.jobId;
    const pair = rawQuery ? parseExplicitCandidatePair(rawQuery) : null;
    return jobId && pair ? { jobId, ...pair } : {};
  }
  if (toolId === "search.status" || toolId === "search.result" || toolId === "research.summary") {
    const jobId = lifecycleContext?.jobId ?? entities.jobId;
    return jobId ? { jobId } : {};
  }
  if (toolId === "backtest.detail") {
    return entities.runId ? { runId: entities.runId } : {};
  }
  if (toolId === "strategy.detail") {
    return entities.strategyId ? { strategyId: entities.strategyId } : {};
  }
  if (toolId === "paper.session") {
    return entities.paperSessionId
      ? { sessionId: entities.paperSessionId }
      : {};
  }
  if (toolId === "paper.follow_up_proposal") {
    return entities.paperSessionId
      ? { sessionId: entities.paperSessionId }
      : {};
  }
  if (toolId.endsWith(".list")) return { limit: 20 };
  return {};
}
