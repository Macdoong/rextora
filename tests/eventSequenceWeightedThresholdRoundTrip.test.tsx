/** @vitest-environment jsdom */
import fs from "node:fs";
import path from "node:path";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it } from "vitest";
import { EventSequenceConditionEditor } from "@/components/rextora/strategy/builder/EventSequenceConditionEditor";
import { buildFvgSequence, buildOrderBlockLongSequence } from "@/src/lib/rextora/strategy/definition/eventSequence";
import { defaultDefinition } from "@/src/lib/rextora/strategy/definition/validator";
import { runEventSequenceBacktest } from "@/src/lib/rextora/strategy/eventSequenceBacktest";
import { createStrategy, getStrategiesRoot, getStrategyById, saveStrategy } from "@/src/lib/rextora/strategy/strategyStore";
import { FVG_BASE_PARAMS } from "@/src/lib/rextora/strategySearch/patternSearchSpaces";
import type { OhlcvCandle } from "@/src/lib/rextora/data/ohlcvTypes";
import { installIsolatedStrategyStore } from "./helpers/isolatedStrategyStore";

afterEach(cleanup);

const interval = 15 * 60_000;
const start = Date.UTC(2026, 0, 1);

function candle(index: number, open: number, high: number, low: number, close: number, volume = 1000): OhlcvCandle {
  return {
    openTime: start + index * interval,
    closeTime: start + (index + 1) * interval - 1,
    open,
    high,
    low,
    close,
    volume,
  };
}

function orderBlockCandles(): OhlcvCandle[] {
  const candles: OhlcvCandle[] = [];
  for (let index = 0; index < 24; index += 1) {
    const price = 100 + (index % 3) * 0.05;
    candles.push(candle(index, price, price + 0.2, price - 0.2, price + 0.05));
  }
  candles.push(candle(24, 100, 100.2, 97.8, 98, 1200));
  candles.push(candle(25, 98.1, 104.5, 97.9, 104, 8000));
  candles.push(candle(26, 104, 106.5, 103.5, 106, 2000));
  candles.push(candle(27, 106, 107.2, 105.5, 107, 1800));
  candles.push(candle(28, 99.2, 100.3, 98.1, 100.05, 2500));
  candles.push(candle(29, 100.05, 101.5, 99.8, 101.2, 1500));
  candles.push(candle(30, 101.2, 112, 100.5, 110, 1600));
  return candles;
}

function fvgFullFillCandles(): OhlcvCandle[] {
  const candles: OhlcvCandle[] = [];
  for (let index = 0; index < 24; index += 1) {
    const price = 100 + (index % 3) * 0.05;
    candles.push(candle(index, price, price + 0.2, price - 0.2, price + 0.05));
  }
  candles.push(candle(24, 100, 100.3, 99.7, 100.1));
  candles.push(candle(25, 100.1, 103, 100, 102.5, 5000));
  candles.push(candle(26, 101.6, 104, 101.5, 103.5, 4000));
  candles.push(candle(27, 103.5, 104.2, 103, 103.8));
  // Revisit fills fully through the lower edge while closing above it.
  candles.push(candle(28, 102.2, 102.8, 100.2, 102.5, 3000));
  candles.push(candle(29, 102.5, 103.5, 102.2, 103.2));
  candles.push(candle(30, 103.2, 108, 103, 107));
  return candles;
}

