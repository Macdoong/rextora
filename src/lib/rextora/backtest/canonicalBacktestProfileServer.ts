/**
 * Server-only read-only canonical Backtest profile & default derivation.
 *
 * Reads persisted Strategy Search execution profiles without mutating any
 * strategy record or research artifact.
 */

import { getJobExecutionProfile } from "../strategySearch/jobExecutionProfile";
import {
  resolveStoredStrategyKind,
  type StoredStrategy,
} from "../strategy/strategyTypes";
import {
  CANONICAL_RESEARCH_COST_STRESS_MULTIPLIERS,
  isCanonicalResearchStrategy,
  isFiniteNonNegative,
  isFinitePositive,
  isValidBaseBalPct,
  validateExecutionProvenanceForBacktest,
  type CanonicalBacktestProfileMeta,
} from "./canonicalBacktestConfig";

/**
 * Read-only projection of a promoted strategy's source research execution
 * profile (balance + unique sorted cost stress multipliers). Returns null when
 * no profile is linked or readable.
 */
export function resolveServerCanonicalBacktestProfile(
  strategy: StoredStrategy,
): CanonicalBacktestProfileMeta | null {
  const jobId = strategy.executionProvenance?.sourceResearchJobId?.trim();
  if (!jobId) return null;
  try {
    const profile = getJobExecutionProfile(jobId);
    if (!profile) return null;
    const multSet = new Set<number>([1]);
    for (const scenario of profile.costStressScenarios) {
      if (isFinitePositive(scenario.feeMultiplier)) {
        multSet.add(scenario.feeMultiplier);
      }
    }
    const costStressMultipliers = Array.from(multSet).sort((a, b) => a - b);
    return {
      ...(isFinitePositive(profile.balance) ? { balance: profile.balance } : {}),
      costStressMultipliers,
      sourceResearchJobId: jobId,
    };
  } catch {
    return null;
  }
}

export interface ApiCanonicalBacktestDefaults {
  balance?: number;
  feeRate?: number;
  slippageRate?: number;
  applySpread?: boolean;
  spreadRate?: number;
  applyFunding?: boolean;
  fundingRate?: number;
  costGuardK?: number;
  baseBalPct?: number;
  costStressMultipliers?: number[];
}

export type DeriveApiCanonicalDefaultsResult =
  | { ok: true; defaults: ApiCanonicalBacktestDefaults }
  | { ok: false; code: string; error: string };

/**
 * Derives canonical backtest defaults for POST /api/rextora/backtest/run
 * strictly read-only. Never mutates `strategy` or `strategy.params`.
 */
export function deriveCanonicalBacktestDefaultsForApi(
  strategy: StoredStrategy,
): DeriveApiCanonicalDefaultsResult {
  const kind = resolveStoredStrategyKind(strategy);
  const defaults: ApiCanonicalBacktestDefaults = {};

  if (kind === "safe_params") {
    if (isValidBaseBalPct(strategy.params?.base_bal_pct)) {
      defaults.baseBalPct = strategy.params.base_bal_pct;
    }
    if (isFiniteNonNegative(strategy.params?.cost_guard_k)) {
      defaults.costGuardK = strategy.params.cost_guard_k;
    }
  }

  if (strategy.executionProvenance != null) {
    const provCheck = validateExecutionProvenanceForBacktest(
      strategy.executionProvenance,
    );
    if (!provCheck.ok) {
      return {
        ok: false,
        code: "CANONICAL_CONFIGURATION_INVALID",
        error: provCheck.errors.join(" · "),
      };
    }
    const prov = provCheck.value;
    if (
      (kind === "safe_params" || prov.engineCostModel === "safe_execution_price_v1") &&
      prov.configuredCostGuardK != null &&
      defaults.costGuardK != null &&
      Math.abs(prov.configuredCostGuardK - defaults.costGuardK) > 1e-9
    ) {
      return {
        ok: false,
        code: "CANONICAL_CONFIGURATION_CONTRADICTORY",
        error: `비용 가드 계수가 불일치합니다 (executionProvenance=${prov.configuredCostGuardK}, params=${defaults.costGuardK}).`,
      };
    }
    defaults.feeRate = prov.feeRate;
    defaults.slippageRate = prov.slippageRate;
    defaults.applySpread = prov.applySpread;
    defaults.spreadRate = prov.spreadRate;
    defaults.applyFunding = prov.applyFunding;
    defaults.fundingRate = prov.fundingRate;
    if (defaults.costGuardK === undefined && prov.configuredCostGuardK != null) {
      defaults.costGuardK = prov.configuredCostGuardK;
    }

    const profile = resolveServerCanonicalBacktestProfile(strategy);
    if (profile?.balance !== undefined) {
      defaults.balance = profile.balance;
    }
    defaults.costStressMultipliers = profile?.costStressMultipliers?.length
      ? [...profile.costStressMultipliers]
      : [...CANONICAL_RESEARCH_COST_STRESS_MULTIPLIERS];
  } else if (isCanonicalResearchStrategy(strategy)) {
    return {
      ok: false,
      code: "CANONICAL_CONFIGURATION_MISSING",
      error: "탐색 기반 전략의 정본 실행 출처(executionProvenance)가 없습니다.",
    };
  }

  return { ok: true, defaults };
}
