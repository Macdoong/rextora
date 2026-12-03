import { describe, expect, it } from "vitest";
import { buildSearchPlanDraft } from "@/src/lib/rextora/agent/searchPlanDraft";
import { validateCreateSearchJobBody } from "@/src/lib/rextora/strategySearch/jobApiValidation";
import { SEARCH_DEPTH_PROFILES } from "@/src/lib/rextora/strategySearch/operatorProfiles";
import { MAX_RESEARCH_EXPERIMENTS } from "@/src/lib/rextora/researchExecutionBudget";

function bodyWithoutRuntimeLimit(
  depthProfile: keyof typeof SEARCH_DEPTH_PROFILES,
  fieldState: "null" | "omitted" = "null",
) {
  const body = structuredClone(buildSearchPlanDraft({}).createBody) as Record<string, unknown>;
  const operatorPlan = body.operatorPlan as Record<string, unknown>;
  operatorPlan.depthProfile = depthProfile;
  if (fieldState === "null") operatorPlan.maxRuntimeMs = null;
  else delete operatorPlan.maxRuntimeMs;
  return body;
}

describe("bounded Search API execution defaults", () => {
  it("applies the authoritative hard experiment ceiling when maxExperiments is null or omitted", () => {
    for (const fieldState of ["null", "omitted"] as const) {
      const body = structuredClone(buildSearchPlanDraft({}).createBody) as Record<string, unknown>;
      const operatorPlan = body.operatorPlan as Record<string, unknown>;
      if (fieldState === "null") operatorPlan.maxExperiments = null;
      else delete operatorPlan.maxExperiments;

      const validated = validateCreateSearchJobBody(body);
      expect(validated.operatorPlan?.maxExperiments).toBe(MAX_RESEARCH_EXPERIMENTS);
    }
  });

  it.each(Object.entries(SEARCH_DEPTH_PROFILES))(
    "applies the selected %s runtime cap when the client sends null or omits one",
    (depthProfile, profile) => {
      const depth = depthProfile as keyof typeof SEARCH_DEPTH_PROFILES;
      for (const fieldState of ["null", "omitted"] as const) {
        const validated = validateCreateSearchJobBody(bodyWithoutRuntimeLimit(depth, fieldState));
        expect(validated.operatorPlan?.maxRuntimeMs).toBe(profile.maxRuntimeMs);
      }
    },
  );

  it("preserves an explicit bounded runtime selected by the client", () => {
    const body = bodyWithoutRuntimeLimit("fast");
    (body.operatorPlan as Record<string, unknown>).maxRuntimeMs = 5 * 60 * 1_000;
    expect(validateCreateSearchJobBody(body).operatorPlan?.maxRuntimeMs).toBe(5 * 60 * 1_000);
  });

  it("rejects the unimplemented genetic generator instead of silently accepting it", () => {
    const body = bodyWithoutRuntimeLimit("fast");
    body.generatorType = "genetic";
    let validationError: unknown;
    try {
      validateCreateSearchJobBody(body);
    } catch (error) {
      validationError = error;
    }
    expect(validationError).toMatchObject({
      details: expect.arrayContaining([
        expect.stringMatching(/genetic.*not implemented/i),
      ]),
    });
  });
});
