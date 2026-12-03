import { createHash } from "node:crypto";
import { buildSearchPlanDraft } from "../agent/searchPlanDraft";
import { resolveTimeframe } from "../data/timeframes";
import type { StrategySearchExecutionProfile } from "./jobExecutionProfile";
import {
  normalizeResearchObjectiveKo,
  type SearchObjectiveSettingProvenance,
  type SearchSettingSourceSnapshot,
  type StrategySearchPlan,
  type VerifiedSearchSettingSource,
} from "./searchPlan";
import { extractExplicitSearchSymbol, extractExplicitSearchTimeframe } from "../agent/intentParser";

interface EvaluationWindowInput {
  id: string;
  label: string;
  fromOpenTime: number;
  toOpenTime: number;
  requiredForPass?: boolean;
}

interface EvaluationWindowIdentity extends EvaluationWindowInput {
  requiredForPass: boolean;
}

interface SearchSettingsSnapshot {
  symbols: string[];
  timeframe: string;
  evaluationWindows: EvaluationWindowIdentity[];
  passThresholds: StrategySearchExecutionProfile["passPolicy"]["thresholds"];
  costs: StrategySearchExecutionProfile["baseCostConfig"];
  candidateBudget: number;
  maxExperiments: number | null | undefined;
  maxRuntimeMs: number | null;
  spaces: string[];
  leverageMode: "automatic" | "fixed" | "range" | "disabled" | null | undefined;
  leverageMin: number | null;
  leverageMax: number | null;
  leverageFixed: number | null;
  settingSourceSnapshot?: SearchSettingSourceSnapshot[];
}

