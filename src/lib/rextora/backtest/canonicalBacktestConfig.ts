/**
 * Browser-safe canonical Backtest configuration resolution and validation.
 *
 * Zero Node.js built-in imports so client review components and server API
 * routes share one authoritative contract without duplicating defaults.
 */

import { DEFAULT_BACKTEST_BALANCE } from "./backtestDefaults";
import {
  DEFAULT_APPLY_FUNDING,
  DEFAULT_APPLY_SPREAD,
  DEFAULT_COST_GUARD_K,
  DEFAULT_COST_STRESS_MULTIPLIERS,
  DEFAULT_FUNDING_RATE,
  DEFAULT_SPREAD_RATE,
} from "./costAssumptions";
import type { BacktestJobRequest } from "./backtestJobClient";
import {
  resolveStoredStrategyKind,
  type StoredStrategy,
} from "../strategy/strategyTypes";

export const CANONICAL_RESEARCH_COST_STRESS_MULTIPLIERS = [1, 1.5] as const;

const RECOGNIZED_ENGINE_COST_MODELS = [
  "safe_execution_price_v1",
  "event_sequence_execution_price_v1",
  "event_sequence_ledger_v0",
] as const;

const RECOGNIZED_RANKING_GROUPS = [
  "safe_execution_price_v1",
  "event_sequence_execution_price_v1",
  "event_sequence_ledger_v0",
] as const;

export interface CanonicalBacktestProfileMeta {
  balance?: number;
  costStressMultipliers?: number[];
  sourceResearchJobId?: string;
}

export type StoredStrategyWithCanonicalProfile = StoredStrategy & {
  canonicalBacktestProfile?: CanonicalBacktestProfileMeta | null;
  strategyType?: string;
  definition?: {
    strategyType?: string;
    metadata?: Record<string, unknown>;
    eventSequence?: unknown;
  };
};

export interface ResolvedCanonicalBacktestConfig {
  strategyId: string;
  strategyName: string;
  strategyHash: string;
  strategyKind: "safe_params" | "condition_builder";
  sourceCandidateId: string | null;
  sourceResearchJobId: string | null;
  sourceIteration: number | null;
  parameterFingerprint: string;
  symbol: string;
  timeframe: string;
  fromDate: string;
  toDate: string;
  balance: number;
  feeRate: number;
  slippageRate: number;
  applySpread: boolean;
  spreadRate: number;
  applyFunding: boolean;
  fundingRate: number;
  costGuardEnabled: boolean;
  costGuardK: number;
  baseBalPct: number | undefined;
  costStressMultipliers: number[];
  positionSizing: {
    baseBalPct: number | null;
    useVolTarget: boolean;
    targetAtrPct: number | null;
    sizeMin: number | null;
    sizeMax: number | null;
    riskMultCap: number | null;
  };
  dynamicLeverage: {
    enabled: boolean;
    levMin: number | null;
    levBase: number | null;
    levMax: number | null;
  };
  configSource:
    | "strategy_provenance"
    | "strategy_params_with_defaults"
    | "default_settings";
  configurationFingerprint: string;
}

export type CanonicalBacktestConfigResolution =
  | { ok: true; config: ResolvedCanonicalBacktestConfig }
  | { ok: false; code: string; errors: string[] };

