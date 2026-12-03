import { describe, expect, it } from "vitest";
import { buildDecisionContext } from "../src/lib/rextora/agent/decisionContext";
import {
  buildLocalInterpretation,
  buildRecommendedActionKo,
} from "../src/lib/rextora/agent/agentResponseBuilder";
import { paperMonitoringFactsFromTool } from "../src/lib/rextora/agent/paperMonitoringFacts";

describe("AI Desk Paper monitoring answer evidence", () => {
  it("explains when stale or mock market data makes unrealized PnL unavailable", () => {
    const facts = paperMonitoringFactsFromTool("paper.session", {
      session: {
        status: "active",
        monitoring: {
          source: "persisted_paper_session",
          mode: "paper",
          exchangeCalled: false,
          unrealizedPnlAvailable: false,
          unrealizedPnlUsdt: null,
          unrealizedPnlStatus: "market_data_unavailable",
          openPositionCount: 1,
          tradeCount: 0,
        },
      },
    });

    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "Paper 미실현 손익",
      value: "실제 최신 시장 가격을 확인할 수 없어 미실현 손익 갱신이 보류되었습니다.",
    }));
    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "Paper 보유 포지션 수",
      value: "1개",
    }));
  });

  it("turns owner-scoped persisted session metrics into customer facts and a factual answer", () => {
    const facts = paperMonitoringFactsFromTool("paper.session", {
      session: {
        id: "paper_internal_id",
        strategyHash: "must-not-leak",
        status: "active",
        monitoringAlerts: {
          status: "available",
          events: [{
            id: "internal-event-id",
            transition: "triggered",
            occurredAt: "2026-10-14T01:00:00.000Z",
            differencePercentagePoints: 5.5,
            thresholdPercentagePoints: 5,
            paperMddPercentage: 9.5,
            backtestMddPercentage: 4,
          }],
        },
        monitoring: {
          source: "persisted_paper_session",
          mode: "paper",
          exchangeCalled: false,
          realizedPnlUsdt: -25.5,
          unrealizedPnlUsdt: 4.25,
          unrealizedPnlAvailable: true,
          openPositionCount: 2,
          tradeCount: 12,
          signalCount: 6,
          evaluationCount: 12,
          rejectedEvaluationCount: 6,
          evaluationTrackingStartedAt: "2026-10-14T00:00:00.000Z",
          tradeOutcomes: {
            available: true,
            reason: "verified",
            tradeCount: 12,
            stopCount: 4,
            targetCount: 5,
            trailingExitCount: 1,
            otherExitCount: 2,
          },
          realizedDrawdown: {
            available: true,
            scope: "realized_session_closes",
            maxDrawdownPct: 3.2,
            measuredSince: "2026-10-01T00:00:00.000Z",
          },
          drawdownComparison: {
            baselineStatus: "verified",
            backtestMddPct: 4,
            differencePercentagePoints: 5.5,
            alertThresholdPercentagePoints: 5,
            alert: true,
            backtestFromDate: "2026-01-01",
            backtestToDate: "2026-06-30",
          },
          persistedAt: "2026-10-14T01:02:03.000Z",
          heartbeatAt: "2026-10-14T01:02:00.000Z",
          heartbeatFreshness: {
            state: "delayed",
            ageMs: 45_000,
            expectedIntervalMs: 15_000,
          },
        },
      },
    });

    expect(facts).toEqual(expect.arrayContaining([
      expect.objectContaining({ labelKo: "Paper 세션 상태", value: "실행 중" }),
      expect.objectContaining({ labelKo: "Paper 실현 손익", value: "-25.5 USDT" }),
      expect.objectContaining({ labelKo: "Paper 미실현 손익", value: "+4.25 USDT (저장된 포지션 기준)" }),
      expect.objectContaining({ labelKo: "Paper 보유 포지션 수", value: "2개" }),
      expect.objectContaining({ labelKo: "Paper 완료 거래 수", value: "12회" }),
      expect.objectContaining({ labelKo: "Paper 기록된 평가 수", value: "12회 (추적 시작 2026-10-14T00:00:00.000Z 이후)" }),
      expect.objectContaining({ labelKo: "Paper 미통과 평가 수", value: "6회 (추적 시작 2026-10-14T00:00:00.000Z 이후)" }),
      expect.objectContaining({ labelKo: "Paper 신호 수", value: "6회" }),
      expect.objectContaining({
        labelKo: "Paper 청산 사유 분포",
        value: "손절 4회 · 익절 5회 · 트레일링 1회 · 기타 2회 (세션 연결 거래 기준)",
      }),
      expect.objectContaining({ labelKo: "Paper 실현 최대 낙폭", value: "3.2% (완료 거래 기준)" }),
      expect.objectContaining({
        labelKo: "Paper 낙폭 비교",
        value: expect.stringContaining("연결된 Backtest 실현 기준 4.00% 대비 +5.50%p"),
      }),
      expect.objectContaining({
        labelKo: "저장된 Paper 검토 신호",
        value: expect.stringContaining("검토 신호 발생 · +5.50%p"),
      }),
      expect.objectContaining({ labelKo: "Paper 실행 확인 상태", value: expect.stringContaining("확인 지연") }),
    ]));
    expect(JSON.stringify(facts)).not.toContain("paper_internal_id");
    expect(JSON.stringify(facts)).not.toContain("must-not-leak");
    expect(JSON.stringify(facts)).not.toContain("internal-event-id");

    const answer = buildLocalInterpretation(
      { type: "paper_status", params: {}, confidence: 1, rawQuery: "Paper 현황" },
      facts,
    );
    expect(answer).toContain("-25.5 USDT");
    expect(answer).toContain("+4.25 USDT (저장된 포지션 기준)");
    expect(answer).toContain("12회");
    expect(answer).toContain("3.2% (완료 거래 기준)");
    expect(answer).toContain("확인 지연");
    expect(answer).toContain("검토 신호 (기준 5.00%p 초과; 자동 중지 한도는 아님)");
    expect(answer).toContain("시뮬레이션 · 실제 거래소 호출 없음");
    const decision = buildDecisionContext("paper_status", facts);
    expect(decision.explanationKo).toContain("확인 지연");
    expect(decision.explanationKo).toContain("Backtest 대비 낙폭");
    expect(decision.explanationKo).toContain("+5.50%p");
    expect(decision.recommendedActionKo).toContain("자동 재개하지 않았습니다");
  });

  it("distinguishes unavailable stored alert history from an empty history", () => {
    const base = {
      session: {
        status: "active",
        monitoring: {
          source: "persisted_paper_session",
          exchangeCalled: false,
          realizedPnlUsdt: 0,
          unrealizedPnlAvailable: false,
          realizedDrawdown: { available: false, maxDrawdownPct: null },
          drawdownComparison: { baselineStatus: "not_linked" },
        },
      },
    };
    const unavailable = paperMonitoringFactsFromTool("paper.session", {
      ...base,
      session: {
        ...base.session,
        monitoringAlerts: { status: "unavailable", events: [] },
      },
    });
    expect(unavailable.find((fact) => fact.labelKo === "저장된 Paper 검토 신호")?.value)
      .toContain("이력을 불러오지 못해");

    const empty = paperMonitoringFactsFromTool("paper.session", {
      ...base,
      session: {
        ...base.session,
        monitoringAlerts: { status: "available", events: [] },
      },
    });
    expect(empty.find((fact) => fact.labelKo === "저장된 Paper 검토 신호")?.value)
      .toBe("저장된 낙폭 편차 신호가 없습니다.");
  });

  it("reports missing legacy drawdown coverage as unavailable rather than zero", () => {
    const facts = paperMonitoringFactsFromTool("paper.status", {
      activeStatus: "active",
      exchangeCalled: false,
      monitoring: {
        source: "persisted_paper_session",
        mode: "paper",
        exchangeCalled: false,
        realizedPnlUsdt: 0,
        unrealizedPnlUsdt: 0,
        unrealizedPnlAvailable: false,
        openPositionCount: null,
        tradeCount: 0,
        signalCount: 0,
        realizedDrawdown: {
          available: false,
          scope: "realized_session_closes",
          maxDrawdownPct: null,
          measuredSince: null,
        },
        persistedAt: "2026-10-14T01:02:03.000Z",
        heartbeatAt: null,
      },
    });
    expect(facts.find((fact) => fact.labelKo === "Paper 실현 최대 낙폭")?.value)
      .toContain("기록이 없어 확인할 수 없습니다");
    const answer = buildLocalInterpretation(
      { type: "paper_status", params: {}, confidence: 1, rawQuery: "Paper 현황" },
      facts,
    );
    expect(answer).toContain("확인할 수 없습니다");
    expect(answer).not.toContain("낙폭 0%");
    expect(answer).toContain("미실현 손익");
    expect(answer).toContain("포지션 자료가 없어 확인할 수 없습니다");
  });

  it("recommends review and separately approved follow-up research for a verified drawdown signal", () => {
    const facts = paperMonitoringFactsFromTool("paper.session", {
      session: {
        status: "active",
        monitoring: {
          source: "persisted_paper_session",
          mode: "paper",
          exchangeCalled: false,
          realizedPnlUsdt: -1_200,
          unrealizedPnlAvailable: false,
          tradeCount: 3,
          signalCount: 0,
          realizedDrawdown: {
            available: true,
            scope: "realized_session_closes",
            maxDrawdownPct: 20,
            measuredSince: "2026-10-18T00:00:00.000Z",
          },
          drawdownComparison: {
            baselineStatus: "verified",
            backtestMddPct: 4,
            differencePercentagePoints: 16,
            alertThresholdPercentagePoints: 5,
            alert: true,
            backtestFromDate: "2026-08-01",
            backtestToDate: "2026-08-06",
          },
          persistedAt: "2026-10-18T00:01:00.000Z",
          heartbeatAt: "2026-10-18T00:01:00.000Z",
          heartbeatFreshness: {
            state: "fresh",
            ageMs: 1_000,
            expectedIntervalMs: 15_000,
          },
        },
      },
    });

    const decision = buildDecisionContext("paper_status", facts);
    expect(decision.recommendedActionKo).toContain("완료 거래와 연결 Backtest 범위를 검토");
    expect(decision.recommendedActionKo).toContain("후속 탐색안은 별도 승인");
    expect(decision.recommendedActionKo).toContain("생성·실행되지 않습니다");
    expect(decision.recommendedActionKo).not.toContain("자동 중지");
    expect(buildRecommendedActionKo("paper_status", facts))
      .toBe(decision.recommendedActionKo);
  });

  it("does not calculate a Paper deviation when the verified Backtest or Paper evidence is missing", () => {
    const noBacktest = paperMonitoringFactsFromTool("paper.session", {
      session: {
        status: "active",
        monitoring: {
          source: "persisted_paper_session",
          exchangeCalled: false,
          realizedDrawdown: { available: false, maxDrawdownPct: null, measuredSince: null },
          drawdownComparison: {
            baselineStatus: "not_linked",
            backtestMddPct: null,
            differencePercentagePoints: null,
            alertThresholdPercentagePoints: 5,
            alert: null,
          },
        },
      },
    });
    expect(noBacktest.find((item) => item.labelKo === "Paper 낙폭 비교")?.value)
      .toContain("검증된 연결 Backtest 기준이 없어");
    expect(JSON.stringify(noBacktest)).not.toContain("0.00%p");

    const missingPaperDrawdown = paperMonitoringFactsFromTool("paper.session", {
      session: {
        status: "active",
        monitoring: {
          source: "persisted_paper_session",
          exchangeCalled: false,
          realizedDrawdown: { available: false, maxDrawdownPct: null, measuredSince: null },
          drawdownComparison: {
            baselineStatus: "verified",
            backtestMddPct: 4,
            differencePercentagePoints: null,
            alertThresholdPercentagePoints: 5,
            alert: null,
          },
        },
      },
    });
    expect(missingPaperDrawdown.find((item) => item.labelKo === "Paper 낙폭 비교")?.value)
      .toContain("Paper 실현 낙폭 비교에는 기록이 더 필요합니다");
  });

  it("does not claim an active session when the owner has none", () => {
    const facts = paperMonitoringFactsFromTool("paper.status", {
      activeSessionId: null,
      activeStatus: null,
      exchangeCalled: false,
      monitoring: null,
    });
    expect(facts).toEqual([
      expect.objectContaining({
        labelKo: "Paper 세션 상태",
        value: "현재 확인 가능한 활성 세션이 없습니다.",
      }),
      expect.objectContaining({
        labelKo: "Paper 성과 증거",
        value: "활성 세션이 없어 성과 지표가 없습니다.",
      }),
    ]);
    const answer = buildLocalInterpretation(
      { type: "paper_status", params: {}, confidence: 1, rawQuery: "Paper 현황" },
      facts,
    );
    expect(answer).not.toContain("승인 후 시작");
    expect(buildDecisionContext("paper_status", facts).conclusionKo)
      .toBe("현재 확인 가능한 활성 세션이 없습니다.");
    expect(buildDecisionContext("paper_status", facts).explanationKo)
      .toContain("활성 세션이 없어 성과 지표가 없습니다.");
  });

  it("treats inaccessible selected sessions as unavailable, not as a start request", () => {
    const facts = paperMonitoringFactsFromTool("paper.session", { session: null });
    expect(facts).toEqual([
      expect.objectContaining({
        labelKo: "Paper 세션 상태",
        value: "선택한 Paper 세션을 확인할 수 없습니다.",
      }),
      expect.objectContaining({ labelKo: "Paper 성과 증거" }),
    ]);
    const answer = buildLocalInterpretation(
      { type: "paper_status", params: {}, confidence: 1, rawQuery: "Paper 현황" },
      facts,
    );
    expect(answer).toContain("확인할 수 없습니다.");
    expect(answer).not.toContain("승인 후 시작");
    expect(buildDecisionContext("paper_status", facts).conclusionKo)
      .toBe("선택한 Paper 세션을 확인할 수 없습니다.");
  });

  it("tells the operator a risk-halted Paper session will not auto-resume", () => {
    const facts = paperMonitoringFactsFromTool("paper.session", {
      session: {
        status: "risk_halted",
        monitoring: {
          source: "persisted_paper_session",
          exchangeCalled: false,
          realizedPnlUsdt: -50,
          unrealizedPnlAvailable: false,
          tradeCount: 4,
          signalCount: 7,
          realizedDrawdown: { available: false, maxDrawdownPct: null, measuredSince: null },
          persistedAt: "2026-10-14T01:02:03.000Z",
          heartbeatAt: "2026-10-14T01:01:00.000Z",
        },
      },
    });
    const answer = buildLocalInterpretation(
      { type: "paper_status", params: {}, confidence: 1, rawQuery: "모의매매 위험 상태" },
      facts,
    );
    const decision = buildDecisionContext("paper_status", facts);
    expect(answer).toContain("리스크로 정지");
    expect(answer).toContain("위험 제한으로 중단된 세션은 자동 재개되지 않습니다");
    expect(decision.recommendedActionKo).toContain("자동 재개되지 않습니다");
  });

  it("does not present malformed persisted counts or negative drawdown as customer metrics", () => {
    const facts = paperMonitoringFactsFromTool("paper.session", {
      session: {
        status: "active",
        monitoring: {
          source: "persisted_paper_session",
          exchangeCalled: false,
          realizedPnlUsdt: 4,
          unrealizedPnlAvailable: false,
          unrealizedPnlUsdt: null,
          openPositionCount: -1,
          tradeCount: -2,
          signalCount: 1.5,
          realizedDrawdown: {
            available: true,
            scope: "realized_session_closes",
            maxDrawdownPct: -3,
            measuredSince: "2026-10-01T00:00:00.000Z",
          },
          heartbeatFreshness: {
            state: "fresh",
            ageMs: -1,
            expectedIntervalMs: 15_000,
          },
        },
      },
    });

    expect(facts.some((item) => [
      "Paper 보유 포지션 수",
      "Paper 완료 거래 수",
      "Paper 실행 확인 상태",
    ].includes(item.labelKo))).toBe(false);
    expect(facts.find((item) => item.labelKo === "Paper 신호 수")?.value)
      .toBe("세션별 평가 추적이 시작되기 전이라 확인할 수 없습니다.");
    expect(facts.find((item) => item.labelKo === "Paper 실현 최대 낙폭")?.value)
      .toBe("기록이 없어 확인할 수 없습니다.");
  });

  it("keeps an authoritative open-position count visible when unrealized PnL marks are unavailable", () => {
    const facts = paperMonitoringFactsFromTool("paper.session", {
      session: {
        status: "active",
        monitoring: {
          source: "persisted_paper_session",
          exchangeCalled: false,
          unrealizedPnlAvailable: false,
          unrealizedPnlUsdt: null,
          openPositionCount: 2,
        },
      },
    });

    expect(facts.find((item) => item.labelKo === "Paper 미실현 손익")?.value)
      .toBe("저장된 포지션 자료가 없어 확인할 수 없습니다.");
    expect(facts.find((item) => item.labelKo === "Paper 보유 포지션 수")?.value)
      .toBe("2개");
    const answer = buildLocalInterpretation(
      { type: "paper_status", params: {}, confidence: 1, rawQuery: "Paper 현황" },
      facts,
    );
    const decision = buildDecisionContext("paper_status", facts);
    expect(answer).toContain("보유 포지션 2개");
    expect(decision.explanationKo).toContain("보유 포지션 2개");
  });

  it("does not infer exit distribution when exact session trade lineage is unavailable", () => {
    const facts = paperMonitoringFactsFromTool("paper.status", {
      activeStatus: "active",
      monitoring: {
        source: "persisted_paper_session",
        mode: "paper",
        exchangeCalled: false,
        tradeCount: 2,
        tradeOutcomes: {
          available: false,
          reason: "trade_count_mismatch",
          tradeCount: null,
          stopCount: null,
          targetCount: null,
          trailingExitCount: null,
          otherExitCount: null,
        },
      },
    });
    expect(facts.find((item) => item.labelKo === "Paper 청산 사유 분포")?.value)
      .toBe("세션별 거래 연결 정보가 충분하지 않아 확인할 수 없습니다.");
  });
});
