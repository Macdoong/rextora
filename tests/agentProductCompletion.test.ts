/**
 * STEP 8 — Product Completion acceptance tests.
 * Global assistant, shared session, mission timeline, approval center.
 */
import { describe, expect, it } from "vitest";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import fs from "node:fs";
import path from "path";
import { MissionTimeline as MissionTimelineView } from "../components/rextora/agent/MissionTimeline";
import { ActionCard } from "../components/rextora/agent/ActionCard";
import { detectGoal } from "../src/lib/rextora/agent/goalDetector";
import {
  buildAgentResponse,
  followUpsForIntent,
} from "../src/lib/rextora/agent/agentResponseBuilder";
import {
  emptyEntityMemory,
} from "../src/lib/rextora/agent/conversationContext";
import {
  buildMissionTimeline,
  emptyMissionTimeline,
} from "../src/lib/rextora/agent/missionTimeline";
import {
  buildApprovalDraft,
  planDraftToFacts,
  searchPlanToAgentPlan,
} from "../src/lib/rextora/agent/planDrafts";
import { buildSearchPlanDraft } from "../src/lib/rextora/agent/searchPlanDraft";
import { checkIntentSafety } from "../src/lib/rextora/agent/safetyGuard";
import type { FactItem } from "../src/lib/rextora/agent/types";

function fact(labelKo: string, value: string): FactItem {
  return {
    labelKo,
    value,
    source: "system_status",
    fetchedAt: new Date().toISOString(),
  };
}

