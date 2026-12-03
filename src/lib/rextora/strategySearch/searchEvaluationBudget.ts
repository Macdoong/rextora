import { expectedBarCount, isSupportedTimeframe, resolveTimeframe } from "../data/timeframes";
import {
  MAX_SEARCH_EVALUATION_CANDLES,
  MAX_SEARCH_EVALUATION_WINDOWS,
} from "../researchExecutionBudget";

/** resolveCandles loads 31 prior UTC days of hourly context per window. */
const REGIME_CONTEXT_CANDLES_PER_WINDOW = 31 * 24;

export interface SearchWindowRange {
  fromOpenTime: number;
  toOpenTime: number;
}

export type SearchEvaluationWorkload =
  | { ok: true; windowCount: number; totalCandles: number }
  | {
      ok: false;
      code: "WINDOW_LIMIT_EXCEEDED" | "CANDLE_LIMIT_EXCEEDED" | "TIMEFRAME_UNSUPPORTED";
      windowCount: number;
      totalCandles: number | null;
      limit: number;
    };

/** Conservative input-candle load across every market/window, including regime warmup. */
export function inspectSearchEvaluationWorkload(input: {
  symbols: readonly string[];
  timeframe: string;
  windows: readonly SearchWindowRange[];
}): SearchEvaluationWorkload {
  if (input.windows.length > MAX_SEARCH_EVALUATION_WINDOWS) {
    return {
      ok: false,
      code: "WINDOW_LIMIT_EXCEEDED",
      windowCount: input.windows.length,
      totalCandles: null,
      limit: MAX_SEARCH_EVALUATION_WINDOWS,
    };
  }
  if (!isSupportedTimeframe(input.timeframe)) {
    return {
      ok: false,
      code: "TIMEFRAME_UNSUPPORTED",
      windowCount: input.windows.length,
      totalCandles: null,
      limit: 0,
    };
  }
  const intervalMs = resolveTimeframe(input.timeframe).intervalMs;
  const candlesPerSymbol = input.windows.reduce(
    (total, window) => total + expectedBarCount(window.fromOpenTime, window.toOpenTime, intervalMs),
    0,
  );
  const regimeContextPerSymbol =
    input.windows.length * REGIME_CONTEXT_CANDLES_PER_WINDOW;
  const totalCandles = (candlesPerSymbol + regimeContextPerSymbol) * input.symbols.length;
  if (!Number.isSafeInteger(totalCandles) || totalCandles > MAX_SEARCH_EVALUATION_CANDLES) {
    return {
      ok: false,
      code: "CANDLE_LIMIT_EXCEEDED",
      windowCount: input.windows.length,
      totalCandles: Number.isSafeInteger(totalCandles) ? totalCandles : null,
      limit: MAX_SEARCH_EVALUATION_CANDLES,
    };
  }
  return { ok: true, windowCount: input.windows.length, totalCandles };
}

export function searchEvaluationWorkloadErrorKo(
  result: Exclude<SearchEvaluationWorkload, { ok: true }>,
): string {
  if (result.code === "WINDOW_LIMIT_EXCEEDED") {
    return `탐색 검증 구간은 최대 ${result.limit}개까지 설정할 수 있습니다.`;
  }
  if (result.code === "CANDLE_LIMIT_EXCEEDED") {
    return `검색 구간 전체의 요청 캔들이 안전 한도 ${result.limit.toLocaleString()}개를 초과합니다. 기간, 마켓 또는 구간 수를 줄이세요.`;
  }
  return "지원하지 않는 시간봉의 탐색 데이터 한도를 확인할 수 없습니다.";
}
