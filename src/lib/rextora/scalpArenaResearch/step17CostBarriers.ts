import { STEP17_COST_BPS, STEP17_ROUND_TRIP_14BP } from "./step17Hypotheses";

/** Basis points are round-trip price-return costs, not per-side fees. */
export function bpsToFraction(bps: number): number {
  return bps / 10_000;
}

export function fractionToBps(fraction: number): number | null {
  return Number.isFinite(fraction) ? fraction * 10_000 : null;
}

export function costAdjustedMean(grossMean: number | null, roundTripBps: number): number | null {
  if (grossMean == null || !Number.isFinite(grossMean)) return null;
  return grossMean - bpsToFraction(roundTripBps);
}

export function breakEvenRoundTripBps(grossMean: number | null): number | null {
  return grossMean == null ? null : fractionToBps(grossMean);
}

export const STEP17_COST_NOTE_KO = "0, 4, 8, 12, 14, 20, 30은 왕복 가격 비용(bp)입니다. STEP 16의 가정은 테이커 5bp와 체결 조정 2bp를 각 방향에 더해 왕복 14bp입니다. 계정에서 측정한 수수료가 아닙니다. 0bp 이익은 체결 가능한 전략 이익이 아닙니다.";

export function costGrid(grossMean: number | null): Record<string, number | null> {
  return Object.fromEntries(STEP17_COST_BPS.map((bps) => [String(bps), costAdjustedMean(grossMean, bps)]));
}

export function step16RoundTripFraction(): number {
  return STEP17_ROUND_TRIP_14BP;
}
