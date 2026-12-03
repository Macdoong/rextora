import path from "node:path";
import { readJsonStoreAtomic, writeJsonStoreAtomic } from "./storage/jsonStore";
import { withCrossProcessWriteLock } from "./storage/crossProcessWriteLock";
import { rextoraDataRoot } from "./storage/runtimePaths";
import { getConfig } from "./config";
import { riskStatusSeed } from "./seedData";
import type { RiskState, RiskStatus, TradingMode } from "./types";
import { isRiskLimitBreached } from "./riskRules";
import { computeRiskUsagePct, normalizeDailyLossPct } from "./metrics/riskFormulas";

const RISK_STATE_FILE = "risk-state.json";

function withRiskStateStoreLock<T>(work: () => T): T {
  return withCrossProcessWriteLock({
    root: path.join(rextoraDataRoot(), ".risk-state-locks"),
    id: "risk-state",
    work,
    errorPrefix: "RISK_STATE_WRITE_LOCK",
  });
}

/**
 * Paper-only tester default. The observed legitimate simulation reached four
 * consecutive losses; six preserves 50% headroom while retaining a finite
 * emergency stop. LIVE continues to use config.risk.consecutiveLossLimit.
 */
export const PAPER_MAX_CONSECUTIVE_LOSSES = 6;

export function applyPaperRiskDefaults(status: RiskStatus): RiskStatus {
  return {
    ...status,
    settings: {
      ...status.settings,
      consecutiveLossLimit: PAPER_MAX_CONSECUTIVE_LOSSES
    }
  };
}

export function loadPaperRiskState(): RiskStatus {
  return applyPaperRiskDefaults(loadRiskState());
}

/** Mode-aware risk authority. Paper overlay is in-memory only. */
export function getEffectiveRiskState(mode: TradingMode): RiskStatus {
  return mode === "PAPER" ? loadPaperRiskState() : loadRiskState();
}

/** Start a deliberately new Paper simulation without reusing prior outcomes. */
export function resetPaperRiskStateForNewSession(): RiskStatus {
  return withRiskStateStoreLock(() => {
    const shared = loadRiskState();
    const liveConsecutiveLossLimit = getConfig().risk.consecutiveLossLimit;
    const saved = saveRiskState({
      ...shared,
      settings: {
        ...shared.settings,
        // Persist the Live/shared store threshold so Paper reset cannot loosen Live.
        // Paper runtime continues to overlay PAPER_MAX_CONSECUTIVE_LOSSES via
        // applyPaperRiskDefaults / loadPaperRiskState.
        consecutiveLossLimit: liveConsecutiveLossLimit
      },
      dailyLossPct: 0,
      totalLossPct: 0,
      consecutiveLosses: 0,
      dailyTrades: 0,
      openPositions: 0,
      currentLeverage: 1,
      riskSettingsConfirmed: true,
      riskState: "정상",
      serviceState: "simulated"
    });
    return applyPaperRiskDefaults(saved);
  });
}

export function loadRiskState(): RiskStatus {
  return withRiskStateStoreLock(() => {
    const config = getConfig();
    const stored = readJsonStoreAtomic<RiskStatus | null>(RISK_STATE_FILE, null, { ttlMs: config.market.jsonStoreTtlMs });
    if (!stored) {
      return {
        ...riskStatusSeed,
        settings: {
          ...riskStatusSeed.settings,
          dailyLossLimitPct: config.risk.dailyLossLimitPct,
          totalLossLimitPct: config.risk.totalLossLimitPct,
          consecutiveLossLimit: config.risk.consecutiveLossLimit,
          maxDailyTrades: config.risk.maxDailyTrades,
          maxLeverage: config.risk.maxLeverage,
          maxSimultaneousPositions: config.risk.maxSimultaneousPositions
        }
      };
    }
    return stored;
  });
}

export function saveRiskState(status: RiskStatus): RiskStatus {
  return withRiskStateStoreLock(() => writeJsonStoreAtomic(RISK_STATE_FILE, status));
}

export function updateRiskStateTransaction(
  update: (current: RiskStatus) => RiskStatus,
): RiskStatus {
  return withRiskStateStoreLock(() => {
    const current = loadRiskState();
    const next = update(current);
    return next === current ? current : saveRiskState(next);
  });
}

export function resolveRiskStateFromStatus(status: RiskStatus): RiskState {
  const lossPct = normalizeDailyLossPct(status.dailyLossPct);
  const usage = computeRiskUsagePct(lossPct, status.settings.dailyLossLimitPct);
  const normalized = { ...status, dailyLossPct: lossPct };

  if (isRiskLimitBreached(normalized) || usage >= 100) return "자동 중단";
  const warnings = countRiskWarnings(normalized);
  if (warnings >= 2 || usage >= 85) return "위험";
  if (warnings === 1 || usage >= 70 || lossPct <= status.settings.dailyLossLimitPct * 0.7) return "주의";
  return "정상";
}

function countRiskWarnings(status: RiskStatus): number {
  let count = 0;
  const lossPct = normalizeDailyLossPct(status.dailyLossPct);
  if (lossPct <= status.settings.dailyLossLimitPct) count += 1;
  if (status.totalLossPct <= status.settings.totalLossLimitPct) count += 1;
  if (status.consecutiveLosses >= status.settings.consecutiveLossLimit) count += 1;
  if (status.dailyTrades >= status.settings.maxDailyTrades) count += 1;
  if (status.currentLeverage > status.settings.maxLeverage) count += 1;
  if (status.openPositions > status.settings.maxSimultaneousPositions) count += 1;
  return count;
}

/**
 * Accumulate daily/total loss %. Only losses (negative pnlPct) increase loss counters.
 * Profits reset consecutive losses but never inflate "daily loss".
 */
export function recordTradeOutcome(pnlPct: number): RiskStatus {
  return updateRiskStateTransaction((status) => {
    const lossDelta = Math.min(0, pnlPct);
    const next: RiskStatus = {
      ...status,
      dailyLossPct: Number((normalizeDailyLossPct(status.dailyLossPct) + lossDelta).toFixed(2)),
      totalLossPct: Number((Math.min(0, status.totalLossPct) + lossDelta).toFixed(2)),
      dailyTrades: status.dailyTrades + 1,
      consecutiveLosses: pnlPct < 0 ? status.consecutiveLosses + 1 : 0,
      riskState: "정상"
    };
    next.riskState = resolveRiskStateFromStatus(next);
    return next;
  });
}

export function syncOpenPositionCount(count: number): void {
  updateRiskStateTransaction((status) => {
    if (status.openPositions === count) return status;
    const next = { ...status, openPositions: count };
    return { ...next, riskState: resolveRiskStateFromStatus(next) };
  });
}
