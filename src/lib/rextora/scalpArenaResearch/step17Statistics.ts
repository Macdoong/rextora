import { STEP17_MIN_BLOCKS, STEP17_PRIMARY_BLOCK_OBSERVATIONS } from "./step17Hypotheses";

export function mulberry32(seed: number): () => number {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let value = state;
    value = Math.imul(value ^ (value >>> 15), value | 1);
    value ^= value + Math.imul(value ^ (value >>> 7), value | 61);
    return ((value ^ (value >>> 14)) >>> 0) / 4294967296;
  };
}

export function seedFromId(id: string): number {
  let hash = 2166136261;
  for (let i = 0; i < id.length; i += 1) hash = Math.imul(hash ^ id.charCodeAt(i), 16777619);
  return hash >>> 0;
}

export function meanOf(values: ArrayLike<number>): number | null {
  if (values.length === 0) return null;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) sum += values[i] ?? 0;
  return sum / values.length;
}

export function medianOf(values: number[]): number | null {
  if (values.length === 0) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 0 ? ((sorted[mid - 1] ?? 0) + (sorted[mid] ?? 0)) / 2 : (sorted[mid] ?? 0);
}

export function sampleStd(values: ArrayLike<number>, mean: number): number | null {
  if (values.length < 2) return null;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) {
    const diff = (values[i] ?? 0) - mean;
    sum += diff * diff;
  }
  return Math.sqrt(sum / (values.length - 1));
}

/** Linear quantile on an already sorted ascending array. */
export function quantileSorted(sorted: number[], probability: number): number | null {
  if (sorted.length === 0 || probability < 0 || probability > 1) return null;
  const position = (sorted.length - 1) * probability;
  const low = Math.floor(position);
  const high = Math.ceil(position);
  const left = sorted[low];
  const right = sorted[high];
  if (left == null || right == null) return null;
  if (low === high) return left;
  return left * (high - position) + right * (position - low);
}

export function fitQuantileThresholds(values: number[]): Record<"q01" | "q05" | "q10" | "q90" | "q95" | "q99", number | null> {
  const sorted = values.filter((value) => Number.isFinite(value)).sort((a, b) => a - b);
  return {
    q01: quantileSorted(sorted, 0.01),
    q05: quantileSorted(sorted, 0.05),
    q10: quantileSorted(sorted, 0.1),
    q90: quantileSorted(sorted, 0.9),
    q95: quantileSorted(sorted, 0.95),
    q99: quantileSorted(sorted, 0.99),
  };
}

function erf(value: number): number {
  const sign = value < 0 ? -1 : 1;
  const abs = Math.abs(value);
  const t = 1 / (1 + 0.3275911 * abs);
  const polynomial = (((((1.061405429 * t - 1.453152027) * t) + 1.421413741) * t - 0.284496736) * t + 0.254829592) * t;
  return sign * (1 - polynomial * Math.exp(-abs * abs));
}

export function normalTwoSided(z: number): number | null {
  if (!Number.isFinite(z)) return null;
  const probability = 1 - erf(Math.abs(z) / Math.SQRT2);
  return Math.min(1, Math.max(0, probability));
}

export function holmAdjust(pValues: Array<number | null>): Array<number | null> {
  const ranked = pValues
    .map((pValue, index) => ({ pValue, index }))
    .filter((row): row is { pValue: number; index: number } => row.pValue != null && Number.isFinite(row.pValue))
    .sort((a, b) => a.pValue - b.pValue);
  const adjusted = pValues.map(() => null as number | null);
  let running = 0;
  ranked.forEach((row, rank) => {
    running = Math.max(running, Math.min(1, row.pValue * (ranked.length - rank)));
    adjusted[row.index] = running;
  });
  return adjusted;
}

export interface DependenceInference {
  n: number;
  nUsed: number;
  mean: number | null;
  nBlocks: number;
  blockLength: number;
  se: number | null;
  pValue: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  method: string;
}

function blockMeans(values: ArrayLike<number>, blockLength: number): { means: number[]; nUsed: number } {
  const blocks = Math.floor(values.length / blockLength);
  const means: number[] = [];
  for (let block = 0; block < blocks; block += 1) {
    let sum = 0;
    const start = block * blockLength;
    for (let offset = 0; offset < blockLength; offset += 1) sum += values[start + offset] ?? 0;
    means.push(sum / blockLength);
  }
  return { means, nUsed: blocks * blockLength };
}

function percentile(sorted: number[], probability: number): number | null {
  return quantileSorted(sorted, probability);
}

