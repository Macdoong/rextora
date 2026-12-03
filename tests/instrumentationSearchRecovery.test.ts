import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { scheduleStaleSearchRecoveryRecheck } from "../instrumentation";
import {
  acquireJobExecutionOwnership,
  EXECUTION_OWNERSHIP_STALE_MS,
} from "../src/lib/rextora/strategySearch/jobExecutionOwnership";
import {
  createSearchJob,
  getSearchJob,
  markSearchJobRunning,
} from "../src/lib/rextora/strategySearch/jobStore";
import type { StrategySearchConfig } from "../src/lib/rextora/strategySearch/types";

const roots: string[] = [];

function disposableSearchRoot(): string {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-boot-recovery-"));
  roots.push(root);
  return root;
}

function config(): StrategySearchConfig {
  return {
    searchVersion: "1",
    strategyTemplateId: "boot-recovery-test",
    symbols: ["BTCUSDT"],
    timeframe: "15m",
    dataVersion: "binance-v1",
    seed: 1,
    generatorType: "random",
    maxIterations: 2,
    parameterRanges: [],
    evaluationWindows: [{ id: "full", label: "전체", fromOpenTime: 0, toOpenTime: 1 }],
    passCriteria: { minTradeCount: 1, requireAllWindowsPass: false },
    costStress: { enabled: false, multipliers: [] },
    jitter: { enabled: false, samples: 0, relativeAmplitude: 0 },
  };
}

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllEnvs();
  while (roots.length) {
    const root = roots.pop();
    if (root) fs.rmSync(root, { recursive: true, force: true });
  }
});

describe("production boot recovery after a fresh process-loss lease", () => {
  it("rechecks after the stale-owner window and marks the orphan interrupted without auto-resuming", async () => {
    const root = disposableSearchRoot();
    const strategySearchDir = path.join(root, "strategy-search");
    vi.stubEnv("NODE_ENV", "production");
    vi.stubEnv("REXTORA_DATA_DIR", root);
    vi.stubEnv("REXTORA_STRATEGY_SEARCH_DIR", strategySearchDir);
    vi.stubEnv("REXTORA_STRATEGIES_DIR", path.join(root, "strategies"));
    vi.stubEnv("REXTORA_PAPER_SESSIONS_DIR", path.join(root, "paper-sessions"));
    // A retry must not reset the configured per-boot auto-resume budget.
    vi.stubEnv("REXTORA_ORPHAN_AUTO_RESUME_LIMIT", "2");

    const initialNow = Date.now();
    vi.useFakeTimers({ now: initialNow });
    const job = createSearchJob(config(), { rootDir: strategySearchDir });
    markSearchJobRunning(job.id, { rootDir: strategySearchDir });
    acquireJobExecutionOwnership(job.id, "simulated-dead-process", { rootDir: strategySearchDir });

    const firstBootPass = await import("../src/lib/rextora/strategySearch/orphanJobRecovery");
    firstBootPass.recoverOrphanSearchJobs({ rootDir: strategySearchDir });
    expect(getSearchJob(job.id, { rootDir: strategySearchDir })?.status).toBe("running");

    // A dead worker's persisted heartbeat is initially fresh. The boot pass
    // must not steal it, but its scheduled recheck must run after expiry.
    scheduleStaleSearchRecoveryRecheck(() =>
      firstBootPass.recoverOrphanSearchJobs(
        { rootDir: strategySearchDir },
        { allowAutoResume: false },
      ),
    );
    await vi.advanceTimersByTimeAsync(EXECUTION_OWNERSHIP_STALE_MS + 2_000);

    expect(getSearchJob(job.id, { rootDir: strategySearchDir })?.status).toBe("interrupted");
  });
});
