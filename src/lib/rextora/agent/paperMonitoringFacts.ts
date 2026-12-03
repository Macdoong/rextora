import type { FactItem } from "./types";

type PaperReadToolId = "paper.status" | "paper.session";

const STATUS_LABELS: Record<string, string> = {
  pending_approval: "승인 대기",
  ready: "시작 준비",
  active: "실행 중",
  paused: "일시 정지",
  risk_halted: "리스크로 정지",
  stopped: "종료",
  failed: "오류",
};

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? value as Record<string, unknown>
    : null;
}

function finite(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value);
}

function nonNegativeInteger(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function fact(labelKo: string, value: string): FactItem {
  return {
    labelKo,
    value,
    source: "paper_session_store",
    fetchedAt: new Date().toISOString(),
  };
}

function signedUsdt(value: number): string {
  const sign = value > 0 ? "+" : "";
  return `${sign}${value} USDT`;
}

function validIso(value: unknown): value is string {
  return typeof value === "string" && Number.isFinite(Date.parse(value));
}

function addStoredMonitoringAlertFact(
  raw: unknown,
  facts: FactItem[],
): void {
  const history = asRecord(raw);
  if (!history) return;
  if (history.status === "unavailable") {
    facts.push(fact(
      "저장된 Paper 검토 신호",
      "검토 신호 이력을 불러오지 못해 과거 기록을 확인할 수 없습니다.",
    ));
    return;
  }
  if (history.status !== "available" || !Array.isArray(history.events)) {
    facts.push(fact(
      "저장된 Paper 검토 신호",
      "검토 신호 이력 형식을 확인할 수 없습니다.",
    ));
    return;
  }
  const event = history.events.map(asRecord).find((candidate) => {
    if (!candidate ||
      (candidate.transition !== "triggered" && candidate.transition !== "resolved") ||
      !validIso(candidate.occurredAt) ||
      !finite(candidate.differencePercentagePoints) ||
      !finite(candidate.thresholdPercentagePoints) ||
      !finite(candidate.paperMddPercentage) ||
      !finite(candidate.backtestMddPercentage)) return false;
    return true;
  });
  if (!event) {
    facts.push(fact("저장된 Paper 검토 신호", "저장된 낙폭 편차 신호가 없습니다."));
    return;
  }
  const difference = event.differencePercentagePoints as number;
  const sign = difference > 0 ? "+" : "";
  facts.push(fact(
    "저장된 Paper 검토 신호",
    `${event.transition === "triggered" ? "검토 신호 발생" : "검토 신호 해소"} · ` +
      `${sign}${difference.toFixed(2)}%p (기준 ${Number(event.thresholdPercentagePoints).toFixed(2)}%p) · ` +
      `Paper MDD ${Number(event.paperMddPercentage).toFixed(2)}% / ` +
      `Backtest MDD ${Number(event.backtestMddPercentage).toFixed(2)}% · ${event.occurredAt}`,
  ));
}

/** Customer-safe facts projected only from the owner-authorized Paper read tool. */
export function paperMonitoringFactsFromTool(
  toolId: PaperReadToolId,
  rawData: unknown,
): FactItem[] {
  const data = asRecord(rawData);
  if (!data) {
    return [
      fact(
        "Paper 세션 상태",
        toolId === "paper.session"
          ? "선택한 Paper 세션을 확인할 수 없습니다."
          : "저장된 Paper 상태를 확인할 수 없습니다.",
      ),
      fact("Paper 성과 증거", "상태 조회에 실패해 성과 지표를 표시하지 않습니다."),
    ];
  }

  const selectedSession = toolId === "paper.session" ? asRecord(data.session) : null;
  const session = toolId === "paper.session" ? selectedSession : data;
  const status = toolId === "paper.session"
    ? session?.status
    : data.activeStatus;
  const monitoring = asRecord(session?.monitoring);

  if (toolId === "paper.session" && !selectedSession) {
    return [
      fact("Paper 세션 상태", "선택한 Paper 세션을 확인할 수 없습니다."),
      fact("Paper 성과 증거", "세션을 확인할 수 없어 성과 지표를 표시하지 않습니다."),
    ];
  }
  if (toolId === "paper.status" && !status && !monitoring) {
    return [
      fact("Paper 세션 상태", "현재 확인 가능한 활성 세션이 없습니다."),
      fact("Paper 성과 증거", "활성 세션이 없어 성과 지표가 없습니다."),
    ];
  }

  const facts: FactItem[] = [];
  const statusKey = typeof status === "string" ? status : "";
  facts.push(fact("Paper 세션 상태", STATUS_LABELS[statusKey] ?? "상태 확인 필요"));

  if (monitoring?.source !== "persisted_paper_session") {
    facts.push(fact("Paper 성과 증거", "저장된 성과 기록을 확인할 수 없습니다."));
    return facts;
  }

  addStoredMonitoringAlertFact(session?.monitoringAlerts, facts);

  facts.push(fact(
    "Paper 실행 방식",
    monitoring.exchangeCalled === false
      ? "시뮬레이션 · 실제 거래소 호출 없음"
      : "거래소 호출 감지 · 운영자 확인 필요",
  ));

  if (finite(monitoring.realizedPnlUsdt)) {
    facts.push(fact("Paper 실현 손익", signedUsdt(monitoring.realizedPnlUsdt)));
  }
  if (
    monitoring.unrealizedPnlAvailable === true &&
    finite(monitoring.unrealizedPnlUsdt)
  ) {
    facts.push(fact(
      "Paper 미실현 손익",
      `${signedUsdt(monitoring.unrealizedPnlUsdt)} (저장된 포지션 기준)`,
    ));
  } else {
    facts.push(fact(
      "Paper 미실현 손익",
      monitoring.unrealizedPnlStatus === "market_data_unavailable"
        ? "실제 최신 시장 가격을 확인할 수 없어 미실현 손익 갱신이 보류되었습니다."
        : monitoring.unrealizedPnlStatus === "invalid_position_mark"
          ? "저장 포지션의 가격 근거를 검증할 수 없어 미실현 손익을 표시하지 않았습니다."
          : "저장된 포지션 자료가 없어 확인할 수 없습니다.",
    ));
  }
  if (nonNegativeInteger(monitoring.openPositionCount)) {
    facts.push(fact("Paper 보유 포지션 수", `${monitoring.openPositionCount}개`));
  }
  if (nonNegativeInteger(monitoring.tradeCount)) {
    facts.push(fact("Paper 완료 거래 수", `${monitoring.tradeCount}회`));
  }
  const outcomes = asRecord(monitoring.tradeOutcomes);
  if (outcomes?.available === true &&
      nonNegativeInteger(outcomes.tradeCount) &&
      nonNegativeInteger(outcomes.stopCount) &&
      nonNegativeInteger(outcomes.targetCount) &&
      nonNegativeInteger(outcomes.trailingExitCount) &&
      nonNegativeInteger(outcomes.otherExitCount) &&
      outcomes.stopCount + outcomes.targetCount + outcomes.trailingExitCount + outcomes.otherExitCount === outcomes.tradeCount) {
    facts.push(fact(
      "Paper 청산 사유 분포",
      `손절 ${outcomes.stopCount}회 · 익절 ${outcomes.targetCount}회 · 트레일링 ${outcomes.trailingExitCount}회 · 기타 ${outcomes.otherExitCount}회 (세션 연결 거래 기준)`,
    ));
  } else {
    facts.push(fact("Paper 청산 사유 분포", "세션별 거래 연결 정보가 충분하지 않아 확인할 수 없습니다."));
  }
  if (validIso(monitoring.evaluationTrackingStartedAt)) {
    if (nonNegativeInteger(monitoring.evaluationCount)) {
      facts.push(fact("Paper 기록된 평가 수", `${monitoring.evaluationCount}회 (추적 시작 ${monitoring.evaluationTrackingStartedAt} 이후)`));
    }
    if (nonNegativeInteger(monitoring.rejectedEvaluationCount)) {
      facts.push(fact("Paper 미통과 평가 수", `${monitoring.rejectedEvaluationCount}회 (추적 시작 ${monitoring.evaluationTrackingStartedAt} 이후)`));
    }
  } else {
    facts.push(fact("Paper 평가 이력", "세션별 평가 추적이 시작되기 전이라 평가·거부 수를 확인할 수 없습니다."));
  }
  if (validIso(monitoring.evaluationTrackingStartedAt) && nonNegativeInteger(monitoring.signalCount)) {
    facts.push(fact("Paper 신호 수", `${monitoring.signalCount}회`));
  } else {
    facts.push(fact("Paper 신호 수", "세션별 평가 추적이 시작되기 전이라 확인할 수 없습니다."));
  }

  const drawdown = asRecord(monitoring.realizedDrawdown);
  const coveredDrawdown =
    drawdown?.available === true &&
    finite(drawdown.maxDrawdownPct) &&
    drawdown.maxDrawdownPct >= 0 &&
    validIso(drawdown.measuredSince);
  facts.push(fact(
    "Paper 실현 최대 낙폭",
    coveredDrawdown
      ? `${drawdown.maxDrawdownPct}% (완료 거래 기준)`
      : "기록이 없어 확인할 수 없습니다.",
  ));
  if (coveredDrawdown && validIso(drawdown.measuredSince)) {
    facts.push(fact("Paper 낙폭 관측 시작", drawdown.measuredSince));
  }
  const comparison = asRecord(monitoring.drawdownComparison);
  if (comparison?.baselineStatus === "verified") {
    const threshold = finite(comparison.alertThresholdPercentagePoints)
      && comparison.alertThresholdPercentagePoints >= 0
      ? comparison.alertThresholdPercentagePoints
      : null;
    const difference = finite(comparison.differencePercentagePoints)
      ? comparison.differencePercentagePoints
      : null;
    const backtestMdd = finite(comparison.backtestMddPct)
      && comparison.backtestMddPct >= 0
      ? comparison.backtestMddPct
      : null;
    if (difference !== null && threshold !== null && backtestMdd !== null) {
      const sign = difference > 0 ? "+" : "";
      const alert = comparison.alert === true;
      facts.push(fact(
        "Paper 낙폭 비교",
        `연결된 Backtest 실현 기준 ${backtestMdd.toFixed(2)}% 대비 ${sign}${difference.toFixed(2)}%p` +
          (alert
            ? ` · 검토 신호 (기준 ${threshold.toFixed(2)}%p 초과; 자동 중지 한도는 아님)`
            : ` · 검토 기준 ${threshold.toFixed(2)}%p; 자동 중지 한도는 아님`),
      ));
    } else {
      facts.push(fact(
        "Paper 낙폭 비교",
        backtestMdd !== null
          ? `연결된 Backtest 기준은 ${backtestMdd.toFixed(2)}%입니다. Paper 실현 낙폭 비교에는 기록이 더 필요합니다.`
          : "연결된 Backtest 낙폭 수치가 없어 비교할 수 없습니다.",
      ));
    }
  } else {
    facts.push(fact(
      "Paper 낙폭 비교",
      "검증된 연결 Backtest 기준이 없어 Paper 낙폭 차이를 비교할 수 없습니다.",
    ));
  }
  if (validIso(monitoring.persistedAt)) {
    facts.push(fact("Paper 기록 갱신", monitoring.persistedAt));
  }
  if (validIso(monitoring.heartbeatAt)) {
    facts.push(fact("Paper 마지막 heartbeat", monitoring.heartbeatAt));
  }
  if (statusKey === "active") {
    const freshness = asRecord(monitoring.heartbeatFreshness);
    const ageMs = freshness && finite(freshness.ageMs) && freshness.ageMs >= 0
      ? freshness.ageMs
      : null;
    const intervalMs = freshness && finite(freshness.expectedIntervalMs)
      && freshness.expectedIntervalMs > 0
      ? freshness.expectedIntervalMs
      : null;
    const elapsed = ageMs === null ? null : `${Math.floor(ageMs / 1_000)}초`;
    const interval = intervalMs === null ? null : `${Math.ceil(intervalMs / 1_000)}초`;
    const state = freshness?.state;
    const value = state === "delayed" && elapsed && interval
      ? `확인 지연 · 마지막 확인 ${elapsed} 전 (설정 주기 ${interval}); 운영 상태 확인이 필요합니다.`
      : state === "fresh" && elapsed && interval
        ? `최근 확인됨 · ${elapsed} 전 (설정 주기 ${interval})`
        : state === "missing"
          ? "첫 실행 확인 기록이 없습니다."
          : state === "invalid"
            ? "실행 확인 시각을 검증할 수 없습니다."
            : null;
    if (value) facts.push(fact("Paper 실행 확인 상태", value));
  }
  return facts;
}
