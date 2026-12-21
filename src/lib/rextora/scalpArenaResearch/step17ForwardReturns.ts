import { STEP16_SAMPLE_START_MS } from "./step16Dataset";
import { FEATURE_WARMUP_SECONDS, type SecondTape } from "./step16TradeFeatures";
import { bpsToFraction, costAdjustedMean } from "./step17CostBarriers";
import {
  HYPOTHESIS_IDS,
  STEP17_CONDITIONS,
  STEP17_COST_BPS,
  STEP17_DECISION_CADENCE_SEC,
  STEP17_HORIZONS,
  STEP17_HYPOTHESES,
  STEP17_LOCKED_RULES,
  STEP17_PRIMARY_BLOCK_OBSERVATIONS,
  STEP17_RARE_RATES,
  STEP17_ROUND_TRIP_14BP,
  STEP17_STRENGTH_GROUPS,
  type ComparisonSpec,
  type HypothesisId,
  buildComparisonPlan,
} from "./step17Hypotheses";
import {
  autocorrelationLag1,
  defaultBlockLength,
  fitQuantileThresholds,
  inferDependentMean,
  meanOf,
  meanWithoutMax,
  medianOf,
  nonOverlappingStep,
  quantileSorted,
  sampleStd,
  seedFromId,
  summarizeReturns,
  mulberry32,
  type DependenceInference,
} from "./step17Statistics";

export interface ResearchFrame {
  startMs: number;
  seconds: number;
  cadenceSec: number;
  n: number;
  index: Int32Array;
  day: Uint8Array;
  imb15: Float64Array;
  buy15: Float64Array;
  sell15: Float64Array;
  accel: Float64Array;
  ret15: Float64Array;
  ret60: Float64Array;
  ret300: Float64Array;
  vwapDev: Float64Array;
  intensityRatio: Float64Array;
  persistence: Float64Array;
  breakout: Float64Array;
  volRatio: Float64Array;
  trend: Int8Array;
  volatility: Int8Array;
  intensity: Int8Array;
  returns: Float64Array[];
  carried: Float64Array;
}

export interface FrozenThresholds {
  byHypothesis: Record<HypothesisId, ReturnType<typeof fitQuantileThresholds>>;
  rare: Record<HypothesisId, Record<string, { low: number | null; high: number | null }>>;
  h12Abs: number | null;
  calibrationDecisions: number;
}

export interface ComparisonRow {
  id: string;
  family: ComparisonSpec["family"];
  hypothesis: HypothesisId | null;
  direction: ComparisonSpec["direction"];
  horizonSec: number | null;
  slice: string;
  n: number;
  mean: number | null;
  median: number | null;
  positive: number;
  negative: number;
  zero: number;
  directionalAccuracy: number | null;
  favorableMean: number | null;
  adverseMean: number | null;
  effectSize: number | null;
  net14: number | null;
  pValue: number | null;
  holmConfirmatory: number | null;
  holmExploratory: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  nBlocks: number;
  blockLength: number;
  method: string;
  degenerate: boolean;
  meanWithoutBest: number | null;
  meanTimeSec: number | null;
  costExceedFraction: number | null;
  noteKo: string;
}

function prefix(values: Float64Array): Float64Array {
  const out = new Float64Array(values.length + 1);
  for (let i = 0; i < values.length; i += 1) out[i + 1] = (out[i] ?? 0) + (values[i] ?? 0);
  return out;
}

function windowSum(sums: Float64Array, end: number, length: number): number {
  if (end < length) return Number.NaN;
  return (sums[end] ?? 0) - (sums[end - length] ?? 0);
}

function priorExtreme(values: Float64Array, window: number, mode: "max" | "min"): Float64Array {
  const out = new Float64Array(values.length);
  const indexes: number[] = [];
  let head = 0;
  const better = (left: number, right: number) => (mode === "max" ? left >= right : left <= right);
  for (let last = 0; last < values.length; last += 1) {
    const previous = last - 1;
    if (previous >= 0 && (values[previous] ?? 0) > 0) {
      while (indexes.length > head && better(values[previous] ?? 0, values[indexes[indexes.length - 1] ?? 0] ?? 0)) indexes.pop();
      indexes.push(previous);
    }
    const oldest = last - window;
    while (indexes.length > head && (indexes[head] ?? 0) < oldest) head += 1;
    const decision = last + 1;
    if (decision < values.length) out[decision] = indexes.length > head ? (values[indexes[head] ?? 0] ?? 0) : 0;
  }
  return out;
}

