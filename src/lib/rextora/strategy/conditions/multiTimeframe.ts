import type { OhlcvCandle } from "../../data/ohlcvTypes";
import { resolveTimeframe, SUPPORTED_TIMEFRAMES } from "../../data/timeframes";
import type { CanonicalStrategyDefinition, ConditionNode } from "../definition/types";

export interface ConditionTimeframeSeries {
  candles: OhlcvCandle[];
  /** Latest fully closed higher-timeframe candle available at each base bar. */
  indexByBaseBar: number[];
}

export function conditionTimeframeCompatibilityError(
  baseTimeframe: string,
  conditionTimeframe: string,
): string | null {
  try {
    const base = resolveTimeframe(baseTimeframe);
    const condition = resolveTimeframe(conditionTimeframe);
    if (condition.intervalMs < base.intervalMs || condition.intervalMs % base.intervalMs !== 0) {
      return `${conditionTimeframe}은 기본 ${baseTimeframe} 봉에서 정확히 집계할 수 없습니다.`;
    }
    return null;
  } catch {
    return `지원되지 않는 시간봉입니다: ${conditionTimeframe}`;
  }
}

export function compatibleConditionTimeframes(baseTimeframe: string): string[] {
  return SUPPORTED_TIMEFRAMES.filter((timeframe) =>
    conditionTimeframeCompatibilityError(baseTimeframe, timeframe) == null,
  );
}

export function conditionTimeframeOverrideErrors(
  definition: CanonicalStrategyDefinition,
): string[] {
  const errors: string[] = [];
  const visit = (node: ConditionNode): void => {
    if (node.timeframeOverride !== undefined && typeof node.timeframeOverride !== "string") {
      errors.push(`조건 ${node.id} 시간봉 값이 문자열이 아닙니다.`);
    } else if (typeof node.timeframeOverride === "string") {
      const error = conditionTimeframeCompatibilityError(
        definition.timeframe,
        node.timeframeOverride,
      );
      if (error) errors.push(`조건 ${node.id} 시간봉: ${error}`);
    }
    if (node.type === "group") node.children.forEach(visit);
  };
  for (const group of [
    definition.entryConditions.long,
    definition.entryConditions.short,
    definition.exitConditions.long,
    definition.exitConditions.short,
  ]) visit(group);
  return errors;
}

/**
 * Build deterministic higher-timeframe bars only from complete, contiguous
 * base bars. Each base bar maps to the latest higher bar already closed at
 * that base bar's close, preventing use of a partially formed/future candle.
 */
export function buildConditionTimeframeSeries(
  candles: OhlcvCandle[],
  baseTimeframe: string,
): ReadonlyMap<string, ConditionTimeframeSeries> {
  const base = resolveTimeframe(baseTimeframe);
  const output = new Map<string, ConditionTimeframeSeries>();

  for (const timeframe of compatibleConditionTimeframes(baseTimeframe)) {
    const target = resolveTimeframe(timeframe);
    if (target.intervalMs === base.intervalMs) {
      output.set(timeframe, {
        candles,
        indexByBaseBar: candles.map((_, index) => index),
      });
      continue;
    }

    const baseBarsPerTarget = target.intervalMs / base.intervalMs;
    const buckets = new Map<number, OhlcvCandle[]>();
    for (const candle of candles) {
      const bucketOpen = Math.floor(candle.openTime / target.intervalMs) * target.intervalMs;
      const bucket = buckets.get(bucketOpen) ?? [];
      bucket.push(candle);
      buckets.set(bucketOpen, bucket);
    }

    const aggregated: OhlcvCandle[] = [];
    for (const [bucketOpen, bucket] of [...buckets.entries()].sort(([left], [right]) => left - right)) {
      if (bucket.length !== baseBarsPerTarget) continue;
      const ordered = [...bucket].sort((left, right) => left.openTime - right.openTime);
      const isComplete = ordered.every((candle, index) =>
        candle.openTime === bucketOpen + index * base.intervalMs &&
        (index === 0 || candle.openTime > ordered[index - 1]!.openTime),
      );
      if (!isComplete) continue;

      const first = ordered[0]!;
      const last = ordered[ordered.length - 1]!;
      const allQuoteVolumeAvailable = ordered.every((candle) =>
        typeof candle.quoteVolume === "number" && Number.isFinite(candle.quoteVolume),
      );
      aggregated.push({
        openTime: bucketOpen,
        closeTime: bucketOpen + target.intervalMs - 1,
        open: first.open,
        high: Math.max(...ordered.map((candle) => candle.high)),
        low: Math.min(...ordered.map((candle) => candle.low)),
        close: last.close,
        volume: ordered.reduce((sum, candle) => sum + candle.volume, 0),
        ...(allQuoteVolumeAvailable
          ? { quoteVolume: ordered.reduce((sum, candle) => sum + candle.quoteVolume!, 0) }
          : {}),
      });
    }

    const indexByBaseBar: number[] = [];
    let aggregateIndex = -1;
    for (const candle of candles) {
      // Availability is determined by the canonical timeframe boundary, not
      // provider-supplied closeTime. A malformed closeTime must not expose an
      // aggregate that includes later base bars at this earlier decision bar.
      const baseClose = candle.openTime + base.intervalMs - 1;
      while (
        aggregateIndex + 1 < aggregated.length &&
        (aggregated[aggregateIndex + 1]!.closeTime ??
          aggregated[aggregateIndex + 1]!.openTime + target.intervalMs - 1) <= baseClose
      ) aggregateIndex += 1;
      indexByBaseBar.push(aggregateIndex);
    }
    output.set(timeframe, { candles: aggregated, indexByBaseBar });
  }

  return output;
}
