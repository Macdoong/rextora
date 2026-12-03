import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { detectOrderBlocks } from "../src/lib/rextora/strategy/conditions/orderBlock";

const INTERVAL_MS = 15 * 60_000;

function candles(rows: Array<[number, number, number, number]>): OhlcvCandle[] {
  return rows.map(([open, high, low, close], index) => ({
    openTime: index * INTERVAL_MS,
    closeTime: (index + 1) * INTERVAL_MS - 1,
    open,
    high,
    low,
    close,
    volume: 100,
  }));
}

describe("order-block minimum history", () => {
  it("recognizes a source candle, impulse, and next-bar retest without unrelated warmup bars", () => {
    const market = candles([
      [100, 101, 99, 100],
      [100, 101, 99, 99.5],
      [99.5, 103, 99.4, 102],
      [100.1, 100.4, 99.4, 100],
    ]);

    const result = detectOrderBlocks(market, 3, 1, "bullish", {
      bodyOnly: true,
      minImpulseAtrMult: 0,
      minImpulsePct: 0,
      minVolumeMult: 0,
      maxAgeBars: 10,
      mitigationPct: 0,
      firstTouchOnly: false,
      retestAllowed: false,
      entryInsideBlock: true,
      invalidateOnCloseBeyond: true,
    });

    expect(result).toMatchObject({
      hit: true,
      sourceBar: 1,
      impulseBar: 2,
      zone: { side: "bullish", createdAt: 1, touched: true },
    });

    expect(evaluateConditionNode({
      id: "short-history-bullish-ob",
      type: "bullish_order_block",
      category: "order_block",
      enabled: true,
      parameters: {
        body_only: true,
        min_impulse_atr_mult: 0,
        min_impulse_pct: 0,
        min_volume_mult: 0,
        max_age_bars: 10,
        mitigation_pct: 0,
        first_touch_only: false,
        retest_allowed: false,
        entry_inside_block: true,
        invalidate_on_close_beyond: true,
      },
      comparison: "true",
      value: true,
      validationStatus: "ok",
    }, { candles: market, bar: 3 })).toBe(true);
  });
});
