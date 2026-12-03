import type { CandlePoint } from "@/src/lib/rextora/charts/types";
import {
  MAX_CONDITIONS_PER_GROUP,
  newLeafId,
  type ConditionGroup,
  type LeafCondition,
} from "../definition/types";

export type CandleSequenceBuildResult =
  | { ok: true; group: ConditionGroup }
  | { ok: false; error: string };

/** Convert selected historical chart candles into explicit, past-only rules. */
export function buildCandleSequenceConditions(
  candles: readonly CandlePoint[],
  selectedIndices: readonly number[],
  tolerancePercent: number,
  createId: () => string = newLeafId,
): CandleSequenceBuildResult {
  if (!Number.isFinite(tolerancePercent) || tolerancePercent < 0 || tolerancePercent > 50) {
    return { ok: false, error: "형태 허용 오차는 0~50% 범위여야 합니다." };
  }
  const indices = [...new Set(selectedIndices)].sort((a, b) => a - b);
  if (indices.length < 1) {
    return { ok: false, error: "캔들 조건을 만들려면 캔들을 하나 이상 선택하세요." };
  }
  if (indices.length > MAX_CONDITIONS_PER_GROUP) {
    return { ok: false, error: `한 시퀀스에는 캔들을 최대 ${MAX_CONDITIONS_PER_GROUP}개까지 사용할 수 있습니다.` };
  }
  if (indices.some((index) => !Number.isInteger(index) || index < 0 || index >= candles.length)) {
    return { ok: false, error: "선택한 캔들 위치가 현재 차트 데이터와 일치하지 않습니다." };
  }

  const anchorIndex = indices.at(-1)!;
  const tolerance = tolerancePercent / 100;
  const conditions: LeafCondition[] = [];
  for (const [sequenceIndex, index] of indices.entries()) {
    const candle = candles[index];
    const values = [candle.open, candle.high, candle.low, candle.close];
    if (
      !values.every(Number.isFinite) ||
      candle.high <= candle.low ||
      candle.high < Math.max(candle.open, candle.close) ||
      candle.low > Math.min(candle.open, candle.close) ||
      candle.close === candle.open
    ) {
      return { ok: false, error: "고가·저가가 시가·종가를 포함하고 몸통 방향이 분명한 캔들만 시퀀스로 사용할 수 있습니다." };
    }
    const range = candle.high - candle.low;
    const bodySize = Math.abs(candle.close - candle.open);
    const bodyRatio = Math.abs(candle.close - candle.open) / range;
    const upperWickRatio = (candle.high - Math.max(candle.open, candle.close)) / range;
    const lowerWickRatio = (Math.min(candle.open, candle.close) - candle.low) / range;
    conditions.push({
      id: createId(),
      type: "candle_body_ratio",
      category: "indicator",
      enabled: true,
      parameters: {
        offset_bars: anchorIndex - index,
        direction: candle.close > candle.open ? "bullish" : "bearish",
        max_upper_wick_ratio: Math.min(1, upperWickRatio + tolerance),
        max_lower_wick_ratio: Math.min(1, lowerWickRatio + tolerance),
        ...(sequenceIndex > 0
          ? (() => {
              const referenceCandle = candles[indices[sequenceIndex - 1]!]!;
              const referenceBodySize = Math.abs(
                referenceCandle.close - referenceCandle.open,
              );
              const relativeBodySize = bodySize / referenceBodySize;
              return {
                relative_size_reference_offset_bars:
                  anchorIndex - indices[sequenceIndex - 1]!,
                relative_size_min_ratio: Math.max(
                  Number.MIN_VALUE,
                  relativeBodySize * (1 - tolerance),
                ),
                relative_size_max_ratio: relativeBodySize * (1 + tolerance),
              };
            })()
          : {}),
      },
      comparison: "between",
      value: [
        Math.max(0, bodyRatio - tolerance),
        Math.min(1, bodyRatio + tolerance),
      ],
      validationStatus: "ok",
      description: indices.length === 1
        ? `차트 캔들 모양 · ${tolerancePercent}% 허용 오차`
        : `차트 캔들 시퀀스 ${sequenceIndex + 1}/${indices.length} · ${tolerancePercent}% 허용 오차`,
    });
  }
  return {
    ok: true,
    group: {
      id: createId(),
      type: "group",
      category: "group",
      enabled: true,
      validationStatus: "ok",
      operator: "AND",
      children: conditions,
    },
  };
}
