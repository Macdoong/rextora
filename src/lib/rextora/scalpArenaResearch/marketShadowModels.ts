import type { ArenaMarketIntegrityState, ArenaMarketResearchSnapshot, ArenaResearchHorizonSeconds } from "../scalpArena/marketHub";
import type { ShadowDirectionLabelRecord } from "./shadowResearchStore";

export const MARKET_SHADOW_FEATURE_VERSION = "arena-market-features-v1" as const;
export const MARKET_SHADOW_CANDIDATE_VERSIONS = [
  "candidate-a-orderflow-v1",
  "candidate-b-momentum-v1",
  "candidate-c-normalized-composite-v1",
  "candidate-d-regularized-logistic-v1",
] as const;

export type ShadowCandidateId = "A-orderflow" | "B-momentum" | "C-composite" | "D-logistic";
export type ShadowDirection = "long" | "short" | "wait";
export interface ShadowCandidateScore {
  candidateId: ShadowCandidateId;
  version: (typeof MARKET_SHADOW_CANDIDATE_VERSIONS)[number];
  score: number | null;
  direction: ShadowDirection;
  status: "scored" | "unavailable" | "deferred";
  reason: string | null;
}

export interface RegularizedLogisticDirectionModel {
  version: "candidate-d-regularized-logistic-v1";
  targetHorizonSeconds: 60;
  trainedAt: number;
  featureMeans: number[];
  featureScales: number[];
  weights: number[][];
  trainingRows: number;
  classCounts: { long: number; short: number; wait: number };
  l2Penalty: 1;
  epochs: 250;
  learningRate: 0.05;
  split: { train: number; validation: number; untouchedTest: number; purgeEmbargoSeconds: 120 };
}

export type LogisticTrainingResult =
  | { status: "INSUFFICIENT_EVIDENCE"; reason: string; split: RegularizedLogisticDirectionModel["split"] }
  | { status: "TRAINED_FOR_SHADOW_ONLY"; model: RegularizedLogisticDirectionModel };

const LOGISTIC_TRAINING_MIN_ROWS = 1_000;
const LOGISTIC_TRAINING_MIN_PER_CLASS = 100;

/** Fixed causal input vector; null unless all source windows are integrity-complete. */
export function extractCandidateDFeatures(snapshot: ArenaMarketResearchSnapshot): number[] | null {
  const book = snapshot.features.orderBookImbalance;
  const flow = snapshot.features.tradeFlowImbalance3s;
  const ret15 = snapshot.features.logReturns[15];
  const ret60 = snapshot.features.logReturns[60];
  const vwap = snapshot.features.vwapDeviation;
  const spread = snapshot.features.spreadBps;
  const volatility = snapshot.features.realizedVolatility60s;
  const depth = snapshot.features.visibleDepthNotional;
  if (!available(book, snapshot.integrity.orderBook) || !available(flow, snapshot.integrity.tradeFlow)
    || !available(ret15, snapshot.integrity.returns[15]) || !available(ret60, snapshot.integrity.returns[60])
    || !available(vwap, snapshot.integrity.vwap) || !available(spread, snapshot.integrity.quote)
    || !available(volatility, snapshot.integrity.tradeFlow) || !available(depth, snapshot.integrity.orderBook)) return null;
  const features = [book, flow, ret15, ret60, vwap, Math.min(500, Math.max(0, spread)), Math.log1p(Math.max(0, depth)), volatility];
  return features.every(Number.isFinite) ? features : null;
}

function classIndex(label: "long" | "short" | "wait"): number { return label === "long" ? 0 : label === "short" ? 1 : 2; }
function softmax(logits: number[]): number[] {
  const max = Math.max(...logits);
  const exponentials = logits.map((value) => Math.exp(Math.max(-40, value - max)));
  const total = exponentials.reduce((sum, value) => sum + value, 0);
  return exponentials.map((value) => value / total);
}

