import crypto from "node:crypto";
import path from "node:path";

const SAFE_RUN_ID = /^[A-Za-z0-9-]+$/;

/** Resolve one run ID and pass it through the environment to Playwright workers. */
export function createPlaywrightRunId(configuredRunId?: string): string {
  const runId = configuredRunId?.trim() || crypto.randomUUID();
  if (!SAFE_RUN_ID.test(runId)) {
    throw new Error("invalid_playwright_run_id");
  }
  return runId;
}

/**
 * Give every Playwright invocation its own output directory. Playwright clears
 * outputDir before a run, so reusing a shared directory can erase retained
 * evidence from an earlier run.
 */
export function createPlaywrightRunOutputDir(
  outputRoot: string,
  runId: string = crypto.randomUUID(),
): string {
  if (!SAFE_RUN_ID.test(runId)) {
    throw new Error("invalid_playwright_run_id");
  }

  return path.join(path.resolve(outputRoot), `run-${runId}`);
}
