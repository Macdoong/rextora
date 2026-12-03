import type { StrategySearchCostStressScenario } from "./types";

type PersistedStressRow = {
  scenarioId?: unknown;
  requiredForPass?: unknown;
  passed?: unknown;
  feeMultiplier?: unknown;
  slippageMultiplier?: unknown;
  fundingMultiplier?: unknown;
  spreadMultiplier?: unknown;
  costGuardKMultiplier?: unknown;
};

/**
 * Reconstruct the cost-stress gate only from a complete row set matching the
 * frozen job configuration. Incomplete, duplicated, or altered persisted rows
 * are unknown evidence, never a passing subset.
 */
export function getPersistedCostStressPassStatus(input: {
  rows: readonly PersistedStressRow[] | null | undefined;
  expectedScenarios: readonly StrategySearchCostStressScenario[] | null | undefined;
}): boolean | null {
  const { rows, expectedScenarios } = input;
  // An explicit persisted failure is never upgraded by missing configuration.
  if (rows?.some((row) => row.passed === false)) return false;
  if (!rows?.length || !expectedScenarios?.length || rows.length !== expectedScenarios.length) {
    return null;
  }

  const expectedById = new Map<string, StrategySearchCostStressScenario>();
  for (const scenario of expectedScenarios) {
    if (!scenario.id.trim() || expectedById.has(scenario.id)) return null;
    expectedById.set(scenario.id, scenario);
  }

  const seen = new Set<string>();
  for (const row of rows) {
    if (
      typeof row.scenarioId !== "string" || !expectedById.has(row.scenarioId) ||
      seen.has(row.scenarioId) || typeof row.requiredForPass !== "boolean" ||
      typeof row.passed !== "boolean"
    ) return null;
    const expected = expectedById.get(row.scenarioId)!;
    if (
      row.requiredForPass !== expected.requiredForPass ||
      row.feeMultiplier !== expected.feeMultiplier ||
      row.slippageMultiplier !== expected.slippageMultiplier ||
      row.fundingMultiplier !== expected.fundingMultiplier ||
      row.spreadMultiplier !== expected.spreadMultiplier ||
      row.costGuardKMultiplier !== expected.costGuardKMultiplier
    ) return null;
    seen.add(row.scenarioId);
  }

  return seen.size === expectedById.size && rows.every((row) => row.passed === true);
}
