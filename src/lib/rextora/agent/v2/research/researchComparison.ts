import type { ResearchEvidence } from "./researchTypes";

function comparableSearchCandidates(
  left: ResearchEvidence,
  right: ResearchEvidence,
): boolean {
  if (
    left.evidenceId === right.evidenceId ||
    left.kind !== "top_result" || right.kind !== "top_result" ||
    left.status !== "recommendable" || right.status !== "recommendable" ||
    !left.rankingCompatibilityGroup?.trim() ||
    left.rankingCompatibilityGroup !== right.rankingCompatibilityGroup ||
    !left.configuration || !right.configuration
  ) return false;

  const leftSource = /^(.*)#(\d+)$/.exec(left.sourceId);
  const rightSource = /^(.*)#(\d+)$/.exec(right.sourceId);
  const leftSymbol = left.configuration.symbol.trim().toUpperCase();
  const rightSymbol = right.configuration.symbol.trim().toUpperCase();
  const leftTimeframe = left.configuration.timeframe.trim().toLowerCase();
  const rightTimeframe = right.configuration.timeframe.trim().toLowerCase();
  if (
    !leftSource || !rightSource ||
    !leftSource[1] ||
    leftSource[1] !== rightSource[1] ||
    leftSource[2] === rightSource[2]
  ) return false;

  return Boolean(leftSymbol && leftTimeframe) &&
    leftSymbol === rightSymbol && leftTimeframe === rightTimeframe;
}

function hasComparableMetrics(item: ResearchEvidence): boolean {
  const metrics = item.metrics;
  return Boolean(
    metrics &&
    Number.isFinite(metrics.totalReturn) &&
    Number.isFinite(metrics.mdd) && metrics.mdd! <= 0 &&
    Number.isFinite(metrics.tradeCount) && metrics.tradeCount! > 0,
  );
}

function dominates(left: ResearchEvidence, right: ResearchEvidence): boolean {
  const leftMetrics = left.metrics!;
  const rightMetrics = right.metrics!;
  const noWorse = leftMetrics.totalReturn! >= rightMetrics.totalReturn! &&
    Math.abs(leftMetrics.mdd!) <= Math.abs(rightMetrics.mdd!);
  const strictlyBetter = leftMetrics.totalReturn! > rightMetrics.totalReturn! ||
    Math.abs(leftMetrics.mdd!) < Math.abs(rightMetrics.mdd!);
  return noWorse && strictlyBetter;
}

export function compareResearchEvidence(left: ResearchEvidence, right: ResearchEvidence): {
  preferredEvidenceId: string | null;
  summaryKo: string;
  evidenceRefs: string[];
} {
  const evidenceRefs = [left.evidenceId, right.evidenceId];
  if (!comparableSearchCandidates(left, right)) {
    return {
      preferredEvidenceId: null,
      summaryKo: "같은 완료 탐색·종목·시간 단위·실행 비용 모델 그룹의 통과 후보 근거만 비교할 수 있습니다.",
      evidenceRefs,
    };
  }
  if (!hasComparableMetrics(left) || !hasComparableMetrics(right)) {
    return {
      preferredEvidenceId: null,
      summaryKo: "두 후보의 유한한 수익률·실현 MDD·거래 수 근거가 모두 있어야 비교할 수 있습니다.",
      evidenceRefs,
    };
  }

  const leftDominates = dominates(left, right);
  const rightDominates = dominates(right, left);
  const preferred = leftDominates
    ? left.evidenceId
    : rightDominates ? right.evidenceId : null;
  return {
    preferredEvidenceId: preferred,
    summaryKo: preferred
      ? "같은 탐색·시장 설정에서 수익률과 실현 MDD 모두 열세가 아닌 후보를 확인했습니다. 이는 탐색 내부 비교이며 독립 검증이나 추천이 아닙니다."
      : "수익률과 실현 MDD 사이에 우세한 후보가 없어 임의의 점수로 순위를 정하지 않았습니다.",
    evidenceRefs,
  };
}

