import type { ResearchEvidence, ResearchGap } from "./researchTypes";
import { configurationKey } from "./researchEvidence";

export function analyzeResearchGaps(evidence: ResearchEvidence[]): ResearchGap[] {
  const gaps: ResearchGap[] = [];
  const completed = evidence.filter((item) => ["completed", "reviewed", "recommendable"].includes(item.status));
  if (completed.length === 0) {
    gaps.push({ code: "missing_completed_search", summaryKo: "완료된 탐색 증거가 없습니다.", evidenceRefs: [] });
    return gaps;
  }
  const metricRefs = completed.filter((item) => item.metrics).map((item) => item.evidenceId);
  if (metricRefs.length === 0) gaps.push({ code: "missing_metrics", summaryKo: "비교 가능한 저장 지표가 없습니다.", evidenceRefs: completed.map((item) => item.evidenceId) });
  const costMissing = completed.filter((item) => item.metrics?.totalCost == null);
  if (costMissing.length > 0) gaps.push({ code: "missing_cost", summaryKo: "일부 후보는 실제 비용 증거가 없어 수수료 원인을 확정할 수 없습니다.", evidenceRefs: costMissing.map((item) => item.evidenceId) });
  const recommendationCandidates = evidence.filter(
    (item) => item.kind === "top_result" && item.status === "recommendable" && item.metrics,
  );
  const candidatesMissingBacktest = recommendationCandidates.filter((candidate) =>
    !evidence.some((backtest) =>
      backtest.kind === "backtest" &&
      backtest.status === "completed" &&
      backtest.relatedEvidenceId === candidate.evidenceId &&
      Boolean(candidate.configuration) &&
      Boolean(backtest.configuration) &&
      configurationKey(backtest.configuration!) === configurationKey(candidate.configuration!),
    ),
  );
  if (candidatesMissingBacktest.length > 0) {
    gaps.push({
      code: "missing_backtest",
      summaryKo: "추천 검토 후보마다 동일한 전략 정의의 저장 백테스트 교차 검증이 필요합니다.",
      evidenceRefs: candidatesMissingBacktest.map((candidate) => candidate.evidenceId),
    });
  }
  return gaps;
}

