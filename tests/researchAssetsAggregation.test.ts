import { describe, expect, it } from "vitest";
import {
  assetCountForLoadState,
  aggregateResearchProjectionCounts,
  formatAssetCount,
  knownAssetCount,
} from "../src/lib/rextora/researchAssetsAggregation";

describe("research asset aggregation", () => {
  it("preserves canonical evaluated, basic-pass, and recommendable counts", () => {
    const counts = aggregateResearchProjectionCounts([{
      status: "complete",
      evaluatedStrategies: 4816,
      stageBasicQualified: 1093,
      recommendationEligibleStrategies: 911,
    }], true);

    expect(counts.evaluated).toMatchObject({ state: "available", value: 4816 });
    expect(counts.basicPassed).toMatchObject({ state: "available", value: 1093 });
    expect(counts.recommendable).toMatchObject({ state: "available", value: 911 });
  });

  it("reports genuine zero only after a complete empty enumeration", () => {
    const counts = aggregateResearchProjectionCounts([], true);
    expect(counts.evaluated).toMatchObject({ state: "available", value: 0 });
    expect(formatAssetCount(counts.evaluated)).toBe("0");
  });

  it("distinguishes an uncounted partial scope from an unavailable source", () => {
    const partialScope = aggregateResearchProjectionCounts([{
      status: "complete",
      evaluatedStrategies: 4816,
      stageBasicQualified: 1093,
      recommendationEligibleStrategies: 911,
    }], false);
    const failedSource = aggregateResearchProjectionCounts(null, true);
    const partialProjection = aggregateResearchProjectionCounts([{
      status: "partial",
      evaluatedStrategies: 4816,
      stageBasicQualified: 1093,
      recommendationEligibleStrategies: 911,
    }], true);

    expect(partialScope.evaluated.state).toBe("uncounted");
    expect(partialProjection.basicPassed.state).toBe("uncounted");
    expect(failedSource.recommendable.state).toBe("unavailable");
    expect(formatAssetCount(partialScope.evaluated)).toBe("미집계");
    expect(formatAssetCount(failedSource.recommendable)).toBe("조회 불가");
  });

  it("keeps stored zero counts while marking missing cache values unavailable", () => {
    expect(knownAssetCount(0, "snapshot")).toMatchObject({ state: "available", value: 0 });
    expect(knownAssetCount(null, "snapshot").state).toBe("unavailable");
    expect(assetCountForLoadState(null, "loading", "cache").state).toBe("uncounted");
    expect(assetCountForLoadState(null, "success", "cache").state).toBe("unavailable");
    expect(assetCountForLoadState(0, "success", "cache")).toMatchObject({ state: "available", value: 0 });
  });
});
