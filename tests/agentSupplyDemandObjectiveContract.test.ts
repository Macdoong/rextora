import { describe, expect, it } from "vitest";
import { extractExplicitSearchSpaceIds } from "../src/lib/rextora/agent/searchPlanDraft";

describe("supply-and-demand objective family extraction", () => {
  it.each([
    "supply and demand",
    "supply-and-demand",
    "supply & demand",
    "supply/demand",
    "supply_demand",
    "공급 및 수요",
  ])("preserves the explicitly named family in %s", (phrase) => {
    expect(extractExplicitSearchSpaceIds(`BTCUSDT 15m ${phrase} retest`)).toContain("supply_demand");
  });
});