export function isFiniteNonNegative(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

export function isFinitePositive(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0;
}

export function isValidBaseBalPct(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= 1;
}

export function validateCostStressMultipliers(
  value: unknown,
): { ok: true; multipliers: number[] } | { ok: false; error: string } {
  if (!Array.isArray(value) || value.length === 0) {
    return {
      ok: false,
      error: "costStressMultipliers는 1개 이상의 양수 배수 배열이어야 합니다.",
    };
  }
  const out: number[] = [];
  for (const raw of value) {
    if (!isFinitePositive(raw)) {
      return {
        ok: false,
        error: "costStressMultipliers의 모든 항목은 0보다 큰 유한 숫자여야 합니다.",
      };
    }
    if (out.some((existing) => Math.abs(existing - raw) <= 1e-9)) {
      return {
        ok: false,
        error: "costStressMultipliers에 중복된 배수가 있습니다.",
      };
    }
    out.push(raw);
  }
  return { ok: true, multipliers: out };
}

export function validateBacktestConfigOverrides(input: {
  balance?: unknown;
  feeRate?: unknown;
  slippageRate?: unknown;
  applySpread?: unknown;
  spreadRate?: unknown;
  applyFunding?: unknown;
  fundingRate?: unknown;
  costGuardK?: unknown;
  baseBalPct?: unknown;
  costStressMultipliers?: unknown;
}): { ok: true } | { ok: false; code: string; error: string } {
  if (input.balance !== undefined && !isFinitePositive(input.balance)) {
    return {
      ok: false,
      code: "INVALID_BACKTEST_CONFIG",
      error: "balance는 0보다 큰 유한 숫자여야 합니다.",
    };
  }
  if (input.feeRate !== undefined && !isFiniteNonNegative(input.feeRate)) {
    return {
      ok: false,
      code: "INVALID_COST_ASSUMPTIONS",
      error: "feeRate는 0 이상의 유한 숫자여야 합니다.",
    };
  }
  if (input.slippageRate !== undefined && !isFiniteNonNegative(input.slippageRate)) {
    return {
      ok: false,
      code: "INVALID_COST_ASSUMPTIONS",
      error: "slippageRate는 0 이상의 유한 숫자여야 합니다.",
    };
  }
  if (input.applySpread !== undefined && typeof input.applySpread !== "boolean") {
    return {
      ok: false,
      code: "INVALID_COST_ASSUMPTIONS",
      error: "applySpread는 boolean이어야 합니다.",
    };
  }
  if (input.spreadRate !== undefined && !isFiniteNonNegative(input.spreadRate)) {
    return {
      ok: false,
      code: "INVALID_COST_ASSUMPTIONS",
      error: "spreadRate는 0 이상의 유한 숫자여야 합니다.",
    };
  }
  if (input.applySpread === true && input.spreadRate === null) {
    return {
      ok: false,
      code: "INVALID_COST_ASSUMPTIONS",
      error: "applySpread가 true일 때 spreadRate가 유효해야 합니다.",
    };
  }
  if (input.applyFunding !== undefined && typeof input.applyFunding !== "boolean") {
    return {
      ok: false,
      code: "INVALID_COST_ASSUMPTIONS",
      error: "applyFunding는 boolean이어야 합니다.",
    };
  }
  if (input.fundingRate !== undefined && !isFiniteNonNegative(input.fundingRate)) {
    return {
      ok: false,
      code: "INVALID_COST_ASSUMPTIONS",
      error: "fundingRate는 0 이상의 유한 숫자여야 합니다.",
    };
  }
  if (input.applyFunding === true && input.fundingRate === null) {
    return {
      ok: false,
      code: "INVALID_COST_ASSUMPTIONS",
      error: "applyFunding가 true일 때 fundingRate가 유효해야 합니다.",
    };
  }
  if (input.costGuardK !== undefined && !isFiniteNonNegative(input.costGuardK)) {
    return {
      ok: false,
      code: "INVALID_COST_ASSUMPTIONS",
      error: "costGuardK는 0 이상의 유한 숫자여야 합니다.",
    };
  }
  if (input.baseBalPct !== undefined && !isValidBaseBalPct(input.baseBalPct)) {
    return {
      ok: false,
      code: "INVALID_BACKTEST_CONFIG",
      error: "baseBalPct는 0 초과 1 이하의 유한 숫자여야 합니다.",
    };
  }
  if (input.costStressMultipliers !== undefined) {
    const stressCheck = validateCostStressMultipliers(input.costStressMultipliers);
    if (!stressCheck.ok) {
      return {
        ok: false,
        code: "INVALID_COST_STRESS_MULTIPLIERS",
        error: stressCheck.error,
      };
    }
  }
  return { ok: true };
}

/** Deterministic pure-TS FNV-1a 64-bit hex fingerprint (browser-safe). */
function computeConfigurationFingerprint(payload: Record<string, unknown>): string {
  const json = JSON.stringify(payload);
  let h1 = 0x811c9dc5;
  let h2 = 0x9e3779b9;
  for (let i = 0; i < json.length; i += 1) {
    const ch = json.charCodeAt(i);
    h1 ^= ch;
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= ch + ((h1 >>> 0) & 0xff);
    h2 = Math.imul(h2, 0x85ebca6b);
  }
  const part1 = (h1 >>> 0).toString(16).padStart(8, "0");
  const part2 = (h2 >>> 0).toString(16).padStart(8, "0");
  return `cfg_${part1}${part2}`;
}

export function extractSourceCandidateId(
  strategy: StoredStrategyWithCanonicalProfile,
): string | null {
  const desc = strategy.description ?? "";
  const match = desc.match(/candidateId=([^\s·]+)/);
  if (match && match[1]) return match[1].trim();
  const prov = strategy.executionProvenance;
  if (
    prov?.sourceResearchJobId &&
    typeof prov.sourceIteration === "number" &&
    Number.isFinite(prov.sourceIteration)
  ) {
    return `${prov.sourceResearchJobId}_candidate_${String(Math.trunc(prov.sourceIteration)).padStart(8, "0")}`;
  }
  return null;
}

export function isCanonicalResearchStrategy(
  strategy: StoredStrategyWithCanonicalProfile,
): boolean {
  if (strategy.executionProvenance != null) return true;
  return /sourceResearchJobId=|candidateId=|candidateParamsHash=/.test(
    strategy.description ?? "",
  );
}

interface ValidatedProvenanceCosts {
  engineCostModel: string;
  feeRate: number;
  slippageRate: number;
  applySpread: boolean;
  spreadRate: number;
  applyFunding: boolean;
  fundingRate: number;
  configuredCostGuardK: number | null;
}

export function validateExecutionProvenanceForBacktest(
  raw: unknown,
): { ok: true; value: ValidatedProvenanceCosts } | { ok: false; errors: string[] } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return {
      ok: false,
      errors: ["정본 실행 출처(executionProvenance)가 없습니다."],
    };
  }
  const prov = raw as Record<string, unknown>;
  const errors: string[] = [];
  if (prov.version !== "strategy_execution_provenance_v1") {
    errors.push("지원하지 않는 executionProvenance 버전입니다.");
  }
  const engineCostModel = prov.engineCostModel;
  if (
    typeof engineCostModel !== "string" ||
    !(RECOGNIZED_ENGINE_COST_MODELS as readonly string[]).includes(engineCostModel)
  ) {
    errors.push("engineCostModel이 유효하지 않습니다.");
  }
  const rankingGroup = prov.rankingCompatibilityGroup;
  if (
    typeof rankingGroup !== "string" ||
    !(RECOGNIZED_RANKING_GROUPS as readonly string[]).includes(rankingGroup)
  ) {
    errors.push("rankingCompatibilityGroup이 유효하지 않습니다.");
  }
  if (prov.provenanceStatus !== "stamped" && prov.provenanceStatus !== "reconstructed") {
    errors.push("provenanceStatus가 유효하지 않습니다.");
  }

  const cost = prov.costAssumptions as Record<string, unknown> | undefined;
  if (!cost || typeof cost !== "object" || Array.isArray(cost)) {
    errors.push("정본 비용 가정(executionProvenance.costAssumptions)이 없습니다.");
    return { ok: false, errors };
  }
  if (cost.version !== "cost_assumptions_v1") {
    errors.push("costAssumptions 버전이 cost_assumptions_v1이 아닙니다.");
  }

  const fee = cost.fee as Record<string, unknown> | undefined;
  const slippage = cost.slippage as Record<string, unknown> | undefined;
  const spread = cost.spread as Record<string, unknown> | undefined;
  const funding = cost.funding as Record<string, unknown> | undefined;
  const costGuard = cost.costGuard as Record<string, unknown> | undefined;

  if (!isFiniteNonNegative(fee?.configuredRate)) {
    errors.push("fee.configuredRate가 누락되었거나 유효하지 않습니다.");
  }
  if (!isFiniteNonNegative(slippage?.configuredRate)) {
    errors.push("slippage.configuredRate가 누락되었거나 유효하지 않습니다.");
  }
  if (typeof spread?.configuredEnabled !== "boolean") {
    errors.push("spread.configuredEnabled가 누락되었거나 boolean이 아닙니다.");
  }
  if (!isFiniteNonNegative(spread?.configuredRate)) {
    errors.push("spread.configuredRate가 누락되었거나 유효하지 않습니다.");
  }
  if (typeof funding?.configuredEnabled !== "boolean") {
    errors.push("funding.configuredEnabled가 누락되었거나 boolean이 아닙니다.");
  }
  if (!isFiniteNonNegative(funding?.configuredRate)) {
    errors.push("funding.configuredRate가 누락되었거나 유효하지 않습니다.");
  }
  let configuredCostGuardK: number | null = null;
  if (costGuard?.configuredK !== undefined && costGuard?.configuredK !== null) {
    if (!isFiniteNonNegative(costGuard.configuredK)) {
      errors.push("costGuard.configuredK가 유효하지 않습니다.");
    } else {
      configuredCostGuardK = costGuard.configuredK;
    }
  }

  if (errors.length > 0) {
    return { ok: false, errors };
  }
  return {
    ok: true,
    value: {
      engineCostModel: engineCostModel as string,
      feeRate: fee!.configuredRate as number,
      slippageRate: slippage!.configuredRate as number,
      applySpread: spread!.configuredEnabled as boolean,
      spreadRate: spread!.configuredRate as number,
      applyFunding: funding!.configuredEnabled as boolean,
      fundingRate: funding!.configuredRate as number,
      configuredCostGuardK,
    },
  };
}

