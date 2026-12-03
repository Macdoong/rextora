import type { SavedBacktestResult } from "../backtest/backtestTypes";
import { backtestResultHash } from "../backtest/backtestStore";
import { COST_ASSUMPTIONS_VERSION } from "../backtest/costAssumptions";
import { formatHoldingTime } from "../metrics/tradeResult";
import type { UnifiedTradeResult } from "../metrics/types";
import type { Position } from "../types";
import { settleConditionBuilderTrade } from "../strategy/conditionBuilderSettlement";

export const CONDITION_BUILDER_PAPER_COST_SNAPSHOT_VERSION =
  "condition_builder_paper_cost_v1" as const;
export const CONDITION_BUILDER_PAPER_SETTLEMENT_MODEL =
  "condition_builder_flat_cost_v1" as const;

/** Immutable per-session and per-position record of the completed Backtest cost contract. */
export interface ConditionBuilderPaperCostSnapshot {
  version: typeof CONDITION_BUILDER_PAPER_COST_SNAPSHOT_VERSION;
  settlementModel: typeof CONDITION_BUILDER_PAPER_SETTLEMENT_MODEL;
  ownerUserId: string;
  sourceBacktestRunId: string;
  sourceBacktestResultHash: string;
  strategyId: string;
  strategyHash: string;
  multiplier: number;
  feeRate: number;
  slippageRate: number;
  fundingRate: number;
  applyFunding: boolean;
  spreadRate: number;
  applySpread: boolean;
}

export function parseConditionBuilderPaperCostSnapshot(
  value: unknown,
): ConditionBuilderPaperCostSnapshot | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const raw = value as Partial<ConditionBuilderPaperCostSnapshot>;
  if (
    raw.version !== CONDITION_BUILDER_PAPER_COST_SNAPSHOT_VERSION ||
    raw.settlementModel !== CONDITION_BUILDER_PAPER_SETTLEMENT_MODEL ||
    typeof raw.ownerUserId !== "string" || !raw.ownerUserId.trim() ||
    typeof raw.sourceBacktestRunId !== "string" ||
    !/^bt_[a-zA-Z0-9_-]{1,120}$/.test(raw.sourceBacktestRunId) ||
    typeof raw.sourceBacktestResultHash !== "string" ||
    !/^[a-f0-9]{16}$/i.test(raw.sourceBacktestResultHash) ||
    typeof raw.strategyId !== "string" || !raw.strategyId.trim() ||
    typeof raw.strategyHash !== "string" || !/^[a-f0-9]{64}$/i.test(raw.strategyHash) ||
    !finiteNonNegative(raw.multiplier) || raw.multiplier === 0 ||
    !finiteNonNegative(raw.feeRate) ||
    !finiteNonNegative(raw.slippageRate) ||
    !finiteNonNegative(raw.fundingRate) ||
    typeof raw.applyFunding !== "boolean" ||
    !finiteNonNegative(raw.spreadRate) ||
    typeof raw.applySpread !== "boolean"
  ) return null;
  return {
    version: raw.version,
    settlementModel: raw.settlementModel,
    ownerUserId: raw.ownerUserId,
    sourceBacktestRunId: raw.sourceBacktestRunId,
    sourceBacktestResultHash: raw.sourceBacktestResultHash,
    strategyId: raw.strategyId,
    strategyHash: raw.strategyHash,
    multiplier: raw.multiplier,
    feeRate: raw.feeRate,
    slippageRate: raw.slippageRate,
    fundingRate: raw.fundingRate,
    applyFunding: raw.applyFunding,
    spreadRate: raw.spreadRate,
    applySpread: raw.applySpread,
  };
}

export function conditionBuilderPaperCostSnapshotsMatch(
  left: ConditionBuilderPaperCostSnapshot | null | undefined,
  right: ConditionBuilderPaperCostSnapshot | null | undefined,
): boolean {
  const a = parseConditionBuilderPaperCostSnapshot(left);
  const b = parseConditionBuilderPaperCostSnapshot(right);
  if (!a || !b) return false;
  return Object.keys(a).every((key) =>
    a[key as keyof ConditionBuilderPaperCostSnapshot] ===
    b[key as keyof ConditionBuilderPaperCostSnapshot],
  );
}

function finiteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

/**
 * Derive Paper rates only from a completed, owner-linked, real-data Backtest.
 * This deliberately rejects legacy runs without versioned assumptions rather
 * than inferring today's defaults for a historical result.
 */
export function createConditionBuilderPaperCostSnapshot(input: {
  run: SavedBacktestResult;
  expectedOwnerUserId: string;
  expectedStrategyId: string;
  expectedStrategyHash: string;
}): ConditionBuilderPaperCostSnapshot | null {
  const { run } = input;
  const report = run.report;
  const config = run.config;
  const assumptions = report?.costAssumptions;
  const primary = report?.primaryCostAssumptions;
  const multiplier = config?.costStressMultipliers?.[0] ?? 1;
  let persistedEvidenceHashMatches = false;
  try {
    persistedEvidenceHashMatches = backtestResultHash(run) === run.resultHash;
  } catch {
    persistedEvidenceHashMatches = false;
  }
  if (
    run.id !== run.backtestRunId ||
    !/^bt_[a-zA-Z0-9_-]{1,120}$/.test(run.id) ||
    run.status !== "completed" ||
    run.sourceType !== "user_backtest_run" ||
    run.ownerUserId !== input.expectedOwnerUserId ||
    run.resultHash == null || !/^[a-f0-9]{16}$/i.test(run.resultHash) ||
    !persistedEvidenceHashMatches ||
    run.strategyId !== input.expectedStrategyId ||
    run.strategyHash !== input.expectedStrategyHash ||
    report?.strategyId !== input.expectedStrategyId ||
    report?.strategyHash !== input.expectedStrategyHash ||
    report?.dataSource !== "binance" ||
    report?.validation?.noRealOrders !== true ||
    config?.strategyId !== input.expectedStrategyId ||
    !Array.isArray(config.symbols) || config.symbols.length === 0 ||
    assumptions?.version !== COST_ASSUMPTIONS_VERSION ||
    !primary ||
    !finiteNonNegative(config.feeRate) ||
    !finiteNonNegative(config.slippageRate) ||
    !finiteNonNegative(config.fundingRate) ||
    !finiteNonNegative(config.spreadRate) ||
    !finiteNonNegative(multiplier) || multiplier === 0 ||
    !Number.isFinite(primary.multiplier) || primary.multiplier !== multiplier ||
    !finiteNonNegative(primary.feeRate) ||
    !finiteNonNegative(primary.slippageRate) ||
    !finiteNonNegative(primary.spreadRate) ||
    primary.fundingEnabled !== config.applyFunding ||
    primary.spreadEnabled !== config.applySpread ||
    !finiteNonNegative(primary.fundingConfiguredRate) ||
    !finiteNonNegative(primary.fundingEffectiveRate) ||
    assumptions.fee.effectiveRate !== config.feeRate ||
    assumptions.slippage.effectiveRate !== config.slippageRate ||
    assumptions.funding.enabled !== config.applyFunding ||
    assumptions.funding.configuredRate !== config.fundingRate ||
    assumptions.spread.enabled !== config.applySpread ||
    assumptions.spread.configuredRate !== config.spreadRate ||
    primary.feeRate !== config.feeRate * multiplier ||
    primary.slippageRate !== config.slippageRate * multiplier ||
    primary.fundingConfiguredRate !== config.fundingRate ||
    primary.fundingEffectiveRate !== (config.applyFunding ? config.fundingRate : 0) ||
    primary.spreadRate !== (config.applySpread ? config.spreadRate * multiplier : 0)
  ) return null;

  return {
    version: CONDITION_BUILDER_PAPER_COST_SNAPSHOT_VERSION,
    settlementModel: CONDITION_BUILDER_PAPER_SETTLEMENT_MODEL,
    ownerUserId: input.expectedOwnerUserId,
    sourceBacktestRunId: run.id,
    sourceBacktestResultHash: run.resultHash,
    strategyId: input.expectedStrategyId,
    strategyHash: input.expectedStrategyHash,
    multiplier,
    feeRate: primary.feeRate,
    slippageRate: primary.slippageRate,
    fundingRate: primary.fundingEffectiveRate,
    applyFunding: primary.fundingEnabled,
    spreadRate: primary.spreadRate,
    applySpread: primary.spreadEnabled,
  };
}

