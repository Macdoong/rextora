import { describe, expect, it } from "vitest";
import { paperFollowUpFactsFromTool } from "../src/lib/rextora/agent/paperFollowUpFacts";

describe("Paper follow-up fact provenance", () => {
  it("reports that missing unrealized PnL is awaiting fresh market data", () => {
    const facts = paperFollowUpFactsFromTool({
      evidence: {
        unrealizedPnlAvailable: false,
        unrealizedPnl: null,
        unrealizedPnlStatus: "market_data_unavailable",
        tradeCount: 0,
      },
    });
    expect(facts).toContainEqual(expect.objectContaining({
      labelKo: "미실현 손익",
      value: "실제 최신 시장 가격이 없어 갱신 보류",
    }));
  });

  it("distinguishes persisted Paper evidence, verified Backtest evidence, and generated proposal facts", () => {
    const facts = paperFollowUpFactsFromTool({
      messageKo: "저장된 Paper 기록에 기반한 후속 탐색 제안입니다.",
      researchBasis: { suggestedResearchBasisId: "paper_supplement" },
      paperFeedback: {
        paperMetrics: {
          signalCount: 3,
          evaluationCount: 8,
          evaluationCoverageAvailable: true,
        },
        identifiedWeaknessesKo: "표본 거래가 적습니다.",
        recommendedAdjustmentsKo: "검증 표본을 늘립니다.",
      },
      suggestedCreateJobBody: { symbols: ["BTCUSDT"], timeframe: "15m" },
      evidence: {
        sessionId: "paper-session-private",
        status: "failed",
        operationalState: {
          status: "failed",
          heartbeatAt: "2026-01-10T00:00:00.000Z",
          failureRecorded: true,
          stopReasonCategory: "failed",
          rawError: "must-not-be-projected",
        },
        realizedPnl: -12.5,
        unrealizedPnl: null,
        tradeCount: 4,
        realizedDrawdown: {
          available: true,
          scope: "realized_session_closes",
          maxDrawdownPct: 8.25,
          measuredSince: "2026-01-10T00:00:00.000Z",
        },
        strategyHash: "must-not-be-projected",
      },
      backtestBaseline: {
        status: "verified",
        fromDate: "2026-01-01",
        toDate: "2026-02-01",
        actualFirstCandleTime: "2026-01-01T00:00:00.000Z",
        actualLastCandleTime: "2026-02-01T00:00:00.000Z",
        candleCount: 744,
        metrics: {
          totalReturn: 0.08,
          mdd: -0.05,
          tradeCount: 20,
          winRate: 0.55,
          profitFactor: 1.4,
        },
      },
      execution: { jobCreated: false, jobStarted: false, exchangeCalled: false },
    });
    const byLabel = new Map(facts.map((fact) => [fact.labelKo, fact]));

    expect(byLabel.get("실현 손익")).toMatchObject({ value: "-12.5", source: "paper_session_store" });
    expect(byLabel.get("미실현 손익")).toMatchObject({
      value: "저장된 권위 있는 값 없음",
      source: "paper_session_store",
    });
    expect(byLabel.get("Paper 세션 상태")).toMatchObject({ value: "failed", source: "paper_session_store" });
    expect(byLabel.get("Paper 마지막 heartbeat")).toMatchObject({
      value: "2026-01-10T00:00:00.000Z",
      source: "paper_session_store",
    });
    expect(byLabel.get("Paper 오류 기록")).toMatchObject({
      value: "오류 기록이 있습니다. 원문 진단은 안전을 위해 표시하지 않습니다.",
      source: "paper_session_store",
    });
    expect(byLabel.get("Paper 중단 범주")).toMatchObject({
      value: "실행 실패",
      source: "paper_session_store",
    });
    expect(byLabel.get("Paper 실현 최대 낙폭")).toMatchObject({
      value: "8.25% (완료 거래 기준 · 미실현 손익 제외 · 2026-01-10T00:00:00.000Z부터)",
      source: "paper_session_store",
    });
    expect(byLabel.get("모의매매에서 확인된 약점")).toMatchObject({ source: "paper_session_store" });
    expect(byLabel.get("Paper 신호 수")).toMatchObject({
      value: "3회 / 평가 8회",
      source: "paper_session_store",
    });
    expect(byLabel.get("Backtest 기준 수익률")).toMatchObject({ value: "8.00%", source: "backtest_store" });
    expect(byLabel.get("Backtest 기준 MDD")).toMatchObject({ value: "-5.00%", source: "backtest_store" });
    expect(byLabel.get("연결 Backtest 기준 상태")).toMatchObject({ source: "backtest_store" });
    expect(byLabel.get("후속 탐색 제안")).toMatchObject({ source: "system_status" });
    expect(byLabel.get("실행 상태")).toMatchObject({ source: "system_status" });
    expect(JSON.stringify(facts)).not.toContain("must-not-be-projected");
    expect(JSON.stringify(facts)).not.toContain("paper-session-private");
  });

  it("does not fabricate unavailable Backtest metrics or omit the unavailable baseline state", () => {
    const facts = paperFollowUpFactsFromTool({
      evidence: {
        realizedPnl: 0,
        unrealizedPnlAvailable: false,
        unrealizedPnl: 987.65,
        tradeCount: 0,
        realizedDrawdown: {
          available: false,
          scope: "realized_session_closes",
          maxDrawdownPct: null,
          measuredSince: null,
        },
      },
      backtestBaseline: { status: "not_linked" },
      execution: { jobCreated: false, jobStarted: false, exchangeCalled: false },
    });
    const byLabel = new Map(facts.map((fact) => [fact.labelKo, fact]));

    expect(byLabel.get("실현 손익")).toMatchObject({ value: "0", source: "paper_session_store" });
    expect(byLabel.get("미실현 손익")).toMatchObject({
      value: "저장된 권위 있는 값 없음",
      source: "paper_session_store",
    });
    expect(JSON.stringify(facts)).not.toContain("987.65");
    expect(byLabel.get("Backtest 기준 수익률")).toBeUndefined();
    expect(byLabel.get("Backtest 기준 MDD")).toBeUndefined();
    expect(byLabel.get("Paper 실현 최대 낙폭")).toMatchObject({
      value: "완료 거래 기준 기록이 없어 확인할 수 없습니다.",
      source: "paper_session_store",
    });
    expect(byLabel.get("Paper 신호 수")).toMatchObject({
      value: "평가 추적 전 또는 저장된 기록 없음",
      source: "paper_session_store",
    });
    expect(byLabel.get("연결 Backtest 기준 상태")).toMatchObject({
      value: "연결된 저장 Backtest 없음",
      source: "backtest_store",
    });
  });

  it("states a position-data warning without inventing unrealized profit", () => {
    const facts = paperFollowUpFactsFromTool({
      evidence: {
        unrealizedPnlAvailable: false,
        unrealizedPnl: 50,
        unrealizedPnlStatus: "position_data_unavailable",
      },
    });
    const byLabel = new Map(facts.map((fact) => [fact.labelKo, fact]));
    expect(byLabel.get("미실현 손익")).toMatchObject({
      value: "포지션 기록을 확인할 수 없습니다.",
      source: "paper_session_store",
    });
    expect(facts.map((fact) => fact.value).join("\n")).not.toContain("50");
  });
});