/** Fixed-hyperparameter multinomial logistic research baseline. Only train partition is fitted. */
export function fitRegularizedLogisticCandidateD(records: ShadowDirectionLabelRecord[]): LogisticTrainingResult {
  // Fit one label per snapshot at a predeclared 60s target. Mixing all five
  // overlapping horizons would duplicate the same feature timestamp and
  // overweight it in training.
  const ordered = records.filter((row) => row.horizonSeconds === 60 && row.state === "resolved" && row.direction != null && row.featureVector.every(Number.isFinite))
    .sort((a, b) => a.entryAt - b.entryAt || a.targetAt - b.targetAt);
  const timestamps = [...new Set(ordered.map((row) => row.entryAt))].sort((a, b) => a - b);
  const boundaryOne = timestamps[Math.floor(timestamps.length * 0.6)];
  const boundaryTwo = timestamps[Math.floor(timestamps.length * 0.8)];
  const embargo = 120_000;
  const train = boundaryOne == null ? [] : ordered.filter((row) => row.entryAt < boundaryOne - embargo && row.targetAt < boundaryOne);
  const validation = boundaryOne == null || boundaryTwo == null ? [] : ordered.filter((row) => row.entryAt >= boundaryOne + embargo
    && row.entryAt < boundaryTwo - embargo && row.targetAt < boundaryTwo);
  const untouchedTest = boundaryTwo == null ? [] : ordered.filter((row) => row.entryAt >= boundaryTwo + embargo);
  const split = { train: train.length, validation: validation.length, untouchedTest: untouchedTest.length, purgeEmbargoSeconds: 120 as const };
  const counts = { long: train.filter((row) => row.direction === "long").length, short: train.filter((row) => row.direction === "short").length, wait: train.filter((row) => row.direction === "wait").length };
  if (train.length < LOGISTIC_TRAINING_MIN_ROWS || validation.length < 250 || untouchedTest.length < 250
    || counts.long < LOGISTIC_TRAINING_MIN_PER_CLASS || counts.short < LOGISTIC_TRAINING_MIN_PER_CLASS || counts.wait < LOGISTIC_TRAINING_MIN_PER_CLASS) {
    return { status: "INSUFFICIENT_EVIDENCE", reason: "시간순 purge/embargo 후 학습·검증·미접촉 시험 표본 및 방향별 학습 표본이 사전 기준보다 적습니다.", split };
  }
  const featureCount = train[0]!.featureVector.length;
  if (!featureCount || train.some((row) => row.featureVector.length !== featureCount)) return { status: "INSUFFICIENT_EVIDENCE", reason: "feature-vector schema mismatch", split };
  const featureMeans = Array.from({ length: featureCount }, (_, column) => train.reduce((sum, row) => sum + row.featureVector[column]!, 0) / train.length);
  const featureScales = Array.from({ length: featureCount }, (_, column) => {
    const variance = train.reduce((sum, row) => sum + (row.featureVector[column]! - featureMeans[column]!) ** 2, 0) / train.length;
    return Math.sqrt(variance) > 1e-9 ? Math.sqrt(variance) : 1;
  });
  const normalized = train.map((row) => [1, ...row.featureVector.map((value, index) => (value - featureMeans[index]!) / featureScales[index]!) ]);
  const weights = Array.from({ length: 3 }, () => Array.from({ length: featureCount + 1 }, () => 0));
  for (let epoch = 0; epoch < 250; epoch += 1) {
    const gradients = weights.map(() => Array.from({ length: featureCount + 1 }, () => 0));
    for (let rowIndex = 0; rowIndex < train.length; rowIndex += 1) {
      const x = normalized[rowIndex]!;
      const probabilities = softmax(weights.map((row) => row.reduce((sum, value, index) => sum + value * x[index]!, 0)));
      const target = classIndex(train[rowIndex]!.direction!);
      for (let category = 0; category < 3; category += 1) {
        const error = probabilities[category]! - (category === target ? 1 : 0);
        for (let index = 0; index < x.length; index += 1) gradients[category]![index] += error * x[index]!;
      }
    }
    for (let category = 0; category < 3; category += 1) for (let index = 0; index < featureCount + 1; index += 1) {
      const penalty = index === 0 ? 0 : weights[category]![index]!;
      weights[category]![index] -= 0.05 * (gradients[category]![index]! / train.length + penalty / train.length);
    }
  }
  return { status: "TRAINED_FOR_SHADOW_ONLY", model: {
    version: "candidate-d-regularized-logistic-v1", targetHorizonSeconds: 60, trainedAt: Date.now(), featureMeans, featureScales, weights,
    trainingRows: train.length, classCounts: counts, l2Penalty: 1, epochs: 250, learningRate: 0.05, split,
  } };
}

