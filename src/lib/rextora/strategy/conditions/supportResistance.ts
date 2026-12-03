import type { OhlcvCandle } from "../../data/ohlcvTypes";
import { findPivots } from "./structure";

export interface SrParams {
  lookback: number;
  minTouches: number;
  tolerancePct: number;
  zoneWidthPct: number;
  volumeConfirmation: boolean;
  breakoutConfirmation: boolean;
  maxAgeBars: number;
}

export interface SrZone {
  kind: "support" | "resistance";
  price: number;
  high: number;
  low: number;
  touches: number;
  createdAt: number;
}

function withinRelativePct(actual: number, reference: number, fraction: number): boolean {
  if (!Number.isFinite(actual) || !Number.isFinite(reference) || !Number.isFinite(fraction) || fraction < 0) {
    return false;
  }
  const scale = Math.max(Math.abs(reference), 1e-9);
  const limit = scale * fraction;
  const distance = Math.abs(actual - reference);
  const roundingTolerance = Number.EPSILON * Math.max(
    Math.abs(actual),
    Math.abs(reference),
    Math.abs(limit),
    Number.MIN_VALUE,
  ) * 32;
  return distance <= limit + roundingTolerance;
}

/**
 * Exact S/R rules:
 * - previous_high / previous_low: max high / min low over lookback (excluding current bar).
 * - support_zone / resistance_zone / repeated_touch_zone: cluster pivots within zoneWidthPct;
 *   count touches where price trades within tolerancePct of zone mid.
 * - volumeConfirmation: touch bar volume >= SMA(volume,20).
 * - breakoutConfirmation: close beyond zone with optional volume.
 * - sr_flip: former resistance broken then retested as support (or inverse).
 * - maxAgeBars limits how far back the zone origin may be.
 */