/** Paper's close ledger adapter; arithmetic is the same function as Backtest. */
export function settleConditionBuilderPaperTrade(input: {
  position: Position;
  exitPrice: number;
  exitReason: string;
  snapshot: ConditionBuilderPaperCostSnapshot;
  timestamp?: string;
}): UnifiedTradeResult {
  const { position, snapshot } = input;
  if (
    position.paperStrategyExecutionKind !== "condition_builder" ||
    position.paperStrategyId !== snapshot.strategyId ||
    position.paperSessionId == null ||
    position.conditionBuilderCostSnapshot?.sourceBacktestRunId !== snapshot.sourceBacktestRunId ||
    position.conditionBuilderCostSnapshot?.sourceBacktestResultHash !== snapshot.sourceBacktestResultHash ||
    position.conditionBuilderCostSnapshot?.strategyHash !== snapshot.strategyHash ||
    !Number.isFinite(position.margin) || position.margin <= 0 ||
    !Number.isFinite(position.entryPrice) || position.entryPrice <= 0 ||
    !Number.isFinite(input.exitPrice) || input.exitPrice <= 0
  ) {
    throw new Error("CONDITION_BUILDER_PAPER_SETTLEMENT_IDENTITY_INVALID");
  }
  const side = position.side === "Long" ? "LONG" : "SHORT";
  const settlement = settleConditionBuilderTrade({
    side,
    entryPrice: position.entryPrice,
    exitPrice: input.exitPrice,
    allocatedBalance: position.margin,
    feeRate: snapshot.feeRate,
    slippageRate: snapshot.slippageRate,
    fundingRate: snapshot.fundingRate,
    applyFunding: snapshot.applyFunding,
    spreadRate: snapshot.spreadRate,
    applySpread: snapshot.applySpread,
  });
  const timestamp = input.timestamp ?? new Date().toISOString();
  const openedMs = position.openedAt ? Date.parse(position.openedAt) : NaN;
  const closedMs = Date.parse(timestamp);
  const holdingTimeMs = Number.isFinite(openedMs) && Number.isFinite(closedMs)
    ? Math.max(0, closedMs - openedMs)
    : 0;

  return {
    id: `safe-close-${position.id}`,
    symbol: position.symbol,
    side,
    strategyId: snapshot.strategyId,
    entryPrice: position.entryPrice,
    exitPrice: input.exitPrice,
    quantity: position.quantity,
    leverage: position.leverage || 1,
    fee: settlement.feeCostUsdt,
    funding: settlement.fundingCostUsdt,
    slippage: settlement.slippageCostUsdt,
    spread: settlement.spreadCostUsdt,
    grossPnl: settlement.grossPnlUsdt,
    netPnl: settlement.netPnlUsdt,
    grossPct: settlement.grossReturnFraction * 100,
    netPct: settlement.netReturnFraction * 100,
    realizedUsdt: settlement.netPnlUsdt,
    holdingTimeMs,
    holdingTimeLabel: formatHoldingTime(holdingTimeMs),
    exitReason: input.exitReason,
    timestamp,
    mode: "PAPER",
    openedAt: position.openedAt,
    paperSessionId: position.paperSessionId,
    stopLossPrice: Number.isFinite(position.initialStopLoss)
      ? position.initialStopLoss
      : position.stopLoss,
    takeProfitPrice: position.takeProfit,
  };
}
