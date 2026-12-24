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
  kind:
    | "current_complete"
    | "historical_complete"
    | "current_partial"
    | "historical_partial"
    | "unavailable";
  label: string;
  valueLabel: string;
  asOf: string | null;
  partialSubtotalLabel: string | null;
  cards: {
    totalBytes: StorageSummaryCardMetric;
    totalJobs: StorageSummaryCardMetric;
    totalTrialFiles: StorageSummaryCardMetric;
    top10Files: StorageSummaryCardMetric;
  };
};

export type StorageSummaryCardMetric = {
  value: string;
  statusLabel: string;
};

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function hasCompleteValues(summary: StorageSummaryPresentationInput): boolean {
  return summary.inventoryComplete === true &&
    isCount(summary.totalJobs) &&
    isCount(summary.totalTrialFiles) &&
    isCount(summary.top10Files) &&
    isCount(summary.totalBytes);
}

export function formatStorageBytes(bytes: number): string | null {
  if (!isCount(bytes)) return null;
  const units = ["B", "KiB", "MiB", "GiB", "TiB", "PiB"];
  let scaled = bytes;
  let unitIndex = 0;
  while (scaled >= 1024 && unitIndex < units.length - 1) {
    scaled /= 1024;
    unitIndex += 1;
  }
  const formatted = unitIndex === 0
    ? Math.trunc(scaled).toLocaleString("ko-KR")
    : scaled.toLocaleString("ko-KR", { minimumFractionDigits: 1, maximumFractionDigits: 1 });
  return `${formatted} ${units[unitIndex]}`;
}

function metric(value: number | null, statusLabel: string, format: (value: number) => string): StorageSummaryCardMetric {
  return {
    value: value == null ? "미확인" : format(value),
    statusLabel: value == null ? "값 확인 불가" : statusLabel,
  };
}

function cardMetrics(
  summary: StorageSummaryPresentationInput | null | undefined,
  kind: StorageAggregatePresentation["kind"],
  valueLabel: string,
  partialStatusLabel: string,
): StorageAggregatePresentation["cards"] {
  const complete = kind === "current_complete" || kind === "historical_complete";
  const partial = kind === "current_partial" || kind === "historical_partial";
  const cache = summary?.cache;
  const countFormat = (value: number) => value.toLocaleString("ko-KR");
  return {
    totalBytes: metric(
      complete && isCount(summary?.totalBytes)
        ? summary.totalBytes
        : partial && isCount(cache?.cachedTrialBytes)
          ? cache.cachedTrialBytes
          : null,
      complete ? valueLabel : partialStatusLabel,
      (value) => formatStorageBytes(value) ?? "미확인",
    ),
    totalJobs: metric(
      complete && isCount(summary?.totalJobs) ? summary.totalJobs : null,
      valueLabel,
      countFormat,
    ),
    totalTrialFiles: metric(
      complete && isCount(summary?.totalTrialFiles)
        ? summary.totalTrialFiles
        : partial && isCount(cache?.cachedTrialFiles)
          ? cache.cachedTrialFiles
          : null,
      complete ? valueLabel : partialStatusLabel,
      countFormat,
    ),
    top10Files: metric(
      complete && isCount(summary?.top10Files) ? summary.top10Files : null,
      valueLabel,
      countFormat,
    ),
  };
}