export function detectSupportResistance(
  candles: OhlcvCandle[],
  bar: number,
  kind: "support_zone" | "resistance_zone" | "previous_high" | "previous_low" | "repeated_touch_zone" | "sr_flip",
  params: SrParams
): { hit: boolean; zone: SrZone | null } {
  if (bar < params.lookback + 2) return { hit: false, zone: null };
  const from = Math.max(0, bar - params.lookback);
  const window = candles.slice(from, bar);
  const highs = window.map((c) => c.high);
  const lows = window.map((c) => c.low);
  const prevHigh = Math.max(...highs);
  const prevLow = Math.min(...lows);
  const c = candles[bar];
  const tol = params.tolerancePct / 100;
  const width = params.zoneWidthPct / 100;

  const volumeAverageBefore = (index: number) => {
    const vols = candles.slice(Math.max(0, index - 20), index).map((x) => x.volume);
    return vols.length ? vols.reduce((a, b) => a + b, 0) / vols.length : 0;
  };
  const volSma = volumeAverageBefore(bar);

  if (kind === "previous_high") {
    let sourceIndex = from;
    for (let i = from + 1; i < bar; i += 1) {
      if (candles[i]!.high >= prevHigh) sourceIndex = i;
    }
    if (bar - sourceIndex > params.maxAgeBars) return { hit: false, zone: null };
    const near = withinRelativePct(c.high, prevHigh, tol) || withinRelativePct(c.close, prevHigh, tol);
    return {
      hit: near,
      zone: { kind: "resistance", price: prevHigh, high: prevHigh * (1 + width), low: prevHigh * (1 - width), touches: 1, createdAt: sourceIndex }
    };
  }
  if (kind === "previous_low") {
    let sourceIndex = from;
    for (let i = from + 1; i < bar; i += 1) {
      if (candles[i]!.low <= prevLow) sourceIndex = i;
    }
    if (bar - sourceIndex > params.maxAgeBars) return { hit: false, zone: null };
    const near = withinRelativePct(c.low, prevLow, tol) || withinRelativePct(c.close, prevLow, tol);
    return {
      hit: near,
      zone: { kind: "support", price: prevLow, high: prevLow * (1 + width), low: prevLow * (1 - width), touches: 1, createdAt: sourceIndex }
    };
  }

  if (kind === "sr_flip") {
    let resistanceBreak: { level: number; sourceIndex: number } | null = null;
    let supportBreak: { level: number; sourceIndex: number } | null = null;
    let priorHigh = candles[from]!.high;
    let priorLow = candles[from]!.low;
    let highSourceIndex = from;
    let lowSourceIndex = from;

    // A flip requires a completed break candle before the current retest bar.
    // Resolve each breakout level only from candles that preceded that break;
    // including the break candle in the level calculation makes a close beyond
    // the level impossible and can otherwise confuse one candle for both steps.
    for (let breakIndex = from + 1; breakIndex < bar; breakIndex += 1) {
      const breakCandle = candles[breakIndex]!;
      if (breakCandle.close > priorHigh && bar - highSourceIndex <= params.maxAgeBars) {
        resistanceBreak = { level: priorHigh, sourceIndex: highSourceIndex };
      }
      if (breakCandle.close < priorLow && bar - lowSourceIndex <= params.maxAgeBars) {
        supportBreak = { level: priorLow, sourceIndex: lowSourceIndex };
      }

      if (breakCandle.high >= priorHigh) {
        priorHigh = breakCandle.high;
        highSourceIndex = breakIndex;
      }
      if (breakCandle.low <= priorLow) {
        priorLow = breakCandle.low;
        lowSourceIndex = breakIndex;
      }
    }

    const resistanceRetest = resistanceBreak != null &&
      withinRelativePct(c.low, resistanceBreak.level, tol) &&
      c.close > resistanceBreak.level * (1 - tol) &&
      (!params.volumeConfirmation || volSma <= 0 || c.volume >= volSma);
    if (resistanceBreak && resistanceRetest) {
      return {
        hit: true,
        zone: {
          kind: "support",
          price: resistanceBreak.level,
          high: resistanceBreak.level * (1 + width),
          low: resistanceBreak.level * (1 - width),
          touches: 1,
          createdAt: resistanceBreak.sourceIndex,
        },
      };
    }

    const supportRetest = supportBreak != null &&
      withinRelativePct(c.high, supportBreak.level, tol) &&
      c.close < supportBreak.level * (1 + tol) &&
      (!params.volumeConfirmation || volSma <= 0 || c.volume >= volSma);
    if (supportBreak && supportRetest) {
      return {
        hit: true,
        zone: {
          kind: "resistance",
          price: supportBreak.level,
          high: supportBreak.level * (1 + width),
          low: supportBreak.level * (1 - width),
          touches: 1,
          createdAt: supportBreak.sourceIndex,
        },
      };
    }
    return { hit: false, zone: null };
  }

  // Cluster the directional pivots inside zoneWidthPct. Select the cluster
  // with the most pivots (most recent cluster wins a tie), and use its mean
  // price as the deterministic zone midpoint.
  const useRes =
    kind === "resistance_zone" || (kind === "repeated_touch_zone" && c.close > (prevHigh + prevLow) / 2);
  const directionalPivots = findPivots(window, 3).filter((pivot) =>
    pivot.kind === (useRes ? "high" : "low"),
  );
  if (directionalPivots.length === 0) return { hit: false, zone: null };

  const clusterCandidates = directionalPivots.map((seed) => {
    const members = directionalPivots.filter((pivot) =>
      withinRelativePct(pivot.price, seed.price, width),
    );
    return {
      members,
      latestIndex: Math.max(...members.map((pivot) => pivot.index)),
      earliestIndex: Math.min(...members.map((pivot) => pivot.index)),
      midpoint: members.reduce((sum, pivot) => sum + pivot.price, 0) / members.length,
    };
  });
  clusterCandidates.sort((a, b) =>
    b.members.length - a.members.length || b.latestIndex - a.latestIndex,
  );
  const selectedCluster = clusterCandidates[0]!;
  const mid = selectedCluster.midpoint;
  const zone: SrZone = {
    kind: useRes ? "resistance" : "support",
    price: mid,
    high: mid * (1 + width),
    low: mid * (1 - width),
    touches: 0,
    createdAt: from + selectedCluster.earliestIndex,
  };

  if (bar - zone.createdAt > params.maxAgeBars) return { hit: false, zone: null };

  for (let i = from; i <= bar; i += 1) {
    const ci = candles[i];
    const referencePrice = useRes ? ci.high : ci.low;
    const withinTolerance = withinRelativePct(referencePrice, mid, tol);
    if (!withinTolerance) continue;
    if (params.volumeConfirmation) {
      const touchVolumeAverage = volumeAverageBefore(i);
      if (touchVolumeAverage > 0 && ci.volume < touchVolumeAverage) continue;
    }
    zone.touches += 1;
  }

  if (zone.touches < params.minTouches) return { hit: false, zone };

  const currentReferencePrice = useRes ? c.high : c.low;
  let hit = withinRelativePct(currentReferencePrice, mid, tol) &&
    (!params.volumeConfirmation || volSma <= 0 || c.volume >= volSma);
  if (params.breakoutConfirmation) {
    const broke = zone.kind === "resistance" ? c.close > zone.high : c.close < zone.low;
    hit = broke && (!params.volumeConfirmation || c.volume >= volSma);
  }

  return { hit, zone };
}
