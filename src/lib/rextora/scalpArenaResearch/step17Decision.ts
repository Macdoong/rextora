import { STEP17_HOLM_ALPHA, STEP17_MIN_NET_EDGE, STEP17_MIN_NON_OVERLAP, STEP17_ROUND_TRIP_14BP } from "./step17Hypotheses";

export type StoppingRule =
  | "NO_DEMONSTRATED_EDGE"
  | "GROSS_EDGE_ONLY"
  | "INSUFFICIENT_EVIDENCE"
  | "REPLICATION_FAILED"
  | "CANDIDATE_FOR_INDEPENDENT_VALIDATION";

export interface AdvancementInput {
  grossMean: number | null;
  net14: number | null;
  blockB: number | null;
  blockC: number | null;
  nonOverlapping: number;
  meanWithoutBest: number | null;
  holmP: number | null;
  ciLow: number | null;
  halfCiLow: number | null;
  doubleCiLow: number | null;
}

export function advancementDecision(input: AdvancementInput): { pass: boolean; reasons: string[] } {
  const reasons: string[] = [];
  if (!(input.grossMean != null && input.grossMean > 0)) reasons.push("총 예측 수익률이 양수가 아닙니다.");
  if (!(input.net14 != null && input.net14 > 0)) reasons.push("왕복 14bp를 뺀 기대 수익률이 양수가 아닙니다.");
  if (!(input.net14 != null && input.net14 >= STEP17_MIN_NET_EDGE)) reasons.push("비용 이후 점추정이 1bp보다 작습니다.");
  if (!(input.blockB != null && input.blockB > 0 && input.blockC != null && input.blockC > 0)) reasons.push("뒤쪽 두 시간 블록이 모두 양수가 아닙니다.");
  if (input.nonOverlapping < STEP17_MIN_NON_OVERLAP) reasons.push("겹치지 않는 관측이 200개보다 적습니다.");
  if (!(input.meanWithoutBest != null && input.meanWithoutBest > 0)) reasons.push("가장 큰 이익 관측을 빼면 평균이 양수가 아닙니다.");
  if (!(input.holmP != null && input.holmP < STEP17_HOLM_ALPHA)) reasons.push("홀름 보정 p값이 0.05보다 작지 않습니다.");
  if (!(input.ciLow != null && input.ciLow > STEP17_ROUND_TRIP_14BP)) reasons.push("기본 블록 길이의 신뢰구간 하한이 왕복 14bp를 넘지 않습니다.");
  if (!(input.halfCiLow != null && input.halfCiLow > STEP17_ROUND_TRIP_14BP && input.doubleCiLow != null && input.doubleCiLow > STEP17_ROUND_TRIP_14BP)) {
    reasons.push("블록 길이를 절반 또는 두 배로 바꾼 신뢰구간 하한이 왕복 14bp를 넘지 않습니다.");
  }
  return { pass: reasons.length === 0, reasons };
}

export function stoppingRule(input: {
  advancing: number;
  grossEdgeButCostKills: boolean;
  inferencePossible: boolean;
  replication: "not-run" | "passed" | "failed" | "not-applicable";
}): StoppingRule {
  if (input.advancing > 0 && input.replication === "passed") return "CANDIDATE_FOR_INDEPENDENT_VALIDATION";
  if (input.advancing > 0 && input.replication === "failed") return "REPLICATION_FAILED";
  if (input.advancing > 0 && input.replication === "not-run") return "INSUFFICIENT_EVIDENCE";
  if (!input.inferencePossible) return "INSUFFICIENT_EVIDENCE";
  if (input.grossEdgeButCostKills) return "GROSS_EDGE_ONLY";
  return "NO_DEMONSTRATED_EDGE";
}

export function continuationJustified(rule: StoppingRule): boolean {
  return rule === "CANDIDATE_FOR_INDEPENDENT_VALIDATION";
}