describe("STEP 8 product completion contracts", () => {
  it("guides no-candidate research reports toward evidence instead of generic proceed actions", () => {
    const suggestions = followUpsForIntent("research_analysis", 0);

    expect(suggestions).toEqual([
      "통과 후보가 없는 이유를 설명해줘",
      "필수 검증 근거 목록을 보여줘",
      "현재 조건을 유지한 후속 탐색 계획을 준비해줘",
    ]);
    expect(suggestions).not.toContain("그럼 진행해");
    expect(suggestions).not.toContain("이어서 하자");
  });

  it("keeps Research Brain questions ahead of broad search/backtest goals", () => {
    expect(detectGoal({ query: "두 전략 중 무엇을 먼저 백테스트해야 해?" }).intent.type)
      .toBe("research_analysis");
    expect(detectGoal({ query: "아직 검증하지 않은 패턴 조합을 찾아줘" }).intent.type)
      .toBe("research_analysis");
  });

  it("mounts global assistant shell and shared session provider", () => {
    const layout = fs.readFileSync(
      path.join(process.cwd(), "app/layout.tsx"),
      "utf8",
    );
    const globalShell = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/shell/GlobalShell.tsx"),
      "utf8",
    );
    const appShell = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/agent/AppShell.tsx"),
      "utf8",
    );
    const global = fs.readFileSync(
      path.join(
        process.cwd(),
        "components/rextora/agent/GlobalAgentAssistant.tsx",
      ),
      "utf8",
    );
    const dashboard = fs.readFileSync(
      path.join(process.cwd(), "app/dashboard/page.tsx"),
      "utf8",
    );
    expect(layout).toContain("AppShellGate");
    expect(globalShell).toContain("AgentSessionProvider");
    expect(globalShell).toMatch(/<AgentSessionProvider[\s>]/);
    expect(appShell).not.toMatch(/import\s+\{[^}]*AgentSessionProvider/);
    expect(appShell).not.toMatch(/<AgentSessionProvider[\s>]/);
    expect(appShell).toContain("GlobalAgentAssistant");
    expect(appShell).toContain("ClientHydrated");
    expect(global).toContain("global-agent-fab");
    expect(dashboard).toContain("shared");
  });

  it("persists workspace beyond sessionStorage", () => {
    const persist = fs.readFileSync(
      path.join(process.cwd(), "components/rextora/agent/agentPersistence.ts"),
      "utf8",
    );
    expect(persist).toContain("localStorage");
    expect(persist).toContain("rextora.agent.workspace");
    expect(persist).toContain("persistWorkspaceBundle");
  });

  it("detects continue / waiting / rejection explainability goals", () => {
    const continueGoal = detectGoal({ query: "이어서 하자" });
    expect(continueGoal.intent.type).toBe("continue_session");
    expect(continueGoal.intent.type).not.toBe("unknown");

    const waiting = detectGoal({
      query: "왜 기다리는 거야?",
      entities: {
        ...emptyEntityMemory(),
        pendingProposedAction: {
          actionId: "pa1",
          actionType: "prepare_search_plan",
          summary: "탐색 계획",
          reason: "테스트",
          targetRoute: "/strategy-search",
          strategyId: null,
          jobId: null,
          runId: null,
          symbol: "BTCUSDT",
          timeframe: "15m",
          parameters: {},
          requiresApproval: true,
          riskLevel: "low",
          blockedReason: null,
          createdAt: new Date().toISOString(),
          expiresAt: new Date(Date.now() + 60_000).toISOString(),
        },
      },
    });
    expect(waiting.intent.type).toBe("explain_waiting");

    const rejected = detectGoal({ query: "왜 거부됐어?" });
    expect(["explain_rejection", "follow_up_why", "recommend_next"]).toContain(
      rejected.intent.type,
    );
  });

  it("builds mission timeline with objective, approvals, next, blockers", () => {
    const draft = buildSearchPlanDraft({ requestedSymbol: "BTC" });
    const plan = buildApprovalDraft(searchPlanToAgentPlan(draft));
    const timeline = buildMissionTimeline({
      entities: {
        ...emptyEntityMemory(),
        pinnedObjectiveKo: "탐색 계획 승인",
        pipelineStage: "search_needed",
        pendingPlan: plan,
        pendingProposedAction: draft.proposedAction,
        previousReason: "완료된 탐색이 없습니다.",
      },
      pendingAction: draft.proposedAction,
      pendingPlan: plan,
    });
    expect(timeline.currentObjectiveKo).toBeTruthy();
    expect(timeline.pendingApprovals.length).toBeGreaterThan(0);
    expect(timeline.nextRecommendation?.status).toBe("next");
    expect(timeline.blockersKo.length).toBeGreaterThan(0);
    expect(timeline.whyWaitingKo).toMatch(/승인|엔진/);
    expect(emptyMissionTimeline().progressPct).toBeNull();
  });

  it("discloses when the approved Search period cannot satisfy the active-month risk screen", () => {
    const standardPlan = searchPlanToAgentPlan(buildSearchPlanDraft({ requestedSymbol: "BTC" }));
    const warning = standardPlan.fields.find((field) => field.key === "riskScopeWarning");
    expect(warning?.value).toContain("실제 활성 월 12개월 이상");
    expect(standardPlan.typedCommand?.factsSnapshot).toContainEqual({
      labelKo: "검증 범위 한계",
      value: warning?.value,
    });
    const warningMarkup = renderToStaticMarkup(createElement(ActionCard, {
      action: {
        type: "open_search",
        labelKo: "계획 검토",
        href: "/strategy-search",
        requiresApproval: true,
      },
      plan: standardPlan,
    }));
    expect(warningMarkup).toContain('data-testid="agent-plan-risk-scope-warning"');
    expect(warningMarkup).toContain("whitespace-normal break-words");
    expect(warningMarkup).toContain("이 계획으로는 통과할 수 없습니다");

    const yearPlan = searchPlanToAgentPlan(buildSearchPlanDraft({
      requestedSymbol: "BTC",
      researchObjectiveKo: "2024-01-01부터 2024-12-31 기간을 분석해줘",
    }));
    expect(yearPlan.fields.some((field) => field.key === "riskScopeWarning")).toBe(false);

    const splitWindowDraft = buildSearchPlanDraft({ requestedSymbol: "BTC" });
    const splitBody = structuredClone(splitWindowDraft.createBody) as {
      evaluationWindows: Array<{ id: string; fromOpenTime: number; toOpenTime: number }>;
    };
    splitBody.evaluationWindows = [
      { id: "first-half", fromOpenTime: Date.UTC(2024, 0, 1), toOpenTime: Date.UTC(2024, 5, 30, 23, 59, 59, 999) },
      { id: "second-half", fromOpenTime: Date.UTC(2024, 6, 1), toOpenTime: Date.UTC(2024, 11, 31, 23, 59, 59, 999) },
    ];
    const splitWindowPlan = searchPlanToAgentPlan({ ...splitWindowDraft, createBody: splitBody });
    expect(splitWindowPlan.fields.find((field) => field.key === "riskScopeWarning")?.value)
      .toContain("각 구간에서 실제 활성 월 12개월 이상");
  });

  it("shows the verified lifecycle stage without presenting a fabricated completion percentage", () => {
    const timeline = buildMissionTimeline({
      entities: {
        ...emptyEntityMemory(),
        pipelineStage: "search_running",
      },
    });
    expect(timeline.progressPct).toBeNull();
    const markup = renderToStaticMarkup(
      createElement(MissionTimelineView, { timeline }),
    );

    expect(markup).toContain('data-testid="agent-mission-stage"');
    expect(markup).toContain("현재 단계");
    expect(markup).not.toContain("agent-mission-progress");
    expect(markup).not.toContain("%");
    expect(markup).not.toContain("role=\"progressbar\"");
  });

  it("derives timeline freshness only from source evidence and remains deterministic", () => {
    const input = {
      workspace: {
        stage: "search_running",
        fetchedAt: "2026-10-23T12:00:00.000Z",
      } as never,
      workingState: {
        lifecycleStage: "search_running",
        updatedAt: "2026-10-22T12:00:00.000Z",
      } as never,
    };

    const first = buildMissionTimeline(input);
    const second = buildMissionTimeline(input);
    expect(first.updatedAt).toBe("2026-10-23T12:00:00.000Z");
    expect(second.updatedAt).toBe(first.updatedAt);
    expect(buildMissionTimeline({}).updatedAt).toBe("1970-01-01T00:00:00.000Z");
  });

  it("response includes mission timeline and never auto-executes", () => {
    const detected = detectGoal({ query: "좋은 전략을 찾아줘." });
    const draft = buildSearchPlanDraft({ requestedSymbol: "BTC" });
    const plan = buildApprovalDraft(searchPlanToAgentPlan(draft));
    const response = buildAgentResponse(
      detected.intent,
      planDraftToFacts(plan),
      undefined,
      { symbol: "BTCUSDT" },
      {
        entities: emptyEntityMemory(),
        explicitProposedAction: draft.proposedAction,
        explicitPlan: plan,
        goal: detected.goal,
      },
    );
    expect(response.missionTimeline).toBeTruthy();
    expect(response.missionTimeline?.pendingApprovals.length).toBeGreaterThan(0);
    expect(response.actions.length).toBeLessThanOrEqual(1);
    expect(response.plan?.requiresApproval).toBe(true);
    expect(JSON.stringify(response)).not.toMatch(/executionStarted":\s*true/);
  });

  it("continue session restores pending approval path", () => {
    const entities = {
      ...emptyEntityMemory(),
      pinnedObjectiveKo: "탐색 계획 승인",
      previousRecommendation: "탐색 계획 검토",
      previousConclusion: "탐색 계획을 준비했습니다.",
      previousReason: "완료된 탐색이 없습니다.",
      pendingProposedAction: {
        actionId: "pa-continue",
        actionType: "prepare_search_plan" as const,
        summary: "탐색 계획 검토",
        reason: "완료된 탐색이 없습니다.",
        targetRoute: "/strategy-search",
        strategyId: null,
        jobId: null,
        runId: null,
        symbol: "BTCUSDT",
        timeframe: "15m",
        parameters: {},
        requiresApproval: true,
        riskLevel: "low" as const,
        blockedReason: null,
        createdAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 60_000).toISOString(),
      },
    };
    const detected = detectGoal({ query: "이어서 하자", entities });
    const facts = [
      fact("권장 다음 작업", "탐색 계획 검토"),
      fact("권장 사유", "완료된 탐색이 없습니다."),
      fact("권장 이동 경로", "/strategy-search"),
    ];
    const response = buildAgentResponse(detected.intent, facts, undefined, null, {
      entities,
      goal: detected.goal,
    });
    expect(response.intentType).toBe("continue_session");
    expect(response.conclusionKo).toMatch(/이어서|검토/);
    expect(response.missionTimeline?.whyWaitingKo || response.explanationKo).toBeTruthy();
  });

  it("safety still blocks execution intents", () => {
    expect(checkIntentSafety("execute_trade").allowed).toBe(false);
    expect(checkIntentSafety("start_live").allowed).toBe(false);
    expect(checkIntentSafety("continue_session").allowed).toBe(true);
    expect(checkIntentSafety("explain_waiting").allowed).toBe(true);
  });

  it("lifecycle pages keep context strips that open global assistant", () => {
    const strip = fs.readFileSync(
      path.join(
        process.cwd(),
        "components/rextora/agent/AgentContextStrip.tsx",
      ),
      "utf8",
    );
    expect(strip).toContain("requestOpenAssistant");
    expect(strip).toContain("이어서 대화");
    for (const rel of [
      "app/backtest/page.tsx",
      "app/paper-trading/page.tsx",
      "app/live-trading/page.tsx",
    ]) {
      expect(
        fs.readFileSync(path.join(process.cwd(), rel), "utf8"),
      ).toContain("AgentContextStrip");
    }

    const searchPage = fs.readFileSync(
      path.join(process.cwd(), "app/strategy-search/page.tsx"),
      "utf8",
    );
    expect(searchPage).toContain("StrategySearchV5Workbench");
    const searchWorkbench = fs.readFileSync(
      path.join(
        process.cwd(),
        "components/rextora/strategySearch/v5/StrategySearchV5Workbench.tsx",
      ),
      "utf8",
    );
    expect(searchWorkbench).toContain("AgentContextStrip");

    const resultsPage = fs.readFileSync(
      path.join(process.cwd(), "app/results/page.tsx"),
      "utf8",
    );
    expect(resultsPage).not.toContain("AgentContextStrip");
    expect(resultsPage).toContain("ResultsWorkbench");

    const workbench = fs.readFileSync(
      path.join(
        process.cwd(),
        "components/rextora/results/ResultsWorkbench.tsx",
      ),
      "utf8",
    );
    expect(workbench).toContain("ResultsDecisionGuide");

    const guide = fs.readFileSync(
      path.join(
        process.cwd(),
        "components/rextora/results/ResultsDecisionGuide.tsx",
      ),
      "utf8",
    );
    expect(guide).toContain('data-testid="agent-context-strip"');
    expect(guide).toContain('data-testid="agent-context-strip-open"');
    expect(guide).toContain("requestOpenAssistant");
  });
});
