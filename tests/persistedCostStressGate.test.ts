import { describe, expect, it } from "vitest";
import { getPersistedCostStressPassStatus } from "../src/lib/rextora/strategySearch/persistedCostStressGate";
import type { StrategySearchCostStressScenario } from "../src/lib/rextora/strategySearch/types";

const expected: StrategySearchCostStressScenario[] = [
  {
    id: "fees-2x",
    label: "수수료 2배",
    requiredForPass: true,
    feeMultiplier: 2,
    slippageMultiplier: 1,
    fundingMultiplier: 1,
    spreadMultiplier: 1,
    costGuardKMultiplier: 1,
  },
  {
    id: "slippage-2x",
    label: "슬리피지 2배",
    requiredForPass: false,
    feeMultiplier: 1,
    slippageMultiplier: 2,
    fundingMultiplier: 1,
    spreadMultiplier: 1,
    costGuardKMultiplier: 1,
  },
];

const rows = expected.map((scenario) => ({
  scenarioId: scenario.id,
  requiredForPass: scenario.requiredForPass,
  feeMultiplier: scenario.feeMultiplier,
  slippageMultiplier: scenario.slippageMultiplier,
  fundingMultiplier: scenario.fundingMultiplier,
  spreadMultiplier: scenario.spreadMultiplier,
  costGuardKMultiplier: scenario.costGuardKMultiplier,
  passed: true,
}));

describe("persisted cost-stress gate", () => {
  it("passes only a complete settings-matched scenario set", () => {
    expect(getPersistedCostStressPassStatus({ rows, expectedScenarios: expected })).toBe(true);
    expect(getPersistedCostStressPassStatus({ rows: [rows[0]!], expectedScenarios: expected })).toBeNull();
  });

  it("fails closed on missing, duplicate, or unexpected scenario rows", () => {
    expect(getPersistedCostStressPassStatus({ rows: [], expectedScenarios: expected })).toBeNull();
    expect(getPersistedCostStressPassStatus({ rows: [rows[0]!, rows[0]!], expectedScenarios: expected })).toBeNull();
    expect(getPersistedCostStressPassStatus({
      rows: [rows[0]!, { ...rows[1]!, scenarioId: "other" }],
      expectedScenarios: expected,
    })).toBeNull();
  });

  it("rejects persisted scenario settings that differ from the frozen configuration", () => {
    expect(getPersistedCostStressPassStatus({
      rows: [rows[0]!, { ...rows[1]!, feeMultiplier: 9 }],
      expectedScenarios: expected,
    })).toBeNull();
    expect(getPersistedCostStressPassStatus({
      rows: [rows[0]!, { ...rows[1]!, requiredForPass: true }],
      expectedScenarios: expected,
    })).toBeNull();
  });

  it("preserves a genuine failed scenario as a failed gate", () => {
    expect(getPersistedCostStressPassStatus({
      rows: [rows[0]!, { ...rows[1]!, passed: false }],
      expectedScenarios: expected,
    })).toBe(false);
    expect(getPersistedCostStressPassStatus({
      rows: [{ passed: false }],
      expectedScenarios: null,
    })).toBe(false);
  });
});
