export interface IndicatorSpec {
  id: string;
  labelKo: string;
  fullFeature: "available" | "unavailable";
  reducedFeature: "available" | "unavailable";
  synthetic: "available" | "unavailable";
  inFrozenScore: boolean;
}

export const INDICATOR_REGISTRY: IndicatorSpec[] = [
  { id: "book-imbalance", labelKo: "호가 잔량 불균형", fullFeature: "available", reducedFeature: "unavailable", synthetic: "available", inFrozenScore: true },
  { id: "order-flow-imbalance", labelKo: "주문 흐름 불균형", fullFeature: "available", reducedFeature: "unavailable", synthetic: "available", inFrozenScore: false },
  { id: "aggressive-flow", labelKo: "공격적 체결", fullFeature: "available", reducedFeature: "available", synthetic: "available", inFrozenScore: true },
  { id: "trade-flow-change", labelKo: "짧은 체결 흐름 변화", fullFeature: "available", reducedFeature: "unavailable", synthetic: "available", inFrozenScore: false },
  { id: "one-minute", labelKo: "1분 모멘텀", fullFeature: "available", reducedFeature: "available", synthetic: "available", inFrozenScore: true },
  { id: "five-minute", labelKo: "5분 모멘텀", fullFeature: "available", reducedFeature: "available", synthetic: "available", inFrozenScore: true },
  { id: "vwap", labelKo: "VWAP 차이", fullFeature: "available", reducedFeature: "available", synthetic: "available", inFrozenScore: true },
  { id: "volatility", labelKo: "변동성", fullFeature: "available", reducedFeature: "available", synthetic: "available", inFrozenScore: false },
  { id: "spread", labelKo: "스프레드", fullFeature: "available", reducedFeature: "unavailable", synthetic: "available", inFrozenScore: false },
  { id: "liquidity", labelKo: "호가 잔량", fullFeature: "available", reducedFeature: "unavailable", synthetic: "available", inFrozenScore: false },
];

export const PROPOSED_STREAMS = [
  {
    id: "diff-depth",
    labelKo: "차이 호가 스트림",
    activate: false,
    noteKo: "전체 호가를 유지하려면 REST 스냅샷과 pu 연속 검사가 필요합니다. 이번 단계에서는 켜지 않습니다.",
  },
  {
    id: "open-interest",
    labelKo: "미결제약정",
    activate: false,
    noteKo: "공식 조회가 있으나 현재 점수는 이 값을 쓰지 않습니다.",
  },
  {
    id: "liquidation",
    labelKo: "청산 스트림",
    activate: false,
    noteKo: "공개 기록 파일은 확인한 경로에서 찾지 못했습니다. 상시 스트림은 열지 않습니다.",
  },
] as const;
