/**
 * STEP 17에서 고정한 연구 상태.
 * 가장 큰 총수익 점추정과, 구간이 있는 양의 결과는 서로 다릅니다.
 * 지표 점수를 수익 확률로 바꾸지 않습니다.
 */
export const ARENA_RESEARCH_STATUS = {
  stoppingRule: "GROSS_EDGE_ONLY",
  qualifiedStrategies: 0,
  qualifiedHypotheses: 0,
  profitabilityValidated: false,
  researchStatus: "STOPPED",
  largestGrossPointEstimate: {
    hypothesis: "H12",
    direction: "original",
    grossEdgeBps: 1.6892,
    sampleCount: 186,
    confidenceIntervalBps: null,
  },
  supportedPositiveGrossEdge: {
    hypothesis: "H11",
    direction: "inverse",
    grossEdgeBps: 0.4021,
    intervalLowBps: 0.2222,
    intervalHighBps: 0.5999,
    afterModeledRoundTrip14Bps: -13.5979,
  },
  modeledRoundTripBps: 14,
  economicEdgeBps: -13.5979,
} as const;

export const UNVALIDATED_SIGNAL_NOTE =
  "지표 점수는 시장 관측입니다. 진입 조건은 검증된 승률이나 수익 추천이 아닙니다. 자동 진입은 하지 않습니다.";
