import { LOCKED_THRESHOLDS } from "./step16TradeFeatures";
import { STEP15_HOLDOUT_DATES, STEP15_QUARANTINE_DATES, STEP15_VALIDATION_DATES } from "./step15Dataset";
import { STEP16_UNIVERSE } from "./step16Dataset";

/** Research is not a validated strategy. */
export const STEP17_VALIDATED = false;

export const STEP17_MAX_COMPARISONS = 5_000;
export const STEP17_DECISION_CADENCE_SEC = 60;
export const STEP17_PRIMARY_BLOCK_OBSERVATIONS = 30;
export const STEP17_MIN_NON_OVERLAP = 200;
export const STEP17_MIN_BLOCKS = 8;
export const STEP17_HOLM_ALPHA = 0.05;
export const STEP17_MIN_NET_EDGE = 0.0001;
export const STEP17_ROUND_TRIP_14BP = 0.0014;
export const STEP17_RANDOM_SEED = 171615;

/** Round-trip price-return costs. These are not per-side fees. */
export const STEP17_COST_BPS = [0, 4, 8, 12, 14, 20, 30] as const;

export const STEP17_HORIZONS = [1, 3, 5, 15, 30, 60, 120, 300, 900] as const;

export const STEP17_STRENGTH_GROUPS = ["bottom1", "bottom5", "bottom10", "middle", "top10", "top5", "top1"] as const;

export const STEP17_CONDITIONS = [
  "up",
  "down",
  "side",
  "lowvol",
  "highvol",
  "lowintensity",
  "highintensity",
  "persistBuy",
  "persistSell",
] as const;

export const STEP17_RARE_RATES = [
  { id: "1pct", rate: 0.01 },
  { id: "0.5pct", rate: 0.005 },
  { id: "0.1pct", rate: 0.001 },
  { id: "0.05pct", rate: 0.0005 },
] as const;

export const STEP17_DISCOVERY = { symbol: "BTCUSDT" as const, from: "2025-12-01", to: "2025-12-30" };
export const STEP17_CALIBRATION = { from: "2025-12-01", to: "2025-12-10" };
export const STEP17_CHECK = { from: "2025-12-11", to: "2025-12-30" };
export const STEP17_REPLICATION = { symbol: "BTCUSDT" as const, from: "2026-02-01", to: "2026-03-02" };

export const HYPOTHESIS_IDS = ["H01", "H02", "H03", "H04", "H05", "H06", "H07", "H08", "H09", "H10", "H11", "H12"] as const;
export type HypothesisId = (typeof HYPOTHESIS_IDS)[number];

export interface HypothesisSpec {
  id: HypothesisId;
  nameKo: string;
  formula: string;
  unit: string;
  lookbackSec: number[];
  primaryHorizonSec: number;
  expectationKo: string;
  inverseKo: string;
}

/**
 * Directions were fixed from the feature definition.
 * They were not chosen from STEP 16 profits.
 */