export function buildResearchFrame(tape: SecondTape): ResearchFrame {
  if (tape.startMs !== STEP16_SAMPLE_START_MS && tape.seconds > 86_400) {
    throw new Error("발견 표본은 2025-12-01 UTC에 시작하는 초 막대만 사용합니다.");
  }
  const n = tape.seconds;
  const carried = new Float64Array(n);
  const ret = new Float64Array(n);
  let last = 0;
  for (let i = 0; i < n; i += 1) {
    if ((tape.close[i] ?? 0) > 0) last = tape.close[i] ?? 0;
    carried[i] = last;
    const prev = i === 0 ? 0 : (carried[i - 1] ?? 0);
    ret[i] = prev > 0 && last > 0 ? (last - prev) / prev : 0;
  }
  const buy = prefix(tape.buyVolume);
  const sell = prefix(tape.sellVolume);
  const notional = prefix(tape.notional);
  const volume = prefix(tape.volume);
  const agg = prefix(tape.aggCount);
  const retSum = prefix(ret);
  const ret2 = prefix(Float64Array.from(ret, (value) => value * value));
  const pos = new Float64Array(n);
  const nz = new Float64Array(n);
  for (let i = 0; i < n; i += 1) {
    if ((ret[i] ?? 0) > 0) {
      pos[i] = 1;
      nz[i] = 1;
    } else if ((ret[i] ?? 0) < 0) nz[i] = 1;
  }
  const posSum = prefix(pos);
  const nzSum = prefix(nz);
  const priorHigh = priorExtreme(tape.high, 60, "max");
  const priorLow = priorExtreme(tape.low, 60, "min");
  const lastDecision = n - Math.max(...STEP17_HORIZONS);
  const slots: number[] = [];
  for (let i = FEATURE_WARMUP_SECONDS; i <= lastDecision; i += STEP17_DECISION_CADENCE_SEC) slots.push(i);
  const count = slots.length;
  const frame: ResearchFrame = {
    startMs: tape.startMs,
    seconds: n,
    cadenceSec: STEP17_DECISION_CADENCE_SEC,
    n: count,
    index: Int32Array.from(slots),
    day: new Uint8Array(count),
    imb15: new Float64Array(count),
    buy15: new Float64Array(count),
    sell15: new Float64Array(count),
    accel: new Float64Array(count),
    ret15: new Float64Array(count),
    ret60: new Float64Array(count),
    ret300: new Float64Array(count),
    vwapDev: new Float64Array(count),
    intensityRatio: new Float64Array(count),
    persistence: new Float64Array(count),
    breakout: new Float64Array(count),
    volRatio: new Float64Array(count),
    trend: new Int8Array(count).fill(3),
    volatility: new Int8Array(count).fill(3),
    intensity: new Int8Array(count).fill(3),
    returns: STEP17_HORIZONS.map(() => new Float64Array(count)),
    carried,
  };
  const imbalance = (end: number, length: number) => {
    const buyQty = windowSum(buy, end, length);
    const sellQty = windowSum(sell, end, length);
    const total = buyQty + sellQty;
    if (!(total > 0)) return { imb: Number.NaN, buyRatio: Number.NaN, sellRatio: Number.NaN };
    return { imb: (buyQty - sellQty) / total, buyRatio: buyQty / total, sellRatio: sellQty / total };
  };
  const stdev = (end: number, length: number) => {
    const sum = windowSum(retSum, end, length);
    const sum2 = windowSum(ret2, end, length);
    if (!Number.isFinite(sum) || !Number.isFinite(sum2)) return Number.NaN;
    const mean = sum / length;
    return Math.sqrt(Math.max(0, sum2 / length - mean * mean));
  };
  const rate = (end: number, length: number) => {
    const trades = windowSum(agg, end, length);
    return Number.isFinite(trades) ? trades / length : Number.NaN;
  };
  for (let slot = 0; slot < count; slot += 1) {
    const i = slots[slot] ?? 0;
    frame.day[slot] = Math.floor(i / 86_400);
    const price = carried[i - 1] ?? 0;
    const flow15 = imbalance(i, 15);
    const prev15 = imbalance(i - 15, 15);
    frame.imb15[slot] = flow15.imb;
    frame.buy15[slot] = flow15.buyRatio;
    frame.sell15[slot] = flow15.sellRatio;
    frame.accel[slot] = Number.isFinite(flow15.imb) && Number.isFinite(prev15.imb) ? flow15.imb - prev15.imb : Number.NaN;
    const base60 = carried[i - 61] ?? 0;
    const base15 = carried[i - 16] ?? 0;
    const base300 = carried[i - 301] ?? 0;
    frame.ret60[slot] = price > 0 && base60 > 0 ? (price - base60) / base60 : Number.NaN;
    frame.ret15[slot] = price > 0 && base15 > 0 ? (price - base15) / base15 : Number.NaN;
    frame.ret300[slot] = price > 0 && base300 > 0 ? (price - base300) / base300 : Number.NaN;
    const vol15 = stdev(i, 15);
    const vol60 = stdev(i, 60);
    const vol300 = stdev(i, 300);
    const vol900 = stdev(i, 900);
    frame.volRatio[slot] = vol300 > 0 && Number.isFinite(vol15) ? vol15 / vol300 : Number.NaN;
    const intensity15 = rate(i, 15);
    const intensity300 = rate(i, 300);
    const intensity60 = rate(i, 60);
    const intensity900 = rate(i, 900);
    frame.intensityRatio[slot] = intensity300 > 0 ? intensity15 / intensity300 : Number.NaN;
    const quote300 = windowSum(notional, i, 300);
    const baseQty = windowSum(volume, i, 300);
    const vwap = baseQty > 0 ? quote300 / baseQty : Number.NaN;
    frame.vwapDev[slot] = price > 0 && vwap > 0 ? (price - vwap) / vwap : Number.NaN;
    const positives = windowSum(posSum, i, 30);
    const nonZero = windowSum(nzSum, i, 30);
    frame.persistence[slot] = nonZero >= 10 ? positives / nonZero : Number.NaN;
    const high = priorHigh[i] ?? 0;
    const low = priorLow[i] ?? 0;
    if (price > 0 && high > 0 && price > high) frame.breakout[slot] = (price - high) / price;
    else if (price > 0 && low > 0 && price < low) frame.breakout[slot] = (price - low) / price;
    else frame.breakout[slot] = 0;
    if (Number.isFinite(frame.ret300[slot])) {
      const value = frame.ret300[slot] ?? 0;
      frame.trend[slot] = value > STEP17_LOCKED_RULES.trend ? 1 : value < -STEP17_LOCKED_RULES.trend ? 2 : 0;
    }
    if (Number.isFinite(vol60) && Number.isFinite(vol900) && vol900 > 0) {
      const ratio = vol60 / vol900;
      frame.volatility[slot] = ratio > STEP17_LOCKED_RULES.volHigh ? 1 : ratio < STEP17_LOCKED_RULES.volLow ? 2 : 0;
    }
    if (Number.isFinite(intensity60) && Number.isFinite(intensity900) && intensity900 > 0) {
      const ratio = intensity60 / intensity900;
      frame.intensity[slot] = ratio > STEP17_LOCKED_RULES.intensityHigh ? 1 : ratio < STEP17_LOCKED_RULES.intensityLow ? 2 : 0;
    }
    for (let h = 0; h < STEP17_HORIZONS.length; h += 1) {
      const horizon = STEP17_HORIZONS[h] ?? 0;
      const after = carried[i + horizon - 1] ?? 0;
      const series = frame.returns[h];
      if (series) series[slot] = price > 0 && after > 0 ? (after - price) / price : Number.NaN;
    }
  }
  return frame;
}

