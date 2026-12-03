import path from "node:path";
import { describe, expect, it } from "vitest";
import { runStep12 } from "../src/lib/rextora/scalpArenaResearch/runStep12";

const enabled = process.env.REXTORA_STEP12_SMOKE === "1";

describe("scalp arena research step 12 bounded collection", () => {
  it.skipIf(!enabled)("records two minutes and checks live replay parity", async () => {
    const result = await runStep12({
      repoRoot: process.cwd(),
      researchRoot: path.resolve(__dirname, "../data/rextora/scalp-arena-research"),
      durationMs: 120_000,
      maxStoredBytes: 150 * 1024 * 1024,
      minFreeBytes: 20 * 1024 * 1024 * 1024,
    });
    expect(result.reportPath).toContain("step12-report.json");
    expect(result.parityPass).toBe(true);
  }, 600_000);
});
