import type { ResearchSegment } from "./split";

export interface Step13AccessAttempt {
  segment: ResearchSegment | "engineering";
  purpose: "materialize" | "evaluate" | "replay" | "summarize";
  allowed: boolean;
  reason: string;
}

/** STEP 13 may write every partition. Only development may be read for results. */
export function requestStep13Access(
  attempts: Step13AccessAttempt[],
  segment: ResearchSegment,
  purpose: Step13AccessAttempt["purpose"],
): { allowed: boolean; reason: string } {
  const writing = purpose === "materialize";
  const allowed = writing || segment === "development";
  const reason = allowed
    ? segment === "development"
      ? "개발 구간만 결과 계산에 사용합니다."
      : "파일을 저장만 합니다. 결과는 계산하지 않습니다."
    : "검증 구간과 최종 보류 구간의 결과 계산은 거부했습니다.";
  attempts.push({ segment, purpose, allowed, reason });
  return { allowed, reason };
}
