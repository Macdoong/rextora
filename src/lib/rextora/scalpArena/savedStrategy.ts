import { computeIndicators } from "../indicator/indicatorEngine";
import { evaluateSafeV44Signal } from "../signal/safeV44SignalEngine";
import { calculateSafeV44Risk } from "../risk/safeV44RiskEngine";
import { evaluateCostGuard } from "../cost/costGuard";
import { computeParamsHash, computeStrategyHash } from "../strategy/strategyHash";
import { descriptionHasLibraryArchive } from "../strategy/libraryArchive";
import { ARENA_DEFAULT_SYMBOLS } from "./constants";
import { GENERIC_SEARCH_BASELINE_PARAMS } from "../strategy/safeV44Params";
import { getSafeParamCatalog } from "../strategy/definition/safeParamCatalog";
import { storedToDefinition, type StoredStrategyV1 } from "../strategy/definition/bridge";
import { validateCanonicalDefinition } from "../strategy/definition/validator";
import { resolveStoredStrategyKind, type SafeV44Params } from "../strategy/strategyTypes";
import type { ArenaSession, SymbolMarket, Side } from "./types";
import { assertIsolatedPathSafe } from "../storage/isolationGuard";

export interface ArenaSavedStrategy {
  schemaVersion: 1;
  ownerUserId: string;
  id: string;
  name: string;
  version: string | null;
  strategyHash: string | null;
  paramsHash: string;
  params: SafeV44Params;
  symbol: string;
  timeframe: "1m";
  longEnabled: boolean;
  shortEnabled: boolean;
}

/** This opt-in path is for isolated synthetic Arena sessions only. */
export function savedArenaStrategyEnabled(): boolean {
  if (process.env.REXTORA_ISOLATED_RUNTIME !== "1" || process.env.REXTORA_BLOCK_EXTERNAL_SIDE_EFFECTS !== "1"
    || process.env.REXTORA_ARENA_FIXTURES !== "1" || !process.env.REXTORA_DATA_DIR?.trim()) return false;
  try {
    assertIsolatedPathSafe(process.env.REXTORA_DATA_DIR, "data_dir");
    if (process.env.REXTORA_STRATEGIES_DIR) assertIsolatedPathSafe(process.env.REXTORA_STRATEGIES_DIR, "strategies");
    return true;
  } catch { return false; }
}

let parameterCatalog: ReturnType<typeof getSafeParamCatalog> | undefined;
export function arenaSavedParameterDetails(params: SafeV44Params) {
  return (parameterCatalog ??= getSafeParamCatalog()).map(({ key, koreanName, unit }) => ({
    key, label: koreanName, unit, value: params[key],
  }));
}

function validParams(params: SafeV44Params): boolean {
  if (!params || typeof params !== "object") return false;
  const keys = Object.keys(GENERIC_SEARCH_BASELINE_PARAMS) as Array<keyof SafeV44Params>;
  if (Object.keys(params).length !== keys.length) return false;
  return (parameterCatalog ??= getSafeParamCatalog()).every(({ key, min, max }) => {
    const value = params[key];
    if (typeof GENERIC_SEARCH_BASELINE_PARAMS[key] === "boolean") return typeof value === "boolean";
    return typeof value === "number" && Number.isFinite(value)
      && (typeof min !== "number" || value >= min) && (typeof max !== "number" || value <= max);
  }) && [params.ema_fast, params.ema_mid, params.ema_slow, params.rsi_period, params.atr_period,
    params.vol_lookback, params.res_lookback, params.slope_lookback, params.break_lookback,
    params.cooldown_bars, params.max_hold_bars].every(Number.isInteger)
    && params.ema_fast < params.ema_mid && params.ema_mid < params.ema_slow
    && params.ema_slow <= 28 && Math.max(params.rsi_period, params.atr_period, params.vol_lookback,
      params.res_lookback, params.slope_lookback, params.break_lookback) <= 28
    && params.size_min <= params.size_max && params.lev_min <= params.lev_base && params.lev_base <= params.lev_max;
}

