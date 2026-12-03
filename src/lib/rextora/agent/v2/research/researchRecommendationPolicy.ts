/**
 * A customer-review shortlist policy, not investment advice or execution approval.
 * It considers only candidates already admitted by candidate-review-v1 and
 * uses a two-objective Pareto frontier; it never invents a weighted score.
 */
export const RESEARCH_REVIEW_PARETO_POLICY_VERSION = "research-review-pareto-v2" as const;

export interface ResearchRecommendationCandidate {
  evidenceRef: string;
  eligibleForUserReview: boolean;
  totalReturn: number | null;
  mdd: number | null;
}

export interface ResearchRecommendationPolicyResult {
  version: typeof RESEARCH_REVIEW_PARETO_POLICY_VERSION;
  status: "NO_RECOMMENDATION" | "CANDIDATE_SHORTLIST";
  recommendationKind: "NO_RECOMMENDATION" | "RECOMMEND_FOR_USER_REVIEW" | "COMPARE_OPTIONS";
  recommendedEvidenceRef: string | null;
  candidateEvidenceRefs: string[];
  rationaleKo: string[];
  policyExplanationKo: string;
}

export const RESEARCH_REVIEW_PARETO_POLICY_EXPLANATION_KO =
  "research-review-pareto-v2는 candidate-review-v1의 모든 필수 증거를 통과하고 저장 수익률·MDD가 유한한 후보만 비교합니다. 수익률은 높을수록, 낙폭 크기(|MDD|)는 작을수록 우선합니다. 비지배 후보는 다른 지표를 악화시키지 않는 후보이며, 유일한 비지배 후보가 남으면 다음 단계의 AI 연구 우선 검토 후보로 제안하고 여러 후보가 남으면 임의의 승자를 정하지 않고 비교 선택지로 제시합니다. 임의 가중 점수는 만들지 않습니다. 이는 사용자 검토를 위한 연구 제안이며 투자 조언, 미래 성과 보장, Paper 승인 또는 Live 권한이 아닙니다.";

function hasFiniteReviewMetrics(
  candidate: ResearchRecommendationCandidate,
): candidate is ResearchRecommendationCandidate & { totalReturn: number; mdd: number } {
  return Number.isFinite(candidate.totalReturn) && Number.isFinite(candidate.mdd);
}

function dominates(
  left: ResearchRecommendationCandidate & { totalReturn: number; mdd: number },
  right: ResearchRecommendationCandidate & { totalReturn: number; mdd: number },
): boolean {
  const leftDrawdown = Math.abs(left.mdd);
  const rightDrawdown = Math.abs(right.mdd);
  const noWorse = left.totalReturn >= right.totalReturn && leftDrawdown <= rightDrawdown;
  const strictlyBetter = left.totalReturn > right.totalReturn || leftDrawdown < rightDrawdown;
  return noWorse && strictlyBetter;
}

/**
 * Builds a review shortlist only from fully eligible, evidence-linked candidates.
 * Null/non-finite metrics fail closed; exact ties remain together on the frontier.
 */
export function evaluateResearchRecommendationPolicy(
  candidates: ResearchRecommendationCandidate[],
): ResearchRecommendationPolicyResult {
  const eligible = candidates.filter((candidate) => candidate.eligibleForUserReview);
  const refs = eligible.map((candidate) => candidate.evidenceRef);
  const duplicateRefs = new Set(refs).size !== refs.length;
  const invalidEvidenceRef = refs.some(
    (evidenceRef) => evidenceRef.trim().length === 0 || evidenceRef.trim() !== evidenceRef,
  );
  const comparable = eligible.filter(hasFiniteReviewMetrics);

  if (eligible.length === 0 || duplicateRefs || invalidEvidenceRef || comparable.length !== eligible.length) {
    return {
      version: RESEARCH_REVIEW_PARETO_POLICY_VERSION,
      status: "NO_RECOMMENDATION",
      recommendationKind: "NO_RECOMMENDATION",
      recommendedEvidenceRef: null,
      candidateEvidenceRefs: [],
      rationaleKo: [
        duplicateRefs
          ? "후보 근거 참조가 중복되어 안전하게 비교할 수 없습니다."
          : invalidEvidenceRef
            ? "후보 근거 참조가 비어 있거나 정규화되지 않아 안전하게 비교할 수 없습니다."
            : eligible.length === 0
              ? "모든 필수 사용자 검토 근거를 충족한 후보가 없습니다."
              : "사용자 검토 기준을 통과한 모든 후보의 저장 수익률과 MDD를 확인할 수 없어 비교를 보류합니다.",
      ],
      policyExplanationKo: RESEARCH_REVIEW_PARETO_POLICY_EXPLANATION_KO,
    };
  }

  const frontier = comparable.filter((candidate) =>
    !comparable.some((other) =>
      other.evidenceRef !== candidate.evidenceRef && dominates(other, candidate),
    ),
  );

  return {
    version: RESEARCH_REVIEW_PARETO_POLICY_VERSION,
    status: "CANDIDATE_SHORTLIST",
    recommendationKind: frontier.length === 1 ? "RECOMMEND_FOR_USER_REVIEW" : "COMPARE_OPTIONS",
    recommendedEvidenceRef: frontier.length === 1 ? frontier[0]!.evidenceRef : null,
    candidateEvidenceRefs: frontier.map((candidate) => candidate.evidenceRef),
    rationaleKo: [
      frontier.length === 1
        ? "필수 독립 검증 근거를 모두 충족한 후보 중 저장 수익률·낙폭에서 유일한 비지배 후보를 확인해 사용자 검토를 위한 AI 연구 우선 검토 대상으로 추천합니다. 거래 신호나 Paper/Live 실행 승인이 아닙니다."
        : `${frontier.length}개 후보가 수익률과 낙폭 사이에서 서로 다른 비지배 선택지입니다. 임의의 단일 승자를 정하지 않고 사용자가 비교하도록 제시합니다.`,
    ],
    policyExplanationKo: RESEARCH_REVIEW_PARETO_POLICY_EXPLANATION_KO,
  };
}
