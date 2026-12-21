import { describe, expect, it } from "vitest";
import { buildCatalogPatternBlocks, createDefaultOperatorFormState, operatorFormToCreateBody } from "../components/rextora/strategySearch/formDefaults";
import { normalizePatternCombinationSpec } from "../src/lib/rextora/strategySearch/patternCombination";

describe("H03 V5 pattern configuration contract", () => {
  it.each(["any", "all", "majority"] as const)("preserves %s failure policy in the validated create payload", (policy) => {
    const families = ["order_block", "fvg"];
    const form = {
      ...createDefaultOperatorFormState(), autoStrategyCombo: false, patternConfigLevel: "basic" as const,
      selectedSpaceIds: families, patternCombinationFamilies: families,
      patternCombinationTemplate: "entry_confirmation" as const, patternCombinationOperator: "sequence" as const,
      patternCombinationFailurePolicy: policy,
      patternCombinationBlocks: buildCatalogPatternBlocks(families, "entry_confirmation"),
    };
    const body = operatorFormToCreateBody(form);
    const spec = normalizePatternCombinationSpec(body.operatorPlan.patternCombinationSpec);
    expect(spec).toMatchObject({ operator: "sequence", failurePolicy: policy, invalidationMode: policy });
    expect(spec?.blocks.map((b) => b.family)).toEqual(families);
  });
});