/** Bind a complete owned record, never merge missing values with defaults. */
export function arenaSavedStrategyEligibility(strategy: StoredStrategyV1 | undefined, ownerUserId: string):
  { ok: true; symbols: string[] } | { ok: false; reason: string } {
  if (!strategy || strategy.ownerUserId !== ownerUserId) return { ok: false, reason: "전략을 찾을 수 없습니다." };
  if (descriptionHasLibraryArchive(strategy.description)) return { ok: false, reason: "보관된 전략은 실행할 수 없습니다." };
  if (resolveStoredStrategyKind(strategy) !== "safe_params" || strategy.timeframe !== "1m") {
    return { ok: false, reason: "1분 SAFE 파라미터 전략만 격리 가상 실행을 지원합니다." };
  }
  if (!validParams(strategy.params) || computeParamsHash(strategy.params) !== strategy.paramsHash) {
    return { ok: false, reason: "파라미터가 불완전하거나 해시가 일치하지 않거나 30봉 워밍업 범위를 벗어납니다." };
  }
  let definition;
  try { definition = storedToDefinition(strategy); } catch { return { ok: false, reason: "전략 정의 버전을 지원하지 않습니다." }; }
  if (!validateCanonicalDefinition(definition).ok || definition.strategyType !== "safe_params"
    || definition.timeframe !== "1m" || !Array.isArray(definition.symbols) || !definition.symbols.length) {
    return { ok: false, reason: "전략 정의·시장·시간 단위를 확인할 수 없습니다." };
  }
  if ((strategy.strategyHash && computeStrategyHash(definition) !== strategy.strategyHash)
    || Object.keys(definition.filters).length > 0 || definition.eventSequence
    || [definition.entryConditions.long, definition.entryConditions.short, definition.exitConditions.long, definition.exitConditions.short]
      .some((group) => group.children.length > 0) || definition.risk.timeExitBars != null) {
    return { ok: false, reason: "SAFE 실행기에서 지원하지 않는 추가 조건 또는 전략 해시 불일치가 있습니다." };
  }
  const p = strategy.params;
  if (definition.risk.stopLossAtrMult !== p.sl_atr_mult || definition.risk.takeProfitAtrMult !== p.tp_atr_mult
    || definition.risk.useTrailing !== p.use_trailing || definition.risk.trailAtrMult !== p.trail_atr_mult
    || definition.risk.maxHoldBars !== p.max_hold_bars || definition.positionSizing.baseBalancePct !== p.base_bal_pct
    || definition.positionSizing.sizeMin !== p.size_min || definition.positionSizing.sizeMax !== p.size_max
    || definition.positionSizing.useVolTarget !== p.use_vol_target || definition.positionSizing.targetAtrPct !== p.target_atr_pct
    || definition.execution.costGuardEnabled !== p.cost_guard || definition.execution.costGuardK !== p.cost_guard_k
    || definition.execution.cooldownBars !== p.cooldown_bars
    || definition.execution.longEnabled !== definition.longEnabled || definition.execution.shortEnabled !== definition.shortEnabled
    || definition.risk.partialExitEnabled
    || definition.risk.structureInvalidationExit) {
    return { ok: false, reason: "SAFE 실행 설정과 전략 정의가 일치하지 않거나 지원하지 않는 청산 조건이 있습니다." };
  }
  const symbols = [...new Set(definition.symbols.filter((s) => (ARENA_DEFAULT_SYMBOLS as readonly string[]).includes(s)))];
  if (!symbols.length || (!definition.longEnabled && !definition.shortEnabled)) return { ok: false, reason: "지원 종목 또는 방향이 없습니다." };
  return { ok: true, symbols };
}

export function bindArenaSavedStrategy(strategy: StoredStrategyV1 | undefined, ownerUserId: string,
  request: { id: string; paramsHash: string; symbol: string }): ArenaSavedStrategy {
  const eligibility = arenaSavedStrategyEligibility(strategy, ownerUserId);
  if (!strategy || !eligibility.ok || strategy.id !== request.id || strategy.paramsHash !== request.paramsHash
    || !eligibility.symbols.includes(request.symbol)) throw new Error("저장 전략의 소유권·버전·종목 또는 실행 호환성을 확인할 수 없습니다.");
  const def = storedToDefinition(strategy);
  return { schemaVersion: 1, ownerUserId, id: strategy.id, name: strategy.name,
    version: strategy.version ?? null, strategyHash: strategy.strategyHash ?? null,
    paramsHash: strategy.paramsHash, params: structuredClone(strategy.params), symbol: request.symbol, timeframe: "1m",
    longEnabled: def.longEnabled, shortEnabled: def.shortEnabled };
}

export function bindProductionVirtualStrategy(strategy: StoredStrategyV1 | undefined, ownerUserId: string,
  request: { id: string; paramsHash: string; symbol: string; strategyHash?: string; version?: string }): ArenaSavedStrategy {
  if (!strategy || !strategy.version || !strategy.strategyHash || !/^[a-f0-9]{64}$/.test(strategy.strategyHash)
    || request.strategyHash !== strategy.strategyHash || request.version !== strategy.version) {
    throw new Error("전략 버전과 전체 해시를 확인할 수 없습니다.");
  }
  return bindArenaSavedStrategy(strategy, ownerUserId, request);
}

export function productionVirtualStrategyEligibility(strategy: StoredStrategyV1, ownerUserId: string): ReturnType<typeof arenaSavedStrategyEligibility> {
  if (!strategy.version || !strategy.strategyHash || !/^[a-f0-9]{64}$/.test(strategy.strategyHash)) {
    return { ok: false, reason: "전략 버전과 전체 해시가 필요합니다." };
  }
  return arenaSavedStrategyEligibility(strategy, ownerUserId);
}

