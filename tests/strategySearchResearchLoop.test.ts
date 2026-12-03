import { describe, expect, it } from "vitest";
import {
  analyzeCandidateWeaknesses,
  resolveWeaknessAnalysisTrial,
  snapshotFromTrial,
} from "../src/lib/rextora/strategySearch/weaknessAnalysis";
import { applySearchSpaceMutation } from "../src/lib/rextora/strategySearch/searchSpaceMutation";
import { createEmptySearchPlan } from "../src/lib/rextora/strategySearch/searchPlan";
import { buildTradeEventTrace } from "../src/lib/rextora/backtest/tradeEventTrace";
import { buildPaperFeedback } from "../src/lib/rextora/strategySearch/paperFeedback";
import {
  LIFECYCLE_NAVIGATION_ITEMS,
  SIDEBAR_NAV_ITEMS,
} from "@/components/rextora/shell/navigationModel";
import { getLifecycleStageForRoute } from "@/components/rextora/shell/routeLifecycle";
import fs from "node:fs";
import path from "node:path";
import { makePersistedJitterIdentity } from "./helpers/persistedJitterIdentity";

describe("continuous research defaults", () => {
  it("new plans do not hard-stop on first qualified by default", () => {
    const plan = createEmptySearchPlan({
      searchName: "deadline-run",
      depthProfile: "fast",
      qualificationProfile: "balanced",
      qualifiedTarget: 1,
      candidateBudget: 100,
      stageBatchSize: 10,
      maxRuntimeMs: 60_000,
      spaces: [{ id: "ema_core", labelKo: "EMA" }],
    });
    expect(plan.stopWhenQualifiedTarget).toBe(false);
    expect(plan.qualifiedTarget).toBe(1);
  });

  it("explicit stopWhenQualifiedTarget remains available as hard stop", () => {
    const plan = createEmptySearchPlan({
      searchName: "hard-stop",
      depthProfile: "fast",
      qualificationProfile: "balanced",
      qualifiedTarget: 1,
      candidateBudget: 100,
      stageBatchSize: 10,
      maxRuntimeMs: null,
      spaces: [{ id: "ema_core", labelKo: "EMA" }],
      stopWhenQualifiedTarget: true,
    });
    expect(plan.stopWhenQualifiedTarget).toBe(true);
  });
});