it("persists a valid weighted threshold from the Builder and the reloaded definition controls canonical execution", async () => {
  const strategyStore = installIsolatedStrategyStore();
  try {
    const sequence = buildOrderBlockLongSequence({
      penetrationPct: 0.5,
      stopAtrMult: 0.5,
      tpAtrMult: 2,
      maxHoldBars: 48,
      zoneLookback: 40,
      institutionalQuality: false,
    });
    const blockParams = {
      lookback: 40,
      maxAgeBars: 40,
      direction: "bullish",
      bodyOnly: true,
      minImpulseAtrMult: 0.8,
      minImpulsePct: 0.25,
      minVolumeMult: 0.5,
      mitigationPct: 50,
      firstTouchOnly: false,
      retestAllowed: true,
      entryInsideBlock: false,
      invalidateOnCloseBeyond: true,
      institutionalQuality: false,
    };
    sequence.combination = {
      version: 1,
      templateId: "weighted-threshold-round-trip",
      operator: "and",
      failurePolicy: "any",
      invalidationMode: "any",
      blocks: [
        { id: "ob-present", family: "order_block", role: "entry_zone", order: 0, required: false, weight: 0.4, priority: 0, params: blockParams },
        { id: "fvg-confirmation", family: "fvg", role: "confirmation", order: 1, required: false, weight: 0.6, priority: 1, params: { minGapPct: 99, atrRelativeMult: 99, maxAgeBars: 40 } },
      ],
    };
    const created = createStrategy({
      ownerUserId: "isolated-weighted-editor-owner",
      name: "Weighted threshold round trip",
      strategyType: "condition_builder",
      timeframe: "15m",
    });
    const initialDefinition = defaultDefinition({
      strategyId: created.id,
      strategyName: created.name,
      strategyType: "condition_builder",
      timeframe: "15m",
      eventSequence: sequence,
    });
    saveStrategy(created.id, { definition: initialDefinition });
    const before = getStrategyById(created.id)!;
    const saves: string[] = [];

    render(<EventSequenceConditionEditor
      definition={before.definition!}
      disabled={false}
      onSave={async (definition) => {
        const saved = saveStrategy(created.id, { definition });
        saves.push(saved.id);
        return true;
      }}
    />);

    fireEvent.change(screen.getByLabelText("패턴 조합 방식"), { target: { value: "weighted_score" } });
    fireEvent.change(screen.getByLabelText("가중 점수 임계값"), { target: { value: "0.4" } });
    fireEvent.click(screen.getByTestId("event-sequence-save"));
    await waitFor(() => expect(saves).toEqual([created.id]));

    const reloaded = getStrategyById(created.id)!;
    const persistedFile = JSON.parse(fs.readFileSync(path.join(getStrategiesRoot(), `${created.id}.json`), "utf8")) as {
      definition?: { eventSequence?: { combination?: { operator?: string; weightedThreshold?: number } } };
    };
    expect(reloaded.ownerUserId).toBe("isolated-weighted-editor-owner");
    expect(reloaded.definition?.eventSequence?.combination).toMatchObject({
      operator: "weighted_score",
      weightedThreshold: 0.4,
      blocks: [{ weight: 0.4 }, { weight: 0.6 }],
    });
    expect(persistedFile.definition?.eventSequence?.combination).toMatchObject({
      operator: "weighted_score",
      weightedThreshold: 0.4,
    });

    const candles = orderBlockCandles();
    const evaluate = (definition: typeof reloaded.definition) => runEventSequenceBacktest({
      def: definition!,
      candles,
      symbol: "BTCUSDT",
      balance: 10_000,
      feeRate: 0,
      slippageRate: 0,
    });
    const passing = evaluate(reloaded.definition);
    expect(passing.trades.length).toBeGreaterThan(0);
    expect(passing.trades.some((trade) => trade.combinationOperator === "weighted_score" &&
      trade.patternBlocks?.some((block) => block.scoreThreshold === 0.4))).toBe(true);

    const aboveAvailableScore = structuredClone(reloaded.definition!);
    aboveAvailableScore.eventSequence!.combination!.weightedThreshold = 0.5;
    const rejected = evaluate(aboveAvailableScore);
    expect(rejected.trades).toEqual([]);
    expect(rejected.rejectedSetups.some((setup) =>
      setup.reasonCode === "weighted_score_below_threshold" &&
      setup.patternBlocks?.some((block) => block.scoreThreshold === 0.5),
    )).toBe(true);

    const requiredButMissingConfirmation = structuredClone(reloaded.definition!);
    requiredButMissingConfirmation.eventSequence!.combination!.blocks[1]!.required = true;
    const missingRequired = evaluate(requiredButMissingConfirmation);
    expect(missingRequired.trades).toEqual([]);
    expect(missingRequired.rejectedSetups.some((setup) =>
      setup.reasonCode === "weighted_score_below_threshold" &&
      setup.patternBlocks?.some((block) => block.blockId === "fvg-confirmation" &&
        block.status !== "detected"),
    )).toBe(true);
  } finally {
    strategyStore.cleanup();
  }
});

it("persists the Builder FVG full-fill invalidation toggle into canonical event-sequence evaluation", async () => {
  const strategyStore = installIsolatedStrategyStore();
  try {
    const created = createStrategy({
      ownerUserId: "isolated-fvg-invalidation-owner",
      name: "FVG full-fill invalidation round trip",
      strategyType: "condition_builder",
      timeframe: "15m",
    });
    const sequence = buildFvgSequence({
      ...FVG_BASE_PARAMS,
      penetrationPct: 0.4,
      fullFillInvalidates: false,
      invalidateOnCloseThrough: false,
    });
    const initialDefinition = defaultDefinition({
      strategyId: created.id,
      strategyName: created.name,
      strategyType: "condition_builder",
      timeframe: "15m",
      eventSequence: sequence,
    });
    saveStrategy(created.id, { definition: initialDefinition });
    const saves: string[] = [];
    render(<EventSequenceConditionEditor
      definition={getStrategyById(created.id)!.definition!}
      disabled={false}
      onSave={async (definition) => {
        const saved = saveStrategy(created.id, { definition });
        saves.push(saved.id);
        return true;
      }}
    />);

    const fullFill = screen.getByLabelText("시퀀스 1단계 · 완전 채움 시 무효화");
    expect((fullFill as HTMLInputElement).checked).toBe(false);
    fireEvent.click(fullFill);
    fireEvent.click(screen.getByTestId("event-sequence-save"));
    await waitFor(() => expect(saves).toEqual([created.id]));

    const reloaded = getStrategyById(created.id)!;
    expect(reloaded.definition?.eventSequence?.steps[0]).toMatchObject({
      kind: "pattern_creation",
      patternFamily: "fvg",
      params: { fullFillInvalidates: true, invalidateOnCloseThrough: false },
    });

    const candles = fvgFullFillCandles();
    const evaluate = (definition: typeof reloaded.definition) => runEventSequenceBacktest({
      def: definition!,
      candles,
      symbol: "BTCUSDT",
      balance: 10_000,
      feeRate: 0,
      slippageRate: 0,
    });
    const invalidated = evaluate(reloaded.definition);
    expect(invalidated.trades).toEqual([]);
    expect(invalidated.rejectedSetups).toContainEqual(expect.objectContaining({
      bar: 28,
      stage: "pattern_validity",
      reasonCode: "pattern_invalidated",
      patternType: "fvg",
      zoneLow: 100.3,
    }));

    const fullFillAllowed = structuredClone(reloaded.definition!);
    fullFillAllowed.eventSequence!.steps[0]!.params.fullFillInvalidates = false;
    const allowed = evaluate(fullFillAllowed);
    expect(allowed.trades.length).toBeGreaterThan(0);
    expect(allowed.trades[0]).toMatchObject({
      patternType: "fvg",
      creationBar: 26,
      revisitBar: 28,
    });
  } finally {
    strategyStore.cleanup();
  }
});
