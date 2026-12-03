/** Resolve a single strategy returned by an explicitly approved promotion. */
export function promotedStrategyReference(
  steps: ReadonlyArray<{
    toolId: string;
    result: { ok: boolean; data: unknown };
  }>,
): { strategyId: string; strategyName: string } | null {
  const promotion = steps.find(
    (step) => step.toolId === "results.promote" && step.result.ok,
  );
  if (!promotion || !promotion.result.data || typeof promotion.result.data !== "object") {
    return null;
  }

  const data = promotion.result.data as Record<string, unknown>;
  const candidates = data.mode === "top"
    ? Array.isArray(data.promoted) && data.promoted.length === 1
      ? data.promoted
      : []
    : [data];
  if (candidates.length !== 1) return null;

  const candidate = candidates[0];
  if (!candidate || typeof candidate !== "object") return null;
  const record = candidate as Record<string, unknown>;
  const strategyId = typeof record.strategyId === "string" ? record.strategyId.trim() : "";
  const strategyName = typeof record.strategyName === "string" ? record.strategyName.trim() : "";
  if (!strategyId || !strategyName) return null;

  return { strategyId, strategyName };
}
