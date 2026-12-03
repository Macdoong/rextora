/**
 * Condition-builder backtest — uses Unified Risk/Cost mapping via definition risk fields.
 * Does not modify SAFE_v44 signal engine.
 */
import type { OhlcvCandle } from "../data/ohlcvTypes";
import type { CanonicalStrategyDefinition } from "./definition/types";
import {
  evaluateBuilderSignal,
  getUnavailableBuilderContextReasons,
} from "./conditions/evaluator";
import { computeAtrSeries } from "../indicator/indicatorEngine";
import type { BacktestTrade } from "../backtest/backtestEngine";
import { calculateConditionBuilderRisk } from "./conditionBuilderRisk";
import { resolveConditionBuilderCandleExit } from "./conditionBuilderExit";
import { settleConditionBuilderTrade } from "./conditionBuilderSettlement";
import {
  buildConditionTimeframeSeries,
  conditionTimeframeOverrideErrors,
} from "./conditions/multiTimeframe";
import type { BacktestCooperativeCheckpoint } from "../backtest/cooperativeCheckpoint";

type ConditionBuilderBacktestInput = {
  def: CanonicalStrategyDefinition;
  symbol: string;
  candles: OhlcvCandle[];
  balance: number;
  feeRate: number;
  slippageRate: number;
  fundingRate?: number;
  applyFunding?: boolean;
  spreadRate?: number;
  applySpread?: boolean;
};

type ConditionBuilderBacktestResult = {
  trades: BacktestTrade[];
  equityCurve: number[];
  endingBalance: number;
  executionLimitations: string[];
};

type ConditionBuilderBarLoopDriver = {
  run: (
    fromInclusive: number,
    toExclusive: number,
    processBar: (barIndex: number) => void,
  ) => void | Promise<void>;
};

const syncConditionBuilderBarLoopDriver: ConditionBuilderBarLoopDriver = {
  run(fromInclusive, toExclusive, processBar) {
    for (let index = fromInclusive; index < toExclusive; index += 1) {
      processBar(index);
    }
  },
};

function cooperativeConditionBuilderBarLoopDriver(
  checkpoint: BacktestCooperativeCheckpoint,
): ConditionBuilderBarLoopDriver {
  return {
    async run(fromInclusive, toExclusive, processBar) {
      for (let index = fromInclusive; index < toExclusive; index += 1) {
        if ((index - fromInclusive) % checkpoint.barInterval === 0) {
          await checkpoint.onBarCheckpoint(index);
        }
        processBar(index);
      }
    },
  };
}

