import { ALL_SEARCH_SPACES } from "@/src/lib/rextora/strategySearch/searchSpaces";

export const SEARCH_FAMILY_GATE_PASS_HYPOTHESIS_RULE =
  "search_family_gate_pass_count_at_least_one_v1" as const;

const SEARCH_SPACE_LABEL_OVERRIDES_KO: Readonly<Record<string, string>> = {
  order_block: "오더블럭",
  fvg: "FVG",
  trendline: "추세선",
  support_resistance: "지지·저항",
  supply_demand: "공급·수요",
};

/** Existing hypothesis field names say "family", but evidence is attributed to every canonical Search space. */
export const SEARCH_FAMILY_LABELS_KO: Readonly<Record<string, string>> =
  Object.freeze(Object.fromEntries(ALL_SEARCH_SPACES.map((space) => [
    space.id,
    SEARCH_SPACE_LABEL_OVERRIDES_KO[space.id] ?? space.labelKo,
  ])));

export const SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA =
  "탐색이 정상 완료되고 평가 표본이 충분한데도 통과 후보가 없으면 가설을 지지하지 않습니다. 실행 실패나 표본 부족은 판정 불가로 남깁니다.";

export function searchFamilyGatePassClaim(patternSpaceLabelKo: string): string {
  return `선택한 ${patternSpaceLabelKo.trim()} 탐색 공간의 일부 명시적 규칙 조합은 사용자가 설정한 탐색 내부 통과 기준을 충족할 수 있습니다.`;
}

export function searchFamilyGatePassPrediction(patternSpaceLabelKo: string): string {
  return `완료된 탐색의 저장 결과에서 ${patternSpaceLabelKo.trim()} 계열의 내부 통과 후보가 한 개 이상 기록되는지 확인합니다.`;
}

export type SearchFamilyGatePassHypothesisOutcome = {
  rule: typeof SEARCH_FAMILY_GATE_PASS_HYPOTHESIS_RULE;
  status: "prediction_met" | "prediction_not_met" | "inconclusive";
  criteriaKo: string;
  evaluatedTrialCount: number | null;
  gatePassedTrialCount: number | null;
  explanationKo: string;
  limitationKo: string;
};

export function matchesSearchFamilyGatePassHypothesis(input: {
  patternSpaceLabelKo: string;
  hypothesisKo: string;
  testablePredictionKo: string;
  falsificationCriteriaKo: string;
}): boolean {
  const label = input.patternSpaceLabelKo.trim();
  return Boolean(label) &&
    input.hypothesisKo.trim() === searchFamilyGatePassClaim(label) &&
    input.testablePredictionKo.trim() ===
      searchFamilyGatePassPrediction(label) &&
    input.falsificationCriteriaKo.trim() === SEARCH_FAMILY_GATE_PASS_FALSIFICATION_CRITERIA;
}

export function evaluateSearchFamilyGatePassHypothesis(input: {
  patternSpaceLabelKo: string;
  hypothesisKo: string;
  testablePredictionKo: string;
  falsificationCriteriaKo: string;
  jobStatus: string;
  jobFinished: boolean;
  spaceStatus: string;
  evidenceCoverage: "complete" | "partial" | "unavailable";
  evaluatedTrialCount: number | null;
  gatePassedTrialCount: number | null;
  /** True only when the persisted evidence meets the planned search-space allocation. */
  sampleSufficient: boolean | null;
}): SearchFamilyGatePassHypothesisOutcome | null {
  if (!matchesSearchFamilyGatePassHypothesis(input)) return null;

  const countsValid =
    input.evidenceCoverage === "complete" &&
    Number.isSafeInteger(input.evaluatedTrialCount) &&
    Number.isSafeInteger(input.gatePassedTrialCount) &&
    (input.evaluatedTrialCount ?? -1) > 0 &&
    (input.gatePassedTrialCount ?? -1) >= 0 &&
    (input.gatePassedTrialCount ?? Infinity) <= (input.evaluatedTrialCount ?? -1);
  const terminalSearch =
    input.jobStatus === "completed" &&
    input.jobFinished &&
    (input.spaceStatus === "completed" || input.spaceStatus === "exhausted");

  let status: SearchFamilyGatePassHypothesisOutcome["status"] = "inconclusive";
  let explanationKo =
    "완료된 탐색과 전체 실험 귀속 근거를 확인할 수 없어 판정하지 않았습니다.";
  let evaluatedTrialCount: number | null = null;
  let gatePassedTrialCount: number | null = null;

  if (countsValid) {
    evaluatedTrialCount = input.evaluatedTrialCount;
    gatePassedTrialCount = input.gatePassedTrialCount;
  }

  if (terminalSearch && countsValid && (input.gatePassedTrialCount ?? 0) > 0) {
    status = "prediction_met";
    explanationKo = `저장 실험 ${evaluatedTrialCount}개 중 ${gatePassedTrialCount}개가 해당 탐색 내부 게이트를 통과했습니다.`;
  } else if (
    terminalSearch &&
    input.spaceStatus === "completed" &&
    countsValid &&
    input.gatePassedTrialCount === 0 &&
    input.sampleSufficient === true
  ) {
    status = "prediction_not_met";
    explanationKo = `정상 완료된 해당 탐색 영역에서 저장 실험 ${evaluatedTrialCount}개를 확인했지만, 내부 게이트 통과 후보는 기록되지 않았습니다.`;
  } else if (
    terminalSearch &&
    input.spaceStatus === "completed" &&
    countsValid &&
    input.gatePassedTrialCount === 0
  ) {
    explanationKo = input.sampleSufficient === false
      ? "해당 탐색 영역이 완료되었지만 사전에 배정된 평가 표본 수를 채우지 못해 가설 판정을 보류했습니다."
      : "저장된 평가 근거만으로는 사전에 배정된 표본 수 충족 여부를 확인할 수 없어 가설 판정을 보류했습니다.";
  }

  return {
    rule: SEARCH_FAMILY_GATE_PASS_HYPOTHESIS_RULE,
    status,
    criteriaKo: "완료된 해당 탐색 영역의 내부 게이트 통과 후보 1개 이상",
    evaluatedTrialCount,
    gatePassedTrialCount,
    explanationKo,
    limitationKo:
      "이 결과는 저장된 탐색 영역의 개수 기준만 평가합니다. 자연어 가설의 인과 설명, 미사용 표본 성과, 전략 적합성, 추천 또는 Paper·Live 권한을 검증하지 않습니다.",
  };
}