export const STEP17_HYPOTHESES: readonly HypothesisSpec[] = [
  {
    id: "H01",
    nameKo: "공격적 체결 불균형",
    formula: "(15초 공격적 매수 - 15초 공격적 매도) / 합",
    unit: "비율 [-1,1]",
    lookbackSec: [15],
    primaryHorizonSec: 15,
    expectationKo: "양수 불균형 뒤 가격이 오르고, 음수 불균형 뒤 가격이 내린다.",
    inverseKo: "같은 신호에서 반대 방향을 취한다.",
  },
  {
    id: "H02",
    nameKo: "체결 흐름 가속",
    formula: "직전 15초 불균형 - 그 앞 15초 불균형",
    unit: "비율 변화",
    lookbackSec: [15, 30],
    primaryHorizonSec: 15,
    expectationKo: "가속 부호와 같은 방향으로 가격이 움직인다.",
    inverseKo: "가속 부호의 반대로 가격이 움직인다.",
  },
  {
    id: "H03",
    nameKo: "짧은 가격 모멘텀",
    formula: "(직전 가격 - 60초 전 가격) / 60초 전 가격",
    unit: "가격 수익률",
    lookbackSec: [60],
    primaryHorizonSec: 60,
    expectationKo: "같은 방향으로 이어진다. 기준은 절대 수익률 0.0008이다.",
    inverseKo: "모멘텀의 반대로 움직인다.",
  },
  {
    id: "H04",
    nameKo: "짧은 가격 되돌림",
    formula: "60초 수익률의 부호를 뒤집는다",
    unit: "가격 수익률",
    lookbackSec: [60],
    primaryHorizonSec: 60,
    expectationKo: "절대 수익률 0.0015를 넘으면 반대 방향으로 되돌아온다.",
    inverseKo: "되돌림 대신 그 극단 방향으로 이어진다.",
  },
  {
    id: "H05",
    nameKo: "거래량 확인 가격 돌파",
    formula: "직전 60초 고가 또는 저가 돌파, 매수·매도 비율 0.55 이상, 강도 비율 1.2 이상",
    unit: "가격 거리 비율",
    lookbackSec: [60, 15],
    primaryHorizonSec: 60,
    expectationKo: "돌파 방향으로 이어진다.",
    inverseKo: "돌파 반대 방향으로 되돌아온다.",
  },
  {
    id: "H06",
    nameKo: "VWAP 이탈",
    formula: "(가격 - 300초 VWAP) / VWAP 의 부호를 뒤집는다",
    unit: "가격 비율",
    lookbackSec: [300],
    primaryHorizonSec: 300,
    expectationKo: "VWAP에서 벗어난 가격이 되돌아온다. 절대 이탈 0.0008 이상.",
    inverseKo: "이탈 방향으로 추세가 이어진다.",
  },
  {
    id: "H07",
    nameKo: "가격과 체결 흐름의 괴리",
    formula: "60초 수익률과 15초 불균형의 부호가 반대이고 둘 다 기준을 넘으면 불균형 방향을 따른다",
    unit: "불균형 비율",
    lookbackSec: [60, 15],
    primaryHorizonSec: 60,
    expectationKo: "가격이 아니라 공격적 체결 방향으로 움직인다.",
    inverseKo: "체결이 아니라 직전 가격 방향으로 움직인다.",
  },
  {
    id: "H08",
    nameKo: "변동성 압축 뒤 확대",
    formula: "15초 표준편차 / 300초 표준편차 < 0.7 이고 직전 60초 고가 또는 저가를 돌파",
    unit: "압축 비율과 돌파 방향",
    lookbackSec: [15, 300, 60],
    primaryHorizonSec: 60,
    expectationKo: "압축 뒤 돌파 방향으로 움직인다.",
    inverseKo: "돌파 반대 방향으로 되돌아온다.",
  },
  {
    id: "H09",
    nameKo: "극단적 체결 강도",
    formula: "15초 집계 체결 속도 / 300초 속도 >= 1.5 일 때 15초 불균형",
    unit: "불균형 비율",
    lookbackSec: [15, 300],
    primaryHorizonSec: 60,
    expectationKo: "매우 빠른 체결 구간에서 공격적 체결 방향으로 움직인다.",
    inverseKo: "그 구간에서 공격적 체결의 반대로 움직인다.",
  },
  {
    id: "H10",
    nameKo: "가격과 체결 방향의 일치",
    formula: "60초 수익률과 15초 불균형의 부호가 같고 둘 다 기준을 넘으면 그 방향",
    unit: "가격 수익률",
    lookbackSec: [60, 15],
    primaryHorizonSec: 60,
    expectationKo: "두 신호가 같은 방향일 때 그 방향으로 이어진다.",
    inverseKo: "둘이 같아도 반대 방향으로 움직인다.",
  },
  {
    id: "H11",
    nameKo: "지속적 방향 압력",
    formula: "30초 동안 양수인 1초 수익률 비율. 0.65 이상이면 상승, 0.35 이하면 하락",
    unit: "비율 [0,1]",
    lookbackSec: [30],
    primaryHorizonSec: 60,
    expectationKo: "같은 방향의 1초 수익률이 이어진 쪽으로 가격이 움직인다.",
    inverseKo: "그 압력이 소진되어 반대 방향으로 움직인다.",
  },
  {
    id: "H12",
    nameKo: "극단 관측 뒤 되돌림",
    formula: "보정 구간의 60초 절대 수익률 99백분위 이상이면 부호를 뒤집는다",
    unit: "가격 수익률",
    lookbackSec: [60],
    primaryHorizonSec: 60,
    expectationKo: "보정 구간에서 정한 극단 이동 뒤 가격이 되돌아온다.",
    inverseKo: "그 극단 이동이 같은 방향으로 이어진다.",
  },
];

export type ComparisonFamily = "confirmatory" | "exploratory" | "descriptive";

export interface ComparisonSpec {
  id: string;
  family: ComparisonFamily;
  hypothesis: HypothesisId | null;
  direction: "original" | "inverse" | "long" | "short" | "random" | "none";
  horizonSec: number | null;
  slice: string;
  endpoint: "mean-signed-return" | "mean-raw-return" | "mean-mfe" | "mean-mae" | "autocorr";
}

function hypothesisById(id: HypothesisId): HypothesisSpec {
  const found = STEP17_HYPOTHESES.find((item) => item.id === id);
  if (!found) throw new Error(id);
  return found;
}