describe("weakness analysis", () => {
  it("uses the best rejected trial as analysis evidence when no trial passed", () => {
    const rejectedTrial = {
      candidateId: "candidate-rejected",
      iteration: 4,
      paramsHash: "rejected12345",
      passed: false,
      score: 0.2,
      windowResults: [{ totalReturn: -0.1, mdd: -0.18, trades: 300 }],
      costStressResults: [],
      jitterResults: [],
    } as never;
    const resolved = resolveWeaknessAnalysisTrial(
      [rejectedTrial],
      null,
      {
        candidateId: "candidate-rejected",
        iteration: 4,
        paramsHash: "rejected12345",
        score: 0.2,
        passed: false,
      },
    );

    expect(resolved).toBe(rejectedTrial);
    const analysis = analyzeCandidateWeaknesses(
      snapshotFromTrial(resolved as NonNullable<typeof resolved>),
    );
    expect(analysis.sourceCandidateHash).toBe("rejected12345");
    expect(analysis.findings).toContainEqual(
      expect.objectContaining({
        category: "poor_return",
        available: true,
        metricValue: -0.1,
      }),
    );
  });

  it("prefers passed-trial analysis and only uses a failed fallback if it cannot resolve", () => {
    const passedTrial = {
      candidateId: "candidate-passed",
      iteration: 1,
      paramsHash: "passed123456",
    } as never;
    const rejectedTrial = {
      candidateId: "candidate-rejected",
      iteration: 2,
      paramsHash: "rejected12345",
    } as never;
    const passedRef = {
      candidateId: "candidate-passed",
      iteration: 1,
      paramsHash: "passed123456",
      score: 0.8,
      passed: true,
    };
    const rejectedRef = {
      candidateId: "candidate-rejected",
      iteration: 2,
      paramsHash: "rejected12345",
      score: 0.4,
      passed: false,
    };

    expect(resolveWeaknessAnalysisTrial(
      [rejectedTrial, passedTrial], passedRef, rejectedRef,
    )).toBe(passedTrial);
    expect(resolveWeaknessAnalysisTrial(
      [rejectedTrial], { ...passedRef, candidateId: "missing" }, rejectedRef,
    )).toBe(rejectedTrial);
    expect(resolveWeaknessAnalysisTrial([], null, rejectedRef)).toBeNull();
  });

  it("applies observed rejection categories to next-space ranges without changing pass policy", () => {
    const analysis = analyzeCandidateWeaknesses({
      paramsHash: "rejected12345",
      totalReturn: -0.1,
      mdd: -0.18,
      trades: 300,
      winRate: 0.32,
      profitFactor: 0.45,
      feeCost: null,
      slippageCost: null,
      passed: false,
      stressPassed: null,
      jitterPassed: false,
      score: 0.2,
    });
    const weaknessCategories = [
      ...analysis.findings.filter((finding) => finding.available).map((finding) => finding.category),
      ...analysis.adjustment.actions.map((action) => action.type),
    ];
    const { ranges, record } = applySearchSpaceMutation(
      [{ key: "ema_fast", min: 10, max: 50, step: 1, valueType: "integer" }],
      analysis.adjustment,
      weaknessCategories,
    );

    expect(record.weaknessCategories).toContain("jitter_failed");
    expect(ranges[0]?.max).toBeLessThan(50);
    expect(analysis.findings.some((finding) => finding.category === "poor_return" && finding.available)).toBe(true);
    expect(analysis.adjustment.actions.some((action) => action.type === "advance_family")).toBe(true);
  });

  it("uses the frozen jitter aggregate instead of requiring every sample to pass", () => {
    const jitterIdentity = makePersistedJitterIdentity({
      paramsHash: "a1b2c3d4e5f6",
      sampleCount: 2,
      minimumPassRate: 0.5,
      maximumScoreDropRatio: 0.35,
    });
    const snap = snapshotFromTrial({
      paramsHash: "a1b2c3d4e5f6",
      passed: true,
      score: 0.8,
      jitterResults: [
        { sampleIndex: 0, paramsHash: "jitter-sample-0", passed: false, score: 0.6 },
        { sampleIndex: 1, paramsHash: "jitter-sample-1", passed: true, score: 0.8 },
      ],
      ...jitterIdentity,
    });
    expect(snap.jitterPassed).toBe(true);
  });

  it("does not treat a cost-stress row without an explicit pass as passed", () => {
    const omitted = snapshotFromTrial({
      paramsHash: "abc123abc123",
      passed: true,
      score: 1,
      costStressResults: [{ scenario: { id: "stress_1_5x", requiredForPass: true }, ok: true }],
    });
    const contradicted = snapshotFromTrial({
      paramsHash: "abc123abc123",
      passed: true,
      score: 1,
      costStressResults: [{ passed: false, ok: true }],
    });

    expect(omitted.stressPassed).toBe(false);
    expect(contradicted.stressPassed).toBe(false);
  });

  it("marks unavailable metrics without fabricating values", () => {
    const snap = snapshotFromTrial({
      paramsHash: "abc123abc123",
      passed: true,
      score: 1,
      windowResults: [{ totalReturn: 0.1, mdd: -0.4, trades: 2 }],
    });
    const analysis = analyzeCandidateWeaknesses(snap, { maxMddAbs: 0.2, minTrades: 5 });
    expect(analysis.findings.some((f) => f.category === "excessive_drawdown" && f.available)).toBe(
      true,
    );
    expect(analysis.findings.some((f) => f.category === "insufficient_trades")).toBe(true);
    expect(analysis.adjustment.actions.some((a) => a.type === "continue_runtime")).toBe(true);
    const pf = analysis.findings.find((f) => f.category === "low_profit_factor");
    expect(pf?.available).toBe(false);
  });
});

describe("trade event trace", () => {
  it("builds chronological entry/exit without inventing prices", () => {
    const trace = buildTradeEventTrace({
      id: "t1",
      side: "LONG",
      entryTime: "2024-01-01T00:00:00.000Z",
      exitTime: "2024-01-01T01:00:00.000Z",
      entryPrice: 100,
      exitPrice: 101,
      exitReason: "tp",
      feeUsdt: 0.1,
      slippageUsdt: 0.05,
      netPnlUsdt: 0.85,
      pnlPct: 0.01,
    } as never);
    expect(trace.events[0]?.kind).toBe("entry");
    expect(trace.exit.kind).toBe("target");
    expect(trace.fee).toBe(0.1);
    expect(trace.assumptionsKo.length).toBeGreaterThan(0);
  });
});

