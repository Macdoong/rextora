/** Session-snapshotted, advisory Paper risk review settings. */
export const DEFAULT_PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD_PCT = 5;
export const MIN_PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD_PCT = 1;
export const MAX_PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD_PCT = 25;

export function normalizePaperDrawdownDeviationAlertThresholdPct(
  value: unknown,
): number {
  if (value === undefined) {
    return DEFAULT_PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD_PCT;
  }
  if (
    typeof value !== "number" || !Number.isFinite(value) ||
    value < MIN_PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD_PCT ||
    value > MAX_PAPER_DRAWDOWN_DEVIATION_ALERT_THRESHOLD_PCT ||
    Math.round(value * 2) !== value * 2
  ) {
    throw new Error("INVALID_PAPER_DRAWDOWN_ALERT_THRESHOLD");
  }
  return value;
}
