import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { buildDrawnPriceTrendlineCondition } from "../src/lib/rextora/strategy/conditions/drawnPriceTrendline";
import { evaluateConditionNode } from "../src/lib/rextora/strategy/conditions/evaluator";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { defaultDefinition, validateCanonicalDefinition } from "../src/lib/rextora/strategy/definition/validator";

function candle(openTime: number, open: number, high: number, low: number, close: number): OhlcvCandle {
  return { openTime, closeTime: openTime + 59_999, open, high, low, close, volume: 1 };
}

describe("chart-drawn relative trendline", () => {
  it("compiles ordered anchors and a later evaluation offset relative to the first close", () => {
    const result = buildDrawnPriceTrendlineCondition({
      candles: [
        candle(0, 100, 101, 99, 100),
        candle(60_000, 101, 102, 100, 101),
        candle(120_000, 102, 103, 101, 102),
        candle(180_000, 103, 104, 102, 103),
      ],
      startIndex: 0,
      endIndex: 2,
      signalIndex: 3,
      startPrice: 100,
      endPrice: 102,
      side: "resistance",
      tolerancePct: 0.3,
      trigger: "touch",
      createId: () => "drawn-line-test",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.condition).toMatchObject({
      id: "drawn-line-test",
      type: "drawn_price_trendline",
      category: "visual_pattern",
      parameters: {
        start_offset_bars: 3,
        end_offset_bars: 1,
        start_close_ratio: 1,
        end_close_ratio: 1.02,
        side: "resistance",
        tolerance_pct: 0.3,
        trigger: "touch",
      },
    });
  });

  it("evaluates a line touch deterministically without consulting future candles", () => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 101, 102, 100, 101),
      candle(120_000, 102, 103, 101, 102),
      candle(180_000, 103, 103.2, 102.8, 103.05),
    ];
    const result = buildDrawnPriceTrendlineCondition({
      candles,
      startIndex: 0,
      endIndex: 2,
      signalIndex: 3,
      startPrice: 100,
      endPrice: 102,
      side: "resistance",
      tolerancePct: 0.3,
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateConditionNode(result.condition, { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(result.condition, {
      candles: [...candles, candle(240_000, 1, 10_000, 0.1, 9_000)],
      bar: 3,
    })).toBe(true);
  });

  it.each([
    ["support", 101.2, 100.2, 100.5],
    ["resistance", 100.2, 99, 99.5],
  ] as const)("applies the authored touch-tolerance boundary to a %s line", (side, high, low, close) => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 100, 101, 99, 100),
      candle(120_000, 100, 101, 99, 100),
      candle(180_000, 100, high, low, close),
    ];
    const insideTolerance = buildDrawnPriceTrendlineCondition({
      candles,
      startIndex: 0,
      endIndex: 2,
      signalIndex: 3,
      startPrice: 100,
      endPrice: 100,
      side,
      tolerancePct: 0.21,
      trigger: "touch",
    });
    const outsideTolerance = buildDrawnPriceTrendlineCondition({
      candles,
      startIndex: 0,
      endIndex: 2,
      signalIndex: 3,
      startPrice: 100,
      endPrice: 100,
      side,
      tolerancePct: 0.19,
      trigger: "touch",
    });

    expect(insideTolerance.ok).toBe(true);
    expect(outsideTolerance.ok).toBe(true);
    if (!insideTolerance.ok || !outsideTolerance.ok) return;
    expect(evaluateConditionNode(insideTolerance.condition, { candles, bar: 3 })).toBe(true);
    expect(evaluateConditionNode(outsideTolerance.condition, { candles, bar: 3 })).toBe(false);
  });

  it("preserves the authored endpoint when its candle close differs", () => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 100, 101, 99, 100),
      candle(120_000, 199, 201, 198, 200),
      candle(180_000, 180, 181, 175, 178),
    ];
    const result = buildDrawnPriceTrendlineCondition({
      candles,
      startIndex: 0,
      endIndex: 2,
      signalIndex: 3,
      startPrice: 100,
      endPrice: 150,
      side: "support",
      tolerancePct: 0,
      trigger: "touch",
      createId: () => "authored-endpoint-contract",
    });

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.condition.parameters.end_close_ratio).toBe(1.5);
    // At the signal bar the authored 100→150 line projects to 175. Using the
    // second candle's close (200) as the endpoint would incorrectly project 250.
    expect(evaluateConditionNode(result.condition, { candles, bar: 3 })).toBe(true);
  });

  it("requires crossing both the prior and current projected trendline prices", () => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 100, 101, 99, 100),
      candle(120_000, 99.8, 100, 99.5, 99.8),
      candle(180_000, 100, 101, 99.8, 100.5),
    ];
    const result = buildDrawnPriceTrendlineCondition({
      candles,
      startIndex: 0,
      endIndex: 2,
      signalIndex: 3,
      startPrice: 100,
      endPrice: 100.0001,
      side: "support",
      trigger: "cross_above",
      createId: () => "trendline-cross-above",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(evaluateConditionNode(result.condition, { candles, bar: 3 })).toBe(true);

    const alreadyAbove = [
      candles[0]!,
      candle(60_000, 100, 101, 99, 100),
      candle(120_000, 100, 101, 99, 100),
      candle(180_000, 100.2, 101, 100, 100.8),
    ];
    const descendingLine = buildDrawnPriceTrendlineCondition({
      candles: alreadyAbove,
      startIndex: 0,
      endIndex: 2,
      signalIndex: 3,
      startPrice: 100,
      endPrice: 99.9,
      side: "support",
      trigger: "cross_above",
    });
    expect(descendingLine.ok).toBe(true);
    if (!descendingLine.ok) return;
    expect(evaluateConditionNode(descendingLine.condition, { candles: alreadyAbove, bar: 3 })).toBe(false);
    expect(evaluateConditionNode(result.condition, {
      candles: [candles[0]!, candles[1]!, candles[2]!],
      bar: 3,
    })).toBe(false);
    expect(evaluateConditionNode(result.condition, {
      candles: [...candles, candle(240_000, 1, 10_000, 0.1, 9_000)],
      bar: 3,
    })).toBe(true);
  });

  it("executes the drawn trendline through the canonical condition Backtest engine", () => {
    const candles = Array.from({ length: 40 }, (_, index) =>
      candle(index * 60_000, 100, 100.3, 99.7, 100),
    );
    const condition = buildDrawnPriceTrendlineCondition({
      candles,
      startIndex: 28,
      endIndex: 29,
      signalIndex: 30,
      startPrice: 100,
      endPrice: 100.1,
      side: "support",
      tolerancePct: 1,
      trigger: "touch",
    });
    expect(condition.ok).toBe(true);
    if (!condition.ok) return;

    const definition = defaultDefinition({
      strategyId: "drawn_trendline_backtest",
      strategyName: "Drawn trendline Backtest",
    });
    definition.entryConditions.long.children = [condition.condition];
    definition.risk.maxHoldBars = 1;
    const result = runConditionBuilderBacktest({
      def: definition,
      symbol: "BTCUSDT",
      candles,
      balance: 10_000,
      feeRate: 0.0004,
      slippageRate: 0.0002,
      applyFunding: false,
      applySpread: false,
    });

    expect(result.trades.length).toBeGreaterThan(0);
    expect(result.trades.every((trade) => trade.signalType === "CONDITION_BUILDER")).toBe(true);
  });

  it("rejects invalid anchor order/geometry and preserves the canonical line", () => {
    const candles = [
      candle(0, 100, 101, 99, 100),
      candle(60_000, 101, 102, 100, 101),
      candle(120_000, 102, 103, 101, 102),
    ];
    expect(buildDrawnPriceTrendlineCondition({
      candles,
      startIndex: 1,
      endIndex: 0,
      signalIndex: 2,
      startPrice: 100,
      endPrice: 102,
      side: "support",
    }).ok).toBe(false);
    expect(buildDrawnPriceTrendlineCondition({
      candles,
      startIndex: 0,
      endIndex: 1,
      signalIndex: 2,
      startPrice: 100,
      endPrice: 102,
      side: "support",
      tolerancePct: 11,
    }).ok).toBe(false);

    const result = buildDrawnPriceTrendlineCondition({
      candles: [...candles, candle(180_000, 103, 104, 102, 103)],
      startIndex: 0,
      endIndex: 2,
      signalIndex: 3,
      startPrice: 100,
      endPrice: 102,
      side: "support",
      createId: () => "canonical-line",
    });
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const definition = defaultDefinition({ strategyId: "drawn_line_strategy", strategyName: "Drawn line" });
    definition.entryConditions.long.children = [result.condition];
    expect(validateCanonicalDefinition(definition)).toEqual({ ok: true });
    expect(definition.entryConditions.long.children[0]).toEqual(result.condition);
  });

  it("evaluates every supported trigger for both canonical trendline sides without future data", () => {
    const scenarios = {
      touch: {
        priorClose: 100,
        signal: candle(180_000, 100, 102, 100, 101),
        support: true,
        resistance: false,
      },
      close_above: {
        priorClose: 100,
        signal: candle(180_000, 100, 102, 100, 101),
        support: true,
        resistance: true,
      },
      close_below: {
        priorClose: 100,
        signal: candle(180_000, 100, 100, 98, 99),
        support: true,
        resistance: true,
      },
      cross_above: {
        priorClose: 99,
        signal: candle(180_000, 100, 102, 100, 101),
        support: true,
        resistance: true,
      },
      cross_below: {
        priorClose: 101,
        signal: candle(180_000, 100, 100, 98, 99),
        support: true,
        resistance: true,
      },
    } as const;

    for (const side of ["support", "resistance"] as const) {
      for (const [trigger, scenario] of Object.entries(scenarios) as Array<[
        keyof typeof scenarios,
        (typeof scenarios)[keyof typeof scenarios],
      ]>) {
        const candles = [
          candle(0, 100, 101, 99, 100),
          candle(60_000, 100, 101, 99, 100),
          candle(120_000, scenario.priorClose, scenario.priorClose + 1, scenario.priorClose - 1, scenario.priorClose),
          scenario.signal,
        ];
        const compiled = buildDrawnPriceTrendlineCondition({
          candles,
          startIndex: 0,
          endIndex: 2,
          signalIndex: 3,
          startPrice: 100,
          endPrice: 100,
          side,
          tolerancePct: 0,
          trigger,
        });
        expect(compiled.ok, `${side}/${trigger} must compile`).toBe(true);
        if (!compiled.ok) continue;
        expect(evaluateConditionNode(compiled.condition, { candles, bar: 3 }), `${side}/${trigger}`).toBe(
          scenario[side],
        );
        expect(
          evaluateConditionNode(compiled.condition, {
            candles: [...candles, candle(240_000, 100, 10_000, 0.1, 9_000)],
            bar: 3,
          }),
          `${side}/${trigger} must ignore future candles`,
        ).toBe(scenario[side]);
      }
    }
  });
});
