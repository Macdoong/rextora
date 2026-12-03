export type ResultsReviewCandidate = {
  id: string;
  totalReturn: number | null;
  mdd: number | null;
};

export type ResultsReviewSelection = {
  kind: "NO_RECOMMENDATION" | "RECOMMEND_FOR_USER_REVIEW" | "COMPARE_OPTIONS";
  candidateIds: string[];
  selectedId: string | null;
};

function dominates(left: ResultsReviewCandidate, right: ResultsReviewCandidate): boolean {
  if (
    !Number.isFinite(left.totalReturn) ||
    !Number.isFinite(left.mdd) ||
    !Number.isFinite(right.totalReturn) ||
    !Number.isFinite(right.mdd)
  ) return false;

  const leftDrawdown = Math.abs(left.mdd!);
  const rightDrawdown = Math.abs(right.mdd!);
  const noWorse = left.totalReturn! >= right.totalReturn! && leftDrawdown <= rightDrawdown;
  const strictlyBetter = left.totalReturn! > right.totalReturn! || leftDrawdown < rightDrawdown;
  return noWorse && strictlyBetter;
}

/**
 * Shows the return/drawdown Pareto frontier among candidates already admitted
 * by Results' own evidence gates. This is not candidate-review-v1 eligibility
 * and does not imply Paper/Live approval.
 */
export function selectResultsReviewFrontier(
  candidates: ResultsReviewCandidate[],
): ResultsReviewSelection {
  const ids = candidates.map((candidate) => candidate.id);
  if (new Set(ids).size !== ids.length) {
    return { kind: "NO_RECOMMENDATION", candidateIds: [], selectedId: null };
  }

  const comparable = candidates.filter((candidate) =>
    Number.isFinite(candidate.totalReturn) && Number.isFinite(candidate.mdd),
  );
  const frontier = comparable.filter((candidate) =>
    !comparable.some((other) => other.id !== candidate.id && dominates(other, candidate)),
  );
  const kind = frontier.length === 1
    ? "RECOMMEND_FOR_USER_REVIEW"
    : frontier.length > 1
      ? "COMPARE_OPTIONS"
      : "NO_RECOMMENDATION";
  const candidateIds = frontier.map((candidate) => candidate.id);

  return {
    kind,
    candidateIds,
    selectedId: kind === "RECOMMEND_FOR_USER_REVIEW" ? candidateIds[0]! : null,
  };
}