function finite(value: number | undefined): value is number {
  return value != null && Number.isFinite(value);
}

export function hypothesisScore(id: HypothesisId, frame: ResearchFrame, slot: number, h12Abs: number | null): number {
  const imb = frame.imb15[slot] ?? Number.NaN;
  const accel = frame.accel[slot] ?? Number.NaN;
  const ret60 = frame.ret60[slot] ?? Number.NaN;
  const vwap = frame.vwapDev[slot] ?? Number.NaN;
  const persistence = frame.persistence[slot] ?? Number.NaN;
  const breakout = frame.breakout[slot] ?? 0;
  const buy = frame.buy15[slot] ?? Number.NaN;
  const sell = frame.sell15[slot] ?? Number.NaN;
  const intensity = frame.intensityRatio[slot] ?? Number.NaN;
  const volRatio = frame.volRatio[slot] ?? Number.NaN;
  if (id === "H01") return imb;
  if (id === "H02") return accel;
  if (id === "H03") return ret60;
  if (id === "H04") return finite(ret60) ? -ret60 : Number.NaN;
  if (id === "H05") {
    if (breakout === 0 || !finite(breakout)) return Number.NaN;
    const ratio = breakout > 0 ? buy : sell;
    if (!(ratio >= STEP17_LOCKED_RULES.breakoutRatio) || !(intensity >= STEP17_LOCKED_RULES.breakoutIntensity)) return Number.NaN;
    return breakout;
  }
  if (id === "H06") return finite(vwap) ? -vwap : Number.NaN;
  if (id === "H07") {
    if (!finite(ret60) || !finite(imb)) return Number.NaN;
    if (Math.abs(ret60) < STEP17_LOCKED_RULES.divergenceReturn || Math.abs(imb) < STEP17_LOCKED_RULES.divergenceImbalance) return Number.NaN;
    if (Math.sign(ret60) === Math.sign(imb) || ret60 === 0 || imb === 0) return Number.NaN;
    return imb;
  }
  if (id === "H08") {
    if (!(volRatio < STEP17_LOCKED_RULES.compression) || breakout === 0) return Number.NaN;
    const ratio = breakout > 0 ? buy : sell;
    if (!(ratio >= STEP17_LOCKED_RULES.breakoutRatio)) return Number.NaN;
    return Math.sign(breakout) * (STEP17_LOCKED_RULES.compression - volRatio);
  }
  if (id === "H09") return intensity >= STEP17_LOCKED_RULES.intensityHigh ? imb : Number.NaN;
  if (id === "H10") {
    if (!finite(ret60) || !finite(imb) || ret60 === 0 || imb === 0) return Number.NaN;
    if (Math.sign(ret60) !== Math.sign(imb)) return Number.NaN;
    if (Math.abs(ret60) < STEP17_LOCKED_RULES.agreementReturn || Math.abs(imb) < STEP17_LOCKED_RULES.agreementImbalance) return Number.NaN;
    return ret60;
  }
  if (id === "H11") return finite(persistence) ? persistence - 0.5 : Number.NaN;
  if (h12Abs == null || !finite(ret60)) return Number.NaN;
  return -ret60;
}

export function baseActive(id: HypothesisId, frame: ResearchFrame, slot: number, h12Abs: number | null): boolean {
  const score = hypothesisScore(id, frame, slot, h12Abs);
  if (!finite(score) || score === 0) return false;
  if (id === "H01") return Math.abs(frame.imb15[slot] ?? 0) >= STEP17_LOCKED_RULES.flowAbs;
  if (id === "H02") return Math.abs(frame.accel[slot] ?? 0) >= STEP17_LOCKED_RULES.accelAbs;
  if (id === "H03") return Math.abs(frame.ret60[slot] ?? 0) >= STEP17_LOCKED_RULES.momentumAbs;
  if (id === "H04") return Math.abs(frame.ret60[slot] ?? 0) >= STEP17_LOCKED_RULES.reversalAbs;
  if (id === "H06") return Math.abs(frame.vwapDev[slot] ?? 0) >= STEP17_LOCKED_RULES.vwapAbs;
  if (id === "H11") {
    const persistence = frame.persistence[slot] ?? Number.NaN;
    return persistence >= STEP17_LOCKED_RULES.persistenceHigh || persistence <= STEP17_LOCKED_RULES.persistenceLow;
  }
  if (id === "H12") return h12Abs != null && Math.abs(frame.ret60[slot] ?? 0) >= h12Abs;
  return true;
}