export function scoreRegularizedLogisticCandidateD(snapshot: ArenaMarketResearchSnapshot, model: RegularizedLogisticDirectionModel): ShadowCandidateScore {
  const features = extractCandidateDFeatures(snapshot);
  if (!features || features.length !== model.featureMeans.length) return unavailable("D-logistic", MARKET_SHADOW_CANDIDATE_VERSIONS[3], "모델 입력 feature가 현재 완전하지 않습니다.");
  const x = [1, ...features.map((value, index) => (value - model.featureMeans[index]!) / model.featureScales[index]!)];
  const logits = model.weights.map((row) => row.reduce((sum, value, index) => sum + value * x[index]!, 0));
  const chosen = logits.indexOf(Math.max(...logits));
  const score = Math.tanh((logits[0]! - logits[1]!) / 2);
  const direction: ShadowDirection = chosen === 2 ? "wait" : chosen === 0 ? "long" : "short";
  return { candidateId: "D-logistic", version: MARKET_SHADOW_CANDIDATE_VERSIONS[3], score, direction, status: "scored", reason: "고정 L2 로지스틱 60초 목표 방향 점수 · shadow 연구 전용이며 확률 보정 또는 거래 허가가 아님" };
}

const MOMENTUM_SCALES: Record<ArenaResearchHorizonSeconds, number> = {
  5: 0.0002,
  15: 0.0004,
  30: 0.0007,
  60: 0.001,
  120: 0.0015,
};

function tanh(value: number): number {
  if (value > 20) return 1;
  if (value < -20) return -1;
  const exp = Math.exp(2 * value);
  return (exp - 1) / (exp + 1);
}

function direction(score: number): ShadowDirection {
  return score > 0 ? "long" : score < 0 ? "short" : "wait";
}

function available(value: number | null, integrity: string): value is number {
  return value != null && Number.isFinite(value) && integrity === "complete";
}

/** Shared v1 momentum calculation for live shadow snapshots and historical replay. */
export function scoreCandidateBMomentum(
  logReturns: Record<ArenaResearchHorizonSeconds, number | null>,
  integrity: Record<ArenaResearchHorizonSeconds, ArenaMarketIntegrityState>,
): ShadowCandidateScore {
  const momentumValues = ([5, 15, 30, 60, 120] as const).map((horizon) => {
    const value = logReturns[horizon];
    return available(value, integrity[horizon]) ? tanh(value / MOMENTUM_SCALES[horizon]) : null;
  });
  if (!momentumValues.every((value): value is number => value != null)) {
    return unavailable("B-momentum", MARKET_SHADOW_CANDIDATE_VERSIONS[1], "다섯 개 사전 정의 가격 모멘텀 구간이 모두 완전하지 않습니다.");
  }
  const score = momentumValues.reduce((sum, value) => sum + value, 0) / momentumValues.length;
  return {
    candidateId: "B-momentum",
    version: MARKET_SHADOW_CANDIDATE_VERSIONS[1],
    score,
    direction: direction(score),
    status: "scored",
    reason: null,
  };
}

function unavailable(candidateId: ShadowCandidateId, version: ShadowCandidateScore["version"], reason: string): ShadowCandidateScore {
  return { candidateId, version, score: null, direction: "wait", status: "unavailable", reason };
}

