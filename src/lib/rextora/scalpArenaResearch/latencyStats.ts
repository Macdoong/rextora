export interface DurationSummary {
  count: number;
  median: number | null;
  p95: number | null;
  max: number | null;
  missing: number;
  negative: number;
  clockDependent: boolean;
  noteKo: string;
}

export function percentile(sorted: number[], ratio: number): number | null {
  if (sorted.length === 0) return null;
  const index = Math.min(sorted.length - 1, Math.max(0, Math.ceil(ratio * sorted.length) - 1));
  return sorted[index] ?? null;
}

export function summarizeDurations(input: {
  values: number[];
  missing: number;
  negative?: number;
  clockDependent: boolean;
  noteKo: string;
}): DurationSummary {
  const finite = input.values.filter((value) => Number.isFinite(value) && value >= 0).sort((a, b) => a - b);
  return {
    count: finite.length,
    median: percentile(finite, 0.5),
    p95: percentile(finite, 0.95),
    max: finite.length ? finite[finite.length - 1] ?? null : null,
    missing: input.missing,
    negative: input.negative ?? 0,
    clockDependent: input.clockDependent,
    noteKo: input.noteKo,
  };
}
