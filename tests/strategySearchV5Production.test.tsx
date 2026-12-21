/** @vitest-environment jsdom */
import { cleanup, render, screen } from "@testing-library/react";
import fs from "node:fs";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  V5_TIMEFRAMES,
  classifyFamilyBucket,
  deriveAuthoritativeLifecycle,
  extractRealScatterPoints,
  extractRealThroughputSeries,
} from "@/components/rextora/strategySearch/v5/v5Constants";
import { StrategySearchV5Terminal } from "@/components/rextora/strategySearch/v5/StrategySearchV5Terminal";
import type { StrategySearchJobDetail, StrategySearchTrialRow } from "@/components/rextora/strategySearch/types";

describe("Strategy Search V5 production integration", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("supports strictly the 5 server timeframes and never includes 4h", () => {
    expect(V5_TIMEFRAMES.map((t) => t.id)).toEqual(["1m", "3m", "5m", "15m", "1h"]);
    expect(V5_TIMEFRAMES.map((t) => t.id)).not.toContain("4h");
    expect(V5_TIMEFRAMES.find((t) => t.id === "15m")?.perDay).toBe(96);
    expect(V5_TIMEFRAMES.find((t) => t.id === "1h")?.perDay).toBe(24);
  });

  it("keeps SAFE and PATTERN family buckets separated and derives real scatter points", () => {
    expect(classifyFamilyBucket("ema_core")).toBe("safe");
    expect(classifyFamilyBucket("safe_execution_price_v1")).toBe("safe");
    expect(classifyFamilyBucket("order_block")).toBe("pattern_canonical");
    expect(classifyFamilyBucket("event_sequence_execution_price_v1")).toBe("pattern_canonical");

    const fakeDetail = {
      id: "job-1",
      status: "running",
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
      startedAt: new Date().toISOString(),
      finishedAt: null,
      analysisStartUtc: null,
      analysisEndUtc: null,
      maxIterations: 100,
      completedIterations: 2,
      nextIteration: 3,
      progressRatio: 0.1,
      statistics: null,
      bestScore: null,
      bestCandidateHash: null,
      bestPassedCandidateHash: null,
      failureMessage: null,
      executionActive: true,
      searchVersion: "1",
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      seed: 42,
      recentActivityEvents: [
        {
          type: "candidate_gate_passed",
          at: "2026-12-17T00:00:00Z",
          familyLabel: "EMA 추세",
          evaluatedCount: 1,
          metrics: { netReturn: 0.12, mdd: -0.08, tradeCount: 40 },
        },
        {
          type: "candidate_rejected",
          at: "2026-12-17T00:00:02Z",
          familyLabel: "오더블럭",
          evaluatedCount: 2,
          reasonCodes: ["MAX_MDD"],
          metrics: { netReturn: -0.03, mdd: -0.32, tradeCount: 12 },
        },
      ],
      config: {
        searchVersion: "1",
        strategyTemplateId: "test",
        symbols: ["BTCUSDT"],
        timeframe: "15m",
        dataVersion: "binance-v1",
        seed: 42,
        generatorType: "random",
        maxIterations: 100,
        parameterRangeKeys: [],
        evaluationWindowIds: [],
      },
      checkpoint: {
        completedIterations: 2,
        nextIteration: 3,
        bestCandidate: null,
        bestPassedCandidate: null,
        updatedAt: "2026-12-17T00:00:02Z",
        hasRunnerPayload: true,
      },
    } as unknown as StrategySearchJobDetail;

    const pts = extractRealScatterPoints(fakeDetail, null);
    expect(pts).toHaveLength(2);
    expect(pts.find((p) => p.fam === "safe")?.pass).toBe(true);
    expect(pts.find((p) => p.fam === "pattern_canonical")?.pass).toBe(false);
  });

  it("derives authoritative 6-stage lifecycle without split-brain states", () => {
    const pausedJob = {
      status: "paused",
      evaluatedCount: 12,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      executionActive: false,
    } as unknown as StrategySearchJobDetail;
    const lifecyclePaused = deriveAuthoritativeLifecycle(pausedJob, null);
    expect(lifecyclePaused.coreState).toBe("paused");
    expect(lifecyclePaused.activeStage).toBe(2);

    const noRecJob = {
      status: "completed",
      qualifiedCount: 0,
      evaluatedCount: 20,
      symbols: ["BTCUSDT"],
      timeframe: "15m",
      executionActive: false,
    } as unknown as StrategySearchJobDetail;
    const lifecycleDone = deriveAuthoritativeLifecycle(noRecJob, null);
    expect(lifecycleDone.coreState).toBe("completed");
    expect(lifecycleDone.activeStage).toBe(5);
    expect(lifecycleDone.statusTone).toBe("amber");
  });

  it("uses stable classification IDs and will not splice tail pass counts into cumulative totals", () => {
    const at = "2026-12-17T00:00:02Z";
    const metrics = { netReturn: 0.012, mdd: -0.008 };
    const base = {
      status: "running", executionActive: true, updatedAt: at, evaluatedCount: 100, gatePassedCount: 60,
      recentActivityEvents: [
        { type: "candidate_gate_passed", at, evaluatedCount: 96, metrics },
        { type: "candidate_evaluated", at, evaluatedCount: 99, metrics },
        { type: "candidate_rejected", at, evaluatedCount: 99, metrics },
        { type: "candidate_evaluated", at, evaluatedCount: 100, metrics },
        { type: "candidate_gate_passed", at, evaluatedCount: 100, metrics },
      ],
    } as unknown as StrategySearchJobDetail;
    expect(extractRealThroughputSeries(base).map(({ evaluated, passed }) => [evaluated, passed]))
      .toEqual([[96, null], [99, 59], [100, 60]]);
    expect(extractRealScatterPoints(base, null).map((point) => point.id))
      .toEqual(["decision-96", "decision-99", "decision-100"]);
    expect(extractRealScatterPoints({ ...base, recentActivityEvents: base.recentActivityEvents?.slice(2) }, null)
      .map((point) => point.id)).toEqual(["decision-99", "decision-100"]);
  });

  it("renders calm NO_RECOMMENDATION view when completed with zero passed candidates", () => {
    vi.stubGlobal("matchMedia", () => ({ matches: true, addEventListener: () => {}, removeEventListener: () => {} }));
    vi.stubGlobal("ResizeObserver", class { observe() {} disconnect() {} });
    vi.stubGlobal("requestAnimationFrame", () => 1);
    vi.stubGlobal("cancelAnimationFrame", () => {});
    const job = {
      id: "job-norec",
      status: "completed",
      completionReason: "MAX_CANDIDATE_BUDGET",
      createdAt: "2026-12-17T00:00:00Z",
      updatedAt: "2026-12-17T00:05:00Z",
      startedAt: "2026-12-17T00:00:01Z",
      finishedAt: "2026-12-17T00:05:00Z",
      analysisStartUtc: null,
      analysisEndUtc: null,
      maxIterations: 50,
      completedIterations: 50,
      nextIteration: 51,
      progressRatio: 1,
      evaluatedCount: 50,
      gatePassedCount: 0,
      rejectedCount: 50,
      qualifiedCount: 0,
      statistics: null,
      bestScore: null,
      bestCandidateHash: null,
      bestPassedCandidateHash: null,
      failureMessage: null,
      executionActive: false,
      searchVersion: "1",
      symbols: ["SOLUSDT"],
      timeframe: "5m",
      seed: 42,
      config: {
        searchVersion: "1",
        strategyTemplateId: "norec",
        symbols: ["SOLUSDT"],
        timeframe: "5m",
        dataVersion: "binance-v1",
        seed: 42,
        generatorType: "random",
        maxIterations: 50,
        parameterRangeKeys: [],
        evaluationWindowIds: [],
      },
      checkpoint: {
        completedIterations: 50,
        nextIteration: 51,
        bestCandidate: null,
        bestPassedCandidate: null,
        updatedAt: "2026-12-17T00:05:00Z",
        hasRunnerPayload: false,
      },
    } as unknown as StrategySearchJobDetail;

    const trials: StrategySearchTrialRow[] = [];
    render(
      <StrategySearchV5Terminal
        detail={job}
        detailLoading={false}
        jobMissing={false}
        missingJobId={null}
        trials={{ jobId: "job-norec", total: 0, limit: 200, offset: 0, trials }}
        resultsSummary={null}
        heldOutState={null}
        canRunResearch={true}
        actionPending={false}
        selectedScatterPointId={null}
        onSelectScatterPointId={() => {}}
        onRunAction={() => {}}
        onOpenCandidateModal={() => {}}
        onRequestPrint={() => {}}
        onOpenBuilderForNew={() => {}}
        onOpenBuilderWithCurrent={() => {}}
        onRunHoldout={() => {}}
        onSelectNewestJob={() => {}}
        onRetryMissingJob={() => {}}
      />,
    );
    expect(screen.getByTestId("ss-v5-no-recommendation")).toBeTruthy();
  });

  it("removes prototype-only demo controls from production files and preserves reduced-motion rules", () => {
    const dir = path.join(process.cwd(), "components/rextora/strategySearch/v5");
    const files = fs.readdirSync(dir);
    for (const f of files) {
      const text = fs.readFileSync(path.join(dir, f), "utf8");
      expect(text).not.toContain("DETERMINISTIC_REPLAY_QUEUE");
      expect(text).not.toContain("togglePermissionMode");
      expect(text).not.toContain("reviewPanel");
    }
    const css = fs.readFileSync(path.join(dir, "strategy-search-v5.css"), "utf8");
    expect(css).toContain("prefers-reduced-motion: reduce");
  });
});
