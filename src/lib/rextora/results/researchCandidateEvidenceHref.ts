/** Deep link to the exact persisted Search trial without exposing its iteration. */
export function buildResearchCandidateEvidenceHref(
  jobId: string,
  reviewToken: string,
): string | null {
  if (!jobId.trim() || !/^cr1_[A-Za-z0-9_-]{43}$/.test(reviewToken)) return null;
  const params = new URLSearchParams({ jobId, candidateReviewToken: reviewToken });
  return `/results?${params.toString()}`;
}
