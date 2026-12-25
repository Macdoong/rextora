import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { evaluatePaperRuntimeRecovery } from "../src/lib/rextora/paper/paperRuntimeRecovery";
import { runBacktestExecutionJobWorkerTick } from "../src/lib/rextora/backtest/backtestExecutionJobWorker";
import { createBacktestExecutionJob } from "../src/lib/rextora/backtest/backtestExecutionJobStore";

const ROOT = path.resolve(__dirname, "..");

describe("RELEASE-01-I UI Defect Fixes & Worker/Recovery Acceptance", () => {
  it("1. StrategySearchV5Workbench never interpolates null totalJobs directly or fabricates 0", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "components/rextora/strategySearch/v5/StrategySearchV5Workbench.tsx"),
      "utf8",
    );
    expect(src).toContain("storageSummary.totalJobs != null");
    expect(src).toContain('저장소: 미집계');
    expect(src).not.toContain("`저장소: ${storageSummary.totalJobs}개 작업");
  });

  it("2. StrategySearchV5Overlays types nullable storage counters accurately without raw null labels", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "components/rextora/strategySearch/v5/StrategySearchV5Overlays.tsx"),
      "utf8",
    );
    expect(src).toContain("totalJobs: number | null;");
    expect(src).toContain("activeJobs: number | null;");
    expect(src).toContain("archivedJobs: number | null;");
    expect(src).toContain("rawTrialRetentionPolicy: string | null;");
    expect(src).not.toContain("미집계 (null)");
    expect(src).not.toContain("확인 불가 (null)");
  });

  it("3. BacktestReviewWorkbench avoids duplicate '전체 심볼' caption next to the '전체 심볼' button", () => {
    const src = fs.readFileSync(
      path.join(ROOT, "components/rextora/backtest/BacktestReviewWorkbench.tsx"),
      "utf8",
    );
    expect(src).toContain('data-testid="backtest-run-filter-all"');
    expect(src).toContain("모든 심볼 기록 표시");
    expect(src).not.toContain(': "전체 심볼"}');
  });

  it("4. evaluatePaperRuntimeRecovery skips stopped sessions (matching production log) and resumes eligible active sessions", () => {
    const stoppedSession = {
      id: "paper_stopped_1",
      strategyId: "strat_1",
      strategyHash: "a".repeat(64),
      ownerUserId: "usr_1",
      status: "stopped" as const,
    };
    const stoppedDecision = evaluatePaperRuntimeRecovery(undefined, {
      listSessions: () => [stoppedSession as never],
      getCurrent: () => stoppedSession as never,
      getExecutable: () => null,
      getSettings: () => ({ trading: { liveTradingEnabled: false, allowLiveTrading: false } }),
      getBootMode: () => "PAPER",
      isRuntimeActive: () => false,
    });
    expect(stoppedDecision).toEqual({
      action: "skipped",
      reason: "stopped",
      sessionId: "paper_stopped_1",
      strategyId: "strat_1",
    });

    const activeSession = {
      ...stoppedSession,
      id: "paper_active_1",
      status: "active" as const,
    };
    const activeDecision = evaluatePaperRuntimeRecovery(undefined, {
      listSessions: () => [activeSession as never],
      getCurrent: () => activeSession as never,
      getExecutable: () => activeSession as never,
      getStrategy: () => ({
        id: "strat_1",
        ownerUserId: "usr_1",
        locked: false,
        strategyHash: "a".repeat(64),
      }),
      getSettings: () => ({ trading: { liveTradingEnabled: false, allowLiveTrading: false } }),
      getBootMode: () => "PAPER",
      isRuntimeActive: () => false,
    });
    expect(activeDecision).toEqual({
      action: "resumed",
      reason: "active",
      sessionId: "paper_active_1",
      strategyId: "strat_1",
    });
  });

  it("5. runBacktestExecutionJobWorkerTick picks up a queued job and skips ALREADY_RUNNING duplicates cleanly", async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "rx-rel01i-worker-"));
    const prevDir = process.env.REXTORA_DATA_DIR;
    const prevIso = process.env.REXTORA_ISOLATED_RUNTIME;
    process.env.REXTORA_DATA_DIR = tmp;
    process.env.REXTORA_ISOLATED_RUNTIME = "1";
    try {
      const created = createBacktestExecutionJob({
        ownerUserId: "usr_rel01i_worker",
        idempotencyKey: "rel01i-worker-test-key-001",
        strategyHash: "a".repeat(64),
        config: {
          strategyId: "strat_worker_1",
          symbols: ["BTCUSDT"],
          timeframe: "1h",
          fromOpenTime: Date.parse("2026-11-01T00:00:00.000Z"),
          toOpenTime: Date.parse("2026-11-10T00:00:00.000Z"),
          initialCapital: 10000,
          feeBps: 4,
          slippageBps: 2,
          costStressMultipliers: [1],
          leverage: 1,
          dataMode: "binance",
        } as never,
      });

      const skipExec = vi.fn().mockRejectedValue(
        Object.assign(new Error("already running"), { code: "ALREADY_RUNNING" }),
      );
      const skipped = await runBacktestExecutionJobWorkerTick({ maxJobs: 1, execute: skipExec });
      expect(skipped.scanned).toBe(1);
      expect(skipped.skipped).toEqual([created.job.id]);
      expect(skipped.completed).toEqual([]);
      expect(skipped.failed).toEqual([]);

      const okExec = vi.fn().mockResolvedValue({ job: created.job });
      const completed = await runBacktestExecutionJobWorkerTick({ maxJobs: 1, execute: okExec });
      expect(completed.scanned).toBe(1);
      expect(completed.completed).toEqual([created.job.id]);
      expect(completed.failed).toEqual([]);
      expect(okExec).toHaveBeenCalledWith(created.job.id, "usr_rel01i_worker");
    } finally {
      if (prevDir === undefined) delete process.env.REXTORA_DATA_DIR;
      else process.env.REXTORA_DATA_DIR = prevDir;
      if (prevIso === undefined) delete process.env.REXTORA_ISOLATED_RUNTIME;
      else process.env.REXTORA_ISOLATED_RUNTIME = prevIso;
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

afterEach(() => {
  vi.restoreAllMocks();
});