function stableSerialize(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(stableSerialize).join(",")}]`;
  if (value && typeof value === "object") {
    const record = value as Record<string, unknown>;
    return `{${Object.keys(record).sort().map((key) => `${JSON.stringify(key)}:${stableSerialize(record[key])}`).join(",")}}`;
  }
  return JSON.stringify(value) ?? "null";
}

function sha256(value: string): string {
  return createHash("sha256").update(value).digest("hex");
}

function nearlyEqual(actual: unknown, expected: number): boolean {
  return typeof actual === "number" && Number.isFinite(actual) && Math.abs(actual - expected) < 1e-9;
}

function canonicalSymbol(value: string): string {
  const normalized = value.toUpperCase().replace(/[^A-Z0-9]/g, "");
  return normalized.endsWith("USDT") ? normalized : `${normalized}USDT`;
}

function toPercent(value: number | null | undefined, absolute = false): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  const ratio = absolute ? Math.abs(value) : value;
  return `${Number((ratio * 100).toFixed(6))}%`;
}

function utcDate(value: number): string | null {
  return Number.isFinite(value) ? new Date(value).toISOString().slice(0, 10) : null;
}

function windowsMatch(
  left: unknown,
  right: readonly EvaluationWindowIdentity[],
  timeframe: string,
): boolean {
  if (!Array.isArray(left) || left.length !== right.length) return false;
  let intervalMs: number;
  try {
    intervalMs = resolveTimeframe(timeframe).intervalMs;
  } catch {
    return false;
  }
  const candleOpenAtOrBefore = (value: unknown): number | null =>
    typeof value === "number" && Number.isFinite(value)
      ? Math.floor(value / intervalMs) * intervalMs
      : null;
  return left.every((item, index) => {
    if (!item || typeof item !== "object") return false;
    const window = item as Record<string, unknown>;
    const expected = right[index];
    // IDs and labels identify persisted windows for display and evidence
    // linkage; they do not change whether the requested date range is applied.
    // An inclusive UTC date end (23:59:59.999) and that day's final candle
    // open represent the same loader boundary. Start times remain exact so a
    // shifted start cannot silently omit the first requested candle.
    // The full settings snapshot below still binds persisted IDs and labels.
    return Boolean(expected) &&
      window.fromOpenTime === expected.fromOpenTime &&
      candleOpenAtOrBefore(window.toOpenTime) === candleOpenAtOrBefore(expected.toOpenTime) &&
      (window.requiredForPass === undefined ? true : window.requiredForPass) === expected.requiredForPass;
  });
}

function canonicalWindows(windows: readonly EvaluationWindowInput[]): EvaluationWindowIdentity[] {
  return windows.map((window) => ({
    id: window.id,
    label: window.label,
    fromOpenTime: window.fromOpenTime,
    toOpenTime: window.toOpenTime,
    requiredForPass: window.requiredForPass !== false,
  }));
}

function expectedNumber(value: string): number | null {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function mappedThreshold(key: string, value: string): { expected: number; unit: "percent" | "count"; labelKo: string } | null {
  const parsed = expectedNumber(value);
  if (parsed === null) return null;
  if (key === "maxMdd") return { expected: -Math.abs(parsed / 100), unit: "percent", labelKo: "최대 낙폭" };
  if (key === "minTotalReturn") return { expected: parsed / 100, unit: "percent", labelKo: "최소 총수익률" };
  if (key === "minWinRate") return { expected: parsed / 100, unit: "percent", labelKo: "최소 승률" };
  if (key === "minTradeCount") return { expected: parsed, unit: "count", labelKo: "최소 거래 수" };
  return null;
}

function describeActualThreshold(
  key: string,
  value: number | null | undefined,
  unit: "percent" | "count",
  absolute = false,
): string | null {
  if (typeof value !== "number" || !Number.isFinite(value)) return null;
  return unit === "count" ? `${value}회` : toPercent(value, absolute);
}

/**
 * Derive source labels server-side and bind them to the effective persisted
 * Search settings. A mismatch never inherits the planner's source assertion.
 */
export function buildSearchObjectiveSettingProvenance(input: {
  objective: string | null | undefined;
  job: {
    symbols: string[];
    timeframe: string;
    evaluationWindows?: readonly EvaluationWindowInput[];
  };
  plan: StrategySearchPlan;
  executionProfile: StrategySearchExecutionProfile;
  settingSourceSnapshot?: readonly SearchSettingSourceSnapshot[];
}): SearchObjectiveSettingProvenance | null {
  const objective = normalizeResearchObjectiveKo(input.objective);
  if (!objective) return null;

  const { job, plan, executionProfile } = input;
  const draft = buildSearchPlanDraft({
    // Reconstruct user intent from the objective itself. Feeding the applied
    // values back as "requested" would falsely classify defaults as explicit.
    requestedSymbol: extractExplicitSearchSymbol(objective),
    requestedTimeframe: extractExplicitSearchTimeframe(objective),
    researchObjectiveKo: objective,
    depthProfile: plan.depthProfile,
    patternSpaceIds: plan.spaces.map((space) => space.id),
  });
  const draftBody = draft.createBody as Record<string, unknown>;
  const draftOperator = (draftBody.operatorPlan ?? {}) as Record<string, unknown>;
  const draftCosts = (draftBody.baseCostConfig ?? {}) as Record<string, unknown>;
  const actualCosts = executionProfile.baseCostConfig as unknown as Record<string, unknown>;
  const actualThresholds = executionProfile.passPolicy.thresholds as Record<string, number | null | undefined>;
  const actualWindows = job.evaluationWindows ?? [];
  if (actualWindows.length === 0) return null;
  const normalizedWindows = canonicalWindows(actualWindows);
  const draftWindows = draftBody.evaluationWindows;
  const explicitRequirements: SearchObjectiveSettingProvenance["explicitRequirements"] = [];
  const knownDefaults: SearchObjectiveSettingProvenance["knownDefaults"] = [];
  const sourceSnapshot = (input.settingSourceSnapshot ?? plan.settingSourceSnapshot ?? [])
    .filter((item) => item && typeof item.key === "string" && typeof item.value === "string" &&
      typeof item.reasonKo === "string" && item.key.length <= 128 && item.value.length <= 1000 &&
      item.reasonKo.length <= 1000 && ["automatic", "evidence", "schema", "context"].includes(item.source))
    .slice(0, 64)
    .map((item) => ({
      key: item.key,
      value: item.value,
      reasonKo: item.reasonKo,
      source: item.source,
      ...(Array.isArray(item.identifiers)
        ? { identifiers: item.identifiers.filter((id): id is string => typeof id === "string").slice(0, 32) }
        : {}),
    }));

  const addRequirement = (
    key: string,
    labelKo: string,
    requestedValueKo: string,
    appliedValueKo: string | null,
    status: "applied" | "not_applied",
  ) => explicitRequirements.push({ key, labelKo, requestedValueKo, appliedValueKo, status });

  const explicitSymbol = extractExplicitSearchSymbol(objective);
  if (explicitSymbol) {
    const requested = canonicalSymbol(explicitSymbol);
    const applied = job.symbols.join(" · ");
    addRequirement(
      "symbol",
      "시장 심볼",
      requested,
      applied || null,
      job.symbols.some((symbol) => canonicalSymbol(symbol) === requested) ? "applied" : "not_applied",
    );
  }
  const explicitTimeframe = extractExplicitSearchTimeframe(objective);
  if (explicitTimeframe) {
    const applied = job.timeframe.trim().toLowerCase();
    const requested = explicitTimeframe.trim().toLowerCase();
    addRequirement(
      "timeframe",
      "캔들 주기",
      requested,
      applied || null,
      applied === requested ? "applied" : "not_applied",
    );
  }

  const leverage = draft.interpretedLeverage;
  if (leverage) {
    const actualMode = plan.leverageMode ?? null;
    const actualMin = plan.leverageMin ?? null;
    const actualMax = plan.leverageMax ?? null;
    const actualFixed = plan.leverageFixed ?? null;
    const matchesMode = actualMode === leverage.mode && (
      leverage.mode === "disabled" ||
      leverage.mode === "automatic" ||
      (leverage.mode === "fixed" && nearlyEqual(actualFixed, leverage.fixed ?? NaN)) ||
      (leverage.mode === "range" && nearlyEqual(actualMin, leverage.min ?? NaN) && nearlyEqual(actualMax, leverage.max ?? NaN))
    );
    const appliedValueKo = actualMode === "disabled"
      ? "레버리지 사용 안 함"
      : actualMode === "fixed" && actualFixed != null
        ? `고정 레버리지 ${actualFixed}배`
        : actualMode === "range" && actualMin != null && actualMax != null
          ? `레버리지 범위 ${actualMin}~${actualMax}배`
          : actualMode === "automatic"
            ? `자동 레버리지 (${actualMin ?? "?"}~${actualMax ?? "?"}배)`
            : null;
    addRequirement(
      "leverage",
      "레버리지 정책",
      leverage.valueKo,
      appliedValueKo,
      matchesMode ? "applied" : "not_applied",
    );
  }

  for (const constraint of draft.interpretedConstraints) {
    const mapping = mappedThreshold(constraint.key, constraint.value);
    if (!mapping) continue;
    const actual = actualThresholds[constraint.key];
    const applied = describeActualThreshold(
      constraint.key,
      actual,
      mapping.unit,
      constraint.key === "maxMdd",
    );
    // Every currently supported numeric policy threshold is a minimum
    // acceptance boundary after normalization: maxMdd is stored as a
    // negative ratio, so a value closer to zero is stricter (for example,
    // -8% is stricter than -12%). A stricter persisted setting satisfies the
    // user's requirement; a more permissive one must remain unapplied.
    const satisfiesRequestedBoundary =
      typeof actual === "number" && Number.isFinite(actual) && actual >= mapping.expected;
    addRequirement(
      constraint.key,
      mapping.labelKo,
      mapping.unit === "count" ? `${constraint.value}회` : `${constraint.value}%`,
      applied,
      satisfiesRequestedBoundary ? "applied" : "not_applied",
    );
  }

  for (const setting of draft.whySettings) {
    if (setting.source !== "evidence") continue;
    if (["feeRate", "slippageRate", "spreadRate", "fundingRate"].includes(setting.key)) {
      const actual = actualCosts[setting.key];
      const expected = expectedNumber(setting.value);
      const labelKo = setting.key === "feeRate"
        ? "수수료율"
        : setting.key === "slippageRate"
          ? "슬리피지율"
          : setting.key === "spreadRate"
            ? "스프레드율"
            : "펀딩률";
      addRequirement(setting.key, labelKo, toPercent(expected) ?? "확인 불가", toPercent(typeof actual === "number" ? actual : null), expected !== null && nearlyEqual(actual, expected) ? "applied" : "not_applied");
    } else if (setting.key === "budget") {
      const matches =
        plan.candidateBudget === draftOperator.candidateBudget &&
        (plan.maxExperiments ?? null) === (typeof draftOperator.maxExperiments === "number" ? draftOperator.maxExperiments : null);
      addRequirement(
        "budget",
        "실험 한도",
        setting.value,
        `후보 ${plan.candidateBudget}개 · 최대 ${plan.maxExperiments ?? "미설정"}회`,
        matches ? "applied" : "not_applied",
      );
    } else if (setting.key === "runtimeBudget") {
      const expected = typeof draftOperator.maxRuntimeMs === "number" ? draftOperator.maxRuntimeMs : null;
      addRequirement(
        "runtimeBudget",
        "실행 시간 한도",
        setting.value,
        plan.maxRuntimeMs == null ? null : `${plan.maxRuntimeMs / 60_000}분`,
        expected !== null && plan.maxRuntimeMs === expected ? "applied" : "not_applied",
      );
    } else if (setting.key === "analysisPeriod") {
      const matches = windowsMatch(draftWindows, normalizedWindows, job.timeframe);
      const actualRange = normalizedWindows.map((window) => {
        const from = utcDate(window.fromOpenTime);
        const to = utcDate(window.toOpenTime);
        return from && to ? `${from} ~ ${to}` : null;
      }).filter((value): value is string => Boolean(value)).join(" · ") || null;
      addRequirement("analysisPeriod", "분석 기간", setting.value, actualRange, matches ? "applied" : "not_applied");
    }
  }

  const settingSources: VerifiedSearchSettingSource[] = sourceSnapshot.map((setting) => {
    const explicitRequirement = explicitRequirements.some((item) => item.key === setting.key);
    const origin: VerifiedSearchSettingSource["origin"] = setting.source === "context"
      ? "inherited_context"
      : setting.source === "schema"
        ? "planner_assumption"
        : setting.source === "automatic"
          ? "verified_default"
          : explicitRequirement
            ? "user_requirement"
            : "supporting_evidence";
    let applied: boolean | null = null;
    if (setting.key === "symbol") {
      const expectedSymbols = setting.value.split(/[,·]/).map((value) => canonicalSymbol(value.trim())).filter(Boolean).sort();
      const actualSymbols = job.symbols.map(canonicalSymbol).sort();
      applied = expectedSymbols.length === actualSymbols.length && expectedSymbols.every((value, index) => value === actualSymbols[index]);
    } else if (setting.key === "timeframe") {
      applied = setting.value.trim().toLowerCase() === job.timeframe.trim().toLowerCase();
    } else if (setting.key === "analysisPeriod") {
      const dates = setting.value.match(/\d{4}-\d{2}-\d{2}/g) ?? [];
      const actualStart = normalizedWindows.length ? utcDate(Math.min(...normalizedWindows.map((window) => window.fromOpenTime))) : null;
      const actualEnd = normalizedWindows.length ? utcDate(Math.max(...normalizedWindows.map((window) => window.toOpenTime))) : null;
      applied = dates.length >= 2 && dates[0] === actualStart && dates[1] === actualEnd;
    } else if (["feeRate", "slippageRate", "spreadRate", "fundingRate"].includes(setting.key)) {
      const expected = expectedNumber(setting.value);
      const actual = actualCosts[setting.key];
      applied = expected !== null && nearlyEqual(actual, expected);
    } else if (mappedThreshold(setting.key, setting.value)) {
      const mapping = mappedThreshold(setting.key, setting.value)!;
      const explicitConstraint = draft.interpretedConstraints.find(
        (constraint) => constraint.key === setting.key,
      );
      if (explicitRequirement) {
        const objectiveMapping = explicitConstraint
          ? mappedThreshold(explicitConstraint.key, explicitConstraint.value)
          : null;
        // A stricter accepted guardrail still satisfies the user's explicit
        // minimum boundary. Keep the source claim tied to the exact objective
        // value so an altered/stale snapshot cannot be promoted to user intent.
        applied = Boolean(
          objectiveMapping && explicitConstraint?.value === setting.value &&
          typeof actualThresholds[setting.key] === "number" &&
          Number.isFinite(actualThresholds[setting.key]) &&
          actualThresholds[setting.key]! >= objectiveMapping.expected,
        );
      } else {
        applied = nearlyEqual(actualThresholds[setting.key], mapping.expected);
      }
    } else if (setting.key === "budget") {
      applied = plan.candidateBudget === draftOperator.candidateBudget &&
        (plan.maxExperiments ?? null) === (typeof draftOperator.maxExperiments === "number" ? draftOperator.maxExperiments : null);
    } else if (setting.key === "runtimeBudget") {
      applied = plan.maxRuntimeMs === (typeof draftOperator.maxRuntimeMs === "number" ? draftOperator.maxRuntimeMs : null);
    } else if (setting.key === "patterns") {
      applied = Array.isArray(setting.identifiers)
        ? setting.identifiers.length === plan.spaces.length &&
          [...setting.identifiers].sort().every((id, index) => id === [...plan.spaces.map((space) => space.id)].sort()[index])
        : setting.value === plan.spaces.map((space) => space.labelKo).join(" + ");
    } else if (setting.key === "patternConfigLevel") {
      applied = setting.value === plan.patternConfigLevel;
    } else if (setting.key === "leverageMode") {
      applied = setting.source === "automatic"
        ? plan.leverageMode === draftOperator.leverageMode
        : null;
    }
    return {
      key: setting.key,
      valueKo: setting.value,
      reasonKo: setting.reasonKo,
      origin: applied === false ? "unknown" : origin,
      status: applied === null ? "unverifiable" : applied ? "applied" : "mismatch",
    };
  });

  const defaultLabels: Record<string, string> = {
    symbol: "시장 심볼",
    timeframe: "캔들 주기",
    analysisPeriod: "분석 기간",
    feeRate: "수수료율",
    slippageRate: "슬리피지율",
    spreadRate: "스프레드율",
    fundingRate: "펀딩률",
    leverageMode: "레버리지 방식",
  };
  for (const setting of settingSources) {
    if (setting.origin !== "verified_default" || setting.status !== "applied") continue;
    const labelKo = defaultLabels[setting.key];
    if (!labelKo) continue;
    const expected = ["feeRate", "slippageRate", "spreadRate", "fundingRate"].includes(setting.key)
      ? expectedNumber(setting.valueKo)
      : null;
    knownDefaults.push({
      key: setting.key,
      labelKo,
      valueKo: expected === null ? setting.valueKo : toPercent(expected) ?? setting.valueKo,
      reasonKo: setting.reasonKo,
      status: "verified_default",
    });
  }

  const unresolvedRequirements = [...new Set([
    ...draft.unresolvedConstraintTerms,
    ...draft.unresolvedCostTerms,
    ...draft.unresolvedBudgetTerms,
    ...draft.unresolvedPeriodTerms,
  ])];
  const settingsSnapshot: SearchSettingsSnapshot = {
    symbols: [...job.symbols],
    timeframe: job.timeframe,
    evaluationWindows: normalizedWindows,
    passThresholds: executionProfile.passPolicy.thresholds,
    costs: executionProfile.baseCostConfig,
    candidateBudget: plan.candidateBudget,
    maxExperiments: plan.maxExperiments,
    maxRuntimeMs: plan.maxRuntimeMs,
    spaces: plan.spaces.map((space) => space.id),
    leverageMode: plan.leverageMode,
    leverageMin: plan.leverageMin ?? null,
    leverageMax: plan.leverageMax ?? null,
    leverageFixed: plan.leverageFixed ?? null,
    ...(sourceSnapshot.length > 0 ? { settingSourceSnapshot: sourceSnapshot } : {}),
  };
  return {
    version: 2,
    objectiveHash: sha256(objective),
    effectiveSettingsHash: sha256(stableSerialize(settingsSnapshot)),
    status: "partial",
    explicitRequirements,
    knownDefaults,
    unresolvedRequirements,
    ...(sourceSnapshot.length > 0 ? { settingSourceSnapshot: sourceSnapshot.map((item) => ({ ...item })) } : {}),
    ...(settingSources.length > 0 ? { settingSources } : {}),
    otherSettingsSource: "not_recorded",
  };
}

/** Recompute the provenance binding before report projection; mismatches fail closed. */
export function isSearchObjectiveProvenanceCurrent(input: {
  provenance: SearchObjectiveSettingProvenance | null | undefined;
  objective: string | null | undefined;
  job: {
    symbols: string[];
    timeframe: string;
    evaluationWindows?: readonly EvaluationWindowInput[];
  };
  plan: StrategySearchPlan | null;
  executionProfile: StrategySearchExecutionProfile | null;
}): boolean {
  const { provenance, job, plan, executionProfile } = input;
  if (!provenance || !plan || !executionProfile || provenance.version !== 2 || !job.evaluationWindows?.length) return false;
  const expected = buildSearchObjectiveSettingProvenance({
    objective: input.objective,
    job,
    plan,
    executionProfile,
  });
  return expected !== null && stableSerialize(expected) === stableSerialize(provenance);
}