/** Describe only the cache evidence already returned by the cache-only API. */
export function storageAggregatePresentation(
  summary: StorageSummaryPresentationInput | null | undefined,
): StorageAggregatePresentation {
  const cache = summary?.cache;
  const validAsOf = cache?.asOf == null ||
    (typeof cache.asOf === "string" && Number.isFinite(Date.parse(cache.asOf)));
  const validState = cache != null &&
    ["complete", "partial", "stale", "unavailable"].includes(cache.state);
  const validReason = cache != null &&
    ["snapshot", "legacy_partial", "missing", "invalid"].includes(cache.reason);
  const invalidCache = !cache ||
    !validState ||
    !validReason ||
    cache.state === "unavailable" ||
    cache.reason === "missing" ||
    cache.reason === "invalid" ||
    !validAsOf ||
    (cache.state === "complete" && cache.reason !== "snapshot");
  if (invalidCache) {
    const reason = !cache || cache.reason === "missing"
      ? "저장된 캐시 없음"
      : "캐시가 유효하지 않음";
    const valueLabel = "확인 불가";
    return {
      kind: "unavailable",
      label: `집계 값 확인 불가 · ${reason} · 자동 집계를 시작하지 않습니다.`,
      valueLabel,
      asOf: null,
      partialSubtotalLabel: null,
      cards: cardMetrics(summary, "unavailable", valueLabel, valueLabel),
    };
  }

  const complete = hasCompleteValues(summary);
  if (cache.state === "complete" && !complete) {
    const valueLabel = "확인 불가";
    return {
      kind: "unavailable",
      label: "집계 값 확인 불가 · 완료 캐시 메타데이터가 불완전합니다.",
      valueLabel,
      asOf: cache.asOf,
      partialSubtotalLabel: null,
      cards: cardMetrics(summary, "unavailable", valueLabel, valueLabel),
    };
  }

  const isPartial = !complete;
  const historical = cache.state === "stale";
  const partialStatusLabel = historical
    ? "역사적 부분값 · 전체 아님"
    : "현재 부분값 · 전체 아님";
  const partialDetails = cache.reason === "legacy_partial" || isPartial
    ? [
        isCount(cache.cachedDirectories) ? `캐시 디렉터리 ${cache.cachedDirectories.toLocaleString("ko-KR")}개` : null,
        isCount(cache.cachedTrialFiles) ? `원본 파일 ${cache.cachedTrialFiles.toLocaleString("ko-KR")}개` : null,
        isCount(cache.cachedTrialBytes) ? `캐시 용량 ${formatStorageBytes(cache.cachedTrialBytes)}` : null,
      ].filter((part): part is string => part !== null)
    : [];
  const partialSubtotalLabel = partialDetails.length > 0
    ? `캐시 디렉터리 부분 합계 · ${partialDetails.join(" · ")} · 전체 합계 아님${historical ? " · 과거 값" : ""}`
    : null;

  if (cache.state === "complete") {
    const valueLabel = "현재 검증 값";
    return {
      kind: "current_complete",
      label: "현재 검증 완료 집계",
      valueLabel,
      asOf: cache.asOf,
      partialSubtotalLabel,
      cards: cardMetrics(summary, "current_complete", valueLabel, partialStatusLabel),
    };
  }
  if (cache.state === "stale" && complete) {
    const valueLabel = "기준 시각 값 · 과거 완료";
    return {
      kind: "historical_complete",
      label: "마지막 검증 완료 집계 · 오래됨 · 현재 값 아님",
      valueLabel,
      asOf: cache.asOf,
      partialSubtotalLabel,
      cards: cardMetrics(summary, "historical_complete", valueLabel, partialStatusLabel),
    };
  }
  if (cache.state === "stale") {
    const valueLabel = "역사적 부분값 · 전체 아님";
    return {
      kind: "historical_partial",
      label: "역사적 부분 캐시 · 전체 합계 아님 · 현재 값 아님",
      valueLabel,
      asOf: cache.asOf,
      partialSubtotalLabel,
      cards: cardMetrics(summary, "historical_partial", valueLabel, valueLabel),
    };
  }
  const valueLabel = "현재 부분값 · 전체 아님";
  return {
    kind: "current_partial",
    label: "현재 부분 집계 · 전체 합계 미확인",
    valueLabel,
    asOf: cache.asOf,
    partialSubtotalLabel,
    cards: cardMetrics(summary, "current_partial", valueLabel, valueLabel),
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
  hasMore?: boolean;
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
  if (
    !Number.isSafeInteger(input.returnedCount) || input.returnedCount < 0 || input.returnedCount > limit ||
    input.hasMore === true || (input.hasMore === undefined && input.returnedCount >= limit)
  ) {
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
