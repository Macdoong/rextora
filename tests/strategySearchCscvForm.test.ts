import { describe, expect, it } from "vitest";
import {
  buildSearchEvaluationWindows,
  createDefaultOperatorFormState,
  operatorFormToCreateBody,
} from "../components/rextora/strategySearch/formDefaults";
import { validateStrategySearchForm } from "../components/rextora/strategySearch/formValidation";
import { validateCreateSearchJobBody } from "../src/lib/rextora/strategySearch/jobApiValidation";

const interval = 15 * 60_000;

describe("explicit CSCV Search partition configuration", () => {
  it("keeps the default request contract as one full window", () => {
    const form = {
      ...createDefaultOperatorFormState(),
      periodPreset: "custom" as const,
      availableFromDate: "2024-01-01",
      availableToDate: "2024-01-02",
    };
    expect(operatorFormToCreateBody(form).evaluationWindows).toHaveLength(1);
    expect(operatorFormToCreateBody(form).evaluationWindows[0]?.id).toBe("full");
  });

  it("splits the complete candle range into contiguous, non-overlapping required partitions", () => {
    const start = Date.UTC(2024, 0, 1);
    const totalBars = 1_000;
    const result = buildSearchEvaluationWindows({
      fromOpenTime: start,
      toOpenTime: start + (totalBars - 1) * interval,
      intervalMs: interval,
      partitionCount: 6,
    });
    expect(result).toHaveLength(6);
    expect(result[0]?.fromOpenTime).toBe(start);
    expect(result.at(-1)?.toOpenTime).toBe(start + (totalBars - 1) * interval);
    expect(result.every((window) => window.requiredForPass)).toBe(true);
    for (let index = 1; index < result.length; index += 1) {
      expect(result[index]?.fromOpenTime).toBe(result[index - 1]!.toOpenTime + interval);
    }
    const lengths = result.map((window) => (window.toOpenTime - window.fromOpenTime) / interval + 1);
    expect(Math.max(...lengths) - Math.min(...lengths)).toBeLessThanOrEqual(1);
  });

  it("submits configured windows only for explicit single-space manual searches", () => {
    const form = {
      ...createDefaultOperatorFormState(),
      periodPreset: "custom" as const,
      availableFromDate: "2024-01-01",
      availableToDate: "2024-01-31",
      cscvPartitionCount: "4" as const,
      patternConfigLevel: "expert" as const,
      autoStrategyCombo: false,
      selectedSpaceIds: ["ema_core"],
    };
    expect(validateStrategySearchForm(form).some((error) => error.field === "cscvPartitionCount")).toBe(false);
    const windows = operatorFormToCreateBody(form).evaluationWindows;
    expect(windows).toHaveLength(4);
    expect(windows.map((window) => window.id)).toEqual([
      "cscv-1", "cscv-2", "cscv-3", "cscv-4",
    ]);
    expect(validateCreateSearchJobBody(operatorFormToCreateBody(form)).config.evaluationWindows).toEqual(windows);
  });

  it("blocks automatic multi-space search when CSCV partitions are requested", () => {
    const form = {
      ...createDefaultOperatorFormState(),
      cscvPartitionCount: "4" as const,
    };
    expect(validateStrategySearchForm(form).some((error) => error.field === "cscvPartitionCount")).toBe(true);
  });
});
