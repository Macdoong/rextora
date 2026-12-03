import { describe, expect, it } from "vitest";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";

describe("canonical Strategy Builder nested group validation", () => {
  it("allows empty root groups but rejects an empty nested group before it can be saved", () => {
    const definition = defaultDefinition({
      strategyId: "nested-empty-group",
      strategyName: "nested-empty-group",
      strategyType: "condition_builder",
      timeframe: "15m",
    });

    expect(validateCanonicalDefinition(definition)).toMatchObject({ ok: true });

    definition.entryConditions.long.children = [{
      id: "empty-nested-group",
      type: "group",
      category: "group",
      enabled: true,
      operator: "AND",
      children: [],
    }];

    const result = validateCanonicalDefinition(definition);
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.errors).toContain("매수 진입: 중첩 조건 그룹에는 하나 이상의 조건이 필요합니다.");
    }
  });
});