export function fitFrozenThresholds(frame: ResearchFrame): FrozenThresholds {
  const calibration: number[] = [];
  for (let slot = 0; slot < frame.n; slot += 1) if ((frame.day[slot] ?? 99) <= 9) calibration.push(slot);
  const absRet: number[] = [];
  for (const slot of calibration) {
    const value = frame.ret60[slot];
    if (finite(value)) absRet.push(Math.abs(value));
  }
  absRet.sort((a, b) => a - b);
  const h12Abs = quantileSorted(absRet, 0.99);
  const byHypothesis = {} as FrozenThresholds["byHypothesis"];
  const rare = {} as FrozenThresholds["rare"];
  for (const id of HYPOTHESIS_IDS) {
    const scores: number[] = [];
    for (const slot of calibration) {
      const score = hypothesisScore(id, frame, slot, h12Abs);
      if (finite(score)) scores.push(score);
    }
    byHypothesis[id] = fitQuantileThresholds(scores);
    rare[id] = {};
    const sorted = [...scores].sort((a, b) => a - b);
    for (const item of STEP17_RARE_RATES) {
      rare[id][item.id] = {
        low: quantileSorted(sorted, item.rate / 2),
        high: quantileSorted(sorted, 1 - item.rate / 2),
      };
    }
  }
  return { byHypothesis, rare, h12Abs, calibrationDecisions: calibration.length };
}

function horizonIndex(horizon: number): number {
  const index = STEP17_HORIZONS.indexOf(horizon as (typeof STEP17_HORIZONS)[number]);
  if (index < 0) throw new Error(`등록되지 않은 수평선 ${horizon}`);
  return index;
}

function inRegion(frame: ResearchFrame, slot: number, horizon: number, region: "all" | "eval" | "A" | "B" | "C"): boolean {
  const index = frame.index[slot] ?? 0;
  const day = frame.day[slot] ?? 99;
  if (index + horizon > frame.seconds) return false;
  if (region === "all") return true;
  if (region === "eval") return day >= 10 && day <= 29;
  if (region === "A") return day <= 9 && index + horizon <= 10 * 86_400;
  if (region === "B") return day >= 10 && day <= 19 && index + horizon <= 20 * 86_400;
  return day >= 20 && day <= 29 && index + horizon <= 30 * 86_400;
}

function nonOverlap(frame: ResearchFrame, slot: number, horizon: number): boolean {
  const step = nonOverlappingStep(horizon, frame.cadenceSec);
  return (frame.index[slot] ?? 0) % step === 0;
}

function conditionOn(frame: ResearchFrame, slot: number, name: string): boolean {
  if (name === "up") return frame.trend[slot] === 1;
  if (name === "down") return frame.trend[slot] === 2;
  if (name === "side") return frame.trend[slot] === 0;
  if (name === "highvol") return frame.volatility[slot] === 1;
  if (name === "lowvol") return frame.volatility[slot] === 2;
  if (name === "highintensity") return frame.intensity[slot] === 1;
  if (name === "lowintensity") return frame.intensity[slot] === 2;
  if (name === "persistBuy") return (frame.persistence[slot] ?? 0) >= STEP17_LOCKED_RULES.persistenceHigh && (frame.imb15[slot] ?? 0) > 0;
  if (name === "persistSell") return (frame.persistence[slot] ?? 1) <= STEP17_LOCKED_RULES.persistenceLow && (frame.imb15[slot] ?? 0) < 0;
  return false;
}

function strengthOn(score: number, group: string, cuts: ReturnType<typeof fitQuantileThresholds>): boolean {
  if (!finite(score)) return false;
  if (group === "bottom1") return cuts.q01 != null && score <= cuts.q01;
  if (group === "bottom5") return cuts.q05 != null && score <= cuts.q05;
  if (group === "bottom10") return cuts.q10 != null && score <= cuts.q10;
  if (group === "middle") return cuts.q10 != null && cuts.q90 != null && score > cuts.q10 && score < cuts.q90 && score !== 0;
  if (group === "top10") return cuts.q90 != null && score >= cuts.q90;
  if (group === "top5") return cuts.q95 != null && score >= cuts.q95;
  return cuts.q99 != null && score >= cuts.q99;
}

function degenerateCuts(cuts: ReturnType<typeof fitQuantileThresholds>, group: string): boolean {
  const value = group === "bottom1" ? cuts.q01 : group === "bottom5" ? cuts.q05 : group === "bottom10" ? cuts.q10 : group === "top10" ? cuts.q90 : group === "top5" ? cuts.q95 : group === "top1" ? cuts.q99 : cuts.q10;
  return value == null || (group !== "middle" && value === 0 && (cuts.q90 === 0 || cuts.q10 === 0));
}

