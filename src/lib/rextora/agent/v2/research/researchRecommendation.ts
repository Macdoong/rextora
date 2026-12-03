import { analyzeResearchGaps } from "./researchGapAnalyzer";
import type { ResearchEvidence, ResearchRecommendation } from "./researchTypes";

export function recommendNextResearch(
  evidence: ResearchEvidence[],
  input: { searchFinalized: boolean; stateExplanationKo: string },
): ResearchRecommendation {
  if (!input.searchFinalized) {
    return {
      kind: "insufficient_evidence",
      summaryKo: `탐색이 아직 최종 상태가 아닙니다. ${input.stateExplanationKo} 최종 결과 확정 후 후보를 다시 검토하세요.`,
      evidenceRefs: evidence.map((item) => item.evidenceId),
      targetEvidenceId: null,
      expectedReturn: null,
    };
  }

  const gaps = analyzeResearchGaps(evidence);
  if (gaps.some((gap) => gap.code === "missing_completed_search")) return { kind: "search", summaryKo: "완료된 탐색 증거를 먼저 만들어야 합니다.", evidenceRefs: [], targetEvidenceId: null, expectedReturn: null };
  const missingBacktest = gaps.find((gap) => gap.code === "missing_backtest");
  const candidate = evidence.find(
    (item) =>
      item.kind === "top_result" &&
      item.status === "recommendable" &&
      item.metrics &&
      missingBacktest?.evidenceRefs.includes(item.evidenceId),
  );
  if (candidate) return { kind: "backtest", summaryKo: "탐색 내부 게이트를 통과한 후보를 저장 백테스트로 교차 확인하세요. 백테스트 전에는 추천이나 Paper 승인 대상이 아닙니다.", evidenceRefs: [candidate.evidenceId], targetEvidenceId: candidate.evidenceId, expectedReturn: null };
  return { kind: "insufficient_evidence", summaryKo: "현재 증거만으로 새 실행을 권장하지 않습니다. 누락된 증거를 먼저 확인하세요.", evidenceRefs: gaps.flatMap((gap) => gap.evidenceRefs), targetEvidenceId: null, expectedReturn: null };
}

