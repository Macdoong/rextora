import { describe, expect, it } from "vitest";
import {
  buildWalkForwardProtocolRequest,
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../components/rextora/strategySearch/formDefaults";
import { validateStrategySearchForm } from "../components/rextora/strategySearch/formValidation";

function configuredHoldout() {
  return {
    ...createDefaultOperatorFormState(),
    periodPreset: "custom" as const,
    availableFromDate: "2025-01-01",
    availableToDate: "2025-01-31",
    heldOutValidationEnabled: true,
    heldOutFromDate: "2025-02-01",
    heldOutToDate: "2025-02-07",
  };
}

describe("customer opt-in for independent held-out validation", () => {
  it("keeps ordinary searches unchanged unless the user opts in", () => {
    const form = createDefaultOperatorFormState();
    const body = operatorFormToCreateBody(form);

    expect(form.heldOutValidationEnabled).toBe(false);
    expect(body.heldOutValidationWindow).toBeUndefined();
  });

  it("reserves a separate range without adding it to search scoring windows", () => {
    const form = configuredHoldout();
    const normalBody = operatorFormToCreateBody({
      ...form,
      heldOutValidationEnabled: false,
    });
    const body = operatorFormToCreateBody(form);

    expect(validateStrategySearchForm(form).filter((error) => error.field === "heldOutValidationWindow")).toEqual([]);
    expect(body.heldOutValidationWindow).toEqual({
      fromOpenTime: Date.parse("2025-02-01T00:00:00.000Z"),
      toOpenTime: Date.parse("2025-02-07T23:45:00.000Z"),
    });
    expect(body.evaluationWindows).toEqual(normalBody.evaluationWindows);
    expect(body.dataRef.availableTo).toBeGreaterThan(normalBody.dataRef.availableTo);
    expect(body.passPolicy).toEqual(normalBody.passPolicy);
  });

  it("allows two ordered, non-overlapping validation periods and serializes them separately", () => {
    const form = {
      ...configuredHoldout(),
      heldOutSecondPeriodEnabled: true,
      heldOutSecondFromDate: "2025-02-08",
      heldOutSecondToDate: "2025-02-14",
    };
    const body = operatorFormToCreateBody(form);
    expect(validateStrategySearchForm(form)).toEqual([]);
    expect(body.heldOutValidationWindow).toBeUndefined();
    expect(body.heldOutValidationWindows).toEqual([
      {
        fromOpenTime: Date.parse("2025-02-01T00:00:00.000Z"),
        toOpenTime: Date.parse("2025-02-07T23:45:00.000Z"),
      },
      {
        fromOpenTime: Date.parse("2025-02-08T00:00:00.000Z"),
        toOpenTime: Date.parse("2025-02-14T23:45:00.000Z"),
      },
    ]);
  });

  it("rejects a second period that overlaps the first or exceeds the combined candle cap", () => {
    const overlap = {
      ...configuredHoldout(),
      heldOutSecondPeriodEnabled: true,
      heldOutSecondFromDate: "2025-02-07",
      heldOutSecondToDate: "2025-02-14",
    };
    expect(validateStrategySearchForm(overlap).some(
      (error) => error.field === "heldOutValidationWindow" && error.message.includes("다음부터 시작"),
    )).toBe(true);

    const tooLarge = {
      ...configuredHoldout(),
      timeframe: "1m",
      heldOutValidationEnabled: true,
      heldOutFromDate: "2025-02-01",
      heldOutToDate: "2025-03-15",
      heldOutSecondPeriodEnabled: true,
      heldOutSecondFromDate: "2025-03-16",
      heldOutSecondToDate: "2025-05-01",
    };
    expect(validateStrategySearchForm(tooLarge).some(
      (error) => error.field === "heldOutValidationWindow" && error.message.includes("100,000"),
    )).toBe(true);
  });

  it("rejects an overlapping range and a range above the candle safety cap", () => {
    const overlapping = {
      ...configuredHoldout(),
      heldOutFromDate: "2025-01-31",
    };
    expect(validateStrategySearchForm(overlapping).some(
      (error) => error.field === "heldOutValidationWindow",
    )).toBe(true);

    const tooLarge = {
      ...configuredHoldout(),
      timeframe: "1m",
      heldOutFromDate: "2025-02-01",
      heldOutToDate: "2025-05-01",
    };
    expect(validateStrategySearchForm(tooLarge).some(
      (error) => error.field === "heldOutValidationWindow" && error.message.includes("100,000"),
    )).toBe(true);
  });

  it("keeps walk-forward opt-in bounded and builds two expanding folds from saved inputs", () => {
    const form = {
      ...configuredHoldout(),
      walkForwardEnabled: true,
      heldOutSecondFromDate: "2025-02-08",
      heldOutSecondToDate: "2025-02-14",
      maxExperimentsOverride: "75",
    };
    const regularBody = operatorFormToCreateBody({ ...form, walkForwardEnabled: false });
    const body = operatorFormToCreateBody(form);
    expect(validateStrategySearchForm(form)).toEqual([]);
    expect(body.evaluationWindows).toEqual(regularBody.evaluationWindows);
    expect(body.heldOutValidationWindows).toBeUndefined();
    expect(body.heldOutValidationWindow).toEqual({
      fromOpenTime: Date.parse("2025-02-01T00:00:00.000Z"),
      toOpenTime: Date.parse("2025-02-07T23:45:00.000Z"),
    });
    expect(body.operatorPlan?.candidateBudget).toBe(75);
    expect(body.operatorPlan?.maxExperiments).toBe(75);
    expect(body.dataRef.availableTo).toBeGreaterThanOrEqual(Date.parse("2025-02-14T23:45:00.000Z"));

    const protocol = buildWalkForwardProtocolRequest(form, "2025-03-01T00:00:00.000Z");
    expect(protocol).toMatchObject({
      rankingCompatibilityGroup: "safe_execution_price_v1",
      folds: [
        {
          id: "fold-1",
          training: {
            fromOpenTime: body.evaluationWindows[0]!.fromOpenTime,
            toOpenTime: Date.parse("2025-01-31T23:45:00.000Z"),
          },
          test: body.heldOutValidationWindow,
        },
        {
          id: "fold-2",
          training: {
            fromOpenTime: body.evaluationWindows[0]!.fromOpenTime,
            toOpenTime: Date.parse("2025-02-07T23:45:00.000Z"),
          },
          test: {
            fromOpenTime: Date.parse("2025-02-08T00:00:00.000Z"),
            toOpenTime: Date.parse("2025-02-14T23:45:00.000Z"),
          },
        },
      ],
      acceptance: {
        minimumTradesPerSymbolPerFold: Number(body.passPolicy.thresholds.minTradeCount),
        maximumDrawdown: body.passPolicy.thresholds.maxMdd,
      },
      executionBudget: { maxExperimentsPerFold: 75 },
    });
  });

  it("rejects walk-forward without frozen historical folds or authoritative acceptance thresholds", () => {
    const missingSecond = {
      ...configuredHoldout(),
      walkForwardEnabled: true,
      heldOutSecondFromDate: "",
      heldOutSecondToDate: "",
    };
    expect(validateStrategySearchForm(missingSecond).some((error) => error.field === "heldOutValidationWindow")).toBe(true);

    const noTradeThreshold = { ...missingSecond, heldOutSecondFromDate: "2025-02-08", heldOutSecondToDate: "2025-02-14", minTradeCount: "" };
    expect(validateStrategySearchForm(noTradeThreshold).some((error) => error.field === "minTradeCount")).toBe(true);

    const noDrawdownThreshold = { ...noTradeThreshold, minTradeCount: "10", maxMdd: "" };
    expect(validateStrategySearchForm(noDrawdownThreshold).some((error) => error.field === "maxMdd")).toBe(true);

    const nonHistorical = {
      ...noTradeThreshold,
      availableToDate: new Date().toISOString().slice(0, 10),
    };
    expect(validateStrategySearchForm(nonHistorical).some((error) => error.message.includes("확정된 과거"))).toBe(true);

    const overBudget = { ...noTradeThreshold, candidateBudgetOverride: "25001" };
    expect(validateStrategySearchForm(overBudget).some((error) => error.field === "candidateBudget")).toBe(true);
    const overRuntime = { ...noTradeThreshold, maxRuntimeMinutesOverride: "361" };
    expect(validateStrategySearchForm(overRuntime).some((error) => error.field === "maxRuntime")).toBe(true);
  });
});