function collectValues(frame: ResearchFrame, spec: ComparisonSpec, thresholds: FrozenThresholds, tape: SecondTape | null): { values: number[]; times: number[]; costExceed: number; degenerate: boolean; noteKo: string } {
  if (spec.id === "always-wait:execution") return { values: [], times: [], costExceed: 0, degenerate: false, noteKo: "대기는 거래가 없습니다." };
  if (spec.endpoint === "autocorr") return { values: [], times: [], costExceed: 0, degenerate: false, noteKo: "1시차 자기상관입니다." };
  const horizon = spec.horizonSec ?? 60;
  const series = frame.returns[horizonIndex(horizon)];
  if (!series) return { values: [], times: [], costExceed: 0, degenerate: true, noteKo: "수평선이 없습니다." };
  const region = spec.slice.startsWith("block:") ? (spec.slice.slice(6) as "A" | "B" | "C") : spec.family === "descriptive" && spec.hypothesis == null ? "all" : "eval";
  const values: number[] = [];
  const times: number[] = [];
  let costExceed = 0;
  const random = mulberry32(seedFromId(spec.id));
  let degenerate = false;
  const hypothesis = spec.hypothesis;
  const cuts = hypothesis ? thresholds.byHypothesis[hypothesis] : null;
  if (spec.slice.startsWith("strength:") && hypothesis && cuts) degenerate = degenerateCuts(cuts, spec.slice.slice(9));
  for (let slot = 0; slot < frame.n; slot += 1) {
    if (!nonOverlap(frame, slot, horizon) || !inRegion(frame, slot, horizon, region)) continue;
    const raw = series[slot] ?? Number.NaN;
    if (!finite(raw)) continue;
    if (spec.direction === "none") {
      values.push(raw);
      continue;
    }
    if (spec.direction === "long") {
      values.push(raw);
      continue;
    }
    if (spec.direction === "short") {
      values.push(-raw);
      continue;
    }
    if (spec.direction === "random" && hypothesis == null) {
      values.push((random() < 0.5 ? -1 : 1) * raw);
      continue;
    }
    if (!hypothesis) continue;
    const score = hypothesisScore(hypothesis, frame, slot, thresholds.h12Abs);
    let include = false;
    if (spec.slice === "base" || spec.slice.startsWith("cost:") || spec.slice.startsWith("block:") || spec.slice.startsWith("blocklen:") || spec.slice === "mfe" || spec.slice === "mae" || spec.slice === "random-on-signals" || spec.slice.startsWith("condition:")) {
      include = baseActive(hypothesis, frame, slot, thresholds.h12Abs);
      if (include && spec.slice.startsWith("condition:")) include = conditionOn(frame, slot, spec.slice.slice(10));
    } else if (spec.slice.startsWith("strength:") && cuts) {
      include = strengthOn(score, spec.slice.slice(9), cuts);
    } else if (spec.slice.startsWith("rare:")) {
      const gate = thresholds.rare[hypothesis]?.[spec.slice.slice(5)];
      include = finite(score) && score !== 0 && gate?.low != null && gate.high != null && (score <= gate.low || score >= gate.high);
      if (gate?.low == null || gate.high == null || gate.low === gate.high) degenerate = true;
    }
    if (!include || !finite(score) || score === 0) continue;
    const sign = spec.direction === "inverse" ? -Math.sign(score) : spec.direction === "random" ? (random() < 0.5 ? -1 : 1) : Math.sign(score);
    if (spec.endpoint === "mean-mfe" || spec.endpoint === "mean-mae") {
      const excursion = pathExcursion(tape, frame, slot, horizon, sign);
      if (!excursion) continue;
      if (spec.endpoint === "mean-mfe") {
        values.push(excursion.mfe);
        times.push(excursion.timeMfe);
        if (excursion.mfe >= STEP17_ROUND_TRIP_14BP) costExceed += 1;
      } else {
        values.push(excursion.mae);
        times.push(excursion.timeMae);
      }
      continue;
    }
    let signed = sign * raw;
    if (spec.slice.startsWith("cost:")) signed -= bpsToFraction(Number(spec.slice.slice(5)));
    values.push(signed);
  }
  return { values, times, costExceed, degenerate, noteKo: degenerate ? "보정 구간의 분위가 꼬리를 나누지 못합니다." : "" };
}

function pathExcursion(tape: SecondTape | null, frame: ResearchFrame, slot: number, horizon: number, sign: number): { mfe: number; mae: number; timeMfe: number; timeMae: number } | null {
  if (!tape) return null;
  const index = frame.index[slot] ?? 0;
  const entry = frame.carried[index - 1] ?? 0;
  if (!(entry > 0)) return null;
  let mfe = 0;
  let mae = 0;
  let timeMfe = 0;
  let timeMae = 0;
  let seen = false;
  for (let second = index; second < index + horizon && second < tape.seconds; second += 1) {
    const high = tape.high[second] ?? 0;
    const low = tape.low[second] ?? 0;
    if (!(high > 0) || !(low > 0)) continue;
    seen = true;
    const favorable = sign > 0 ? (high - entry) / entry : (entry - low) / entry;
    const adverse = sign > 0 ? (low - entry) / entry : (entry - high) / entry;
    const elapsed = second - index + 1;
    if (favorable > mfe) {
      mfe = favorable;
      timeMfe = elapsed;
    }
    if (adverse < mae) {
      mae = adverse;
      timeMae = elapsed;
    }
  }
  return seen ? { mfe, mae, timeMfe, timeMae } : null;
}