export function validArenaSavedBinding(binding: ArenaSavedStrategy): boolean {
  return !!binding && binding.schemaVersion === 1 && binding.timeframe === "1m"
    && typeof binding.id === "string" && !!binding.id && typeof binding.ownerUserId === "string" && !!binding.ownerUserId
    && /^[A-Z0-9]{6,20}$/.test(binding.symbol) && validParams(binding.params)
    && computeParamsHash(binding.params) === binding.paramsHash
    && typeof binding.longEnabled === "boolean" && typeof binding.shortEnabled === "boolean";
}

/** Production is a distinct public-price, virtual-funds capability, never a lab override. */
export function validProductionVirtualBinding(session: Pick<ArenaSession, "mode" | "ownerUserId" | "savedStrategy" | "virtualMarketSource" | "fixture">): boolean {
  const binding = session.savedStrategy;
  return session.mode === "virtual" && session.virtualMarketSource === "binance-public" && !session.fixture
    && !!binding && session.ownerUserId === binding.ownerUserId
    && typeof binding.strategyHash === "string" && /^[a-f0-9]{64}$/.test(binding.strategyHash)
    && !!binding.version && validArenaSavedBinding(binding);
}

export function validArenaSavedExecution(session: ArenaSession): boolean {
  if (session.virtualMarketSource !== undefined) return validProductionVirtualBinding(session);
  return session.mode === "virtual" && savedArenaStrategyEnabled() && !!session.savedStrategy
    && validArenaSavedBinding(session.savedStrategy)
    && session.ownerUserId.startsWith(`${session.savedStrategy.ownerUserId}__`);
}

export function evaluateArenaSavedStrategy(input: {
  binding: ArenaSavedStrategy; market: SymbolMarket; now: number; balance: number; drawdown: number;
  feeRate: number; lastEntryCandleTime?: number;
}) {
  const { binding, market, now } = input;
  if (!validArenaSavedBinding(binding) || market.symbol !== binding.symbol
    || (market.source !== "virtual" && market.source !== "fixture" && market.source !== "binance-public")) return null;
  // Only finalized, contiguous one-minute candles may drive decisions.
  // Match the existing 30-bar virtual contract, not the feed's longer buffer.
  const history = market.source === "binance-public" ? market.candles.slice(-30) : market.candles;
  const candles = history.filter((c) => c.time + 60_000 <= now);
  if (market.source === "binance-public" && candles.length < 29) return null;
  if (candles.length <= binding.params.ema_slow || candles.length > 180 || candles.some((c, i) =>
    ![c.time, c.open, c.high, c.low, c.close, c.volume].every(Number.isFinite) || c.close <= 0 || c.volume < 0
    || (i > 0 && c.time - candles[i - 1]!.time !== 60_000))) return null;
  const last = candles.at(-1)!;
  if (market.source === "binance-public" && (
    last.time !== Math.floor(now / 60_000) * 60_000 - 60_000
    || candles.some((c) => c.time % 60_000 !== 0 || c.open <= 0 || c.low <= 0
      || c.high < Math.max(c.open, c.close) || c.low > Math.min(c.open, c.close))
    || market.candles.some((c) => c.time > Math.floor(now / 60_000) * 60_000)
  )) return null;
  const series = computeIndicators(candles.map((c) => ({ ...c, openTime: c.time })), binding.params);
  const lastEntryBarIndex = input.lastEntryCandleTime == null ? null
    : candles.length - 1 - Math.floor((last.time - input.lastEntryCandleTime) / 60_000);
  const signal = evaluateSafeV44Signal({ symbol: market.symbol, series, params: binding.params,
    paramsHash: binding.paramsHash, lastEntryBarIndex });
  if (!signal.passed || signal.side === "NONE" || !signal.indicators || !(signal.indicators.atr > 0)
    || (signal.side === "LONG" && !binding.longEnabled) || (signal.side === "SHORT" && !binding.shortEnabled)) return null;
  const side: Side = signal.side === "LONG" ? "long" : "short";
  const entryPrice = side === "long" ? market.ask : market.bid;
  const risk = calculateSafeV44Risk({ entryPrice, atr: signal.indicators.atr, atrPct: signal.indicators.atrPct,
    side: signal.side, signalType: signal.signalType, balance: input.balance, params: binding.params, currentDrawdown: input.drawdown });
  const cost = evaluateCostGuard({ entryPrice, takeProfitPrice: risk.takeProfitPrice, side: signal.side,
    atr: signal.indicators.atr, params: binding.params, feeRate: input.feeRate, slippageRate: 0,
    spreadRate: (market.ask - market.bid) / ((market.ask + market.bid) / 2), fundingRate: 0 });
  if (!cost.passed || ![risk.marginAmount, risk.leverage, risk.stopLossPrice, risk.takeProfitPrice].every((v) => Number.isFinite(v) && v > 0)) return null;
  return { side, signal, risk, candleTime: last.time, reason: signal.entryReason };
}
