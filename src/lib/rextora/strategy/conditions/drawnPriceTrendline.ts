import { newLeafId, type LeafCondition } from "../definition/types";
import { MAX_DRAWN_ZONE_SPAN_BARS } from "./drawnPriceZone";

export type DrawnPriceTrendlineSide = "support" | "resistance";
export type DrawnPriceTrendlineTrigger =
  | "touch"
  | "close_above"
  | "close_below"
  | "cross_above"
  | "cross_below";

export type DrawnPriceTrendlineBuildResult =
  | { ok: true; condition: LeafCondition }
  | { ok: false; error: string };

/** Compile two chart anchors and a later evaluation bar into a relative line rule. */
export function buildDrawnPriceTrendlineCondition<T extends { close: number }>(input: {
  candles: readonly T[];
  startIndex: number;
  endIndex: number;
  signalIndex: number;
  startPrice: number;
  endPrice: number;
  side: DrawnPriceTrendlineSide;
  tolerancePct?: number;
  trigger?: DrawnPriceTrendlineTrigger;
  createId?: () => string;
}): DrawnPriceTrendlineBuildResult {
  const {
    candles,
    startIndex,
    endIndex,
    signalIndex,
    startPrice,
    endPrice,
    side,
  } = input;
  if (
    !Number.isInteger(startIndex) ||
    !Number.isInteger(endIndex) ||
    !Number.isInteger(signalIndex) ||
    startIndex < 0 ||
    endIndex <= startIndex ||
    signalIndex <= endIndex ||
    signalIndex >= candles.length
  ) {
    return { ok: false, error: "추세선은 시간순서의 두 기준점과 이후 평가 시점을 선택해야 합니다." };
  }
  if (signalIndex - startIndex > MAX_DRAWN_ZONE_SPAN_BARS) {
    return { ok: false, error: `추세선은 최대 ${MAX_DRAWN_ZONE_SPAN_BARS}개 봉 범위에서만 만들 수 있습니다.` };
  }
  if (!Number.isFinite(startPrice) || !Number.isFinite(endPrice) || startPrice <= 0 || endPrice <= 0) {
    return { ok: false, error: "추세선 기준 가격은 유효한 양수여야 합니다." };
  }
  if (side !== "support" && side !== "resistance") {
    return { ok: false, error: "추세선 적용 방향이 올바르지 않습니다." };
  }
  const anchorClose = candles[startIndex]?.close;
  if (!Number.isFinite(anchorClose) || anchorClose <= 0) {
    return { ok: false, error: "첫 추세선 기준 봉의 종가를 확인할 수 없습니다." };
  }
  const startRatio = startPrice / anchorClose;
  const endRatio = endPrice / anchorClose;
  const tolerancePct = input.tolerancePct ?? 0.3;
  const trigger = input.trigger ?? "touch";
  if (!Number.isFinite(startRatio) || !Number.isFinite(endRatio) || startRatio <= 0 || endRatio <= 0) {
    return { ok: false, error: "추세선 가격을 첫 기준 종가 대비 비율로 변환할 수 없습니다." };
  }
  if (!Number.isFinite(tolerancePct) || tolerancePct < 0 || tolerancePct > 10) {
    return { ok: false, error: "추세선 허용 오차는 0~10% 범위여야 합니다." };
  }
  if (!["touch", "close_above", "close_below", "cross_above", "cross_below"].includes(trigger)) {
    return { ok: false, error: "추세선 신호 방식이 올바르지 않습니다." };
  }

  return {
    ok: true,
    condition: {
      id: (input.createId ?? newLeafId)(),
      type: "drawn_price_trendline",
      category: "visual_pattern",
      enabled: true,
      parameters: {
        start_offset_bars: signalIndex - startIndex,
        end_offset_bars: signalIndex - endIndex,
        start_close_ratio: startRatio,
        end_close_ratio: endRatio,
        side,
        tolerance_pct: tolerancePct,
        trigger,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
      description: "차트 지정 추세선",
    },
  };
}
