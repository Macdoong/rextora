import { renderToStaticMarkup } from "react-dom/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({ source: "mock", stale: false, ranking: "seed-fallback" }));
vi.mock("../src/lib/rextora/marketDataStore", () => ({
  getMarketDataSource: () => state.source,
  isMarketDataStale: () => state.stale,
}));
vi.mock("../src/lib/rextora/aiRanker", () => ({
  getTopCandidates: () => [{ symbol: "SOLUSDT", direction: "롱", expectedProfitPct: 1.85 }],
  getCandidateSnapshotMeta: () => ({ source: state.ranking }),
}));
import CostAnalysisPage from "../app/cost-analysis/page";

describe("cost analysis evidence presentation", () => {
  beforeEach(() => { state.source = "mock"; state.stale = false; state.ranking = "seed-fallback"; });
  it("does not show seed candidates or example financial metrics as current evidence", () => {
    const html = renderToStaticMarkup(<CostAnalysisPage />);
    expect(html).toContain("현재 시세 기반 후보를 확인할 수 없어");
    expect(html).not.toContain("SOLUSDT");
    expect(html).not.toContain("최종 기대값");
  });
  it("also rejects a fallback ranking or stale market even if the source was real", () => {
    state.source = "real";
    expect(renderToStaticMarkup(<CostAnalysisPage />)).not.toContain("SOLUSDT");
    state.ranking = "market-ranked";
    state.stale = true;
    expect(renderToStaticMarkup(<CostAnalysisPage />)).not.toContain("SOLUSDT");
  });
  it("retains the existing cost presentation for a verified market ranking", () => {
    state.source = "real"; state.ranking = "market-ranked";
    expect(renderToStaticMarkup(<CostAnalysisPage />)).toContain("SOLUSDT");
  });
});
