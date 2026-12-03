/** Summary panel loading gates — keep prior data visible during refresh. */

export function shouldShowInitialSummaryLoading(
  loading: boolean,
  hasSummary: boolean,
): boolean {
  return loading && !hasSummary;
}

export function shouldSetFullPageLoadOnFetch(hasSummary: boolean): boolean {
  return !hasSummary;
}
