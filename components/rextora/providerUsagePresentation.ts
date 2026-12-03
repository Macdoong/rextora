export interface ProviderTokenTotalPresentation {
  totalText: string;
  coverageText: string | null;
}

/** Avoid presenting zero-filled aggregates as confirmed usage when token counts are missing. */
export function providerTokenTotalPresentation(input: {
  tokenCount: number;
  reportedRequestCount?: number;
  requestCount: number;
}): ProviderTokenTotalPresentation {
  const reportedCount = input.reportedRequestCount;
  if (
    !Number.isSafeInteger(reportedCount) || reportedCount === undefined ||
    reportedCount <= 0 || reportedCount > input.requestCount
  ) {
    return { totalText: "확인 불가", coverageText: null };
  }
  return {
    totalText: input.tokenCount.toLocaleString(),
    coverageText: reportedCount < input.requestCount
      ? `${reportedCount}/${input.requestCount}회`
      : null,
  };
}
