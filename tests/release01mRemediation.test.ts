import { describe, expect, it } from "vitest";
import fs from "node:fs";
import path from "node:path";
import {
  evaluateStrategyIntegrity,
  formatStrategyDistinctIdentity,
  countConditionsInGroup,
} from "../components/rextora/strategy/builder/strategyIntegrity";
import { getStepChipState } from "../components/rextora/strategy/builder/saveAndNext";
import {
  assessArenaMarketFreshness,
  formatMarketAgeKo,
} from "../src/lib/rextora/scalpArena/marketFreshness";
import { ARENA_STALE_MS } from "../src/lib/rextora/scalpArena/constants";
import { readArgumentsForConversationTool } from "../src/lib/rextora/agent/v2/conversation/readToolArguments";
import { routeConversationTurn } from "../src/lib/rextora/agent/v2/conversation/conversationRouter";
import { emptyEntityMemory } from "../src/lib/rextora/agent/conversationContext";
import { buildAgentResponse } from "../src/lib/rextora/agent/agentResponseBuilder";
import { isPublicPath } from "../proxy";

const root = path.join(process.cwd());
const read = (rel: string) => fs.readFileSync(path.join(root, rel), "utf8");

describe("RELEASE-01-M P1/P2/P3 remediation checks", () => {
  describe("P1 Strategy Builder integrity, step chips, Paper panel, and identity", () => {
    it("marks strategies with missing mandatory conditions as incomplete rather than valid", () => {
      const result = evaluateStrategyIntegrity({
        strategyType: "condition_builder",
        locked: false,
        isSearchDerived: false,
        hasParams: false,
        longGroup: { id: "g1", type: "group", operator: "AND", children: [] },
        shortGroup: { id: "g2", type: "group", operator: "AND", children: [] },
      });
      expect(result.kind).toBe("incomplete_missing_conditions");
      expect(result.isValidForConfirmation).toBe(false);
      expect(result.badgeLabelKo).toBe("조건 미입력");
      expect(result.blockingReasonsKo.length).toBeGreaterThan(0);
    });

    it("recognizes valid condition trees and legitimate parameter-driven search strategies", () => {
      const tree = evaluateStrategyIntegrity({
        strategyType: "condition_builder",
        longGroup: {
          id: "g1",
          type: "group",
          operator: "AND",
          children: [
            { id: "c1", type: "bullish_structure", category: "structure", label: "상승 구조" } as never,
          ],
        },
        shortGroup: { id: "g2", type: "group", operator: "AND", children: [] },
      });
      expect(countConditionsInGroup(tree.entryLongCount ? { id: "x", type: "group", operator: "AND", children: [{ id: "c1", type: "bullish_structure", category: "structure", label: "상승" } as never] } : null)).toBe(1);
      expect(tree.kind).toBe("validated_condition_tree");
      expect(tree.isValidForConfirmation).toBe(true);

      const paramDriven = evaluateStrategyIntegrity({
        strategyType: "safe",
        locked: false,
        isSearchDerived: true,
        hasParams: true,
        longGroup: { id: "g1", type: "group", operator: "AND", children: [] },
        shortGroup: { id: "g2", type: "group", operator: "AND", children: [] },
      });
      expect(paramDriven.kind).toBe("parameter_driven");
      expect(paramDriven.isValidForConfirmation).toBe(true);
      expect(paramDriven.badgeLabelKo).toBe("파라미터 기반");
    });

    it("flags invalid schema or event sequence definitions safely", () => {
      expect(
        evaluateStrategyIntegrity({ hasUnsupportedSchema: true }).kind,
      ).toBe("invalid");
      expect(
        evaluateStrategyIntegrity({ invalidEventSequence: true }).isValidForConfirmation,
      ).toBe(false);
    });

    it("never marks incomplete steps as completed in step chips", () => {
      const incomplete = new Set<number>([1, 2, 5]);
      expect(
        getStepChipState({
          index: 5,
          currentStep: 7,
          dirty: false,
          completedSteps: new Set([0, 1, 2, 5]),
          incompleteSteps: incomplete,
        }),
      ).toBe("incomplete");
      expect(
        getStepChipState({
          index: 3,
          currentStep: 7,
          dirty: false,
          completedSteps: new Set([3]),
          incompleteSteps: incomplete,
        }),
      ).toBe("completed");
    });

    it("distinguishes duplicate strategy names using timeframe, revision, short ID, and date", () => {
      const a = formatStrategyDistinctIdentity({
        id: "strat_aaa111222333",
        name: "BTC Momentum",
        timeframe: "15m",
        strategyRevision: 1,
        createdAt: "2026-09-27T01:00:00.000Z",
      });
      const b = formatStrategyDistinctIdentity({
        id: "strat_bbb444555666",
        name: "BTC Momentum",
        timeframe: "15m",
        strategyRevision: 2,
        createdAt: "2026-10-01T01:00:00.000Z",
      });
      expect(a.title).toBe(b.title);
      expect(a.meta).not.toBe(b.meta);
      expect(a.meta).toContain("#11222333");
      expect(b.meta).toContain("#44555666");
    });

    it("populates Paper application panel with identity, params, and validation status", () => {
      const src = read("components/rextora/strategy/builder/StrategyBuilderPanel.tsx");
      expect(src).toContain('data-testid="strategy-paper-panel"');
      expect(src).toContain("적용 파라미터");
      expect(src).toContain("검증 상태");
      expect(src).toContain("저장된 최근 백테스트 결과 기준");
    });
  });

  describe("P1 Arena market-data freshness and stale execution safety", () => {
    const now = 1_700_000_000_000;

    it("reports fresh, delayed, stale, disconnected, stopped, unconfigured, and unknown states honestly", () => {
      expect(
        assessArenaMarketFreshness({ updatedAt: now - 500, nowMs: now, connection: "live", sessionActive: true }),
      ).toMatchObject({ state: "fresh", isFresh: true, isExecutionReady: true, connectionTone: "live" });

      expect(
        assessArenaMarketFreshness({ updatedAt: now - 2_800, nowMs: now, connection: "live", sessionActive: true }),
      ).toMatchObject({ state: "delayed", isFresh: true, isExecutionReady: true });

      expect(
        assessArenaMarketFreshness({ updatedAt: now - (ARENA_STALE_MS + 5_000), nowMs: now, connection: "live", sessionActive: true }),
      ).toMatchObject({ state: "stale", isFresh: false, isExecutionReady: false, connectionTone: "stale" });

      expect(
        assessArenaMarketFreshness({ updatedAt: now - 60_000, nowMs: now, connection: "live", sessionActive: false }),
      ).toMatchObject({ state: "stopped", isFresh: false, isExecutionReady: false, connectionTone: "stale" });

      expect(
        assessArenaMarketFreshness({ updatedAt: now - 500, nowMs: now, connection: "error", sessionActive: true }),
      ).toMatchObject({ state: "disconnected", isFresh: false, isExecutionReady: false, connectionTone: "error" });

      expect(
        assessArenaMarketFreshness({ updatedAt: null, nowMs: now, connection: "live", sessionActive: true }),
      ).toMatchObject({ state: "unknown", isFresh: false, isExecutionReady: false });

      expect(
        assessArenaMarketFreshness({ updatedAt: now, nowMs: now, configured: false }),
      ).toMatchObject({ state: "unconfigured", isFresh: false, isExecutionReady: false });

      expect(formatMarketAgeKo(3_200)).toBe("3초 전");
      expect(formatMarketAgeKo(125_000)).toBe("2분 전");
      expect(formatMarketAgeKo(null)).toBe("수신 시각 미확인");
    });
  });

  describe("P1 Results copy, comparison tab, terminal state, and deletion safety", () => {
    it("removes developer terminology 'projection' from user-facing Results copy and differentiates explorer empty state", () => {
      const panel = read("components/rextora/results/CurrentResearchResultsPanel.tsx");
      const wb = read("components/rextora/results/ResultsWorkbench.tsx");
      expect(panel).not.toContain("결과 projection");
      expect(panel).not.toContain("projection이 없습니다");
      expect(wb).not.toContain("결과 projection");
      expect(panel).toContain('data-testid="candidate-comparison-empty"');
      expect(panel).toContain("completionReason");
    });

    it("requires explicit React confirmation dialogs with record identity for destructive actions", () => {
      const wb = read("components/rextora/results/ResultsWorkbench.tsx");
      expect(wb).toContain("대상 전략:");
      expect(wb).toContain("대상 기록:");
      expect(wb).toContain("삭제 보호");

      const cfg = read("components/rextora/strategySearch/SearchConfigManager.tsx");
      expect(cfg).toContain("<ConfirmDialog");
      expect(cfg).toContain("저장된 탐색 설정 삭제 확인");

      const admin = read("components/rextora/admin/AdminUsersConsole.tsx");
      expect(admin).toContain('data-testid="admin-delete-confirm"');
      expect(admin).toContain("계정 삭제 확인");
    });
  });

  describe("P1 AI Desk saved research context fallback", () => {
    it("routes '[검증] 현재 연구 현황을 한 문장으로 알려줘' to search.list + research.summary and reads lifecycleContext.jobId", () => {
      const entities = emptyEntityMemory();
      const decision = routeConversationTurn({
        query: "[검증] 현재 연구 현황을 한 문장으로 알려줘",
        history: [],
        entities,
        pendingApprovals: [],
        lifecycleContext: { route: "/ai-desk" },
      });
      expect(decision.requestedReadTools).toContain("search.list");

      const args = readArgumentsForConversationTool(
        "research.summary",
        entities,
        { route: "/results", jobId: "ssj_test_123" },
      );
      expect(args).toEqual({ jobId: "ssj_test_123" });
    });

    it("includes saved research counts and honest unavailable state in local fallback responses", () => {
      const now = new Date().toISOString();
      const found = buildAgentResponse(
        { type: "research_workspace", raw: "[검증] 현재 연구 현황을 한 문장으로 알려줘", confidence: 0.9, params: {} },
        [
          { labelKo: "권장 다음 작업", value: "탐색 결과 추천 검토", source: "system_status", fetchedAt: now },
          { labelKo: "권장 사유", value: "완료된 탐색이 있습니다.", source: "system_status", fetchedAt: now },
          { labelKo: "전체 탐색 작업", value: "1개", source: "strategy_search_jobs", fetchedAt: now },
          { labelKo: "실행 중", value: "0개", source: "strategy_search_jobs", fetchedAt: now },
          { labelKo: "완료됨", value: "1개", source: "strategy_search_jobs", fetchedAt: now },
          { labelKo: "최근 작업 상태", value: "완료", source: "strategy_search_jobs", fetchedAt: now },
          { labelKo: "최근 작업 심볼", value: "BTCUSDT", source: "strategy_search_jobs", fetchedAt: now },
        ],
        { source: "local" },
      );
      expect(found.interpretationKo).toContain("1개");
      expect(found.interpretationKo).toMatch(/비트코인|BTCUSDT/);

      const unavailable = buildAgentResponse(
        { type: "research_workspace", raw: "[검증] 현재 연구 현황을 한 문장으로 알려줘", confidence: 0.9, params: {} },
        [
          { labelKo: "저장 근거 조회", value: "확인 불가", source: "system_status", fetchedAt: now },
          { labelKo: "권장 사유", value: "저장된 연구 데이터를 조회하는 중 오류가 발생해 현재 연구 현황을 확인하지 못했습니다.", source: "system_status", fetchedAt: now },
        ],
        { source: "local" },
      );
      expect(unavailable.interpretationKo).toContain("오류");
      expect(unavailable.interpretationKo).not.toContain("0개");
    });
  });

  describe("P1 AI Briefing route & P2/P3 navigation, loading, counts, 404", () => {
    it("renders a real protected /ai-reports page instead of redirecting to /results", () => {
      const page = read("app/ai-reports/page.tsx");
      expect(page).not.toContain('redirect("/results")');
      expect(page).toContain('data-testid="ai-reports-page"');
      expect(page).toContain("/api/rextora/strategy-search");
      expect(isPublicPath("/ai-reports")).toBe(false);
    });

    it("provides localized Korean 404 page with safe return links", () => {
      const nf = read("app/not-found.tsx");
      expect(nf).toContain("요청한 페이지를 찾을 수 없습니다");
      expect(nf).toContain('href="/dashboard"');
      expect(nf).toContain('href="/ai-desk"');
    });

    it("fixes Sidebar active-state uniqueness, palette labels, and loading/count honesty", () => {
      const sidebar = read("components/rextora/Sidebar.tsx");
      expect(sidebar).toContain("/results?tab=history");
      expect(sidebar).toContain("isShortcutActive");
      expect(sidebar).toContain('item.id === "dashboard" ? "워크스페이스" : item.label');

      const bt = read("components/rextora/backtest/BacktestReviewWorkbench.tsx");
      expect(bt).toContain("strategiesLoading");
      expect(bt).toContain("전략 목록 불러오는 중…");

      const settings = read("components/rextora/settings/LifecycleSettingsShell.tsx");
      expect(settings).toContain("bootstrapLoading");

      const overlays = read("components/rextora/strategySearch/v5/StrategySearchV5Overlays.tsx");
      expect(overlays).toContain("표시할 탐색 기록 없음 (0건)");

      const admin = read("components/rextora/admin/AdminUsersConsole.tsx");
      expect(admin).toContain('label="대표"');
      expect(admin).toContain("counts.ceo + counts.admin + counts.operator + counts.viewer");
    });
  });
});