function rowFromValues(spec: ComparisonSpec, values: number[], degenerate: boolean, noteKo: string, reps: number, times: number[] = [], costExceed = 0): ComparisonRow {
  const summary = summarizeReturns(values);
  const favorable = values.filter((value) => value > 0);
  const adverse = values.filter((value) => value < 0);
  const stdev = summary.stdev;
  const block = spec.horizonSec == null ? STEP17_PRIMARY_BLOCK_OBSERVATIONS : spec.slice.includes("blocklen:half")
    ? Math.max(2, Math.floor(defaultBlockLength(spec.horizonSec, STEP17_DECISION_CADENCE_SEC) / 2))
    : spec.slice.includes("blocklen:double")
      ? defaultBlockLength(spec.horizonSec, STEP17_DECISION_CADENCE_SEC) * 2
      : defaultBlockLength(spec.horizonSec, STEP17_DECISION_CADENCE_SEC);
  const inference: DependenceInference = values.length >= 2 && spec.endpoint !== "autocorr"
    ? inferDependentMean(values, block, seedFromId(spec.id), reps)
    : {
      n: values.length,
      nUsed: values.length,
      mean: summary.mean,
      nBlocks: 0,
      blockLength: block,
      se: null,
      pValue: null,
      ciLow: null,
      ciHigh: null,
      method: "추론하지 않았습니다.",
    };
  const gross = spec.slice.startsWith("cost:") ? null : summary.mean;
  return {
    id: spec.id,
    family: spec.family,
    hypothesis: spec.hypothesis,
    direction: spec.direction,
    horizonSec: spec.horizonSec,
    slice: spec.slice,
    n: summary.n,
    mean: summary.mean,
    median: summary.median,
    positive: summary.positive,
    negative: summary.negative,
    zero: summary.zero,
    directionalAccuracy: summary.n > 0 ? summary.positive / summary.n : null,
    favorableMean: meanOf(favorable),
    adverseMean: meanOf(adverse),
    effectSize: summary.mean != null && stdev != null && stdev > 0 ? summary.mean / stdev : null,
    net14: costAdjustedMean(gross, 14),
    pValue: inference.pValue,
    holmConfirmatory: null,
    holmExploratory: null,
    ciLow: inference.ciLow,
    ciHigh: inference.ciHigh,
    nBlocks: inference.nBlocks,
    blockLength: inference.blockLength,
    method: inference.method,
    degenerate,
    meanWithoutBest: meanWithoutMax(values),
    meanTimeSec: times.length ? (times.reduce((sum, value) => sum + value, 0) / times.length) : null,
    costExceedFraction: values.length > 0 && spec.endpoint === "mean-mfe" ? costExceed / values.length : null,
    noteKo: spec.endpoint === "mean-mfe" || spec.endpoint === "mean-mae"
      ? "경로의 최대 유리·불리 움직임입니다. 청산할 수 있는 가격이 아닙니다."
      : noteKo,
  };
}

export interface Step17ExternalSignalSet {
  id: string;
  version: string;
  family: "legacy" | "baseline" | "existing-candidate" | "new-hypothesis";
  /** NaN means the causal input was unavailable; zero is an explicit abstention. */
  scores: ArrayLike<number>;
}

export interface Step17ExternalCostResult {
  roundTripCostBps: number;
  n: number;
  meanReturn: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  pValue: number | null;
  holmPValue: number | null;
  nBlocks: number;
  blockLength: number;
  method: string;
}

export interface Step17ExternalSideResult {
  signalCount: number;
  directionalAccuracy: number | null;
  falseSignalRate: number | null;
  grossMeanReturn: number | null;
  costSensitivity: Step17ExternalCostResult[];
  topOfBookMark: null | {
    resolvedQuoteSignals: number;
    unresolvedQuoteSignals: number;
    signalCoverage: number | null;
    grossMeanReturn: number | null;
    costSensitivity: Step17ExternalCostResult[];
    resultType: "top-of-book-reference-not-guaranteed-executable-fill";
  };
}

export interface Step17ExternalHorizonResult {
  candidateId: string;
  version: string;
  family: Step17ExternalSignalSet["family"];
  horizonSeconds: number;
  scheduledNonOverlappingWindows: number;
  resolvedPriceOutcomes: number;
  unresolvedPriceOutcomes: number;
  scoreUnavailableWindows: number;
  explicitAbstentions: number;
  longSignals: number;
  shortSignals: number;
  signalCoverage: number | null;
  eligibleSignalCoverage: number | null;
  abstentionRate: number | null;
  overall: Step17ExternalSideResult;
  long: Step17ExternalSideResult;
  short: Step17ExternalSideResult;
  volatilityRegimes: Array<{
    regime: "low" | "normal" | "high" | "unknown";
    signals: number;
    accuracy: number | null;
    meanAfterAssumed14Bps: number | null;
  }>;
  resultType: "directional-last-trade-price-research-not-executable-pnl";
}

/**
 * Step 17's existing dependent-mean/bootstrap implementation for a fixed,
 * pre-scored external candidate. Scores are prepared separately from future
 * outcomes so the evaluator cannot accidentally use its labels as features.
 */