export function primaryHorizon(id: HypothesisId): number {
  return hypothesisById(id).primaryHorizonSec;
}

export function buildComparisonPlan(): ComparisonSpec[] {
  const rows: ComparisonSpec[] = [];
  for (const horizon of STEP17_HORIZONS) {
    rows.push({ id: `U:h${horizon}:raw`, family: "descriptive", hypothesis: null, direction: "none", horizonSec: horizon, slice: "unconditional", endpoint: "mean-raw-return" });
    rows.push({ id: `L:h${horizon}:long`, family: "descriptive", hypothesis: null, direction: "long", horizonSec: horizon, slice: "always-long", endpoint: "mean-signed-return" });
    rows.push({ id: `S:h${horizon}:short`, family: "descriptive", hypothesis: null, direction: "short", horizonSec: horizon, slice: "always-short", endpoint: "mean-signed-return" });
    rows.push({ id: `R:h${horizon}:random`, family: "descriptive", hypothesis: null, direction: "random", horizonSec: horizon, slice: "random", endpoint: "mean-signed-return" });
  }
  for (const hypothesis of STEP17_HYPOTHESES) {
    for (const direction of ["original", "inverse"] as const) {
      for (const horizon of STEP17_HORIZONS) {
        const primary = horizon === hypothesis.primaryHorizonSec;
        rows.push({
          id: `${hypothesis.id}:${direction}:h${horizon}:base`,
          family: primary ? "confirmatory" : "exploratory",
          hypothesis: hypothesis.id,
          direction,
          horizonSec: horizon,
          slice: "base",
          endpoint: "mean-signed-return",
        });
      }
      for (const group of STEP17_STRENGTH_GROUPS) {
        rows.push({
          id: `${hypothesis.id}:${direction}:h${hypothesis.primaryHorizonSec}:strength:${group}`,
          family: "exploratory",
          hypothesis: hypothesis.id,
          direction,
          horizonSec: hypothesis.primaryHorizonSec,
          slice: `strength:${group}`,
          endpoint: "mean-signed-return",
        });
      }
      for (const condition of STEP17_CONDITIONS) {
        rows.push({
          id: `${hypothesis.id}:${direction}:h${hypothesis.primaryHorizonSec}:condition:${condition}`,
          family: "exploratory",
          hypothesis: hypothesis.id,
          direction,
          horizonSec: hypothesis.primaryHorizonSec,
          slice: `condition:${condition}`,
          endpoint: "mean-signed-return",
        });
      }
      for (const rare of STEP17_RARE_RATES) {
        rows.push({
          id: `${hypothesis.id}:${direction}:h${hypothesis.primaryHorizonSec}:rare:${rare.id}`,
          family: "exploratory",
          hypothesis: hypothesis.id,
          direction,
          horizonSec: hypothesis.primaryHorizonSec,
          slice: `rare:${rare.id}`,
          endpoint: "mean-signed-return",
        });
      }
      for (const cost of STEP17_COST_BPS) {
        rows.push({
          id: `${hypothesis.id}:${direction}:h${hypothesis.primaryHorizonSec}:cost:${cost}`,
          family: "exploratory",
          hypothesis: hypothesis.id,
          direction,
          horizonSec: hypothesis.primaryHorizonSec,
          slice: `cost:${cost}`,
          endpoint: "mean-signed-return",
        });
      }
      for (const block of ["A", "B", "C"] as const) {
        rows.push({
          id: `${hypothesis.id}:${direction}:h${hypothesis.primaryHorizonSec}:block:${block}`,
          family: "exploratory",
          hypothesis: hypothesis.id,
          direction,
          horizonSec: hypothesis.primaryHorizonSec,
          slice: `block:${block}`,
          endpoint: "mean-signed-return",
        });
      }
      rows.push({
        id: `${hypothesis.id}:${direction}:h${hypothesis.primaryHorizonSec}:mfe`,
        family: "descriptive",
        hypothesis: hypothesis.id,
        direction,
        horizonSec: hypothesis.primaryHorizonSec,
        slice: "mfe",
        endpoint: "mean-mfe",
      });
      rows.push({
        id: `${hypothesis.id}:${direction}:h${hypothesis.primaryHorizonSec}:mae`,
        family: "descriptive",
        hypothesis: hypothesis.id,
        direction,
        horizonSec: hypothesis.primaryHorizonSec,
        slice: "mae",
        endpoint: "mean-mae",
      });
      for (const width of ["half", "double"] as const) {
        rows.push({
          id: `${hypothesis.id}:${direction}:h${hypothesis.primaryHorizonSec}:blocklen:${width}`,
          family: "exploratory",
          hypothesis: hypothesis.id,
          direction,
          horizonSec: hypothesis.primaryHorizonSec,
          slice: `blocklen:${width}`,
          endpoint: "mean-signed-return",
        });
      }
    }
    rows.push({
      id: `${hypothesis.id}:random-sign`,
      family: "descriptive",
      hypothesis: hypothesis.id,
      direction: "random",
      horizonSec: hypothesis.primaryHorizonSec,
      slice: "random-on-signals",
      endpoint: "mean-signed-return",
    });
  }
  rows.push({ id: "autocorr:60:lag1", family: "descriptive", hypothesis: null, direction: "none", horizonSec: 60, slice: "autocorr", endpoint: "autocorr" });
  rows.push({ id: "always-wait:execution", family: "descriptive", hypothesis: null, direction: "none", horizonSec: null, slice: "always-wait", endpoint: "mean-signed-return" });
  if (rows.length > STEP17_MAX_COMPARISONS) {
    throw new Error(`비교 ${rows.length}개가 한도 ${STEP17_MAX_COMPARISONS}을 넘습니다. 성적을 보기 전에 그리드를 줄여야 합니다.`);
  }
  const ids = new Set(rows.map((row) => row.id));
  if (ids.size !== rows.length) throw new Error("비교 식별자가 중복됩니다.");
  return rows;
}

