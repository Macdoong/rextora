import crypto from "node:crypto";
import type { ToolContext } from "../agent/v2/tools/toolContext";

function stableJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableJson).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) =>
      `${JSON.stringify(key)}:${stableJson(record[key])}`,
    ).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

/**
 * Opaque correlation for an approved Agent Backtest. It is not the canonical
 * strategy/result identity and contains no raw approval or input values.
 */
export function createAgentBacktestExecutionRef(
  input: Record<string, unknown>,
  context: Pick<ToolContext, "sessionId" | "userId" | "toolIdempotencyKey"> &
    Partial<Pick<ToolContext, "approvalId">>,
): string | null {
  const sessionId = context.sessionId?.trim() || context.approvalId?.trim();
  const userId = context.userId?.trim();
  const inputKey = typeof input.idempotencyKey === "string"
    ? input.idempotencyKey.trim()
    : "";
  const idempotencyKey = inputKey || context.toolIdempotencyKey?.trim() || context.approvalId?.trim() || "";
  if (!sessionId || !userId || !idempotencyKey) return null;
  return crypto.createHash("sha256")
    .update(stableJson({
      version: 1,
      toolId: "backtest.run",
      sessionId,
      userId,
      idempotencyKey,
      input,
    }))
    .digest("hex");
}
