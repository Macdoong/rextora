import {
  ARENA_DEFAULT_BREAKEVEN_PCT,
  ARENA_DEFAULT_LEVERAGE,
  ARENA_DEFAULT_MARGIN,
  ARENA_DEFAULT_SL_RETURN_PCT,
  ARENA_DEFAULT_TP_RETURN_PCT,
  ARENA_DEFAULT_TRAIL_ACTIVATION_PCT,
  ARENA_STARTING_BALANCE,
} from "./constants";
import type { ArenaMode, ExitBasis, RiskLimits } from "./types";
import type { RextoraSettings } from "../settings/settingsTypes";

/** Arena-owned Live execution preferences. Global authorization and hard safety limits are deliberately excluded. */
export type ArenaLivePreferences = {
  positionSizeMode: RextoraSettings["execution"]["positionSizeMode"];
  fixedOrderUsdt: number;
  positionSizePct: number;
  marginType: RextoraSettings["trading"]["marginType"];
  requestedLeverage: number;
  takeProfitPct: number;
  stopLossPct: number;
  useAtrBasedTpSl: boolean;
  atrTpMultiplier: number;
  atrSlMultiplier: number;
  maxPositionNotionalUsdt: number;
  maxPositionSizePct: number;
  maxPositions: number;
  maxConcurrentPositions: number;
  maxDailyLossPct: number;
  maxTotalLossPct: number;
  maxConsecutiveLosses: number;
  maxTradesPerDay: number;
};

/** Financial settings consumed by new Arena sessions; never rewrites history. */
export interface ArenaTradeConfiguration {
  startingBalance: number;
  orderMargin: number;
  leverage: number;
  tpBasis: ExitBasis;
  tpReturnPct: number;
  slBasis: ExitBasis;
  slReturnPct: number;
  breakevenTriggerPct: number;
  trailActivationPct: number;
  trailGapPct: number | null;
  maxHoldMs: number | null;
  paperExecutionLatencyMs: number;
  risk: RiskLimits;
}

export interface ArenaSettingsRecord {
  schemaVersion: 1;
  ownerUserId: string;
  revision: number;
  updatedAt: string;
  defaults: Record<ArenaMode, ArenaTradeConfiguration>;
  /** Optional for backward compatibility with settings-v1.json written before Live preferences existed. */
  livePreferences?: ArenaLivePreferences;
  /** Revision independent from Paper defaults, so the two configuration owners do not conflict. */
  livePreferencesRevision?: number;
}

export function arenaLivePreferencesFromGlobal(settings: RextoraSettings): ArenaLivePreferences {
  return {
    positionSizeMode: settings.execution.positionSizeMode,
    fixedOrderUsdt: settings.execution.fixedOrderUsdt,
    positionSizePct: settings.execution.positionSizePct,
    marginType: settings.trading.marginType,
    requestedLeverage: settings.execution.defaultLeverage || settings.trading.defaultLeverage,
    takeProfitPct: settings.tpSl.takeProfitPct,
    stopLossPct: settings.tpSl.stopLossPct,
    useAtrBasedTpSl: settings.tpSl.useAtrBasedTpSl,
    atrTpMultiplier: settings.tpSl.atrTpMultiplier,
    atrSlMultiplier: settings.tpSl.atrSlMultiplier,
    maxPositionNotionalUsdt: settings.risk.maxPositionNotionalUsdt,
    maxPositionSizePct: settings.risk.maxPositionSizePct,
    maxPositions: settings.risk.maxPositions,
    maxConcurrentPositions: settings.execution.maxConcurrentPositions,
    maxDailyLossPct: settings.risk.maxDailyLossPct,
    maxTotalLossPct: settings.risk.maxTotalLossPct,
    maxConsecutiveLosses: settings.risk.maxConsecutiveLosses,
    maxTradesPerDay: settings.risk.maxTradesPerDay,
  };
}

