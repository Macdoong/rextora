import { describe, expect, it } from "vitest";
import type { OhlcvCandle } from "../src/lib/rextora/data/ohlcvTypes";
import { runConditionBuilderBacktest } from "../src/lib/rextora/strategy/conditionBacktest";
import { buildDrawnPriceLevelCondition } from "../src/lib/rextora/strategy/conditions/drawnPriceLevel";
import { buildDrawnPriceTrendlineCondition } from "../src/lib/rextora/strategy/conditions/drawnPriceTrendline";
import { defaultDefinition } from "../src/lib/rextora/strategy/definition/validator";

const INTERVAL_MS = 15 * 60_000;

function candle(index: number): OhlcvCandle {
  return {
    openTime: index * INTERVAL_MS,
    closeTime: (index + 1) * INTERVAL_MS - 1,
    open: 100,
    high: 100.2,
    low: 99.8,
    close: 100,
    volume: 1_000,
  };
}

describe("chart-authored price rules use the condition-builder Backtest engine", () => {
  it.each(["horizontal level", "trendline"] as const)(
    "executes a chart-authored %s rule deterministically",
    (ruleKind) => {
      const authoringCandles = [0, 1, 2, 3].map(candle);
      const authored = ruleKind === "horizontal level"
        ? buildDrawnPriceLevelCondition({
            candles: authoringCandles,
            anchorIndex: 0,
            signalIndex: 1,
            price: 100,
            trigger: "touch",
            createId: () => "drawn-level-engine-test",
          })
        : buildDrawnPriceTrendlineCondition({
            candles: authoringCandles,
            startIndex: 0,
            endIndex: 2,
            signalIndex: 3,
            startPrice: 100,
            endPrice: 100,
            side: "support",
            tolerancePct: 0.5,
            trigger: "touch",
            createId: () => "drawn-trendline-engine-test",
          });

      expect(authored.ok).toBe(true);
      if (!authored.ok) return;

      const definition = defaultDefinition({
        strategyId: `drawn-${ruleKind.replaceAll(" ", "-")}-engine-test`,
        strategyName: `Drawn ${ruleKind} engine test`,
        timeframe: "15m",
      });
      definition.entryConditions.long.children = [authored.condition];
      definition.risk.stopLossAtrMult = 0.2;
      definition.risk.takeProfitAtrMult = 0.25;
      definition.risk.maxHoldBars = 3;
      definition.risk.useTrailing = false;
      definition.positionSizing.baseBalancePct = 0.25;

      const input = {
        def: definition,
        symbol: "BTCUSDT",
        candles: Array.from({ length: 40 }, (_, index) => candle(index)),
        balance: 10_000,
        feeRate: 0.0004,
        slippageRate: 0.0002,
        applyFunding: false,
        applySpread: false,
      };
      const first = runConditionBuilderBacktest(input);
      const replay = runConditionBuilderBacktest(input);

      expect(first.trades.length).toBeGreaterThan(0);
      expect(first.trades.every((trade) => trade.signalType === "CONDITION_BUILDER")).toBe(true);
      expect(replay).toEqual(first);
    },
  );
});