export function evaluateStep17ExternalCandidates(input: {
  candidates: Step17ExternalSignalSet[];
  decisionTimesMs: ArrayLike<number>;
  outcomesByHorizon: Partial<Record<(typeof STEP17_HORIZONS)[number], ArrayLike<number>>>;
  /** Optional quote-crossing returns; bid/ask spread is already embedded in these returns. */
  topOfBookReturnsByHorizon?: Partial<Record<(typeof STEP17_HORIZONS)[number], {
    long: ArrayLike<number>;
    short: ArrayLike<number>;
  }>>;
  volatilityRegimeBySlot?: ArrayLike<number>;
}): Step17ExternalHorizonResult[] {
  if (input.candidates.length > 100) throw new Error("STEP 17 외부 후보는 한 실험에서 100개를 초과할 수 없습니다.");
  const count = input.decisionTimesMs.length;
  for (const candidate of input.candidates) {
    if (candidate.scores.length !== count) throw new Error(`후보 ${candidate.id} 점수 길이가 decision 시각과 다릅니다.`);
  }
  for (const [horizon, quoteReturns] of Object.entries(input.topOfBookReturnsByHorizon ?? {})) {
    if (quoteReturns.long.length !== count || quoteReturns.short.length !== count) throw new Error(`후보 호가 결과 ${horizon}초 배열 길이가 decision 시각과 다릅니다.`);
  }
  const regimeNames = new Map<number, Step17ExternalHorizonResult["volatilityRegimes"][number]["regime"]>([
    [0, "normal"], [1, "high"], [2, "low"], [3, "unknown"],
  ]);
  const result: Step17ExternalHorizonResult[] = [];

  for (const candidate of input.candidates) {
    for (const horizon of [5, 15, 30, 60, 120] as const) {
      const outcomes = input.outcomesByHorizon[horizon];
      if (!outcomes || outcomes.length !== count) throw new Error(`후보 ${candidate.id}의 ${horizon}초 결과 배열이 없습니다.`);
      const rows: Array<{ signedReturn: number; quoteReturn: number | null; side: "long" | "short"; regime: "low" | "normal" | "high" | "unknown" }> = [];
      let scheduledNonOverlappingWindows = 0;
      let resolvedPriceOutcomes = 0;
      let unresolvedPriceOutcomes = 0;
      let scoreUnavailableWindows = 0;
      let explicitAbstentions = 0;
      let lastWindowStart = Number.NEGATIVE_INFINITY;

      for (let slot = 0; slot < count; slot += 1) {
        const timestamp = input.decisionTimesMs[slot] ?? Number.NaN;
        if (!Number.isFinite(timestamp) || timestamp - lastWindowStart < horizon * 1_000) continue;
        scheduledNonOverlappingWindows += 1;
        lastWindowStart = timestamp;
        const raw = outcomes[slot] ?? Number.NaN;
        if (!Number.isFinite(raw)) {
          unresolvedPriceOutcomes += 1;
          continue;
        }
        resolvedPriceOutcomes += 1;
        const score = candidate.scores[slot] ?? Number.NaN;
        if (!Number.isFinite(score)) {
          scoreUnavailableWindows += 1;
          continue;
        }
        if (score === 0) {
          explicitAbstentions += 1;
          continue;
        }
        const side = score > 0 ? "long" : "short";
        const regime = regimeNames.get(input.volatilityRegimeBySlot?.[slot] ?? 3) ?? "unknown";
        const quoteReturns = input.topOfBookReturnsByHorizon?.[horizon];
        const quoteReturn = quoteReturns?.[side][slot] ?? Number.NaN;
        rows.push({ signedReturn: Math.sign(score) * raw, quoteReturn: Number.isFinite(quoteReturn) ? quoteReturn : null, side, regime });
      }

      const costResults = (values: number[], candidateId: string, suffix: string): Step17ExternalCostResult[] => STEP17_COST_BPS.map((roundTripCostBps) => {
          const adjusted = values.map((value) => value - bpsToFraction(roundTripCostBps));
          const spec: ComparisonSpec = {
            id: `STEP17-EXT:${candidateId}:h${horizon}:cost${roundTripCostBps}:${suffix}`,
            family: "exploratory",
            hypothesis: null,
            direction: "none",
            horizonSec: horizon,
            slice: `external-candidate:${candidateId}`,
            endpoint: "mean-signed-return",
          };
          const inferred = rowFromValues(
            spec,
            adjusted,
            false,
            "고정 방향 후보의 비중첩 최종 체결가격 수익률입니다. 비용은 왕복 민감도 가정이며 실제 체결 손익이 아닙니다.",
            400,
          );
          return {
            roundTripCostBps,
            n: inferred.n,
            meanReturn: inferred.mean,
            ciLow: inferred.ciLow,
            ciHigh: inferred.ciHigh,
            pValue: inferred.pValue,
            holmPValue: null,
            nBlocks: inferred.nBlocks,
            blockLength: inferred.blockLength,
            method: inferred.method,
          };
      });

      const sideResult = (selected: typeof rows, suffix: string): Step17ExternalSideResult => {
        const signed = selected.map((row) => row.signedReturn);
        const correct = signed.filter((value) => value > 0).length;
        const quoteValues = selected.flatMap((row) => row.quoteReturn == null ? [] : [row.quoteReturn]);
        return {
          signalCount: signed.length,
          directionalAccuracy: signed.length ? correct / signed.length : null,
          falseSignalRate: signed.length ? (signed.length - correct) / signed.length : null,
          grossMeanReturn: meanOf(signed),
          costSensitivity: costResults(signed, candidate.id, suffix),
          topOfBookMark: input.topOfBookReturnsByHorizon?.[horizon] ? {
            resolvedQuoteSignals: quoteValues.length,
            unresolvedQuoteSignals: selected.length - quoteValues.length,
            signalCoverage: selected.length ? quoteValues.length / selected.length : null,
            grossMeanReturn: meanOf(quoteValues),
            costSensitivity: costResults(quoteValues, `${candidate.id}:top-of-book`, suffix),
            resultType: "top-of-book-reference-not-guaranteed-executable-fill",
          } : null,
        };
      };

      const at14 = (selected: typeof rows): number | null => {
        const values = selected.map((row) => row.signedReturn);
        const mean = meanOf(values);
        return mean == null ? null : mean - bpsToFraction(14);
      };
      const signals = rows.length;
      const available = resolvedPriceOutcomes - scoreUnavailableWindows;
      result.push({
        candidateId: candidate.id,
        version: candidate.version,
        family: candidate.family,
        horizonSeconds: horizon,
        scheduledNonOverlappingWindows,
        resolvedPriceOutcomes,
        unresolvedPriceOutcomes,
        scoreUnavailableWindows,
        explicitAbstentions,
        longSignals: rows.filter((row) => row.side === "long").length,
        shortSignals: rows.filter((row) => row.side === "short").length,
        signalCoverage: resolvedPriceOutcomes ? signals / resolvedPriceOutcomes : null,
        eligibleSignalCoverage: available ? signals / available : null,
        abstentionRate: available ? explicitAbstentions / available : null,
        overall: sideResult(rows, "all"),
        long: sideResult(rows.filter((row) => row.side === "long"), "long"),
        short: sideResult(rows.filter((row) => row.side === "short"), "short"),
        volatilityRegimes: (["low", "normal", "high", "unknown"] as const).map((regime) => {
          const selected = rows.filter((row) => row.regime === regime);
          return {
            regime,
            signals: selected.length,
            accuracy: selected.length ? selected.filter((row) => row.signedReturn > 0).length / selected.length : null,
            meanAfterAssumed14Bps: at14(selected),
          };
        }),
        resultType: "directional-last-trade-price-research-not-executable-pnl",
      });
    }
  }
  return result;
}

