/**
 * Evidence-based overfitting risk levels for Research / Results.
 * Never fabricates a probability percentage.
 */

export type OverfittingRiskLevel = "low" | "medium" | "high" | "unavailable";

export interface OverfittingEvidence {
  overfittingRisk: OverfittingRiskLevel;
  riskLevelKo: string;
  evidence: string[];
  reasons: string[];
  recommendedNextTest: string;
}

function levelKo(level: OverfittingRiskLevel): string {
  switch (level) {
    case "low":
      return "낮음";
    case "medium":
      return "보통";
    case "high":
      return "높음";
    default:
      return "계산 불가";
  }
}

export interface OverfittingEvidenceInput {
  /** Jitter / parameter stability check ran and passed. */
  jitterPassed?: boolean | null;
  jitterEnabled?: boolean | null;
  /** Cost stress scenarios evaluated. */
  stressPassed?: boolean | null;
  stressEnabled?: boolean | null;
  /** Trade sample adequacy. */
  tradeCount?: number | null;
  minTradeCount?: number | null;
  /** Monthly concentration flags from weakness analysis. */
  monthlyConcentration?: boolean | null;
  /** Regime / period sensitivity flags. */
  periodSensitive?: boolean | null;
  /** Explicit weakness categories already computed. */
  weaknessCategories?: string[] | null;
}

/**
 * Derive overfitting risk from verified evaluation signals only.
 * Missing signals → unavailable (not a fabricated low risk).
 */
export function evaluateOverfittingEvidence(
  input: OverfittingEvidenceInput,
): OverfittingEvidence {
  const evidence: string[] = [];
  const reasons: string[] = [];
  const weaknesses = input.weaknessCategories ?? [];

  const hasJitterSignal =
    input.jitterEnabled === true && input.jitterPassed != null;
  const hasStressSignal =
    input.stressEnabled === true && input.stressPassed != null;
  const hasTradeSignal =
    input.tradeCount != null &&
    Number.isSafeInteger(input.tradeCount) &&
    input.tradeCount >= 0;

  const hasOverfittingSpecificSignal =
    hasJitterSignal ||
    input.monthlyConcentration != null ||
    input.periodSensitive != null ||
    input.weaknessCategories != null;

  if (!hasOverfittingSpecificSignal) {
    if (hasStressSignal) {
      evidence.push(
        input.stressPassed ? "비용 부담 검증 통과" : "비용 부담 검증 실패",
      );
    }
    return {
      overfittingRisk: "unavailable",
      riskLevelKo: levelKo("unavailable"),
      evidence,
      reasons: [
        "파라미터 안정성 또는 기간 편중을 확인할 직접 증거가 부족합니다.",
      ],
      recommendedNextTest:
        "파라미터 민감도 또는 독립된 기간 검증을 실행하세요.",
    };
  }

  let score = 0;
  if (hasJitterSignal) {
    evidence.push(
      input.jitterPassed
        ? "소폭 파라미터 변경 검증 통과"
        : "소폭 파라미터 변경 검증 실패",
    );
    if (!input.jitterPassed) {
      score += 2;
      reasons.push("설정값을 조금 바꿔도 성과가 크게 달라집니다.");
    }
  }
  if (hasStressSignal) {
    evidence.push(
      input.stressPassed ? "비용 부담 검증 통과" : "비용 부담 검증 실패",
    );
    if (!input.stressPassed) {
      score += 1;
      reasons.push("수수료·슬리피지가 커지면 성과가 약해집니다.");
    }
  }
  if (hasTradeSignal) {
    const min = input.minTradeCount ?? 10;
    evidence.push(`거래 수 ${input.tradeCount}회 (기준 ${min})`);
    if ((input.tradeCount as number) < min) {
      score += 1;
      reasons.push("거래 표본이 부족합니다.");
    }
  }
  if (input.monthlyConcentration || weaknesses.includes("monthly_concentration")) {
    score += 2;
    reasons.push("특정 월에 수익이 집중됐습니다.");
    evidence.push("월별 수익 집중");
  } else if (input.monthlyConcentration === false) {
    evidence.push("월별 수익 집중 신호 없음");
  }
  if (input.periodSensitive || weaknesses.includes("period_sensitive")) {
    score += 1;
    reasons.push("기간 변경에 성과가 민감할 수 있습니다.");
    evidence.push("기간 민감도 신호");
  } else if (input.periodSensitive === false) {
    evidence.push("기간 민감도 신호 없음");
  }
  if (input.weaknessCategories?.length === 0) {
    evidence.push("분석된 약점 범주에서 위험 신호 없음");
  }
  if (weaknesses.includes("unstable_parameters") || weaknesses.includes("jitter_failed")) {
    score += 2;
    reasons.push("불안정한 파라미터 신호가 있습니다.");
  }

  const level: OverfittingRiskLevel =
    score >= 3 ? "high" : score >= 1 ? "medium" : "low";

  return {
    overfittingRisk: level,
    riskLevelKo: levelKo(level),
    evidence,
    reasons:
      reasons.length > 0
        ? reasons
        : ["현재 제공된 안정성·표본 점검 범위에서 추가 위험 신호가 확인되지 않았습니다."],
    recommendedNextTest:
      level === "high"
        ? "다른 기간으로 백테스트가 필요합니다."
        : level === "medium"
          ? "추가 기간·비용 스트레스 백테스트를 권장합니다."
          : "모의매매 전 별도 기간 백테스트로 재확인하세요.",
  };
}

/** Final recommendation requires a computed (non-unavailable) overfitting assessment. */
export function hasRequiredRobustnessEvidence(input: {
  overfitting: OverfittingEvidence;
  requireJitterOrStress?: boolean;
}): boolean {
  if (input.overfitting.overfittingRisk === "unavailable") return false;
  if (input.overfitting.overfittingRisk === "high") return false;
  return true;
}
