import type { ConditionGroup } from "@/src/lib/rextora/strategy/definition/types";

export type StrategyIntegrityKind =
  | "validated_condition_tree"
  | "validated_event_sequence"
  | "parameter_driven"
  | "incomplete_missing_conditions"
  | "invalid";

export interface StrategyIntegrityResult {
  kind: StrategyIntegrityKind;
  isValidForConfirmation: boolean;
  entryLongCount: number;
  entryShortCount: number;
  badgeLabelKo: string;
  badgeTone: "success" | "info" | "warning" | "danger";
  summaryKo: string;
  blockingReasonsKo: string[];
}

export function countConditionsInGroup(group: ConditionGroup | null | undefined): number {
  if (!group || !Array.isArray(group.children)) return 0;
  let total = 0;
  for (const child of group.children) {
    if (child.type === "group") {
      total += countConditionsInGroup(child);
    } else {
      total += 1;
    }
  }
  return total;
}

export interface StrategyIntegrityInput {
  strategyType?: string | null;
  locked?: boolean;
  isSearchDerived?: boolean;
  hasParams?: boolean;
  hasEventSequence?: boolean;
  invalidEventSequence?: boolean;
  hasUnsupportedSchema?: boolean;
  hasUnsupportedStrategyType?: boolean;
  longGroup?: ConditionGroup | null;
  shortGroup?: ConditionGroup | null;
}

/**
 * Classifies a strategy truthfully without inventing missing conditions or
 * mutating historical strategy payloads.
 */
export function evaluateStrategyIntegrity(
  input: StrategyIntegrityInput,
): StrategyIntegrityResult {
  const entryLongCount = countConditionsInGroup(input.longGroup);
  const entryShortCount = countConditionsInGroup(input.shortGroup);
  const totalEntryCount = entryLongCount + entryShortCount;

  if (input.hasUnsupportedSchema || input.hasUnsupportedStrategyType) {
    return {
      kind: "invalid",
      isValidForConfirmation: false,
      entryLongCount,
      entryShortCount,
      badgeLabelKo: "정의 확인 필요",
      badgeTone: "danger",
      summaryKo: "저장된 전략 스키마 또는 전략 유형을 현재 빌더가 안전하게 해석할 수 없습니다.",
      blockingReasonsKo: ["지원되지 않는 전략 정의입니다. 원본 보존을 위해 편집과 실행이 차단됩니다."],
    };
  }

  if (input.invalidEventSequence) {
    return {
      kind: "invalid",
      isValidForConfirmation: false,
      entryLongCount,
      entryShortCount,
      badgeLabelKo: "시퀀스 오류",
      badgeTone: "danger",
      summaryKo: "이벤트 시퀀스 정의가 유효하지 않아 검증 완료로 표시할 수 없습니다.",
      blockingReasonsKo: ["유효하지 않은 이벤트 시퀀스 정의가 포함되어 있습니다."],
    };
  }

  if (input.hasEventSequence) {
    return {
      kind: "validated_event_sequence",
      isValidForConfirmation: true,
      entryLongCount,
      entryShortCount,
      badgeLabelKo: "이벤트 시퀀스",
      badgeTone: "success",
      summaryKo: "유효한 이벤트 시퀀스 규칙이 저장되어 있습니다.",
      blockingReasonsKo: [],
    };
  }

  if (totalEntryCount > 0) {
    return {
      kind: "validated_condition_tree",
      isValidForConfirmation: true,
      entryLongCount,
      entryShortCount,
      badgeLabelKo: `조건 ${totalEntryCount}개`,
      badgeTone: "success",
      summaryKo: `롱 진입 조건 ${entryLongCount}개 · 숏 진입 조건 ${entryShortCount}개가 설정되어 있습니다.`,
      blockingReasonsKo: [],
    };
  }

  if (input.locked || input.strategyType === "safe_params" || (input.isSearchDerived && input.hasParams)) {
    return {
      kind: "parameter_driven",
      isValidForConfirmation: true,
      entryLongCount: 0,
      entryShortCount: 0,
      badgeLabelKo: "파라미터 기반",
      badgeTone: "info",
      summaryKo: "이 전략은 조건 트리 대신 검증된 파라미터 엔진 규칙으로 동작합니다. 아래 파라미터에서 실제 기준을 확인하세요.",
      blockingReasonsKo: [],
    };
  }

  return {
    kind: "incomplete_missing_conditions",
    isValidForConfirmation: false,
    entryLongCount: 0,
    entryShortCount: 0,
    badgeLabelKo: "조건 미입력",
    badgeTone: "warning",
    summaryKo: "진입 조건(롱 또는 숏)이 비어 있어 검증 완료·합격 상태로 표시할 수 없습니다.",
    blockingReasonsKo: ["필수 진입 조건이 설정되지 않았습니다. 매수 또는 매도 조건을 1개 이상 추가하세요."],
  };
}

/** Distinct display identity so same-name strategies are always distinguishable. */
export function formatStrategyDistinctIdentity(strategy: {
  id: string;
  name: string;
  timeframe?: string | null;
  strategyRevision?: number | string | null;
  createdAt?: string | null;
}): { title: string; meta: string } {
  const shortId = strategy.id.length > 10 ? strategy.id.slice(-8) : strategy.id;
  const tf = strategy.timeframe && strategy.timeframe !== "unknown" ? strategy.timeframe : null;
  const revRaw =
    strategy.strategyRevision != null && String(strategy.strategyRevision).trim() !== ""
      ? String(strategy.strategyRevision).trim().replace(/^v/, "")
      : null;
  const rev = revRaw
    ? revRaw.length > 10
      ? `v${revRaw.slice(0, 6)}`
      : `v${revRaw}`
    : null;
  const date = strategy.createdAt && Number.isFinite(Date.parse(strategy.createdAt))
    ? new Date(strategy.createdAt).toLocaleDateString("ko-KR")
    : null;
  return {
    title: strategy.name,
    meta: [tf, rev, `#${shortId}`, date].filter(Boolean).join(" · "),
  };
}
