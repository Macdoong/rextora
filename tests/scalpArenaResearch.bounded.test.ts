import path from "node:path";
import { describe, expect, it } from "vitest";
import { runStep10 } from "../src/lib/rextora/scalpArenaResearch/runBounded";

const enabled = process.env.REXTORA_RESEARCH_SMOKE === "1";

describe.skipIf(!enabled)("bounded scalp arena research smoke", () => {
  it("imports one BTC day and records two minutes of public data", async () => {
    const report = await runStep10({
      repoRoot: path.resolve(__dirname, ".."),
      researchRoot: path.resolve(__dirname, "../data/rextora/scalp-arena-research"),
    });
    expect(report.holdoutAccessed).toBe(false);
    expect(report.realOrders).toBe(0);
    expect(report.paidOpenAiCalls).toBe(0);
    expect(report.baseline.markersMissing).toEqual([]);
    expect(report.historical.downloadedBytes).toBeLessThanOrEqual(256 * 1024 * 1024);
    expect(report.live.durationMs).toBeGreaterThanOrEqual(120_000);
    expect(report.live.bytes).toBeLessThanOrEqual(100 * 1024 * 1024);
  }, 300_000);
});
