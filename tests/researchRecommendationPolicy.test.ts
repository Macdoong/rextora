import { describe, expect, it } from "vitest";
import {
  evaluateResearchRecommendationPolicy,
  RESEARCH_REVIEW_PARETO_POLICY_VERSION,
  type ResearchRecommendationCandidate,
} from "@/src/lib/rextora/agent/v2/research/researchRecommendationPolicy";

const candidate = (
  evidenceRef: string,
  totalReturn: number | null,
  mdd: number | null,
  eligibleForUserReview = true,
): ResearchRecommendationCandidate => ({ evidenceRef, totalReturn, mdd, eligibleForUserReview });

describe("research-review-pareto-v2", () => {
  it("fails closed when no candidate satisfies the independent review gate", () => {
    expect(evaluateResearchRecommendationPolicy([
      candidate("trial:a#1", 0.5, 0.1, false),
    ])).toMatchObject({
      version: RESEARCH_REVIEW_PARETO_POLICY_VERSION,
      status: "NO_RECOMMENDATION",
      recommendationKind: "NO_RECOMMENDATION",
      recommendedEvidenceRef: null,
      candidateEvidenceRefs: [],
    });
  });

  it("recommends the sole fully review-eligible Pareto candidate for user review without inventing a score", () => {
    const result = evaluateResearchRecommendationPolicy([
      candidate("trial:a#1", 0.12, 0.08),
    ]);
    expect(result).toMatchObject({
      status: "CANDIDATE_SHORTLIST",
      recommendationKind: "RECOMMEND_FOR_USER_REVIEW",
      recommendedEvidenceRef: "trial:a#1",
      candidateEvidenceRefs: ["trial:a#1"],
    });
    expect(result.rationaleKo.join(" ")).toContain("사용자 검토를 위한 AI 연구 우선 검토 대상으로 추천");
    expect(JSON.stringify(result)).not.toMatch(/score|win.?rate|future return/i);
    expect(result.policyExplanationKo).toContain("투자 조언");
    expect(result.policyExplanationKo).toContain("Paper 승인");
    expect(result.policyExplanationKo).toContain("우선 검토 후보로 제안");
  });

  it("keeps distinct return/drawdown trade-offs as compare options with no single recommendation", () => {
    const result = evaluateResearchRecommendationPolicy([
      candidate("trial:a#1", 0.2, 0.15),
      candidate("trial:a#2", 0.1, 0.05),
    ]);
    expect(result.status).toBe("CANDIDATE_SHORTLIST");
    expect(result.recommendationKind).toBe("COMPARE_OPTIONS");
    expect(result.recommendedEvidenceRef).toBeNull();
    expect(result.candidateEvidenceRefs).toEqual(["trial:a#1", "trial:a#2"]);
    expect(result.rationaleKo[0]).toContain("임의의 단일 승자");
  });

  it("excludes a dominated candidate and never promotes a higher-return ineligible candidate", () => {
    const result = evaluateResearchRecommendationPolicy([
      candidate("trial:a#1", 0.2, 0.05),
      candidate("trial:a#2", 0.1, 0.08),
      candidate("trial:a#3", 0.9, 0.01, false),
    ]);
    expect(result.candidateEvidenceRefs).toEqual(["trial:a#1"]);
  });

  it("compares MDD by magnitude across positive and negative storage conventions", () => {
    const result = evaluateResearchRecommendationPolicy([
      candidate("trial:a#1", 0.2, 0.08),
      candidate("trial:a#2", 0.1, -0.15),
    ]);
    expect(result.candidateEvidenceRefs).toEqual(["trial:a#1"]);
  });

  it("retains exact metric ties and withholds a shortlist when persisted metrics are missing", () => {
    const tied = evaluateResearchRecommendationPolicy([
      candidate("trial:a#1", 0.1, 0.05),
      candidate("trial:a#2", 0.1, -0.05),
    ]);
    expect(tied.candidateEvidenceRefs).toEqual(["trial:a#1", "trial:a#2"]);

    const missing = evaluateResearchRecommendationPolicy([
      candidate("trial:a#3", 0.1, null),
    ]);
    expect(missing).toMatchObject({ status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] });
  });

  it("withholds a sole recommendation when another review-eligible candidate lacks comparison metrics", () => {
    const result = evaluateResearchRecommendationPolicy([
      candidate("trial:a#1", 0.12, 0.08),
      candidate("trial:a#2", null, 0.04),
    ]);

    expect(result).toMatchObject({
      status: "NO_RECOMMENDATION",
      recommendationKind: "NO_RECOMMENDATION",
      recommendedEvidenceRef: null,
      candidateEvidenceRefs: [],
    });
    expect(result.rationaleKo.join(" ")).toContain("저장 수익률과 MDD");
  });

  it("withholds comparison when candidate evidence references are duplicated", () => {
    const result = evaluateResearchRecommendationPolicy([
      candidate("trial:a#1", 0.2, 0.05),
      candidate("trial:a#1", 0.1, 0.08),
    ]);
    expect(result).toMatchObject({ status: "NO_RECOMMENDATION", candidateEvidenceRefs: [] });
    expect(result.rationaleKo[0]).toContain("중복");
  });

  it("fails closed when an otherwise eligible candidate has no usable evidence reference", () => {
    for (const evidenceRef of ["", "   ", " trial:a#1 "]) {
      const result = evaluateResearchRecommendationPolicy([
        candidate(evidenceRef, 0.2, 0.05),
      ]);
      expect(result).toMatchObject({
        status: "NO_RECOMMENDATION",
        recommendationKind: "NO_RECOMMENDATION",
        recommendedEvidenceRef: null,
        candidateEvidenceRefs: [],
      });
      expect(result.rationaleKo.join(" ")).toContain("근거 참조");
    }
  });
});
