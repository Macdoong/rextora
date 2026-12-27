/**
 * Format a stored numeric percentage with its declared unit.
 *
 * Research and backtest metrics store ratios (0.10 means 10%). Some older
 * display inputs are already percentage points (10 means 10%). The caller
 * must name the unit; magnitude is not a reliable unit detector.
 */
export type StoredPercentageUnit = "ratio" | "percent";

export function toPercentagePoints(
  value: number | null | undefined,
  unit: StoredPercentageUnit,
): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return unit === "ratio" ? value * 100 : value;
}

export function formatStoredPercentage(
  value: number | null | undefined,
  unit: StoredPercentageUnit,
  decimals = 2,
): string | null {
  const percentagePoints = toPercentagePoints(value, unit);
  return percentagePoints == null ? null : `${percentagePoints.toFixed(decimals)}%`;
}