export function inferDependentMean(values: ArrayLike<number>, requestedBlock: number, seed: number, reps = 2000): DependenceInference {
  const n = values.length;
  const empty = (method: string, blockLength = requestedBlock): DependenceInference => ({
    n,
    nUsed: 0,
    mean: meanOf(values),
    nBlocks: 0,
    blockLength,
    se: null,
    pValue: null,
    ciLow: null,
    ciHigh: null,
    method,
  });
  if (n < 2) return empty("관측이 2개보다 적어 구간을 만들지 않았습니다.");
  const blockLength = Math.max(2, Math.min(requestedBlock, Math.floor(n / 2)));
  const { means, nUsed } = blockMeans(values, blockLength);
  const observed = meanOf(values);
  if (means.length < STEP17_MIN_BLOCKS || observed == null) {
    return {
      n,
      nUsed,
      mean: observed,
      nBlocks: means.length,
      blockLength,
      se: null,
      pValue: null,
      ciLow: null,
      ciHigh: null,
      method: "블록이 8개보다 적어 신뢰구간을 만들지 않았습니다.",
    };
  }
  const center = meanOf(means) ?? observed;
  const deviation = sampleStd(means, center);
  const se = deviation == null ? null : deviation / Math.sqrt(means.length);
  const random = mulberry32(seed);
  const boots: number[] = [];
  const nullBoots: number[] = [];
  for (let rep = 0; rep < reps; rep += 1) {
    let sum = 0;
    let nullSum = 0;
    for (let i = 0; i < means.length; i += 1) {
      const draw = means[Math.floor(random() * means.length)] ?? 0;
      sum += draw;
      nullSum += draw - center;
    }
    boots.push(sum / means.length);
    nullBoots.push(nullSum / means.length);
  }
  boots.sort((a, b) => a - b);
  let extreme = 0;
  for (const value of nullBoots) if (Math.abs(value) >= Math.abs(observed)) extreme += 1;
  const pValue = (extreme + 1) / (reps + 1);
  const ciLow = percentile(boots, 0.025);
  const ciHigh = percentile(boots, 0.975);
  const normalP = se == null ? null : se === 0 ? (observed === 0 ? 1 : 0) : normalTwoSided(observed / se);
  const method = means.length >= 30
    ? "겹치지 않는 블록 평균의 정규 근사와 블록 재추출 신뢰구간"
    : "블록 수가 30개보다 적어 블록 재추출로 p값과 신뢰구간을 계산";
  return {
    n,
    nUsed,
    mean: observed,
    nBlocks: means.length,
    blockLength,
    se,
    pValue: means.length >= 30 ? normalP : pValue,
    ciLow,
    ciHigh,
    method,
  };
}

export function defaultBlockLength(horizonSec: number, cadenceSec: number): number {
  const overlap = Math.max(1, Math.ceil(horizonSec / cadenceSec));
  return Math.max(STEP17_PRIMARY_BLOCK_OBSERVATIONS, overlap * 10);
}

export function nonOverlappingStep(horizonSec: number, cadenceSec: number): number {
  return Math.max(cadenceSec, horizonSec);
}

export interface ReturnCounts {
  n: number;
  positive: number;
  negative: number;
  zero: number;
  mean: number | null;
  median: number | null;
  stdev: number | null;
}

export function summarizeReturns(values: number[]): ReturnCounts {
  let positive = 0;
  let negative = 0;
  let zero = 0;
  for (const value of values) {
    if (value > 0) positive += 1;
    else if (value < 0) negative += 1;
    else zero += 1;
  }
  const mean = meanOf(values);
  return {
    n: values.length,
    positive,
    negative,
    zero,
    mean,
    median: medianOf(values),
    stdev: mean == null ? null : sampleStd(values, mean),
  };
}

export function autocorrelationLag1(values: number[]): number | null {
  if (values.length < 3) return null;
  const left = values.slice(0, -1);
  const right = values.slice(1);
  const leftMean = meanOf(left);
  const rightMean = meanOf(right);
  if (leftMean == null || rightMean == null) return null;
  let num = 0;
  let leftSq = 0;
  let rightSq = 0;
  for (let i = 0; i < left.length; i += 1) {
    const a = (left[i] ?? 0) - leftMean;
    const b = (right[i] ?? 0) - rightMean;
    num += a * b;
    leftSq += a * a;
    rightSq += b * b;
  }
  const denom = Math.sqrt(leftSq * rightSq);
  return denom > 0 ? num / denom : null;
}

export function meanWithoutMax(values: number[]): number | null {
  if (values.length < 2) return null;
  let maxIndex = 0;
  for (let i = 1; i < values.length; i += 1) if ((values[i] ?? 0) > (values[maxIndex] ?? 0)) maxIndex = i;
  let sum = 0;
  for (let i = 0; i < values.length; i += 1) if (i !== maxIndex) sum += values[i] ?? 0;
  return sum / (values.length - 1);
}