/** Fixed transparent research baselines. These scores are isolated from entry policy. */
export function scoreMarketShadowCandidates(snapshot: ArenaMarketResearchSnapshot, dModel?: RegularizedLogisticDirectionModel | null): ShadowCandidateScore[] {
  const book = snapshot.features.orderBookImbalance;
  const flow = snapshot.features.tradeFlowImbalance3s;
  const bookReady = available(book, snapshot.integrity.orderBook);
  const flowReady = available(flow, snapshot.integrity.tradeFlow);

  const orderflow = bookReady && flowReady
    ? (book + flow) / 2
    : null;
  const candidateA = orderflow == null
    ? unavailable("A-orderflow", MARKET_SHADOW_CANDIDATE_VERSIONS[0], "호가 또는 공격적 체결 흐름 입력의 무결성이 완전하지 않습니다.")
    : { candidateId: "A-orderflow" as const, version: MARKET_SHADOW_CANDIDATE_VERSIONS[0], score: orderflow, direction: direction(orderflow), status: "scored" as const, reason: null };

  const candidateB = scoreCandidateBMomentum(snapshot.features.logReturns, snapshot.integrity.returns);

  const ret15 = snapshot.features.logReturns[15];
  const ret60 = snapshot.features.logReturns[60];
  const vwapDeviation = snapshot.features.vwapDeviation;
  const compositeReady = bookReady && flowReady
    && available(ret15, snapshot.integrity.returns[15])
    && available(ret60, snapshot.integrity.returns[60])
    && available(vwapDeviation, snapshot.integrity.vwap);
  const composite = compositeReady
    ? 0.25 * tanh(book / 0.25)
      + 0.25 * tanh(flow / 0.25)
      + 0.15 * tanh(ret15 / 0.0005)
      + 0.15 * tanh(ret60 / 0.0015)
      + 0.20 * tanh(vwapDeviation / 0.001)
    : null;
  const candidateC = composite == null
    ? unavailable("C-composite", MARKET_SHADOW_CANDIDATE_VERSIONS[2], "복합 기준의 호가·체결·15/60초 수익률·VWAP 입력이 모두 완전하지 않습니다.")
    : { candidateId: "C-composite" as const, version: MARKET_SHADOW_CANDIDATE_VERSIONS[2], score: composite, direction: direction(composite), status: "scored" as const, reason: null };

  const candidateD: ShadowCandidateScore = dModel
    ? scoreRegularizedLogisticCandidateD(snapshot, dModel)
    : {
      candidateId: "D-logistic",
      version: MARKET_SHADOW_CANDIDATE_VERSIONS[3],
      score: null,
      direction: "wait",
      status: "deferred",
      reason: "purge/embargo 후 충분한 시간순 학습·검증·미접촉 시험 표본이 확보되기 전까지 학습하지 않습니다.",
    };
  return [candidateA, candidateB, candidateC, candidateD];
}

export const MARKET_SHADOW_MODEL_DEFINITIONS = {
  "candidate-a-orderflow-v1": "(완전한 order-book imbalance + 완전한 3초 aggressive trade-flow imbalance) / 2",
  "candidate-b-momentum-v1": "mean(tanh(logReturn_h / scale_h)), h=[5,15,30,60,120] seconds; scales=[0.0002,0.0004,0.0007,0.0010,0.0015] fixed before collection",
  "candidate-c-normalized-composite-v1": "0.25*tanh(book/0.25)+0.25*tanh(flow/0.25)+0.15*tanh(ret15/0.0005)+0.15*tanh(ret60/0.0015)+0.20*tanh(vwapDeviation/0.001); fixed, unoptimized weights",
  "candidate-d-regularized-logistic-v1": "Fixed L2 multinomial logistic model trained against the predeclared 60s net-direction label; one label per feature timestamp, mean/std fitted on training partition only, 120s purge/embargo, fixed 250 epochs and learning rate 0.05. Shadow-only; no production eligibility or calibrated win probability.",
} as const;
