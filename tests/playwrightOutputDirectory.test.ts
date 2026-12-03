import path from "node:path";
import { describe, expect, it } from "vitest";
import { createPlaywrightRunId, createPlaywrightRunOutputDir } from "./e2e/playwrightOutputDirectory";

describe("Playwright run output directory", () => {
  it("reuses an explicit run ID so config reloads in workers share one path", () => {
    const runId = createPlaywrightRunId("run-shared-123");
    const reloadedRunId = createPlaywrightRunId(runId);

    expect(reloadedRunId).toBe(runId);
    expect(createPlaywrightRunOutputDir("tmp/playwright", runId))
      .toBe(createPlaywrightRunOutputDir("tmp/playwright", reloadedRunId));
  });

  it("isolates each invocation beneath the configured output root", () => {
    const root = path.join("tmp", "playwright evidence");
    const first = createPlaywrightRunOutputDir(root, "run-one");
    const second = createPlaywrightRunOutputDir(root, "run-two");

    expect(first).not.toBe(second);
    expect(path.dirname(first)).toBe(path.resolve(root));
    expect(path.dirname(second)).toBe(path.resolve(root));
    expect(path.basename(first)).toBe("run-run-one");
  });

  it("generates a fresh directory name when the caller does not provide a run ID", () => {
    const root = path.join("tmp", "playwright evidence");

    expect(createPlaywrightRunId()).not.toBe(createPlaywrightRunId());
  });

  it("rejects run identifiers that could escape the output root", () => {
    expect(() => createPlaywrightRunId("../test-results"))
      .toThrow("invalid_playwright_run_id");
    expect(() => createPlaywrightRunOutputDir("tmp/playwright", "../test-results"))
      .toThrow("invalid_playwright_run_id");
  });
});
