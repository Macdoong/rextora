import type { ToolContext } from "../agent/v2/tools/toolContext";
import { findCompletedBacktestByAgentExecutionRef } from "./backtestStore";
import { findBacktestExecutionJobByExecutionRef } from "./backtestExecutionJobStore";
import { runBacktestExecutionJob } from "./backtestExecutionJobRunner";
import { createAgentBacktestExecutionRef } from "./backtestExecutionRef";
import type { SavedBacktestResult } from "./backtestTypes";

export interface RecoveredAgentBacktest {
  saved: SavedBacktestResult;
  data: {
    runId: string;
    strategyId: string;
    symbol: string;
    timeframe: string;
    status: "completed";
    exchangeCalled: false;
  };
}

/** Read-only lookup; a miss never authorizes another Backtest execution. */
export function recoverCompletedAgentBacktest(
  input: Record<string, unknown>,
  context: Pick<ToolContext, "sessionId" | "userId" | "toolIdempotencyKey" | "approvalId">,
): RecoveredAgentBacktest | null {
  if (!context.userId) return null;
  const agentExecutionRef = createAgentBacktestExecutionRef(input, context);
  if (!agentExecutionRef) return null;
  const saved = findCompletedBacktestByAgentExecutionRef({
    agentExecutionRef,
    ownerUserId: context.userId,
  });
  if (!saved) return null;
  return {
    saved,
    data: {
      runId: saved.id,
      strategyId: saved.strategyId ?? saved.report.strategyId,
      symbol: saved.config.symbols[0] ?? saved.report.symbol ?? "",
      timeframe: saved.config.timeframe,
      status: "completed",
      exchangeCalled: false,
    },
  };
}

/**
 * Resume only the exact already-approved owner/job correlation. A live worker,
 * terminal failure, missing job, or corrupt evidence remains unknown/fail-closed.
 */
export async function recoverOrResumeAgentBacktest(
  input: Record<string, unknown>,
  context: Pick<ToolContext, "sessionId" | "userId" | "toolIdempotencyKey" | "approvalId">,
): Promise<RecoveredAgentBacktest | null> {
  const completed = recoverCompletedAgentBacktest(input, context);
  if (completed) return completed;
  if (!context.userId) return null;
  const agentExecutionRef = createAgentBacktestExecutionRef(input, context);
  if (!agentExecutionRef) return null;
  const job = findBacktestExecutionJobByExecutionRef(agentExecutionRef, context.userId);
  if (!job || !["queued", "running", "interrupted"].includes(job.status)) return null;
  try {
    const resumed = await runBacktestExecutionJob(job.id, context.userId);
    return {
      saved: resumed.run,
      data: {
        runId: resumed.run.id,
        strategyId: resumed.run.strategyId ?? resumed.run.report.strategyId,
        symbol: resumed.run.config.symbols[0] ?? resumed.run.report.symbol,
        timeframe: resumed.run.config.timeframe,
        status: "completed",
        exchangeCalled: false,
      },
    };
  } catch {
    return null;
  }
}
