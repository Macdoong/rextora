import { describe, expect, it } from "vitest";
import { selectResultsReviewFrontier } from "@/src/lib/rextora/results/resultsReviewSelection";

describe("Results review fallback selection", () => {
  it("selects a sole evidence-eligible non-dominated candidate for user review", () => {
    expect(selectResultsReviewFrontier([
      { id: "strategy-a", totalReturn: 0.12, mdd: -0.08 },
    ])).toEqual({
      kind: "RECOMMEND_FOR_USER_REVIEW",
      candidateIds: ["strategy-a"],
      selectedId: "strategy-a",
    });
  });

  it("keeps competing return/drawdown trade-offs as options without a winner", () => {
    expect(selectResultsReviewFrontier([
      { id: "higher-return", totalReturn: 0.2, mdd: -0.15 },
      { id: "lower-drawdown", totalReturn: 0.1, mdd: -0.05 },
    ])).toEqual({
      kind: "COMPARE_OPTIONS",
      candidateIds: ["higher-return", "lower-drawdown"],
      selectedId: null,
    });
  });

  it("excludes dominated candidates and fails closed when stored metrics are unavailable", () => {
    expect(selectResultsReviewFrontier([
      { id: "dominant", totalReturn: 0.2, mdd: -0.05 },
      { id: "dominated", totalReturn: 0.1, mdd: -0.08 },
    ]).candidateIds).toEqual(["dominant"]);

    expect(selectResultsReviewFrontier([
      { id: "missing-mdd", totalReturn: 0.1, mdd: null },
    ])).toEqual({
      kind: "NO_RECOMMENDATION",
      candidateIds: [],
      selectedId: null,
    });
  });

  it("keeps exact metric ties as options instead of inventing a tie-break", () => {
    expect(selectResultsReviewFrontier([
      { id: "tie-a", totalReturn: 0.1, mdd: -0.05 },
      { id: "tie-b", totalReturn: 0.1, mdd: 0.05 },
    ])).toEqual({
      kind: "COMPARE_OPTIONS",
      candidateIds: ["tie-a", "tie-b"],
      selectedId: null,
    });
  });
});
