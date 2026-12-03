import type { FactItem, FactSource } from "./types";

function record(value: unknown): Record<string, unknown> | null {
  return value && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function finiteNumber(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

function nonNegativeInteger(value: unknown): number | null {
  return Number.isSafeInteger(value) && typeof value === "number" && value >= 0
    ? value
    : null;
}

/** Project Paper follow-up output with provenance matching each evidence source. */
export function paperFollowUpFactsFromTool(value: unknown): FactItem[] {
  const proposal = record(value);
  if (!proposal) return [];

  const researchBasis = record(proposal.researchBasis);
  const paperFeedback = record(proposal.paperFeedback);
  const paperMetrics = record(paperFeedback?.paperMetrics);
  const suggestedBody = record(proposal.suggestedCreateJobBody);
  const evidence = record(proposal.evidence);
  const realizedDrawdown = record(evidence?.realizedDrawdown);
  const baseline = record(proposal.backtestBaseline);
  const baselineMetrics = record(baseline?.metrics);
  const operationalState = record(evidence?.operationalState);
  const execution = record(proposal.execution);
  const realizedPnl = finiteNumber(evidence?.realizedPnl) ?? finiteNumber(paperMetrics?.realizedPnl);
  const unrealizedPnl = evidence?.unrealizedPnlAvailable === true
    ? finiteNumber(evidence.unrealizedPnl)
    : null;
  const tradeCount = nonNegativeInteger(evidence?.tradeCount) ?? nonNegativeInteger(paperMetrics?.tradeCount);
  const signalCount = nonNegativeInteger(evidence?.signalCount) ?? nonNegativeInteger(paperMetrics?.signalCount);
  const evaluationCount = nonNegativeInteger(evidence?.evaluationCount) ?? nonNegativeInteger(paperMetrics?.evaluationCount);
  const evaluationCoverageAvailable = paperMetrics?.evaluationCoverageAvailable === true ||
    (typeof evidence?.evaluationTrackingStartedAt === "string" &&
      Number.isFinite(Date.parse(evidence.evaluationTrackingStartedAt)));
  const facts: FactItem[] = [];
  const add = (labelKo: string, factValue: unknown, source: FactSource) => {
    if (factValue == null || factValue === "") return;
    facts.push({
      labelKo,
      value: typeof factValue === "string"
        ? factValue
        : JSON.stringify(factValue) ?? String(factValue),
      source,
      fetchedAt: new Date().toISOString(),
    });
  };

  add("후속 탐색 제안", proposal.messageKo, "system_status");
  add("제안 근거 유형", researchBasis?.suggestedResearchBasisId, "system_status");
  add("후속 탐색 심볼", suggestedBody?.symbols, "system_status");
  add("후속 탐색 타임프레임", suggestedBody?.timeframe, "system_status");
  add("모의매매에서 확인된 약점", paperFeedback?.identifiedWeaknessesKo, "paper_session_store");
  add("제안된 보완 방향", paperFeedback?.recommendedAdjustmentsKo, "system_status");
  add(
    "실현 손익",
    realizedPnl ?? "저장된 실현 손익 기록을 확인할 수 없습니다.",
    "paper_session_store",
  );
  add(
    "미실현 손익",
    unrealizedPnl ?? (
      evidence?.unrealizedPnlStatus === "market_data_unavailable"
        ? "실제 최신 시장 가격이 없어 갱신 보류"
        : evidence?.unrealizedPnlStatus === "invalid_position_mark"
          ? "저장 포지션 가격 근거 검증 불가"
          : evidence?.unrealizedPnlStatus === "position_data_unavailable"
            ? "포지션 기록을 확인할 수 없습니다."
            : "저장된 권위 있는 값 없음"
    ),
    "paper_session_store",
  );
  if (typeof evidence?.isolatedFixtureMarkNote === "string" && evidence.isolatedFixtureMarkNote.trim()) {
    add("시세 검증 출처", evidence.isolatedFixtureMarkNote, "system_status");
  }
  add(
    "완료 거래 수",
    tradeCount ?? "저장된 완료 거래 수를 확인할 수 없습니다.",
    "paper_session_store",
  );
  add(
    "Paper 신호 수",
    evaluationCoverageAvailable
      ? signalCount !== null && evaluationCount !== null
        ? `${signalCount}회 / 평가 ${evaluationCount}회`
        : "평가 추적은 시작됐지만 신호 또는 평가 수를 확인할 수 없습니다."
      : "평가 추적 전 또는 저장된 기록 없음",
    "paper_session_store",
  );
  const drawdownPct = realizedDrawdown?.maxDrawdownPct;
  const drawdownMeasuredSince = realizedDrawdown?.measuredSince;
  const drawdownAvailable = realizedDrawdown?.available === true &&
    realizedDrawdown.scope === "realized_session_closes" &&
    typeof drawdownPct === "number" && Number.isFinite(drawdownPct) &&
    drawdownPct >= 0 && typeof drawdownMeasuredSince === "string" &&
    Number.isFinite(Date.parse(drawdownMeasuredSince));
  add(
    "Paper 실현 최대 낙폭",
    drawdownAvailable
      ? `${(drawdownPct as number).toFixed(2)}% (완료 거래 기준 · 미실현 손익 제외 · ${drawdownMeasuredSince}부터)`
      : "완료 거래 기준 기록이 없어 확인할 수 없습니다.",
    "paper_session_store",
  );
  add("Paper 세션 상태", evidence?.status, "paper_session_store");
  add("Paper 마지막 heartbeat", operationalState?.heartbeatAt, "paper_session_store");
  if (typeof operationalState?.failureRecorded === "boolean") {
    add(
      "Paper 오류 기록",
      operationalState.failureRecorded
        ? "오류 기록이 있습니다. 원문 진단은 안전을 위해 표시하지 않습니다."
        : "저장된 오류 기록이 없습니다.",
      "paper_session_store",
    );
  }
  const stopReasonLabels: Record<string, string> = {
    risk_halt: "위험 기준 중단",
    failed: "실행 실패",
    operator_stop: "사용자 중지",
    replaced: "새 세션으로 대체",
    other: "기타 중단",
  };
  if (operationalState?.stopReasonCategory === null) {
    add("Paper 중단 범주", "중단 기록 없음", "paper_session_store");
  } else if (typeof operationalState?.stopReasonCategory === "string") {
    add(
      "Paper 중단 범주",
      stopReasonLabels[operationalState.stopReasonCategory] ?? "분류할 수 없는 중단",
      "paper_session_store",
    );
  }
  add("Paper 증거 출처", evidence?.sessionId ? "저장된 Paper 세션" : null, "paper_session_store");

  if (baseline?.status === "verified") {
    add("연결 Backtest 기준 상태", "저장 기록·소유자·전략 해시가 확인됨", "backtest_store");
    add("Backtest 기준 기간", baseline.fromDate && baseline.toDate
      ? `${baseline.fromDate} ~ ${baseline.toDate}`
      : "저장된 날짜 범위 없음", "backtest_store");
    add("Backtest 실제 캔들 범위", baseline.actualFirstCandleTime && baseline.actualLastCandleTime
      ? `${baseline.actualFirstCandleTime} ~ ${baseline.actualLastCandleTime}`
      : "실제 캔들 범위 기록 없음", "backtest_store");
    add("Backtest 캔들 수", baseline.candleCount, "backtest_store");
    if (typeof baselineMetrics?.totalReturn === "number" && Number.isFinite(baselineMetrics.totalReturn)) {
      add("Backtest 기준 수익률", `${(baselineMetrics.totalReturn * 100).toFixed(2)}%`, "backtest_store");
    }
    if (typeof baselineMetrics?.mdd === "number" && Number.isFinite(baselineMetrics.mdd)) {
      add("Backtest 기준 MDD", `${(baselineMetrics.mdd * 100).toFixed(2)}%`, "backtest_store");
    }
    add("Backtest 기준 거래 수", nonNegativeInteger(baselineMetrics?.tradeCount), "backtest_store");
    if (typeof baselineMetrics?.winRate === "number" && Number.isFinite(baselineMetrics.winRate)) {
      add("Backtest 기준 승률", `${(baselineMetrics.winRate * 100).toFixed(1)}%`, "backtest_store");
    }
    if (typeof baselineMetrics?.profitFactor === "number" && Number.isFinite(baselineMetrics.profitFactor)) {
      add("Backtest 기준 수익계수", baselineMetrics.profitFactor.toFixed(2), "backtest_store");
    }
    add(
      "Paper·Backtest 비교 범위",
      "기간 정합성이 확인되지 않아 Backtest 수치는 기준 정보로만 표시합니다.",
      "system_status",
    );
  } else {
    add(
      "연결 Backtest 기준 상태",
      baseline?.status === "not_linked"
        ? "연결된 저장 Backtest 없음"
        : "소유자·전략·실행 증거를 확인할 수 없어 기준값 제외",
      "backtest_store",
    );
  }
  add("실행 상태", execution, "system_status");
  return facts;
}
