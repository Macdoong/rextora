"use client";
import { useResultsMotion } from "./useResultsMotion";

export function ResultsMetricValue({ value, scope, format }: {
  value: number | null | undefined;
  scope: string;
  format: (value: number | null | undefined) => string;
}) {
  const animated = useResultsMotion(value == null || !Number.isFinite(value) ? null : [value], scope);
  return <span aria-label={format(value)} aria-live="off">{format(value == null ? value : animated?.[0] ?? value)}</span>;
}