export function validateArenaLivePreferences(value: ArenaLivePreferences): string[] {
  const issues: string[] = [];
  const number = (key: keyof ArenaLivePreferences, min: number, max: number, integer = false) => {
    const n = value[key];
    if (typeof n !== "number" || !Number.isFinite(n) || n < min || n > max || (integer && !Number.isInteger(n))) issues.push(`${key} 설정 값이 유효하지 않습니다.`);
  };
  if (value.positionSizeMode !== "FIXED_USDT" && value.positionSizeMode !== "BALANCE_PERCENT") issues.push("positionSizeMode 설정 값이 유효하지 않습니다.");
  if (value.marginType !== "ISOLATED" && value.marginType !== "CROSSED") issues.push("marginType 설정 값이 유효하지 않습니다.");
  number("fixedOrderUsdt", 1, 1_000_000);
  number("positionSizePct", 0.01, 100);
  number("requestedLeverage", 1, 125, true);
  number("takeProfitPct", 0.01, 1_000);
  number("stopLossPct", 0.01, 1_000);
  number("atrTpMultiplier", 0.1, 100);
  number("atrSlMultiplier", 0.1, 100);
  number("maxPositionNotionalUsdt", 1, 100_000_000);
  number("maxPositionSizePct", 0.01, 100);
  number("maxPositions", 1, 10, true);
  number("maxConcurrentPositions", 1, 10, true);
  number("maxDailyLossPct", -100, -0.01);
  number("maxTotalLossPct", -100, -0.01);
  number("maxConsecutiveLosses", 1, 100, true);
  number("maxTradesPerDay", 1, 10_000, true);
  if (typeof value.useAtrBasedTpSl !== "boolean") issues.push("useAtrBasedTpSl 설정 값이 유효하지 않습니다.");
  return issues;
}

export function arenaLivePreferencesFromSnapshot(snapshot: Record<string, unknown>): ArenaLivePreferences | null {
  const keys = Object.keys(defaultArenaLivePreferences());
  const present = keys.filter((key) => Object.prototype.hasOwnProperty.call(snapshot, `arenaLive_${key}`));
  if (present.length === 0) return null;
  if (present.length !== keys.length) throw new Error("ARENA_LIVE_SESSION_SETTINGS_INCOMPLETE");
  const values = Object.fromEntries(keys.map((key) => [key, snapshot[`arenaLive_${key}`]])) as ArenaLivePreferences;
  const issues = validateArenaLivePreferences(values);
  if (issues.length) throw new Error("ARENA_LIVE_SESSION_SETTINGS_INVALID");
  return values;
}

export function defaultArenaLivePreferences(): ArenaLivePreferences {
  return {
    positionSizeMode: "FIXED_USDT", fixedOrderUsdt: 50, positionSizePct: 1,
    marginType: "ISOLATED", requestedLeverage: 1, takeProfitPct: 1, stopLossPct: 0.5,
    useAtrBasedTpSl: false, atrTpMultiplier: 1.5, atrSlMultiplier: 1,
    maxPositionNotionalUsdt: 500, maxPositionSizePct: 3, maxPositions: 1,
    maxConcurrentPositions: 1, maxDailyLossPct: -5, maxTotalLossPct: -10,
    maxConsecutiveLosses: 3, maxTradesPerDay: 20,
  };
}

/** Apply Arena preferences only as equal-or-stricter limits than shared Rextora safety ceilings. */
export function applyArenaLivePreferences(global: RextoraSettings, arena: ArenaLivePreferences): RextoraSettings {
  const settings = structuredClone(global);
  settings.execution.positionSizeMode = arena.positionSizeMode;
  settings.execution.fixedOrderUsdt = arena.fixedOrderUsdt;
  const effectivePositionSizePct = Math.min(arena.positionSizePct, global.risk.maxPositionSizePct, arena.maxPositionSizePct);
  settings.execution.positionSizePct = effectivePositionSizePct;
  settings.execution.balancePositionPct = effectivePositionSizePct;
  settings.execution.defaultLeverage = arena.requestedLeverage;
  // The shared Live TP/SL manager currently owns one verified protection pair;
  // never let an Arena preference imply it can safely manage concurrent Live
  // positions. Paper retains its configurable multi-position behavior.
  settings.execution.maxConcurrentPositions = Math.min(global.execution.maxConcurrentPositions, arena.maxConcurrentPositions, 1);
  settings.trading.defaultLeverage = arena.requestedLeverage;
  settings.trading.marginType = arena.marginType;
  settings.risk.maxPositionNotionalUsdt = Math.min(global.risk.maxPositionNotionalUsdt, arena.maxPositionNotionalUsdt);
  settings.risk.maxPositionSizePct = Math.min(global.risk.maxPositionSizePct, arena.maxPositionSizePct);
  settings.risk.maxPositions = Math.min(global.risk.maxPositions, arena.maxPositions, 1);
  settings.risk.maxDailyLossPct = Math.max(global.risk.maxDailyLossPct, arena.maxDailyLossPct);
  settings.risk.maxTotalLossPct = Math.max(global.risk.maxTotalLossPct, arena.maxTotalLossPct);
  settings.risk.maxConsecutiveLosses = Math.min(global.risk.maxConsecutiveLosses, arena.maxConsecutiveLosses);
  settings.risk.maxTradesPerDay = Math.min(global.risk.maxTradesPerDay, arena.maxTradesPerDay);
  settings.tpSl.takeProfitPct = arena.takeProfitPct;
  settings.tpSl.stopLossPct = arena.stopLossPct;
  settings.tpSl.useAtrBasedTpSl = arena.useAtrBasedTpSl;
  settings.tpSl.atrTpMultiplier = arena.atrTpMultiplier;
  settings.tpSl.atrSlMultiplier = arena.atrSlMultiplier;
  return settings;
}

