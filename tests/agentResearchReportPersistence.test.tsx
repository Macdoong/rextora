// @vitest-environment jsdom
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import type { AgentResponse } from "@/src/lib/rextora/agent/types";
import { AgentMessage } from "@/components/rextora/agent/AgentMessage";
import { readTurnsJsonl, writeTurnsJsonl } from "@/src/lib/rextora/agent/v2/session/sessionPersistence";
import { persistedToTurns, turnsToPersisted } from "@/components/rextora/agent/agentSessionSync";

vi.mock("next/link", () => ({
  default: ({ href, children, ...props }: React.AnchorHTMLAttributes<HTMLAnchorElement>) => (
    <a href={href as string} {...props}>{children}</a>
  ),
}));

let temporaryRoot: string | null = null;

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  if (temporaryRoot) fs.rmSync(temporaryRoot, { recursive: true, force: true });
  temporaryRoot = null;
});

describe("Agent research report conversation persistence", () => {
  it("restores the recommendation decision, candidate label, facts, and result link from durable conversation turns", () => {
    temporaryRoot = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-agent-report-"));
    vi.stubEnv("REXTORA_AGENT_SESSIONS_DIR", temporaryRoot);

    const response = {
      intentType: "recommend_next",
      conclusionKo: "저장된 탐색 결과를 검토하세요.",
      explanationKo: "수치와 후보는 저장된 탐색 증거에서 생성되었습니다.",
      interpretationKo: "",
      interpretationSource: "local",
      facts: [
        { labelKo: "실험 퍼널", value: "평가 12개 · 내부 게이트 통과 3개", source: "strategy_search_jobs", fetchedAt: "2026-10-14T00:00:00.000Z" },
        { labelKo: "검증 수준", value: "INSUFFICIENT_EVIDENCE", source: "strategy_search_jobs", fetchedAt: "2026-10-14T00:00:00.000Z" },
        { labelKo: "추천 상태", value: "AI 연구 우선 검토 추천 · 후보 2 · 후보 2", source: "strategy_search_jobs", fetchedAt: "2026-10-14T00:00:00.000Z" },
        { labelKo: "탐색 후보 · 후보 2", value: "내부 게이트 통과 · 독립 승인 아님 · 거래 23회", source: "strategy_search_jobs", fetchedAt: "2026-10-14T00:00:00.000Z" },
      ],
      researchReport: {
        searchName: "격리 연구",
        objectiveKo: "BTCUSDT의 제한된 탐색",
        backtestFollowUpEvidence: {
          backtestRunId: "bt_saved_basis_123456",
          strategyName: "BTC condition strategy",
          symbol: "BTCUSDT",
          timeframe: "15m",
          period: {
            from: "2026-01-01T00:00:00.000Z",
            to: "2026-02-01T00:00:00.000Z",
            actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
            actualLastCandleTime: "2026-02-01T00:00:00.000Z",
          },
          completedAt: "2026-02-01T00:01:00.000Z",
          engineVersion: "rextora-backtest-1",
          dataEvidence: { source: "binance" as const, dataVersion: "binance-v1", candleCount: 2_976, processedCandleCount: 2_976 },
          metrics: {
            totalReturn: 0.125,
            mdd: -0.08,
            tradeCount: 24,
            winRate: 0.625,
            profitFactor: 1.4,
            endingBalance: 11_250,
            totalCostUsdt: 15,
          },
        },
        strategyFollowUpEvidence: {
          strategyName: "BTC condition strategy",
          strategyType: "condition_builder",
        },
        limitationsKo: ["저장된 입력 캔들 스냅샷이 완전하지 않습니다."],
        settingProvenance: {
          status: "unavailable" as const,
          explicitRequirements: [],
          knownDefaults: [],
          unresolvedRequirements: [],
          otherSettingsSource: "unknown" as const,
        },
        scope: { symbols: ["BTCUSDT"], timeframe: "15m", analysisStartUtc: "2025-01-01T00:00:00.000Z", analysisEndUtc: "2025-02-01T00:00:00.000Z" },
        outcomeKo: "탐색 완료",
        experiments: { persistedTrialCount: 2, evaluatedCount: 2, gatePassedCount: 1, unverifiedIdentityCount: 0, incompleteEvaluationCount: 0, rejectedTrialCount: 1, unclassifiedFailureCount: 0, rejectionReasons: [{ labelKo: "최소 거래 수 미달", count: 1 }] },
        candidates: [{ rank: 2, reviewToken: "review-token-2", name: "후보 2", symbol: "BTCUSDT", timeframe: "15m", statusKo: "검토 필요", recommendationSelectionKo: "AI 연구 우선 검토 추천 · 사용자 확인 필요 · 거래 권한 아님", metrics: { totalReturn: 0.12, mdd: 0.08, tradeCount: 23, winRate: 0.59, profitFactor: 1.4, totalCost: 0.01 } }],
        validation: { statusKo: "근거 부족", checks: [{ labelKo: "워크포워드", statusKo: "근거 확인 안 됨" }], missingEvidenceKo: ["워크포워드 근거가 없습니다."] },
        heldOutValidation: { statusKo: "예약되지 않음", sampleSufficient: null, minimumTradesPerSymbol: null, evaluatedWindows: [], capturedWindowCount: 0 },
        walkForward: null,
        costAssumptions: { feeRate: 0.0004, slippageRate: 0.0002, fundingRate: 0, fundingApplied: false, spreadRate: 0, spreadApplied: false },
        recommendationPolicyKo: "현재는 후보별 최종 추천 수용 정책이 정의되지 않았습니다.",
        recommendationDecision: { kind: "RECOMMEND_FOR_USER_REVIEW" as const, candidateRank: 2 },
        nextActionKo: "독립 검증을 진행하세요.",
      },
      actions: [],
      safetyBlocked: false,
      respondedAt: "2026-10-14T00:00:00.000Z",
      scope: { route: "/dashboard", jobId: "owned-search-123", symbol: "BTCUSDT", timeframe: "15m" },
    } as unknown as AgentResponse;
    const turn = {
      id: "turn_report_1",
      query: "탐색 결과를 요약해 주세요",
      response,
      error: null,
      isLoading: false,
      timestamp: "2026-10-14T00:00:00.000Z",
    };
    const sessionId = "agent_reportpersist1234";

    const persisted = turnsToPersisted([turn]);
    writeTurnsJsonl(sessionId, persisted);
    const restored = persistedToTurns(readTurnsJsonl(sessionId));

    expect(restored[0]?.response?.facts).toEqual(response.facts);
    expect(restored[0]?.response?.researchReport).toEqual(response.researchReport);
    expect(restored[0]?.response?.researchReport?.recommendationDecision).toEqual({
      kind: "RECOMMEND_FOR_USER_REVIEW",
      candidateRank: 2,
    });
    expect(restored[0]?.response?.researchReport?.backtestFollowUpEvidence).toMatchObject({
      backtestRunId: "bt_saved_basis_123456",
      metrics: { totalReturn: 0.125, mdd: -0.08, tradeCount: 24 },
    });
    expect(restored[0]?.response?.researchReport?.strategyFollowUpEvidence).toEqual({
      strategyName: "BTC condition strategy",
      strategyType: "condition_builder",
    });
    expect(restored[0]?.response?.scope?.jobId).toBe("owned-search-123");

    render(
      <AgentMessage
        query={restored[0]!.query}
        response={restored[0]!.response}
        error={null}
        isLoading={false}
      />,
    );

    expect(screen.getByTestId("agent-research-report-summary")).toBeTruthy();
    expect(screen.getByTestId("agent-research-strategy-follow-up-evidence").textContent)
      .toContain("BTC condition strategy · condition_builder");
    expect(screen.getByTestId("agent-research-strategy-follow-up-evidence").textContent)
      .toContain("성과 검증이나 추천을 의미하지 않습니다");
    expect(screen.getByText("평가 12개 · 내부 게이트 통과 3개")).toBeTruthy();
    expect(screen.getByText("AI 연구 우선 검토 추천 · 후보 2 · 후보 2")).toBeTruthy();
    expect(screen.getByText(/독립 승인 아님/)).toBeTruthy();
    expect(screen.getByTestId("agent-research-report-open-results").getAttribute("href"))
      .toBe("/results?jobId=owned-search-123");
    fireEvent.click(screen.getByText("상세 연구 보고서 보기"));
    expect(screen.getByTestId("agent-research-report-body")).toBeTruthy();
    const backtestEvidence = screen.getByTestId("agent-research-backtest-follow-up-evidence");
    expect(backtestEvidence.textContent).toContain("기준 백테스트 근거");
    expect(backtestEvidence.textContent).toContain("총수익률12.50%");
    expect(backtestEvidence.textContent).toContain("최대 낙폭-8.00%");
    expect(backtestEvidence.textContent).toContain("거래 수24");
    expect(screen.getByTestId("agent-research-backtest-source-link").getAttribute("href"))
      .toBe("/backtest?runId=bt_saved_basis_123456");
    expect(backtestEvidence.textContent).not.toContain("bt_saved_basis_123456");
    expect(screen.getByText(/AI 연구 우선 검토 추천 · 사용자 확인 필요 · 거래 권한 아님/)).toBeTruthy();
    expect(screen.getByTestId("agent-research-report-limitations").textContent)
      .toContain("저장된 입력 캔들 스냅샷이 완전하지 않습니다.");
    expect(screen.getByTestId("agent-research-report-setting-provenance").textContent)
      .toContain("출처 기록이 없어");
    expect(screen.getByText(/저장 실험 기록 2개 · 평가 2개 · 내부 게이트 통과 1개 · 파라미터 연결 확인 불가 0개 · 평가 구간 결과 확인 불가 0개 · 통과하지 못한 기록 1개 · 원인 분류 불가 0개/)).toBeTruthy();
    expect(screen.getByText(/수익계수 1.40/)).toBeTruthy();
    expect(screen.getByText(/워크포워드 근거가 없습니다/)).toBeTruthy();
  });
});