export function evaluateResearch(
  frame: ResearchFrame,
  thresholds: FrozenThresholds,
  tape: SecondTape | null = null,
  onProgress?: (done: number, total: number, id: string) => void,
): ComparisonRow[] {
  const plan = buildComparisonPlan();
  const rows: ComparisonRow[] = [];
  plan.forEach((spec, done) => {
    onProgress?.(done, plan.length, spec.id);
    if (spec.endpoint === "autocorr") {
      const series = frame.returns[horizonIndex(60)];
      const values: number[] = [];
      for (let slot = 0; slot < frame.n; slot += 1) {
        if (!series || !nonOverlap(frame, slot, 60) || !inRegion(frame, slot, 60, "all")) continue;
        const value = series[slot];
        if (finite(value)) values.push(value);
      }
      const autocorr = autocorrelationLag1(values);
      rows.push({
        ...rowFromValues(spec, [], false, "겹치지 않는 60초 수익률의 1시차 자기상관입니다.", 0),
        n: values.length,
        mean: autocorr,
        noteKo: "자기상관이며 매매 손익이 아닙니다.",
        method: "피어슨 1시차",
      });
      return;
    }
    const reps = spec.family === "confirmatory" || spec.slice.startsWith("blocklen:") ? 2000 : 400;
    const collected = collectValues(frame, spec, thresholds, tape);
    const row = rowFromValues(spec, collected.values, collected.degenerate, collected.noteKo, reps, collected.times, collected.costExceed);
    if (spec.id === "always-wait:execution") {
      rows.push({ ...row, mean: 0, net14: 0, positive: 0, negative: 0, zero: 0, noteKo: "거래 0, 수수료 0, 가격 손익 0, 잔액 변화 0." });
      return;
    }
    rows.push(row);
  });
  return rows;
}

export function marketDescription(frame: ResearchFrame): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const horizon of STEP17_HORIZONS) {
    const series = frame.returns[horizonIndex(horizon)];
    const values: number[] = [];
    for (let slot = 0; slot < frame.n; slot += 1) {
      if (!series || !nonOverlap(frame, slot, horizon) || !inRegion(frame, slot, horizon, "all")) continue;
      const value = series[slot];
      if (finite(value)) values.push(value);
    }
    const summary = summarizeReturns(values);
    const stdev = summary.stdev ?? 0;
    const sorted = [...values].sort((a, b) => a - b);
    const exceed: Record<string, { up: number; down: number; either: number }> = {};
    for (const bps of STEP17_COST_BPS) {
      const cost = bpsToFraction(bps);
      const up = values.filter((value) => value > cost).length;
      const down = values.filter((value) => value < -cost).length;
      exceed[String(bps)] = { up, down, either: up + down };
    }
    out[String(horizon)] = {
      ...summary,
      stdev,
      p01: quantileSorted(sorted, 0.01),
      p99: quantileSorted(sorted, 0.99),
      exceed,
      overlapping: false,
      noteKo: "겹치지 않는 전방 가격 수익률입니다. 체결 손익이 아닙니다.",
    };
  }
  return out;
}

export function attachHolm(rows: ComparisonRow[], holmAdjust: (values: Array<number | null>) => Array<number | null>): ComparisonRow[] {
  const confirmatory = rows.map((row) => (row.family === "confirmatory" ? row.pValue : null));
  const exploratory = rows.map((row) => (row.family === "exploratory" ? row.pValue : null));
  const conf = holmAdjust(confirmatory);
  const expl = holmAdjust(exploratory);
  return rows.map((row, index) => ({ ...row, holmConfirmatory: conf[index] ?? null, holmExploratory: expl[index] ?? null }));
}

export function confirmatoryView(rows: ComparisonRow[], hypothesis: HypothesisId, direction: "original" | "inverse"): ComparisonRow | null {
  const horizon = STEP17_HYPOTHESES.find((item) => item.id === hypothesis)?.primaryHorizonSec;
  return rows.find((row) => row.id === `${hypothesis}:${direction}:h${horizon}:base`) ?? null;
}

export function blockView(rows: ComparisonRow[], hypothesis: HypothesisId, direction: "original" | "inverse", block: "A" | "B" | "C"): ComparisonRow | null {
  const horizon = STEP17_HYPOTHESES.find((item) => item.id === hypothesis)?.primaryHorizonSec;
  return rows.find((row) => row.id === `${hypothesis}:${direction}:h${horizon}:block:${block}`) ?? null;
}

export function sensitivityView(rows: ComparisonRow[], hypothesis: HypothesisId, direction: "original" | "inverse", width: "half" | "double"): ComparisonRow | null {
  const horizon = STEP17_HYPOTHESES.find((item) => item.id === hypothesis)?.primaryHorizonSec;
  return rows.find((row) => row.id === `${hypothesis}:${direction}:h${horizon}:blocklen:${width}`) ?? null;
}

export { medianOf, sampleStd, STEP17_ROUND_TRIP_14BP };
