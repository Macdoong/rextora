import type { ResearchSegment } from "./split";

export type PartitionPurpose = "materialize" | "evaluate" | "replay" | "summarize" | "optimize";

export interface AccessAttempt {
  at: string;
  segment: ResearchSegment;
  purpose: PartitionPurpose;
  allowed: boolean;
  reason: string;
}

export interface AccessAudit {
  attempts: AccessAttempt[];
  holdoutEvaluationCount: number;
}

export function createAccessAudit(): AccessAudit & {
  request(segment: ResearchSegment, purpose: PartitionPurpose, now?: number): { allowed: boolean; reason: string };
} {
  const attempts: AccessAttempt[] = [];
  return {
    attempts,
    get holdoutEvaluationCount() {
      return attempts.filter((item) => item.segment === "holdout" && item.purpose !== "materialize" && item.allowed).length;
    },
    request(segment, purpose, now = Date.now()) {
      const evaluation = purpose !== "materialize";
      const allowed = !(segment === "holdout" && evaluation);
      const reason = allowed
        ? segment === "holdout"
          ? "최종 보류 구간 파일을 쓰기만 합니다. 결과는 계산하지 않습니다."
          : "허용된 연구 접근입니다."
        : "최종 보류 구간의 평가, 재생, 요약, 최적화는 거부했습니다.";
      attempts.push({
        at: new Date(now).toISOString(),
        segment,
        purpose,
        allowed,
        reason,
      });
      return { allowed, reason };
    },
  };
}

export function assertPartitionAccess(
  audit: ReturnType<typeof createAccessAudit>,
  segment: ResearchSegment,
  purpose: PartitionPurpose,
): void {
  const decision = audit.request(segment, purpose);
  if (!decision.allowed) {
    throw new Error(decision.reason);
  }
}