export function resolveCanonicalBacktestConfig(input: {
  strategy: StoredStrategyWithCanonicalProfile | null;
  symbol: string;
  fromDate: string;
  toDate: string;
  feeRate: number;
  slippageRate: number;
  canonicalProfile?: CanonicalBacktestProfileMeta | null;
  urlStrategyHash?: string | null;
}): CanonicalBacktestConfigResolution {
  const strategy = input.strategy;
  if (!strategy) {
    return {
      ok: false,
      code: "STRATEGY_REQUIRED",
      errors: ["선택된 전략이 없습니다."],
    };
  }
  const strategyKind = resolveStoredStrategyKind(strategy);
  if (!strategyKind) {
    return {
      ok: false,
      code: "STRATEGY_TYPE_UNSUPPORTED",
      errors: ["저장된 전략 유형을 확인할 수 없습니다."],
    };
  }

  const symbol = (input.symbol || "BTCUSDT").trim().toUpperCase();
  const timeframe =
    strategy.timeframe && strategy.timeframe !== "unknown"
      ? strategy.timeframe
      : "15m";
  const strategyName =
    strategy.displayAlias || strategy.displayName || strategy.name;
  const strategyHash =
    input.urlStrategyHash || (strategy.strategyHash ?? strategy.paramsHash ?? "");
  const parameterFingerprint =
    strategy.executionProvenance?.candidateParamsHash ??
    strategy.sourceParamsHash ??
    strategy.paramsHash ??
    "";
  const sourceCandidateId = extractSourceCandidateId(strategy);
  const sourceResearchJobId =
    strategy.executionProvenance?.sourceResearchJobId ??
    input.canonicalProfile?.sourceResearchJobId ??
    null;
  const sourceIteration =
    typeof strategy.executionProvenance?.sourceIteration === "number" &&
    Number.isFinite(strategy.executionProvenance.sourceIteration)
      ? Math.trunc(strategy.executionProvenance.sourceIteration)
      : null;

  const params = strategy.params;
  const defMeta = strategy.definition?.metadata ?? {};
  const dynamicLeverage =
    strategyKind === "safe_params"
      ? {
          enabled: Boolean(params?.use_dynamic_leverage),
          levMin:
            typeof params?.lev_min === "number" && Number.isFinite(params.lev_min)
              ? params.lev_min
              : null,
          levBase:
            typeof params?.lev_base === "number" && Number.isFinite(params.lev_base)
              ? params.lev_base
              : null,
          levMax:
            typeof params?.lev_max === "number" && Number.isFinite(params.lev_max)
              ? params.lev_max
              : null,
        }
      : {
          enabled: Boolean(defMeta.use_dynamic_leverage),
          levMin:
            typeof defMeta.lev_min === "number" && Number.isFinite(defMeta.lev_min)
              ? defMeta.lev_min
              : null,
          levBase:
            typeof defMeta.lev_base === "number" && Number.isFinite(defMeta.lev_base)
              ? defMeta.lev_base
              : null,
          levMax:
            typeof defMeta.lev_max === "number" && Number.isFinite(defMeta.lev_max)
              ? defMeta.lev_max
              : null,
        };

  const positionSizing =
    strategyKind === "safe_params"
      ? {
          baseBalPct: isValidBaseBalPct(params?.base_bal_pct)
            ? params.base_bal_pct
            : null,
          useVolTarget: Boolean(params?.use_vol_target),
          targetAtrPct:
            typeof params?.target_atr_pct === "number" &&
            Number.isFinite(params.target_atr_pct)
              ? params.target_atr_pct
              : null,
          sizeMin:
            typeof params?.size_min === "number" && Number.isFinite(params.size_min)
              ? params.size_min
              : null,
          sizeMax:
            typeof params?.size_max === "number" && Number.isFinite(params.size_max)
              ? params.size_max
              : null,
          riskMultCap:
            typeof params?.risk_mult_cap === "number" &&
            Number.isFinite(params.risk_mult_cap)
              ? params.risk_mult_cap
              : null,
        }
      : {
          baseBalPct: null,
          useVolTarget: false,
          targetAtrPct: null,
          sizeMin: null,
          sizeMax: null,
          riskMultCap: null,
        };

  const profile = input.canonicalProfile ?? strategy.canonicalBacktestProfile ?? null;
  const canonicalResearch = isCanonicalResearchStrategy(strategy);

  let balance: number;
  let feeRate: number;
  let slippageRate: number;
  let applySpread: boolean;
  let spreadRate: number;
  let applyFunding: boolean;
  let fundingRate: number;
  let costGuardEnabled: boolean;
  let costGuardK: number;
  let baseBalPct: number | undefined;
  let costStressMultipliers: number[];
  let configSource: ResolvedCanonicalBacktestConfig["configSource"];

  if (canonicalResearch) {
    const provResult = validateExecutionProvenanceForBacktest(
      strategy.executionProvenance,
    );
    if (!provResult.ok) {
      return {
        ok: false,
        code: "CANONICAL_CONFIGURATION_MISSING",
        errors: provResult.errors,
      };
    }
    const prov = provResult.value;
    feeRate = prov.feeRate;
    slippageRate = prov.slippageRate;
    applySpread = prov.applySpread;
    spreadRate = prov.spreadRate;
    applyFunding = prov.applyFunding;
    fundingRate = prov.fundingRate;

    if (
      strategyKind === "safe_params" ||
      prov.engineCostModel === "safe_execution_price_v1"
    ) {
      if (!isValidBaseBalPct(params?.base_bal_pct)) {
        return {
          ok: false,
          code: "CANONICAL_BASE_BAL_PCT_MISSING",
          errors: [
            "전략의 정본 포지션 비중(base_bal_pct)이 누락되었거나 유효하지 않습니다 (0 < base_bal_pct ≤ 1).",
          ],
        };
      }
      if (!isFiniteNonNegative(params?.cost_guard_k)) {
        return {
          ok: false,
          code: "CANONICAL_COST_GUARD_K_MISSING",
          errors: [
            "전략의 정본 비용 가드 계수(cost_guard_k)가 누락되었거나 유효하지 않습니다.",
          ],
        };
      }
      if (
        prov.configuredCostGuardK != null &&
        Math.abs(prov.configuredCostGuardK - params.cost_guard_k) > 1e-9
      ) {
        return {
          ok: false,
          code: "CANONICAL_CONFIGURATION_CONTRADICTORY",
          errors: [
            `비용 가드 계수가 불일치합니다 (executionProvenance=${prov.configuredCostGuardK}, params=${params.cost_guard_k}).`,
          ],
        };
      }
      baseBalPct = params.base_bal_pct;
      costGuardK = params.cost_guard_k;
      costGuardEnabled = Boolean(params.cost_guard);
    } else {
      baseBalPct = undefined;
      costGuardK =
        prov.configuredCostGuardK != null
          ? prov.configuredCostGuardK
          : DEFAULT_COST_GUARD_K;
      costGuardEnabled = false;
    }

    if (profile?.costStressMultipliers !== undefined) {
      const stressCheck = validateCostStressMultipliers(
        profile.costStressMultipliers,
      );
      if (!stressCheck.ok) {
        return {
          ok: false,
          code: "INVALID_COST_STRESS_MULTIPLIERS",
          errors: [stressCheck.error],
        };
      }
      costStressMultipliers = stressCheck.multipliers;
    } else {
      costStressMultipliers = [...CANONICAL_RESEARCH_COST_STRESS_MULTIPLIERS];
    }

    if (profile?.balance !== undefined) {
      if (!isFinitePositive(profile.balance)) {
        return {
          ok: false,
          code: "INVALID_BACKTEST_CONFIG",
          errors: ["정본 초기 자본(balance)이 유효하지 않습니다."],
        };
      }
      balance = profile.balance;
    } else {
      balance = DEFAULT_BACKTEST_BALANCE;
    }
    configSource = "strategy_provenance";
  } else {
    if (!isFiniteNonNegative(input.feeRate) || !isFiniteNonNegative(input.slippageRate)) {
      return {
        ok: false,
        code: "INVALID_COST_ASSUMPTIONS",
        errors: ["수수료율 또는 슬리피지율이 유효하지 않습니다."],
      };
    }
    feeRate = input.feeRate;
    slippageRate = input.slippageRate;
    applySpread = DEFAULT_APPLY_SPREAD;
    spreadRate = DEFAULT_SPREAD_RATE;
    applyFunding = DEFAULT_APPLY_FUNDING;
    fundingRate = DEFAULT_FUNDING_RATE;
    balance = DEFAULT_BACKTEST_BALANCE;
    costStressMultipliers = [...DEFAULT_COST_STRESS_MULTIPLIERS];

    if (strategyKind === "safe_params") {
      if (!isValidBaseBalPct(params?.base_bal_pct)) {
        return {
          ok: false,
          code: "CANONICAL_BASE_BAL_PCT_MISSING",
          errors: [
            "전략의 포지션 비중(base_bal_pct)이 누락되었거나 유효하지 않습니다 (0 < base_bal_pct ≤ 1).",
          ],
        };
      }
      baseBalPct = params.base_bal_pct;
      costGuardK = isFiniteNonNegative(params?.cost_guard_k)
        ? params.cost_guard_k
        : DEFAULT_COST_GUARD_K;
      costGuardEnabled = Boolean(params.cost_guard);
      configSource = "strategy_params_with_defaults";
    } else {
      baseBalPct = undefined;
      costGuardK = DEFAULT_COST_GUARD_K;
      costGuardEnabled = false;
      configSource = "default_settings";
    }
  }

  const configurationFingerprint = computeConfigurationFingerprint({
    strategyId: strategy.id,
    strategyHash,
    parameterFingerprint,
    symbol,
    timeframe,
    balance,
    feeRate,
    slippageRate,
    applySpread,
    spreadRate,
    applyFunding,
    fundingRate,
    costGuardK,
    baseBalPct: baseBalPct ?? null,
    costStressMultipliers,
  });

  return {
    ok: true,
    config: {
      strategyId: strategy.id,
      strategyName,
      strategyHash,
      strategyKind,
      sourceCandidateId,
      sourceResearchJobId,
      sourceIteration,
      parameterFingerprint,
      symbol,
      timeframe,
      fromDate: input.fromDate,
      toDate: input.toDate,
      balance,
      feeRate,
      slippageRate,
      applySpread,
      spreadRate,
      applyFunding,
      fundingRate,
      costGuardEnabled,
      costGuardK,
      baseBalPct,
      costStressMultipliers,
      positionSizing,
      dynamicLeverage,
      configSource,
      configurationFingerprint,
    },
  };
}

export function buildBacktestJobRequestFromCanonicalConfig(input: {
  config: ResolvedCanonicalBacktestConfig;
  fromOpenTime: number;
  toOpenTime: number;
  idempotencyKey: string;
}): BacktestJobRequest {
  const { config } = input;
  const request: BacktestJobRequest = {
    strategyId: config.strategyId,
    strategyHash: config.strategyHash,
    symbols: [config.symbol],
    timeframe: config.timeframe,
    fromOpenTime: input.fromOpenTime,
    toOpenTime: input.toOpenTime,
    balance: config.balance,
    feeRate: config.feeRate,
    slippageRate: config.slippageRate,
    applySpread: config.applySpread,
    spreadRate: config.spreadRate,
    applyFunding: config.applyFunding,
    fundingRate: config.fundingRate,
    costGuardK: config.costGuardK,
    costStressMultipliers: [...config.costStressMultipliers],
    save: true,
    asyncJob: true,
    idempotencyKey: input.idempotencyKey,
  };
  if (config.baseBalPct !== undefined) {
    request.baseBalPct = config.baseBalPct;
  }
  return request;
}
