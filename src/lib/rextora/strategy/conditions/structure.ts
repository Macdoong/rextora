import type { OhlcvCandle } from "../../data/ohlcvTypes";

export interface Pivot {
  index: number;
  price: number;
  kind: "high" | "low";
}

export function findPivots(candles: OhlcvCandle[], lookback: number): Pivot[] {
  const lb = Math.max(1, Math.floor(lookback));
  const pivots: Pivot[] = [];
  for (let i = lb; i < candles.length - lb; i += 1) {
    const h = candles[i].high;
    const l = candles[i].low;
    let isHigh = true;
    let isLow = true;
    for (let j = i - lb; j <= i + lb; j += 1) {
      if (j === i) continue;
      if (candles[j].high >= h) isHigh = false;
      if (candles[j].low <= l) isLow = false;
    }
    if (isHigh) pivots.push({ index: i, price: h, kind: "high" });
    if (isLow) pivots.push({ index: i, price: l, kind: "low" });
  }
  return pivots;
}

function minDistOk(a: number, b: number, minPct: number, atr?: number, atrMult?: number): boolean {
  const pct = Math.abs(a - b) / Math.max(Math.abs(b), 1e-9);
  if (pct >= minPct) return true;
  if (atr != null && atrMult != null && Math.abs(a - b) >= atr * atrMult) return true;
  return minPct <= 0;
}

export interface StructureParams {
  pivotLookback: number;
  minSwingDistancePct: number;
  confirmationCandles: number;
  closeConfirmation: boolean;
  wickInclusion: boolean;
  atrThresholdMult: number;
}

type StructureKind =
  | "higher_high"
  | "higher_low"
  | "lower_high"
  | "lower_low"
  | "bullish_structure"
  | "bearish_structure"
  | "break_of_structure"
  | "change_of_character";

function detectRawStructureFromPivots(
  candles: OhlcvCandle[],
  bar: number,
  atrSeries: number[],
  kind: StructureKind,
  params: StructureParams,
  highs: Pivot[],
  lows: Pivot[],
): boolean {
  if (bar < params.pivotLookback * 2 + 2) return false;
  const atr = atrSeries[bar] ?? 0;
  const minPct = params.minSwingDistancePct / 100;

  const lastTwoHighs = highs.slice(-2);
  const lastTwoLows = lows.slice(-2);

  const hh =
    lastTwoHighs.length === 2 &&
    lastTwoHighs[1].price > lastTwoHighs[0].price &&
    minDistOk(lastTwoHighs[1].price, lastTwoHighs[0].price, minPct, atr, params.atrThresholdMult);
  const hl =
    lastTwoLows.length === 2 &&
    lastTwoLows[1].price > lastTwoLows[0].price &&
    minDistOk(lastTwoLows[1].price, lastTwoLows[0].price, minPct, atr, params.atrThresholdMult);
  const lh =
    lastTwoHighs.length === 2 &&
    lastTwoHighs[1].price < lastTwoHighs[0].price &&
    minDistOk(lastTwoHighs[1].price, lastTwoHighs[0].price, minPct, atr, params.atrThresholdMult);
  const ll =
    lastTwoLows.length === 2 &&
    lastTwoLows[1].price < lastTwoLows[0].price &&
    minDistOk(lastTwoLows[1].price, lastTwoLows[0].price, minPct, atr, params.atrThresholdMult);

  const bullish = hh && hl;
  const bearish = lh && ll;

  let raw = false;
  switch (kind) {
    case "higher_high":
      raw = hh;
      break;
    case "higher_low":
      raw = hl;
      break;
    case "lower_high":
      raw = lh;
      break;
    case "lower_low":
      raw = ll;
      break;
    case "bullish_structure":
      raw = bullish;
      break;
    case "bearish_structure":
      raw = bearish;
      break;
    case "break_of_structure": {
      if (highs.length < 2 || lows.length < 2) return false;
      // BOS is measured against the latest confirmed swing levels. Using the
      // preceding pivots can report a break while price remains inside the
      // most recent structure range.
      const latestHigh = highs[highs.length - 1]!.price;
      const latestLow = lows[lows.length - 1]!.price;
      const previousHigh = highs[highs.length - 2]!.price;
      const previousLow = lows[lows.length - 2]!.price;
      const bullishSwingQualified = minDistOk(
        latestHigh,
        previousHigh,
        minPct,
        atr,
        params.atrThresholdMult,
      );
      const bearishSwingQualified = minDistOk(
        latestLow,
        previousLow,
        minPct,
        atr,
        params.atrThresholdMult,
      );
      const c = candles[bar];
      const price = params.closeConfirmation ? c.close : params.wickInclusion ? c.high : c.close;
      const priceLow = params.closeConfirmation ? c.close : params.wickInclusion ? c.low : c.close;
      raw =
        (bullishSwingQualified && price > latestHigh) ||
        (bearishSwingQualified && priceLow < latestLow);
      break;
    }
    case "change_of_character": {
      // Confirm a reversal against the prior trend, not the current last-two
      // pivot pair: that pair cannot simultaneously be higher-high/higher-low
      // and lower-low (or lower-high/lower-low). For a bullish-to-bearish
      // ChoCH, the two highs and two lows before the newest low must establish
      // the prior bullish structure, then the newest confirmed low must break
      // the preceding low. The bearish-to-bullish case is symmetric.
      if (highs.length >= 2 && lows.length >= 3) {
        const [priorHigh, latestPriorHigh] = highs.slice(-2);
        const [olderPriorLow, latestPriorLow] = lows.slice(-3, -1);
        const previousLow = lows[lows.length - 2]!;
        const reversalLow = lows[lows.length - 1]!;
        const priorBullish =
          latestPriorHigh!.price > priorHigh!.price &&
          minDistOk(latestPriorHigh!.price, priorHigh!.price, minPct, atr, params.atrThresholdMult) &&
          latestPriorLow!.price > olderPriorLow!.price &&
          minDistOk(latestPriorLow!.price, olderPriorLow!.price, minPct, atr, params.atrThresholdMult) &&
          olderPriorLow!.index < priorHigh!.index &&
          priorHigh!.index < latestPriorLow!.index &&
          latestPriorLow!.index < latestPriorHigh!.index &&
          latestPriorHigh!.index < reversalLow.index;
        const lowerLow =
          reversalLow.price < previousLow.price &&
          minDistOk(reversalLow.price, previousLow.price, minPct, atr, params.atrThresholdMult);
        if (priorBullish && lowerLow) {
          raw = true;
          break;
        }
      }
      if (highs.length >= 3 && lows.length >= 2) {
        const [olderPriorHigh, latestPriorHigh] = highs.slice(-3, -1);
        const latestHigh = highs[highs.length - 1]!;
        const [priorLow, latestPriorLow] = lows.slice(-2);
        const priorBearish =
          latestPriorHigh!.price < olderPriorHigh!.price &&
          minDistOk(latestPriorHigh!.price, olderPriorHigh!.price, minPct, atr, params.atrThresholdMult) &&
          latestPriorLow!.price < priorLow!.price &&
          minDistOk(latestPriorLow!.price, priorLow!.price, minPct, atr, params.atrThresholdMult) &&
          olderPriorHigh!.index < priorLow!.index &&
          priorLow!.index < latestPriorHigh!.index &&
          latestPriorHigh!.index < latestPriorLow!.index &&
          latestPriorLow!.index < latestHigh.index;
        const higherHigh =
          latestHigh.price > latestPriorHigh!.price &&
          minDistOk(latestHigh.price, latestPriorHigh!.price, minPct, atr, params.atrThresholdMult);
        raw = priorBearish && higherHigh;
      }
      break;
    }
  }

  return raw;
}

