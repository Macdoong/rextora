/** Shared browser-safe threshold for Search planning and persisted evidence. */
export const RISK_CONCENTRATION_MIN_ACTIVE_MONTHS = 12;

/** Warn when a Search window is too short to satisfy the persisted concentration screen. */
export function searchRiskScreenScopeWarning(createBody: unknown): string | null {
  if (!createBody || typeof createBody !== "object" || Array.isArray(createBody)) return null;
  const windows = (createBody as Record<string, unknown>).evaluationWindows;
  if (!Array.isArray(windows) || windows.length === 0) return null;
  const windowMonthCounts: number[] = [];
  for (const window of windows) {
    if (!window || typeof window !== "object" || Array.isArray(window)) return null;
    const { fromOpenTime, toOpenTime } = window as Record<string, unknown>;
    if (
      typeof fromOpenTime !== "number" || !Number.isSafeInteger(fromOpenTime) ||
      typeof toOpenTime !== "number" || !Number.isSafeInteger(toOpenTime) ||
      fromOpenTime >= toOpenTime
    ) return null;
    const start = new Date(fromOpenTime);
    const end = new Date(toOpenTime);
    if (!Number.isFinite(start.getTime()) || !Number.isFinite(end.getTime())) return null;
    let month = Date.UTC(start.getUTCFullYear(), start.getUTCMonth(), 1);
    const endMonth = Date.UTC(end.getUTCFullYear(), end.getUTCMonth(), 1);
    let monthCount = 0;
    while (month <= endMonth) {
      monthCount += 1;
      if (monthCount >= RISK_CONCENTRATION_MIN_ACTIVE_MONTHS) break;
      const date = new Date(month);
      month = Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 1);
    }
    windowMonthCounts.push(monthCount);
  }
  const shortestWindowMonths = Math.min(...windowMonthCounts);
  if (shortestWindowMonths >= RISK_CONCENTRATION_MIN_ACTIVE_MONTHS) return null;
  return `평가 구간 중 가장 짧은 구간은 달력상 ${shortestWindowMonths}개월만 포함합니다. 월별 위험 집중도 심사는 각 구간에서 실제 활성 월 ${RISK_CONCENTRATION_MIN_ACTIVE_MONTHS}개월 이상이 필요하므로 이 계획으로는 통과할 수 없습니다. 기간을 늘리거나 이번 탐색을 예비 조사로 진행하세요.`;
}
