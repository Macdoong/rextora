export type ResearchSegment = "development" | "validation" | "holdout";

export interface TimeWindow {
  start: number;
  end: number;
}

export interface ChronologicalSplit {
  start: number;
  end: number;
  development: TimeWindow;
  validation: TimeWindow;
  holdout: TimeWindow;
}

export const CORRECTED_SPLIT_RULE = {
  development: 0.6,
  validation: 0.2,
  holdout: 0.2,
  invariant: "decisionTime >= splitStart && entryTime >= decisionTime && exitTime >= entryTime && exitTime < splitEnd",
  crossing: "경계를 넘는 결과는 앞 구간에 넣지 않고 거절합니다.",
} as const;

/** Boundaries use the observed clock and are fixed before any outcome is calculated. */
export function chronologicalSplit(start: number, end: number): ChronologicalSplit {
  if (!(end > start)) {
    throw new Error("구간을 나눌 시간 범위가 없습니다.");
  }
  const span = end - start;
  const developmentEnd = start + span * 0.6;
  const validationEnd = start + span * 0.8;
  return {
    start,
    end,
    development: { start, end: developmentEnd },
    validation: { start: developmentEnd, end: validationEnd },
    holdout: { start: validationEnd, end },
  };
}

export function segmentOf(split: ChronologicalSplit, time: number): ResearchSegment | null {
  if (time < split.start || time > split.end) return null;
  if (time < split.development.end) return "development";
  if (time < split.validation.end) return "validation";
  return "holdout";
}

export interface WindowCheck {
  ok: boolean;
  reason: string | null;
}

/**
 * Warm-up events may inform a decision inside the segment.
 * The outcome itself must open and close before the segment ends.
 */
export function evaluationWindowAllowed(input: {
  segment: TimeWindow;
  decisionTime: number;
  entryTime: number;
  exitTime: number;
}): WindowCheck {
  if (input.decisionTime < input.segment.start) {
    return { ok: false, reason: "결정 시각이 구간 시작보다 이릅니다." };
  }
  if (input.entryTime < input.decisionTime) {
    return { ok: false, reason: "진입 시각이 결정 시각보다 이릅니다." };
  }
  if (input.exitTime < input.entryTime) {
    return { ok: false, reason: "청산 시각이 진입 시각보다 이릅니다." };
  }
  if (input.exitTime >= input.segment.end) {
    return { ok: false, reason: "청산 시각이 구간 끝에 닿거나 넘습니다. 앞 구간에 넣지 않습니다." };
  }
  if (input.decisionTime >= input.segment.end) {
    return { ok: false, reason: "결정 시각이 구간 밖에 있습니다." };
  }
  return { ok: true, reason: null };
}
