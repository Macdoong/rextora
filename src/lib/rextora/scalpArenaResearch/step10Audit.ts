/**
 * STEP 10 findings taken from the code that actually ran.
 * The old manifest sentence was not an executed split.
 */
export interface Step10LeakageFindings {
  splitCodePresent: false;
  documentedRuleAssignedCrossingWindowsToEarlierSegment: true;
  thatAssignmentWasExecuted: false;
  fullSampleWasEvaluated: true;
  holdoutFlagSource: "hardcoded-false";
  futureValidationPricesEnteredDevelopmentResults: false;
  classification: "exploratory";
  reasonKo: string;
}

export function auditStep10Leakage(): Step10LeakageFindings {
  return {
    splitCodePresent: false,
    documentedRuleAssignedCrossingWindowsToEarlierSegment: true,
    thatAssignmentWasExecuted: false,
    fullSampleWasEvaluated: true,
    holdoutFlagSource: "hardcoded-false",
    futureValidationPricesEnteredDevelopmentResults: false,
    classification: "exploratory",
    reasonKo: "10단계 코드는 시간을 60/20/20으로 나누지 않았습니다. 경계를 넘는 결과를 앞 구간에 넣는 문장은 기록에만 있었고 실행되지 않았습니다. 120초 표본 전체를 평가했으므로 그 데이터는 이미 본 탐색 자료입니다. 검증 구간이나 최종 보류 구간의 미래 가격이 개발 성적에 들어간 것은 아닙니다. 개발 성적 자체가 없었습니다. HOLDOUT_ACCESSED=false는 접근 기록이 아니라 코드에 적힌 고정 값입니다.",
  };
}

export const STEP10_EXPLORATORY_PATHS = [
  "live/2026-11-30T08-37-50-952Z/events.jsonl",
  "live/2026-11-30T08-43-12-823Z/events.jsonl",
  "historical/binance-vision/BTCUSDT/2026-11-29",
] as const;
