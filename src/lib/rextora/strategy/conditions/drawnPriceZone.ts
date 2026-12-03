import { newLeafId, type LeafCondition } from "../definition/types";

export const MAX_DRAWN_ZONE_SPAN_BARS = 180;

export type DrawnPriceZoneBuildResult =
  | { ok: true; condition: LeafCondition }
  | { ok: false; error: string };
export type DrawnPriceZoneKind = "custom_zone" | "authored_order_block" | "authored_fair_value_gap";

/**
 * Compile a chart-drawn time/price rectangle into a deterministic relative rule.
 * The first candle's close is the price anchor; the right edge is the signal bar.
 * This preserves the geometry when the same shape is evaluated at another price
 * scale and uses no candles after the signal bar.
 */
export function buildDrawnPriceZoneCondition<T extends { close: number }>(input: {
  candles: readonly T[];
  fromIndex: number;
  toIndex: number;
  firstPrice: number;
  secondPrice: number;
  side: "long" | "short";
  trigger?: "touch" | "close_inside";
  invalidateOnCloseBeyond?: boolean;
  firstTouchOnly?: boolean;
  /** Symmetric match and invalidation expansion as a percent of anchor close. */
  matchTolerancePct?: number;
  zoneKind?: DrawnPriceZoneKind;
  createId?: () => string;
}): DrawnPriceZoneBuildResult {
  const { candles, fromIndex, toIndex, firstPrice, secondPrice, side } = input;
  if (
    !Number.isInteger(fromIndex) ||
    !Number.isInteger(toIndex) ||
    fromIndex < 0 ||
    toIndex >= candles.length ||
    toIndex <= fromIndex
  ) {
    return { ok: false, error: "가격 구간은 과거 기준점과 이후 신호 봉으로 그려야 합니다." };
  }
  if (toIndex - fromIndex > MAX_DRAWN_ZONE_SPAN_BARS) {
    return { ok: false, error: `가격 구간은 최대 ${MAX_DRAWN_ZONE_SPAN_BARS}개 봉 범위에서만 만들 수 있습니다.` };
  }
  if (!Number.isFinite(firstPrice) || !Number.isFinite(secondPrice) || firstPrice <= 0 || secondPrice <= 0) {
    return { ok: false, error: "가격 구간의 경계는 유효한 양수 가격이어야 합니다." };
  }
  if (side !== "long" && side !== "short") {
    return { ok: false, error: "가격 구간의 적용 방향이 올바르지 않습니다." };
  }
  const matchTolerancePct = input.matchTolerancePct ?? 0;
  if (!Number.isFinite(matchTolerancePct) || matchTolerancePct < 0 || matchTolerancePct > 10) {
    return { ok: false, error: "가격 구간 허용 오차는 기준 종가 대비 0~10% 범위여야 합니다." };
  }

  const anchorClose = candles[fromIndex]?.close;
  if (!Number.isFinite(anchorClose) || anchorClose <= 0) {
    return { ok: false, error: "과거 기준 봉의 종가를 확인할 수 없습니다." };
  }
  const lowPrice = Math.min(firstPrice, secondPrice);
  const highPrice = Math.max(firstPrice, secondPrice);
  if (!(highPrice > lowPrice)) {
    return { ok: false, error: "가격 구간의 위·아래 경계가 같을 수 없습니다." };
  }

  const lowCloseRatio = lowPrice / anchorClose;
  const highCloseRatio = highPrice / anchorClose;
  if (
    !Number.isFinite(lowCloseRatio) ||
    !Number.isFinite(highCloseRatio) ||
    lowCloseRatio <= 0 ||
    highCloseRatio <= lowCloseRatio
  ) {
    return { ok: false, error: "가격 구간을 기준 봉 대비 비율로 안전하게 변환할 수 없습니다." };
  }
  if (lowCloseRatio <= matchTolerancePct / 100) {
    return { ok: false, error: "구간 허용 오차가 하단 가격을 0 이하로 확장합니다. 허용 오차를 줄이세요." };
  }

  return {
    ok: true,
    condition: {
      id: (input.createId ?? newLeafId)(),
      type: "drawn_price_zone",
      category: "visual_pattern",
      enabled: true,
      parameters: {
        anchor_offset_bars: toIndex - fromIndex,
        low_close_ratio: lowCloseRatio,
        high_close_ratio: highCloseRatio,
        authored_zone_kind: input.zoneKind ?? "custom_zone",
        side,
        trigger: input.trigger ?? "touch",
        invalidate_on_close_beyond: input.invalidateOnCloseBeyond ?? true,
        first_touch_only: input.firstTouchOnly ?? false,
        ...(matchTolerancePct > 0 ? { match_tolerance_pct: matchTolerancePct } : {}),
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
      description: input.zoneKind === "authored_order_block"
        ? "사용자 지정 오더블럭 구간"
        : input.zoneKind === "authored_fair_value_gap"
          ? "사용자 지정 FVG 구간"
          : "차트 지정 가격 구간",
    },
  };
}
