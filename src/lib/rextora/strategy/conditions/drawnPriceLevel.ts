import { newLeafId, type LeafCondition } from "../definition/types";
import { MAX_DRAWN_ZONE_SPAN_BARS } from "./drawnPriceZone";

export type DrawnPriceLevelTrigger =
  | "touch"
  | "close_above"
  | "close_below"
  | "cross_above"
  | "cross_below";

export type DrawnPriceLevelBuildResult =
  | { ok: true; condition: LeafCondition }
  | { ok: false; error: string };

/** Compile a user-drawn horizontal level into anchor-relative canonical data. */
export function buildDrawnPriceLevelCondition<T extends { close: number }>(input: {
  candles: readonly T[];
  anchorIndex: number;
  signalIndex: number;
  price: number;
  trigger?: DrawnPriceLevelTrigger;
  /** Touch band as a percent of anchor close; only affects the `touch` trigger. */
  touchTolerancePct?: number;
  createId?: () => string;
}): DrawnPriceLevelBuildResult {
  const { candles, anchorIndex, signalIndex, price } = input;
  if (
    !Number.isInteger(anchorIndex) ||
    !Number.isInteger(signalIndex) ||
    anchorIndex < 0 ||
    signalIndex >= candles.length ||
    signalIndex <= anchorIndex
  ) {
    return { ok: false, error: "수평 가격선은 과거 기준점과 이후 평가 시점을 선택해야 합니다." };
  }
  if (signalIndex - anchorIndex > MAX_DRAWN_ZONE_SPAN_BARS) {
    return { ok: false, error: `수평 가격선의 간격은 최대 ${MAX_DRAWN_ZONE_SPAN_BARS}개 봉입니다.` };
  }
  if (!Number.isFinite(price) || price <= 0) {
    return { ok: false, error: "수평 가격선은 유효한 양수 가격이어야 합니다." };
  }
  const anchorClose = candles[anchorIndex]?.close;
  if (!Number.isFinite(anchorClose) || anchorClose <= 0) {
    return { ok: false, error: "수평 가격선의 기준 봉 종가를 확인할 수 없습니다." };
  }
  const ratio = price / anchorClose;
  const trigger = input.trigger ?? "touch";
  const touchTolerancePct = input.touchTolerancePct ?? 0;
  if (!Number.isFinite(ratio) || ratio <= 0) {
    return { ok: false, error: "수평 가격선을 기준 봉 대비 비율로 변환할 수 없습니다." };
  }
  if (!Number.isFinite(touchTolerancePct) || touchTolerancePct < 0 || touchTolerancePct > 10) {
    return { ok: false, error: "수평선 접촉 허용 오차는 기준 종가 대비 0~10% 범위여야 합니다." };
  }
  if (trigger === "touch" && ratio <= touchTolerancePct / 100) {
    return { ok: false, error: "수평선 접촉 허용 오차가 가격을 0 이하로 확장합니다. 허용 오차를 줄이세요." };
  }
  if (!["touch", "close_above", "close_below", "cross_above", "cross_below"].includes(trigger)) {
    return { ok: false, error: "수평 가격선의 신호 방식이 올바르지 않습니다." };
  }

  return {
    ok: true,
    condition: {
      id: (input.createId ?? newLeafId)(),
      type: "drawn_price_level",
      category: "visual_pattern",
      enabled: true,
      parameters: {
        anchor_offset_bars: signalIndex - anchorIndex,
        level_close_ratio: ratio,
        trigger,
        ...(touchTolerancePct > 0 ? { touch_tolerance_pct: touchTolerancePct } : {}),
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
      description: "차트 지정 수평 가격선",
    },
  };
}