function runConditionBuilderBacktestWithDriver(
  input: ConditionBuilderBacktestInput,
  driver: ConditionBuilderBarLoopDriver,
): ConditionBuilderBacktestResult | Promise<ConditionBuilderBacktestResult> {
  const { def, symbol, candles } = input;
  const timeframeErrors = conditionTimeframeOverrideErrors(def);
  if (timeframeErrors.length > 0) {
    throw new Error(`CONDITION_TIMEFRAME_INVALID:${timeframeErrors.join("; ")}`);
  }
  const conditionTimeframeSeries = buildConditionTimeframeSeries(candles, def.timeframe);
  const atr = computeAtrSeries(
    candles.map((c) => c.high),
    candles.map((c) => c.low),
    candles.map((c) => c.close),
    14
  );
  const trades: BacktestTrade[] = [];
  const executionLimitations = new Set<string>();
  let equity = input.balance;
  const equityCurve = [equity];
  let open: {
    side: "LONG" | "SHORT";
    entryBar: number;
    entryPrice: number;
    allocatedBalance: number;
    initialStop: number;
    stop: number;
    tp: number;
    trailingDistance: number;
    bestFavorablePrice: number;
  } | null = null;
  let cooldown = 0;

  const processBar = (i: number) => {
    const c = candles[i];
    const ctx = {
      candles: candles.slice(0, i + 1),
      bar: i,
      timeframe: def.timeframe,
      baseTimeframe: def.timeframe,
      baseBarIndex: i,
      conditionTimeframeSeries,
    };
    getUnavailableBuilderContextReasons(def, ctx).forEach((reason) => executionLimitations.add(reason));
    if (cooldown > 0) cooldown -= 1;

    if (open) {
      const hold = i - open.entryBar;
      const exit = resolveConditionBuilderCandleExit({
        def,
        position: {
          side: open.side,
          initialStopLoss: open.initialStop,
          stopLoss: open.stop,
          takeProfit: open.tp,
          trailingDistance: open.trailingDistance,
          bestFavorablePrice: open.bestFavorablePrice,
        },
        candlesThroughBar: candles.slice(0, i + 1),
        barIndex: i,
        holdBars: hold,
        conditionContext: ctx,
      });
      open.stop = exit.stopLoss;
      open.bestFavorablePrice = exit.bestFavorablePrice;
      const exitPrice = exit.exitPrice;
      const exitReason = exit.exitReason;
      if (exitPrice != null) {
        if (exitReason == null) {
          throw new Error("condition-builder exit price is missing its reason");
        }
        const settlement = settleConditionBuilderTrade({
          side: open.side,
          entryPrice: open.entryPrice,
          exitPrice,
          allocatedBalance: open.allocatedBalance,
          feeRate: input.feeRate,
          slippageRate: input.slippageRate,
          fundingRate: input.fundingRate,
          applyFunding: input.applyFunding,
          spreadRate: input.spreadRate,
          applySpread: input.applySpread,
        });
        equity += settlement.netPnlUsdt;
        const entryCandle = candles[open.entryBar];
        trades.push({
          symbol,
          side: open.side,
          signalType: "CONDITION_BUILDER",
          entryBar: open.entryBar,
          exitBar: i,
          entryTime: entryCandle?.openTime,
          exitTime: c.openTime,
          entryPrice: open.entryPrice,
          exitPrice,
          stopLoss: open.stop,
          takeProfit: open.tp,
          leverage: 1,
          pnlPct: settlement.netReturnFraction,
          feePct: settlement.feeFraction,
          slippagePct: settlement.slippageFraction,
          fundingPct: settlement.fundingFraction,
          spreadPct: settlement.spreadFraction,
          marginUsdt: open.allocatedBalance,
          grossPnlUsdt: settlement.grossPnlUsdt,
          netPnlUsdt: settlement.netPnlUsdt,
          feeCostUsdt: settlement.feeCostUsdt,
          slippageCostUsdt: settlement.slippageCostUsdt,
          fundingCostUsdt: settlement.fundingCostUsdt,
          spreadCostUsdt: settlement.spreadCostUsdt,
          exitReason,
          holdBars: hold
        });
        open = null;
        cooldown = def.execution.cooldownBars;
        equityCurve.push(equity);
      }
    } else if (cooldown === 0) {
      const sig = evaluateBuilderSignal(def, ctx);
      if (sig === "LONG" || sig === "SHORT") {
        const risk = calculateConditionBuilderRisk({
          def,
          entryPrice: c.close,
          atr: atr[i] ?? 0,
          side: sig,
          balance: equity,
        });
        open = {
          side: sig,
          entryBar: i,
          entryPrice: c.close,
          allocatedBalance: risk.marginAmount,
          stop: risk.stopLossPrice,
          initialStop: risk.stopLossPrice,
          tp: risk.takeProfitPrice,
          trailingDistance: risk.trailingStopDistance,
          bestFavorablePrice: c.close,
        };
      }
    }
  };

  const complete = (): ConditionBuilderBacktestResult => {
  if (open) {
    const last = candles[candles.length - 1];
    const settlement = settleConditionBuilderTrade({
      side: open.side,
      entryPrice: open.entryPrice,
      exitPrice: last.close,
      allocatedBalance: open.allocatedBalance,
      feeRate: input.feeRate,
      slippageRate: input.slippageRate,
      fundingRate: input.fundingRate,
      applyFunding: input.applyFunding,
      spreadRate: input.spreadRate,
      applySpread: input.applySpread,
    });
    equity += settlement.netPnlUsdt;
    trades.push({
      symbol,
      side: open.side,
      signalType: "CONDITION_BUILDER",
      entryBar: open.entryBar,
      exitBar: candles.length - 1,
      entryTime: candles[open.entryBar]?.openTime,
      exitTime: last.openTime,
      entryPrice: open.entryPrice,
      exitPrice: last.close,
      stopLoss: open.stop,
      takeProfit: open.tp,
      leverage: 1,
      pnlPct: settlement.netReturnFraction,
      feePct: settlement.feeFraction,
      slippagePct: settlement.slippageFraction,
      fundingPct: settlement.fundingFraction,
      spreadPct: settlement.spreadFraction,
      marginUsdt: open.allocatedBalance,
      grossPnlUsdt: settlement.grossPnlUsdt,
      netPnlUsdt: settlement.netPnlUsdt,
      feeCostUsdt: settlement.feeCostUsdt,
      slippageCostUsdt: settlement.slippageCostUsdt,
      fundingCostUsdt: settlement.fundingCostUsdt,
      spreadCostUsdt: settlement.spreadCostUsdt,
      exitReason: "end",
      holdBars: candles.length - 1 - open.entryBar
    });
    equityCurve.push(equity);
  }

  return {
    trades,
    equityCurve,
    endingBalance: equity,
    executionLimitations: [...executionLimitations],
  };
  };
  const execution = driver.run(30, candles.length, processBar);
  return execution && typeof (execution as Promise<void>).then === "function"
    ? (execution as Promise<void>).then(complete)
    : complete();
}

export function runConditionBuilderBacktest(
  input: ConditionBuilderBacktestInput,
): ConditionBuilderBacktestResult {
  const result = runConditionBuilderBacktestWithDriver(input, syncConditionBuilderBarLoopDriver);
  if (result && typeof (result as Promise<ConditionBuilderBacktestResult>).then === "function") {
    throw new Error("runConditionBuilderBacktest received an async driver");
  }
  return result as ConditionBuilderBacktestResult;
}

export async function runConditionBuilderBacktestCooperative(
  input: ConditionBuilderBacktestInput & {
    cooperativeCheckpoint: BacktestCooperativeCheckpoint;
  },
): Promise<ConditionBuilderBacktestResult> {
  return await runConditionBuilderBacktestWithDriver(
    input,
    cooperativeConditionBuilderBarLoopDriver(input.cooperativeCheckpoint),
  );
}
