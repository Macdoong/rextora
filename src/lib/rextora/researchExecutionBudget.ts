/** Shared hard bounds for bounded research-job execution time. */
export const MIN_RESEARCH_RUNTIME_MS = 1_000;
export const MAX_RESEARCH_RUNTIME_MS = 24 * 60 * 60 * 1_000;
/** Shared maximum Search experiment count used by parser and form bootstraps. */
export const MAX_RESEARCH_EXPERIMENTS = 50_000;
/** Maximum Search windows loaded for one job; also bounds per-window overhead. */
export const MAX_SEARCH_EVALUATION_WINDOWS = 18;
/** Aggregate Search OHLCV input cap across symbols and configured windows. */
export const MAX_SEARCH_EVALUATION_CANDLES = 500_000;