export function detectStructureAt(
  candles: OhlcvCandle[],
  bar: number,
  atrSeries: number[],
  kind: StructureKind,
  params: StructureParams
): boolean {
  if (
    !Number.isInteger(params.pivotLookback) ||
    params.pivotLookback < 1 ||
    !Number.isInteger(params.confirmationCandles) ||
    params.confirmationCandles < 0 ||
    params.confirmationCandles > 500
  ) {
    return false;
  }
  const confirmationCandles = params.confirmationCandles;
  const firstConfirmedBar = bar - confirmationCandles;
  if (firstConfirmedBar < 0) return false;

  const confirmedWindow = candles.slice(0, bar + 1);
  const allPivots = findPivots(confirmedWindow, params.pivotLookback);
  const allHighs = allPivots.filter((pivot) => pivot.kind === "high");
  const allLows = allPivots.filter((pivot) => pivot.kind === "low");
  const eligibleHighs: Pivot[] = [];
  const eligibleLows: Pivot[] = [];
  let nextHigh = 0;
  let nextLow = 0;

  // A confirmation count N means the raw structure condition must remain true
  // for the trigger candle and the following N completed candles.
  for (let confirmedBar = firstConfirmedBar; confirmedBar <= bar; confirmedBar += 1) {
    while (
      nextHigh < allHighs.length &&
      allHighs[nextHigh]!.index + params.pivotLookback <= confirmedBar
    ) {
      eligibleHighs.push(allHighs[nextHigh]!);
      nextHigh += 1;
    }
    while (
      nextLow < allLows.length &&
      allLows[nextLow]!.index + params.pivotLookback <= confirmedBar
    ) {
      eligibleLows.push(allLows[nextLow]!);
      nextLow += 1;
    }
    if (!detectRawStructureFromPivots(
      candles,
      confirmedBar,
      atrSeries,
      kind,
      params,
      eligibleHighs,
      eligibleLows,
    )) {
      return false;
    }
  }
  return true;
}
