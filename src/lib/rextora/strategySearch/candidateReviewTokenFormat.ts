const CANDIDATE_REVIEW_TOKEN_PATTERN = /^cr1_[A-Za-z0-9_-]{43}$/;

export function isCandidateReviewToken(value: unknown): value is string {
  return typeof value === "string" && CANDIDATE_REVIEW_TOKEN_PATTERN.test(value);
}
