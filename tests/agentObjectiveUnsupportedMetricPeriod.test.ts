import { describe, expect, it } from "vitest";
import { buildSearchPlanDraft } from "../src/lib/rextora/agent/searchPlanDraft";

describe("research objective period-specific metrics", () => {
  it.each([
    "최소 월간 수익률 5% 이상으로 조사해 주세요.",
    "weekly return must be at least 5%.",
  ])("does not reinterpret a period return bound as total return: %s", (objective) => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: objective,
    });

    expect(draft.interpretedConstraints).not.toContainEqual(
      expect.objectContaining({ key: "minTotalReturn", value: "5" }),
    );
    expect(draft.unresolvedConstraintTerms).toContain("기간별 수익률 조건");
    expect(draft.validationOk).toBe(false);
    expect(draft.proposedAction.riskLevel).toBe("blocked");
  });

  it("preserves an independently supported total-return bound in the same objective", () => {
    const draft = buildSearchPlanDraft({
      requestedSymbol: "BTCUSDT",
      requestedTimeframe: "15m",
      researchObjectiveKo: "monthly return must be at least 5% and total return at least 8%.",
    });

    expect(draft.interpretedConstraints).toContainEqual(
      expect.objectContaining({ key: "minTotalReturn", value: "8" }),
    );
    expect(draft.interpretedConstraints).not.toContainEqual(
      expect.objectContaining({ key: "minTotalReturn", value: "5" }),
    );
    expect(draft.unresolvedConstraintTerms).toContain("기간별 수익률 조건");
    expect(draft.validationOk).toBe(false);
  });
});