export function confirmatorySpecs(plan = buildComparisonPlan()): ComparisonSpec[] {
  return plan.filter((row) => row.family === "confirmatory");
}

export function step17Allows(day: string, purpose: "discovery" | "replication"): { allowed: boolean; reason: string } {
  if ((STEP15_VALIDATION_DATES as readonly string[]).includes(day) || (STEP15_HOLDOUT_DATES as readonly string[]).includes(day) || (STEP15_QUARANTINE_DATES as readonly string[]).includes(day)) {
    return { allowed: false, reason: "STEP 15 예약 날짜입니다." };
  }
  if (day >= STEP16_UNIVERSE.validation.from && day <= STEP16_UNIVERSE.validation.to) {
    return { allowed: false, reason: "STEP 16 검증 구간입니다." };
  }
  if (day >= STEP16_UNIVERSE.holdout.from && day <= STEP16_UNIVERSE.holdout.to) {
    return { allowed: false, reason: "STEP 16 최종 보류 구간입니다." };
  }
  if (purpose === "discovery") {
    if (day >= STEP17_DISCOVERY.from && day <= STEP17_DISCOVERY.to) {
      return { allowed: true, reason: "이미 살펴본 2025년 12월 개발 표본입니다. 손대지 않은 증거가 아닙니다." };
    }
    return { allowed: false, reason: "발견 계산은 2025-12-01부터 2025-12-30만 허용합니다." };
  }
  if (day >= STEP17_REPLICATION.from && day <= STEP17_REPLICATION.to) {
    return { allowed: true, reason: "통과한 가설만 여는 추가 개발 반복입니다. 최종 검증이 아닙니다." };
  }
  return { allowed: false, reason: "반복 표본은 2026-02-01부터 2026-03-02입니다." };
}

export const STEP17_LOCKED_RULES = {
  flowAbs: LOCKED_THRESHOLDS.flow15Imbalance,
  accelAbs: LOCKED_THRESHOLDS.accelImbalance,
  momentumAbs: LOCKED_THRESHOLDS.momentum60,
  reversalAbs: LOCKED_THRESHOLDS.revertPrice60,
  breakoutRatio: LOCKED_THRESHOLDS.breakoutRatio,
  breakoutIntensity: LOCKED_THRESHOLDS.breakoutIntensity,
  vwapAbs: LOCKED_THRESHOLDS.vwapRevert,
  divergenceReturn: LOCKED_THRESHOLDS.divergenceReturn,
  divergenceImbalance: LOCKED_THRESHOLDS.divergenceImbalance,
  compression: LOCKED_THRESHOLDS.compressionRatio,
  agreementReturn: LOCKED_THRESHOLDS.momentum60,
  agreementImbalance: LOCKED_THRESHOLDS.momentum15Imbalance,
  persistenceHigh: LOCKED_THRESHOLDS.persistenceMomentum,
  persistenceLow: 1 - LOCKED_THRESHOLDS.persistenceMomentum,
  trend: LOCKED_THRESHOLDS.trendReturn300,
  volHigh: LOCKED_THRESHOLDS.volHighRatio,
  volLow: LOCKED_THRESHOLDS.volLowRatio,
  intensityHigh: LOCKED_THRESHOLDS.intensityHighRatio,
  intensityLow: LOCKED_THRESHOLDS.intensityLowRatio,
} as const;
