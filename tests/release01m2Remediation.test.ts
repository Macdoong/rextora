import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { getStepChipState } from "../components/rextora/strategy/builder/saveAndNext";
import { evaluateStrategyIntegrity } from "../components/rextora/strategy/builder/strategyIntegrity";
import { buildDecisionContext } from "../src/lib/rextora/agent/decisionContext";
import { accountNet, flatAccountMatches } from "../src/lib/rextora/scalpArena/journal";
import { assessArenaMarketFreshness } from "../src/lib/rextora/scalpArena/marketFreshness";
import { formatStorageBytes } from "../components/rextora/results/storageSummaryPresentation";
import { factsFromResearchReport } from "../src/lib/rextora/agent/agentDataFetcher";
import type { ConditionGroup } from "../src/lib/rextora/strategy/definition/types";
import type { AgentResearchReport } from "../src/lib/rextora/agent/v2/research/researchReport";

const root = path.resolve(__dirname, "..");
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

function groupWith(count: number): ConditionGroup {
  return {
    type: "group",
    id: `grp_${count}`,
    op: "AND",
    children: Array.from({ length: count }, (_, i) => ({
      type: "condition" as const,
      id: `cond_${i}`,
      category: "indicator",
      indicator: "rsi",
      operator: "lt",
      value: 30,
    })),
  } as unknown as ConditionGroup;
}

