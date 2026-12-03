import path from "node:path";
import { describe, expect, it } from "vitest";
import { runStep11 } from "../src/lib/rextora/scalpArenaResearch/runStep11";

const enabled = process.env.REXTORA_STEP11_SMOKE === "1";

describe.skipIf(!enabled)("step 11 bounded market collection", () => {
  it("records compressed public data and evaluates only the development segment", async () => {
    const report = await runStep11({
      repoRoot: path.resolve(__dirname, ".."),
      researchRoot: path.resolve(__dirname, "../data/rextora/scalp-arena-research"),
    });
    expect(report.holdoutAccessed).toBe(false);
    expect(report.holdoutEvaluationRejected).toBe(true);
    expect(report.realOrders).toBe(0);
    expect(report.testnetOrders).toBe(0);
    expect(report.paidOpenAiCalls).toBe(0);
    expect(report.profitabilityClaim).toBe(false);
    expect(report.baseline.markersMissing).toEqual([]);
    expect(report.collection.storedBytes).toBeLessThanOrEqual(3 * 1024 * 1024 * 1024);
    expect(report.collection.durationMs).toBeLessThanOrEqual(31 * 60 * 1000);
    expect(report.step10.classification).toBe("exploratory");
  }, 45 * 60 * 1000);
});
