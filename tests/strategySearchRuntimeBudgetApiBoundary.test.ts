import { describe, expect, it } from "vitest";
import { validateStrategySearchForm } from "@/components/rextora/strategySearch/formValidation";
import { buildSearchPlanDraft } from "@/src/lib/rextora/agent/searchPlanDraft";
import {
  StrategySearchApiValidationError,
  validateCreateSearchJobBody,
} from "@/src/lib/rextora/strategySearch/jobApiValidation";

const MAX_SUPPORTED_RUNTIME_MS = 24 * 60 * 60 * 1_000;

function createBodyWithRuntime(maxRuntimeMs: number): Record<string, unknown> {
  const body = structuredClone(buildSearchPlanDraft({}).createBody) as Record<string, unknown>;
  const operatorPlan = body.operatorPlan as Record<string, unknown>;
  operatorPlan.maxRuntimeMs = maxRuntimeMs;
  return body;
}

describe("authoritative Search runtime budget validation", () => {
  it.each([1_000, MAX_SUPPORTED_RUNTIME_MS])(
    "accepts supported bounded runtime %s ms",
    (maxRuntimeMs) => {
      expect(validateCreateSearchJobBody(createBodyWithRuntime(maxRuntimeMs)).operatorPlan?.maxRuntimeMs)
        .toBe(maxRuntimeMs);
    },
  );

  it.each([0, -1, 999, 60_000.5, MAX_SUPPORTED_RUNTIME_MS + 1, Number.MAX_VALUE])(
    "rejects out-of-policy runtime %s ms at the API boundary",
    (maxRuntimeMs) => {
      expect(() => validateCreateSearchJobBody(createBodyWithRuntime(maxRuntimeMs))).toThrow();
    },
  );

  it("rejects an unsupported per-job currency cap instead of silently ignoring it", () => {
    const body = structuredClone(buildSearchPlanDraft({}).createBody) as Record<string, unknown>;
    (body.operatorPlan as Record<string, unknown>).maxCostUsd = 2;

    let thrown: unknown;
    try {
      validateCreateSearchJobBody(body);
    } catch (error) {
      thrown = error;
    }
    expect(thrown).toBeInstanceOf(StrategySearchApiValidationError);
    expect((thrown as StrategySearchApiValidationError).details)
      .toEqual(expect.arrayContaining([expect.stringContaining("maxCostUsd")]));
  });

  it("keeps the customer form aligned with the server's 24-hour runtime cap", () => {
    const form = buildSearchPlanDraft({}).formState;
    form.durationPreset = "custom";
    form.maxRuntimeMinutesOverride = "1440";
    expect(validateStrategySearchForm(form).some((error) => error.field === "maxRuntime")).toBe(false);

    form.maxRuntimeMinutesOverride = "1441";
    expect(validateStrategySearchForm(form).some((error) => error.field === "maxRuntime")).toBe(true);
  });
});