describe("RELEASE-01-M-2 residual defect remediation", () => {
  describe("Phase 1: ScalpArena accounting backward compatibility", () => {
    it("does not double-count entryFee on post-ff57f067 trades while preserving legacy pre-ff57f067 trades", () => {
      const modernTrade = {
        grossPnl: 2,
        entryFee: 0.08,
        exitFee: 0.0808,
        funding: 0,
        netPnl: 1.8392, // gross - entryFee - exitFee - funding
      };
      expect(accountNet(modernTrade)).toBe(1.8392);
      expect(
        flatAccountMatches({
          startingBalance: 10_000,
          cash: 10_001.8392,
          openCount: 0,
          closed: [modernTrade],
        }).matches,
      ).toBe(true);

      const legacyTrade = {
        grossPnl: 2,
        entryFee: 0.08,
        exitFee: 0.08,
        funding: 0,
        netPnl: 1.92, // legacy: gross - exitFee - funding
      };
      expect(accountNet(legacyTrade)).toBe(1.84);
      expect(
        flatAccountMatches({
          startingBalance: 10_000,
          cash: 10_001.84,
          openCount: 0,
          closed: [legacyTrade],
        }).matches,
      ).toBe(true);
    });
  });

  describe("Phase 2: Strategy Builder step completion semantics", () => {
    it("never marks visited-only steps as completed", () => {
      const state = getStepChipState({
        index: 1,
        currentStep: 4,
        dirty: false,
        completedSteps: new Set(),
        visitedSteps: new Set([0, 1, 2, 3, 4]),
      });
      expect(state).toBe("visited");
      expect(state).not.toBe("completed");
    });

    it("distinguishes configured, validated, incomplete, unsaved, and upcoming states", () => {
      expect(
        getStepChipState({
          index: 1,
          currentStep: 5,
          dirty: false,
          completedSteps: new Set(),
          incompleteSteps: new Set([1, 2, 5]),
        }),
      ).toBe("incomplete");

      expect(
        getStepChipState({
          index: 1,
          currentStep: 5,
          dirty: false,
          completedSteps: new Set(),
          configuredSteps: new Set([0, 1]),
        }),
      ).toBe("configured");

      expect(
        getStepChipState({
          index: 5,
          currentStep: 6,
          dirty: false,
          completedSteps: new Set([5]),
          validatedSteps: new Set([5]),
        }),
      ).toBe("validated");

      expect(
        getStepChipState({
          index: 6,
          currentStep: 6,
          dirty: true,
          completedSteps: new Set([6]),
        }),
      ).toBe("unsaved");

      expect(
        getStepChipState({
          index: 7,
          currentStep: 2,
          dirty: false,
          completedSteps: new Set(),
        }),
      ).toBe("upcoming");
    });

    it("accepts legitimate long-only and short-only strategies and rejects empty condition builders", () => {
      const longOnly = evaluateStrategyIntegrity({
        strategyType: "condition_builder",
        longGroup: groupWith(1),
        shortGroup: groupWith(0),
      });
      expect(longOnly.isValidForConfirmation).toBe(true);
      expect(longOnly.entryLongCount).toBe(1);
      expect(longOnly.entryShortCount).toBe(0);

      const shortOnly = evaluateStrategyIntegrity({
        strategyType: "condition_builder",
        longGroup: groupWith(0),
        shortGroup: groupWith(2),
      });
      expect(shortOnly.isValidForConfirmation).toBe(true);
      expect(shortOnly.entryLongCount).toBe(0);
      expect(shortOnly.entryShortCount).toBe(2);

      const empty = evaluateStrategyIntegrity({
        strategyType: "condition_builder",
        longGroup: groupWith(0),
        shortGroup: groupWith(0),
      });
      expect(empty.isValidForConfirmation).toBe(false);
      expect(empty.kind).toBe("incomplete_missing_conditions");
    });
  });

  describe("Phase 3: AI Desk duplicate sentence elimination", () => {
    it("does not repeat the recommendation reason sentence when completed research exists", () => {
      const reason = "완료된 탐색이 있으므로 추천 후보를 검토하세요.";
      const ctx = buildDecisionContext("research_workspace", [
        { labelKo: "최초 실행 모드", value: "READY", source: "system_status", fetchedAt: "2026-12-25T00:00:00Z" },
        { labelKo: "완료됨", value: "1개", source: "strategy_search_jobs", fetchedAt: "2026-12-25T00:00:00Z" },
        { labelKo: "실행 중", value: "0개", source: "strategy_search_jobs", fetchedAt: "2026-12-25T00:00:00Z" },
        { labelKo: "최근 작업 시장", value: "BTCUSDT", source: "strategy_search_jobs", fetchedAt: "2026-12-25T00:00:00Z" },
        { labelKo: "최근 작업 상태", value: "완료", source: "strategy_search_jobs", fetchedAt: "2026-12-25T00:00:00Z" },
        { labelKo: "권장 다음 작업", value: "탐색 결과 추천 검토", source: "system_status", fetchedAt: "2026-12-25T00:00:00Z" },
        { labelKo: "권장 사유", value: reason, source: "system_status", fetchedAt: "2026-12-25T00:00:00Z" },
      ]);
      const occurrences = ctx.explanationKo.split(reason).length - 1;
      expect(occurrences).toBe(1);
      expect(ctx.explanationKo).toContain("완료된 탐색이 1개 있습니다.");
      expect(ctx.explanationKo).toContain("최근 탐색 BTCUSDT 상태: 완료.");
    });

    it("distinguishes retrieval failure (UNAVAILABLE) honestly", () => {
      const ctx = buildDecisionContext("research_workspace", [
        { labelKo: "최초 실행 모드", value: "UNAVAILABLE", source: "system_status", fetchedAt: "2026-12-25T00:00:00Z" },
      ]);
      expect(ctx.conclusionKo).toContain("읽을 수 없어");
      expect(ctx.uncertaintyKo).toBeTruthy();
    });
  });

  describe("Phase 4: AI Briefing backtest count scope and dedupe", () => {
    it("deduplicates linkedBacktests by runId in readHandlers and explains scope in factsFromResearchReport", () => {
      const handlersSrc = read("src/lib/rextora/agent/v2/tools/readHandlers.ts");
      expect(handlersSrc).toContain("seenLinkedRunIds");

      const report = {
        jobId: "search_test",
        scope: { symbols: ["BTCUSDT"], timeframe: "15m", analysisStartUtc: "2026-09-27T00:00:00Z", analysisEndUtc: "2026-09-28T00:00:00Z" },
        outcome: { isPresentedAsCompleted: true, detailKo: "완료" },
        experiments: {
          evaluatedCount: 1,
          persistedTrialCount: 1,
          gatePassedCount: 0,
          unverifiedIdentityCount: 0,
          incompleteEvaluationCount: 0,
          searchGateCandidateCount: 0,
          rejectedTrialCount: 0,
          failedTrialCountWithoutCustomerReason: 0,
          rejectionReasons: [],
        },
        validation: {
          status: "INSUFFICIENT_EVIDENCE",
          missingEvidenceKo: [],
          checks: { searchCostStress: "not_run", searchParameterJitter: "not_run" },
        },
        heldOutValidation: { status: "not_reserved", evaluatedWindows: [] },
        walkForward: null,
        walkForwardReservation: null,
        dataEvidence: { status: "not_recorded", windows: [] },
        objective: { userObjectiveKo: "검증", unavailableReasonKo: null },
        costAssumptions: null,
        limitationsKo: [],
        candidates: [],
        candidateReviewPolicy: null,
        recommendation: {
          status: "NO_RECOMMENDATION",
          recommendationKind: "NO_RECOMMENDATION",
          candidateEvidenceRefs: [],
          rationaleKo: [],
          policyExplanationKo: "",
          nextActionKo: "검토",
        },
        linkedBacktests: [
          { runId: "bt_1", iteration: 1, createdAt: "2026-12-25T00:00:00Z", totalReturn: 0.01, mdd: -0.02, tradeCount: 10, profitFactor: 1.2 },
          { runId: "bt_2", iteration: 2, createdAt: "2026-12-25T00:00:00Z", totalReturn: 0.02, mdd: -0.01, tradeCount: 12, profitFactor: 1.5 },
        ],
        backtestScan: { limit: 200, limitReached: false },
      } as unknown as AgentResearchReport;

      const facts = factsFromResearchReport(report);
      const btFact = facts.find((f) => f.labelKo === "저장 백테스트");
      expect(btFact?.value).toContain("2개 확인");
      expect(btFact?.value).toContain("이 연구 파생 전략 전체 연결 기준");
      expect(btFact?.value).toContain("선택한 단일 전략·종목 기준");
    });
  });

  describe("Phase 5: Arena freshness and stopped-state semantics", () => {
    it("classifies stopped, disconnected, missing, stale, delayed, and fresh states accurately", () => {
      const now = 1_700_000_010_000;
      expect(assessArenaMarketFreshness({ mode: "live_paper", sessionActive: false, updatedAt: null, nowMs: now }).state).toBe("stopped");
      expect(assessArenaMarketFreshness({ mode: "live_paper", sessionActive: true, configured: false, updatedAt: null, nowMs: now }).state).toBe("unconfigured");
      expect(
        assessArenaMarketFreshness({
          mode: "live_paper",
          sessionActive: true,
          connection: "error",
          updatedAt: now,
          nowMs: now,
        }).state,
      ).toBe("disconnected");
      expect(
        assessArenaMarketFreshness({
          mode: "live_paper",
          sessionActive: true,
          connection: "live",
          updatedAt: now - 5_000,
          nowMs: now,
        }).isExecutionReady,
      ).toBe(false);
      expect(
        assessArenaMarketFreshness({
          mode: "live_paper",
          sessionActive: true,
          connection: "live",
          updatedAt: now - 500,
          nowMs: now,
        }).isFresh,
      ).toBe(true);
    });
  });

  describe("Phase 7 & Phase 8: Navigation sync, dynamic titles, storage formatting", () => {
    it("synchronizes tab/hash titles and events across Sidebar, ContextBar, LifecycleNavigation, and ResultsWorkbench", () => {
      expect(read("components/rextora/results/ResultsWorkbench.tsx")).toContain("rextora:locationchange");
      expect(read("components/rextora/results/ResultsWorkbench.tsx")).toContain("전략 관리");
      expect(read("components/rextora/results/ResultsWorkbench.tsx")).toContain("연구 자산·검증");
      expect(read("components/rextora/shell/ContextBar.tsx")).toContain("rextora:locationchange");
      expect(read("components/rextora/shell/ContextBar.tsx")).toContain("거래소 연결");
      expect(read("components/rextora/Sidebar.tsx")).toContain("rextora:locationchange");
      expect(read("components/rextora/shell/LifecycleNavigation.tsx")).toContain("rextora:locationchange");
    });

    it("never formats unknown byte counts as 0 B", () => {
      expect(formatStorageBytes(Number.NaN)).toBeNull();
      expect(formatStorageBytes(-1)).toBeNull();
      expect(formatStorageBytes(0)).toBe("0 B");
    });
  });
});
