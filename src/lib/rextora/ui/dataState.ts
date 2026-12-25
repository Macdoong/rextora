/**
 * Explicit data-loading state helpers preventing unknown/failed values from
 * silently coercing to zero or empty collections in user-facing UI.
 */

export type DataLoadState =
  | "LOADING"
  | "AVAILABLE"
  | "EMPTY"
  | "UNAVAILABLE"
  | "UNKNOWN";

export function resolveCollectionState<T>(input: {
  loading?: boolean;
  error?: string | null | boolean;
  items: readonly T[] | null | undefined;
}): DataLoadState {
  if (input.error) return "UNAVAILABLE";
  if (input.loading && (input.items == null || input.items.length === 0)) {
    return "LOADING";
  }
  if (!Array.isArray(input.items)) return "UNKNOWN";
  return input.items.length === 0 ? "EMPTY" : "AVAILABLE";
}

export function resolveNumericMetricState(input: {
  loading?: boolean;
  error?: string | null | boolean;
  value: number | null | undefined;
  unavailableLabel?: string;
  loadingLabel?: string;
  unknownLabel?: string;
  unit?: string;
}): { state: DataLoadState; value: number | null; display: string } {
  const unit = input.unit ?? "";
  if (input.error) {
    return {
      state: "UNAVAILABLE",
      value: null,
      display: input.unavailableLabel ?? "확인 불가",
    };
  }
  if (input.loading && (input.value == null || !Number.isFinite(input.value))) {
    return {
      state: "LOADING",
      value: null,
      display: input.loadingLabel ?? "조회 중",
    };
  }
  if (input.value == null || !Number.isFinite(input.value)) {
    return {
      state: "UNKNOWN",
      value: null,
      display: input.unknownLabel ?? "미확인",
    };
  }
  return {
    state: "AVAILABLE",
    value: input.value,
    display: `${input.value.toLocaleString("ko-KR")}${unit}`,
  };
}

export function formatOptionalCountKo(
  value: number | null | undefined,
  options?: {
    unit?: string;
    loading?: boolean;
    error?: string | null | boolean;
    unknownLabel?: string;
    unavailableLabel?: string;
    loadingLabel?: string;
  },
): string {
  return resolveNumericMetricState({
    value,
    unit: options?.unit,
    loading: options?.loading,
    error: options?.error,
    unknownLabel: options?.unknownLabel,
    unavailableLabel: options?.unavailableLabel,
    loadingLabel: options?.loadingLabel,
  }).display;
}

export function formatOptionalUsdtKo(
  value: number | null | undefined,
  options?: {
    loading?: boolean;
    error?: string | null | boolean;
    unknownLabel?: string;
    unavailableLabel?: string;
    loadingLabel?: string;
  },
): string {
  if (options?.error) return options.unavailableLabel ?? "확인 불가";
  if (options?.loading && (value == null || !Number.isFinite(value))) {
    return options.loadingLabel ?? "조회 중";
  }
  if (value == null || !Number.isFinite(value)) {
    return options?.unknownLabel ?? "미확인";
  }
  return `${value} USDT`;
}