describe("paper feedback", () => {
  it("reports unavailable deviations honestly", () => {
    const fb = buildPaperFeedback({
      strategyId: "custom_x",
      strategyName: "테스트",
      paperRealizedPnl: -10,
      paperTradeCount: 3,
    });
    expect(fb.paperMetrics.available).toBe(true);
    expect(fb.deviations.every((d) => d.available === false || d.available === true)).toBe(true);
    expect(fb.identifiedWeaknessesKo.length).toBeGreaterThan(0);
  });
});

describe("UI workflow wiring", () => {
  it("sidebar prioritizes research lifecycle and expert-gates the wizard", () => {
    const navigationModel = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/shell/navigationModel.ts"),
      "utf8",
    );
    const sidebar = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/Sidebar.tsx"),
      "utf8",
    );
    const lifecycleNav = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/shell/LifecycleNavigation.tsx"),
      "utf8",
    );

    expect(navigationModel).toContain("SHELL_NAVIGATION_GROUPS");
    expect(navigationModel).toContain("LIFECYCLE_NAVIGATION_ITEMS");
    expect(navigationModel).toContain('label: "전략 탐색"');
    expect(navigationModel).toContain('href: "/strategy-search"');
    expect(navigationModel).toContain('lifecycleNavId: "research"');
    expect(navigationModel).toContain('lifecycleNavId: "strategy"');
    expect(navigationModel).toContain('href: "/results"');
    expect(navigationModel).not.toContain("고급 전략 편집");
    expect(navigationModel.indexOf('lifecycleNavId: "research"')).toBeLessThan(
      navigationModel.indexOf('label: "시스템 설정"'),
    );

    expect(sidebar).toContain("navigationModel");
    expect(sidebar).toContain("SIDEBAR_NAV_ITEMS");
    expect(sidebar).toContain("LifecycleNavigation");
    expect(sidebar).toContain('variant="compact-sidebar"');
    expect(sidebar).toContain('data-testid="sidebar-lifecycle-nav"');
    expect(sidebar).not.toContain("전략 탐색");
    expect(sidebar).not.toContain('href: "/results"');

    expect(lifecycleNav).toContain("LIFECYCLE_NAVIGATION_ITEMS");
    expect(lifecycleNav).toContain("getLifecycleStageForRoute");
    expect(lifecycleNav).toContain('data-testid={`shell-lifecycle-nav-${item.id}`}');
    expect(lifecycleNav).toContain("data-active");

    const researchLifecycle = LIFECYCLE_NAVIGATION_ITEMS.find(
      (item) => item.id === "research",
    );
    const strategyLifecycle = LIFECYCLE_NAVIGATION_ITEMS.find(
      (item) => item.id === "strategy",
    );
    expect(researchLifecycle?.href).toBe("/strategy-search");
    expect(researchLifecycle?.stage).toBe("RESEARCH");
    expect(strategyLifecycle?.href).toBe("/results");
    expect(strategyLifecycle?.stage).toBe("STRATEGY");

    const researchNav = SIDEBAR_NAV_ITEMS.find((item) => item.id === "strategy-search");
    const strategyNav = SIDEBAR_NAV_ITEMS.find((item) => item.id === "results");
    expect(researchNav?.href).toBe("/strategy-search");
    expect(strategyNav?.href).toBe("/results");
    expect(researchNav?.isActive("/strategy-search")).toBe(true);
    expect(researchNav?.isActive("/market-watch")).toBe(true);
    expect(researchNav?.isActive("/results")).toBe(false);
    expect(strategyNav?.isActive("/results")).toBe(true);
    expect(strategyNav?.isActive("/strategy-performance/run-1")).toBe(true);
    expect(strategyNav?.isActive("/strategy-search")).toBe(false);

    expect(getLifecycleStageForRoute("/strategy-search")).toBe("RESEARCH");
    expect(getLifecycleStageForRoute("/results")).toBe("STRATEGY");

    const strategies = fs.readFileSync(
      path.join(process.cwd(), "app/strategies/page.tsx"),
      "utf8",
    );
    expect(strategies).toContain('expert === "1"');
    const search = fs.readFileSync(
      path.join(process.cwd(), "app/strategy-search/page.tsx"),
      "utf8",
    );
    expect(search).toContain(
      "새 탐색, 재개 작업, 후보 비교를 한 화면에서 처리합니다.",
    );
  });
});
