export type StorageSummaryPresentationInput = {
  totalJobs: number | null;
  archivedJobs: number | null;
  totalTrialFiles: number | null;
  top10Files: number | null;
  totalBytes: number | null;
  inventoryComplete?: boolean;
  cache?: {
    state: "complete" | "partial" | "stale" | "unavailable";
    reason: "snapshot" | "legacy_partial" | "missing" | "invalid";
    asOf: string | null;
    cachedDirectories: number | null;
    cachedTrialFiles: number | null;
    cachedTrialBytes: number | null;
  };
};

export type StorageAggregatePresentation = {
  kind: "current_complete" | "last_complete" | "partial" | "unavailable";
  label: string;
  valueLabel: string;
  asOf: string | null;
  partialSubtotalLabel: string | null;
};

function hasCompleteValues(summary: StorageSummaryPresentationInput): boolean {
  return summary.inventoryComplete === true &&
    summary.totalTrialFiles !== null &&
    summary.top10Files !== null &&
    summary.totalBytes !== null;
}

/** Describe only the cache evidence already returned by the cache-only API. */
export function storageAggregatePresentation(
  summary: StorageSummaryPresentationInput | null | undefined,
): StorageAggregatePresentation {
  const cache = summary?.cache;
  if (!summary || !cache || cache.state === "unavailable") {
    const reason = cache?.reason === "invalid"
      ? "캐시가 유효하지 않음"
      : "저장된 캐시 없음";
    return {
      kind: "unavailable",
      label: `집계 값 확인 불가 · ${reason} · 자동 집계를 시작하지 않습니다.`,
      valueLabel: "확인 불가",
      asOf: null,
      partialSubtotalLabel: null,
    };
  }

  const complete = hasCompleteValues(summary);
  const partialSubtotalLabel = cache.reason === "legacy_partial"
    ? `캐시된 디렉터리 부분 합계 · ${cache.cachedDirectories ?? "확인 불가"}개 · 원본 파일 ${cache.cachedTrialFiles ?? "확인 불가"}개 · ${cache.cachedTrialBytes == null ? "용량 확인 불가" : `${cache.cachedTrialBytes.toLocaleString("ko-KR")} bytes`} (전체 아님)${cache.state === "stale" ? " · 오래된 값" : ""}`
    : null;

  if (cache.state === "complete") {
    return {
      kind: "current_complete",
      label: "현재 검증 완료 집계",
      valueLabel: "현재 검증 값",
      asOf: cache.asOf,
      partialSubtotalLabel,
    };
  }
  if (cache.state === "stale" && complete) {
    return {
      kind: "last_complete",
      label: "마지막 검증 완료 집계 · 오래됨 · 현재 값 아님",
      valueLabel: "기준 시각 값 · 오래됨",
      asOf: cache.asOf,
      partialSubtotalLabel,
    };
  }
  if (cache.state === "stale") {
    return {
      kind: "partial",
      label: "오래된 부분 캐시 · 현재 값 아님",
      valueLabel: "부분 캐시 값 · 오래됨",
      asOf: cache.asOf,
      partialSubtotalLabel,
    };
  }
  return {
    kind: "partial",
    label: "캐시된 부분 집계 · 전체 합계 미확인",
    valueLabel: "부분 캐시 값 · 전체 아님",
    asOf: cache.asOf,
    partialSubtotalLabel,
  };
}

export type ArchivedResearchCountPresentation = {
  count: number | null;
  label: string;
  detail: string;
  unavailableReason: "not_queried" | "loading" | "request_failed" | "query_limit" | null;
};

/**
 * The archive endpoint is capped at 40 authorized rows. A shorter successful
 * response is exact; a full page cannot establish the total count.
 */
export function authorizedArchivedResearchCount(input: {
  requestedView: "default" | "archived";
  loadedView: "default" | "archived" | null;
  loadState: "loading" | "ready" | "error";
  returnedCount: number;
  queryLimit?: number;
}): ArchivedResearchCountPresentation {
  const limit = input.queryLimit ?? 40;
  if (input.requestedView !== "archived") {
    return {
      count: null,
      label: "확인 불가",
      detail: "보관 건수 확인 불가 · 권한 적용된 보관 이력 조회 후 확인됩니다.",
      unavailableReason: "not_queried",
    };
  }
  if (input.loadState === "loading") {
    return {
      count: null,
      label: "조회 중",
      detail: "권한 적용된 보관 이력 조회 중입니다.",
      unavailableReason: "loading",
    };
  }
  if (input.loadState === "error") {
    return {
      count: null,
      label: "확인 불가",
      detail: "보관 건수 확인 불가 · 권한 적용된 보관 이력 조회가 실패했습니다.",
      unavailableReason: "request_failed",
    };
  }
  if (input.loadedView !== "archived") {
    return {
      count: null,
      label: "확인 불가",
      detail: "보관 건수 확인 불가 · 권한 적용된 보관 이력 조회 후 확인됩니다.",
      unavailableReason: "not_queried",
    };
  }
  if (!Number.isSafeInteger(input.returnedCount) || input.returnedCount < 0 || input.returnedCount >= limit) {
    return {
      count: null,
      label: "확인 불가",
      detail: `보관 건수 확인 불가 · 한 번에 ${limit}건까지만 조회되어 전체 수를 확인할 수 없습니다.`,
      unavailableReason: "query_limit",
    };
  }
  return {
    count: input.returnedCount,
    label: input.returnedCount.toLocaleString("ko-KR"),
    detail: `권한 적용된 보관 이력 ${input.returnedCount.toLocaleString("ko-KR")}건 · 조회 한도 내 전체 결과`,
    unavailableReason: null,
  };
}