export const ARENA_DEFAULT_RISK: RiskLimits = {
  maxLossPerTradeUsdt: 25,
  maxMarginUsdt: 500,
  maxLeverage: 5,
  maxPositions: 1,
  maxExposureUsdt: 500,
  dailyLossLimitUsdt: 200,
  maxDrawdownPct: 15,
  entriesPaused: false,
};

export function defaultArenaTradeConfiguration(): ArenaTradeConfiguration {
  return {
    startingBalance: ARENA_STARTING_BALANCE,
    orderMargin: ARENA_DEFAULT_MARGIN,
    leverage: ARENA_DEFAULT_LEVERAGE,
    tpBasis: "margin",
    tpReturnPct: ARENA_DEFAULT_TP_RETURN_PCT,
    slBasis: "margin",
    slReturnPct: ARENA_DEFAULT_SL_RETURN_PCT,
    breakevenTriggerPct: ARENA_DEFAULT_BREAKEVEN_PCT,
    trailActivationPct: ARENA_DEFAULT_TRAIL_ACTIVATION_PCT,
    trailGapPct: 0.35,
    maxHoldMs: null,
    paperExecutionLatencyMs: 0,
    risk: { ...ARENA_DEFAULT_RISK },
  };
}

export function defaultArenaSettingsRecord(ownerUserId: string): ArenaSettingsRecord {
  return {
    schemaVersion: 1,
    ownerUserId,
    revision: 0,
    updatedAt: new Date(0).toISOString(),
    defaults: {
      virtual: defaultArenaTradeConfiguration(),
      live_paper: defaultArenaTradeConfiguration(),
    },
  };
}

export function arenaConfigurationFromSession(session: {
  startingBalance: number;
  orderMargin: number;
  leverage: number;
  tpBasis: ExitBasis;
  tpReturnPct: number;
  slBasis: ExitBasis;
  slReturnPct: number;
  breakevenTriggerPct: number;
  trailActivationPct: number;
  trailGapPct: number | null;
  maxHoldMs: number | null;
  paperExecutionLatencyMs?: number;
  risk: RiskLimits;
}): ArenaTradeConfiguration {
  return {
    startingBalance: session.startingBalance,
    orderMargin: session.orderMargin,
    leverage: session.leverage,
    tpBasis: session.tpBasis,
    tpReturnPct: session.tpReturnPct,
    slBasis: session.slBasis,
    slReturnPct: session.slReturnPct,
    breakevenTriggerPct: session.breakevenTriggerPct,
    trailActivationPct: session.trailActivationPct,
    trailGapPct: session.trailGapPct,
    maxHoldMs: session.maxHoldMs,
    paperExecutionLatencyMs: session.paperExecutionLatencyMs ?? 0,
    risk: { ...session.risk },
  };
}

export function mergeArenaTradeConfiguration(
  base: ArenaTradeConfiguration,
  patch: Record<string, unknown>,
): ArenaTradeConfiguration {
  const next = structuredClone(base);
  const numericKeys = [
    "startingBalance", "orderMargin", "leverage", "tpReturnPct", "slReturnPct",
    "breakevenTriggerPct", "trailActivationPct", "paperExecutionLatencyMs",
  ] as const;
  for (const key of numericKeys) if (patch[key] !== undefined) (next[key] as number) = patch[key] as number;
  for (const key of ["tpBasis", "slBasis"] as const) if (patch[key] !== undefined) next[key] = patch[key] as ExitBasis;
  for (const key of ["trailGapPct", "maxHoldMs"] as const) if (patch[key] !== undefined) next[key] = patch[key] as number | null;
  if (patch.risk && typeof patch.risk === "object" && !Array.isArray(patch.risk)) {
    const riskPatch = patch.risk as Partial<RiskLimits>;
    const allowed = ["maxLossPerTradeUsdt", "maxMarginUsdt", "maxLeverage", "maxPositions", "maxExposureUsdt", "dailyLossLimitUsdt", "maxDrawdownPct", "entriesPaused"] as const;
    for (const key of allowed) if (riskPatch[key] !== undefined) next.risk[key] = riskPatch[key] as never;
  }
  return next;
}

export function validateArenaTradeConfiguration(config: ArenaTradeConfiguration, mode: ArenaMode): string[] {
  const issues: string[] = [];
  const finite = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
  const between = (value: unknown, min: number, max: number, label: string, integer = false) => {
    if (!finite(value) || value < min || value > max || (integer && !Number.isInteger(value))) {
      issues.push(`${label}은 ${min}–${max}${integer ? " 정수" : ""} 범위여야 합니다.`);
    }
  };
  between(config.startingBalance, 1, 100_000_000, "시작 가상 잔액");
  between(config.orderMargin, 0.01, 1_000_000, "주문 증거금");
  between(config.leverage, 1, 125, "Paper 레버리지", true);
  between(config.tpReturnPct, 0.01, 1_000, "익절 기준");
  between(config.slReturnPct, 0.01, 1_000, "손절 기준");
  between(config.breakevenTriggerPct, 0, 1_000, "본전 보호 시작");
  between(config.trailActivationPct, 0, 1_000, "추적 손절 시작");
  if (config.tpBasis !== "margin" && config.tpBasis !== "price") issues.push("익절 기준 단위가 올바르지 않습니다.");
  if (config.slBasis !== "margin" && config.slBasis !== "price") issues.push("손절 기준 단위가 올바르지 않습니다.");
  if (config.trailGapPct !== null) between(config.trailGapPct, 0, 100, "추적 간격");
  if (config.maxHoldMs !== null) between(config.maxHoldMs, 60_000, 30 * 24 * 60 * 60_000, "최대 보유 시간(ms)", true);
  if (mode === "live_paper") between(config.paperExecutionLatencyMs, 0, 5_000, "Paper 체결 지연 가정(ms)", true);
  else if (config.paperExecutionLatencyMs !== 0) issues.push("합성 연습 세션에는 Paper 체결 지연을 설정할 수 없습니다.");
  between(config.risk.maxLossPerTradeUsdt, 0.01, 1_000_000, "거래당 허용 손실");
  between(config.risk.maxMarginUsdt, 0.01, 1_000_000, "최대 주문 증거금");
  between(config.risk.maxLeverage, 1, 125, "최대 Paper 레버리지", true);
  between(config.risk.maxPositions, 1, 10, "최대 동시 포지션", true);
  between(config.risk.maxExposureUsdt, 0.01, 10_000_000, "최대 가상 증거금 노출");
  between(config.risk.dailyLossLimitUsdt, 0.01, 10_000_000, "하루 손실 한도");
  between(config.risk.maxDrawdownPct, 0.01, 100, "최대 낙폭");
  if (typeof config.risk.entriesPaused !== "boolean") issues.push("신규 진입 일시 중지 값이 올바르지 않습니다.");
  if (finite(config.orderMargin) && finite(config.risk.maxMarginUsdt) && config.orderMargin > config.risk.maxMarginUsdt) issues.push("주문 증거금은 최대 주문 증거금을 넘을 수 없습니다.");
  if (finite(config.leverage) && finite(config.risk.maxLeverage) && config.leverage > config.risk.maxLeverage) issues.push("Paper 레버리지는 최대 Paper 레버리지를 넘을 수 없습니다.");
  if (finite(config.orderMargin) && finite(config.risk.maxExposureUsdt) && config.orderMargin > config.risk.maxExposureUsdt) issues.push("주문 증거금은 최대 가상 증거금 노출을 넘을 수 없습니다.");
  return issues;
}
