/**
 * Versioned Strategy Search campaign plan (multi-space progression).
 * Sidecar: <root>/jobs/<jobId>.plan.json — additive; legacy jobs have no plan.
 */

import fs from "node:fs";
import path from "node:path";
import {
  StrategySearchPersistenceError,
  type StrategySearchStoreOptions,
} from "./jobStore";
import { assertStrategySearchJobId } from "./searchId";
import { strategySearchRoot } from "../storage/runtimePaths";
import type { SearchDepthProfileId, QualificationProfileId } from "./operatorProfiles";
import type { SearchSpaceMutationRecord } from "./searchSpaceMutation";
import type { StrategySearchParameterRange } from "./types";
import {
  normalizePatternCombinationSpec,
  type PatternCombinationSpec,
} from "./patternCombination";
import { MAX_RESEARCH_EXPERIMENTS } from "../researchExecutionBudget";
import type { PaperResearchBasisSnapshot } from "./paperResearchBasis";
import type { BacktestResearchBasisSnapshot } from "./backtestResearchBasis";
import type { StrategyResearchBasisSnapshot } from "./strategyResearchBasis";

export const STRATEGY_SEARCH_PLAN_VERSION = 1 as const;

/** Store only an explicit, bounded user objective; omit credential-like text. */
export function normalizeResearchObjectiveKo(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const objective = value.replace(/[\u0000-\u001f\u007f]/g, " ").replace(/\s+/g, " ").trim();
  if (!objective || objective.length > 1000) return null;
  if (/(?:api[_ -]?key|client[_ -]?secret|password|access[_ -]?token|refresh[_ -]?token)\s*[:=]\s*\S+/i.test(objective)) return null;
  if (/\bbearer\s+[A-Za-z0-9._~+/-]{12,}/i.test(objective)) return null;
  return objective;
}

/** Hard ceiling on unique evaluations even in deadline (maxRuntimeMs) mode. */
export const SAFETY_BUDGET_CEILING = MAX_RESEARCH_EXPERIMENTS;

/** Operator-facing / API completion reasons (additive). */
export type StrategySearchCompletionReason =
  | "QUALIFIED_TARGET_REACHED"
  | "MAX_CANDIDATE_BUDGET"
  | "MAX_RUNTIME"
  | "DEADLINE_REACHED"
  | "HARD_SAFETY_LIMIT"
  | "SEARCH_SPACE_EXHAUSTED"
  | "USER_CANCELLED"
  | "FATAL_ERROR"
  | "MAX_ITERATIONS"
  | "PAUSED"
  | "CONFIGURATION_INVALID"
  | "DATA_UNAVAILABLE"
  | "INPUT_DATA_CHANGED"
  | "INPUT_DATA_UNVERIFIED"
  | "RECOVERY_FAILED"
  | "RESOURCE_SAFETY_LIMIT"
  | "USER_STOPPED"
  | "ENGINE_ERROR"
  | null;

export type StrategyPromotionStatus =
  | "pending"
  | "promoted"
  | "duplicate"
  | "failed"
  | "skipped";

export interface StrategySearchPlanSpaceState {
  id: string;
  labelKo: string;
  status: "pending" | "active" | "exhausted" | "completed" | "failed" | "skipped";
  uniqueEvaluated: number;
  /** Additive: candidates allocated to this family from remaining global budget. */
  budgetAllocated?: number;
  /** Additive: unique candidates spent while this family was active. */
  budgetSpent?: number;
}

export interface StrategySearchPromotionRecord {
  paramsHash: string;
  iteration: number;
  status: StrategyPromotionStatus;
  strategyId: string | null;
  strategyName: string | null;
  error: string | null;
  updatedAt: string;
}

/** Additive, non-executable hypothesis context attached to a Search plan. */
export interface StrategySearchResearchHypothesis {
  titleKo: string;
  hypothesisKo: string;
  rationaleKo: string;
  testablePredictionKo: string;
  falsificationCriteriaKo: string;
  assumptionsKo: string[];
  /** Optional when no selected Search family faithfully operationalizes the idea. */
  patternSpaceId?: string;
  /** Server-authored generation provenance; absent on legacy/unknown records. */
  origin?: "provider_model" | "local_fallback";
  status: "untested";
}

export interface SearchObjectiveSettingProvenance {
  version: 2;
  objectiveHash: string;
  effectiveSettingsHash: string;
  status: "partial";
  explicitRequirements: Array<{
    key: string;
    labelKo: string;
    requestedValueKo: string;
    appliedValueKo: string | null;
    status: "applied" | "not_applied";
  }>;
  knownDefaults: Array<{
    key: string;
    labelKo: string;
    valueKo: string;
    reasonKo: string;
    status: "verified_default";
  }>;
  unresolvedRequirements: string[];
  /** Source assertions captured in the approved AI plan; absent for manual/legacy creates. */
  settingSourceSnapshot?: SearchSettingSourceSnapshot[];
  /** Recomputed against effective persisted settings before customer projection. */
  settingSources?: VerifiedSearchSettingSource[];
  /** Other settings may be configured manually or by legacy paths; source is not persisted. */
  otherSettingsSource: "not_recorded";
}

export interface SearchSettingSourceSnapshot {
  key: string;
  value: string;
  reasonKo: string;
  source: "automatic" | "evidence" | "schema" | "context";
  /** Canonical IDs for settings such as Search pattern families. */
  identifiers?: string[];
}

export interface VerifiedSearchSettingSource {
  key: string;
  valueKo: string;
  reasonKo: string;
  origin: "user_requirement" | "verified_default" | "inherited_context" | "planner_assumption" | "supporting_evidence" | "unknown";
  status: "applied" | "mismatch" | "unverifiable";
}

export function normalizeSearchResearchHypotheses(
  raw: unknown,
  allowedSpaceIds: readonly string[],
): StrategySearchResearchHypothesis[] | undefined {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > 3) return undefined;
  const allowed = new Set(allowedSpaceIds);
  const seenSpaceIds = new Set<string>();
  const output: StrategySearchResearchHypothesis[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object" || Array.isArray(item)) return undefined;
    const value = item as Record<string, unknown>;
    const patternSpaceId = value.patternSpaceId === undefined
      ? undefined
      : typeof value.patternSpaceId === "string"
        ? value.patternSpaceId.trim()
        : "";
    if (
      patternSpaceId !== undefined &&
      (!patternSpaceId || !allowed.has(patternSpaceId) || seenSpaceIds.has(patternSpaceId))
    ) return undefined;
    if (patternSpaceId) seenSpaceIds.add(patternSpaceId);
    if (value.origin !== undefined && value.origin !== "provider_model" && value.origin !== "local_fallback") {
      return undefined;
    }
    const bounded = (field: unknown, maxLength: number): string | null => {
      const normalized = normalizeResearchObjectiveKo(field);
      return normalized && normalized.length <= maxLength ? normalized : null;
    };
    const titleKo = bounded(value.titleKo, 100);
    const hypothesisKo = bounded(value.hypothesisKo, 500);
    const rationaleKo = bounded(value.rationaleKo, 400);
    const testablePredictionKo = bounded(value.testablePredictionKo, 400);
    const falsificationCriteriaKo = bounded(value.falsificationCriteriaKo, 400);
    if (!titleKo || !hypothesisKo || !rationaleKo || !testablePredictionKo || !falsificationCriteriaKo) {
      return undefined;
    }
    const rawAssumptions = Array.isArray(value.assumptionsKo) ? value.assumptionsKo : [];
    if (rawAssumptions.length > 3) return undefined;
    const assumptionsKo: string[] = [];
    for (const assumption of rawAssumptions) {
      const normalized = bounded(assumption, 240);
      if (!normalized) return undefined;
      assumptionsKo.push(normalized);
    }
    output.push({
      titleKo,
      hypothesisKo,
      rationaleKo,
      testablePredictionKo,
      falsificationCriteriaKo,
      assumptionsKo,
      ...(patternSpaceId ? { patternSpaceId } : {}),
      ...(value.origin ? { origin: value.origin } : {}),
      status: "untested",
    });
  }
  return output;
}

export interface StrategySearchPlan {
  version: typeof STRATEGY_SEARCH_PLAN_VERSION;
  searchName: string;
  /** Explicit owner-provided research objective; absent on manual/legacy plans. */
  researchObjectiveKo?: string | null;
  /** Additive, objective-bound source record; absent on historical plans. */
  settingProvenance?: SearchObjectiveSettingProvenance | null;
  /** Server-authored setting origins carried by the approved AI Search command. */
  settingSourceSnapshot?: SearchSettingSourceSnapshot[];
  /** Owner-verified Paper source context for an explicitly linked follow-up. */
  paperResearchBasis?: PaperResearchBasisSnapshot | null;
  /** Owner-verified immutable Backtest evidence for an explicitly linked follow-up. */
  backtestResearchBasis?: BacktestResearchBasisSnapshot | null;
  /** Owner-verified canonical strategy identity for a strategy-sourced follow-up. */
  strategyResearchBasis?: StrategyResearchBasisSnapshot | null;
  /** Optional AI proposals, linked only to validated Search families and never marked tested. */
  researchHypotheses?: StrategySearchResearchHypothesis[];
  depthProfile: SearchDepthProfileId;
  qualificationProfile: QualificationProfileId;
  qualifiedTarget: number;
  /**
   * When false (default), reaching qualifiedTarget is a soft milestone —
   * research continues until maxRuntimeMs / budget / cancel / failure.
   * When true, campaign stops at QUALIFIED_TARGET_REACHED (explicit hard stop).
   */
  stopWhenQualifiedTarget: boolean;
  candidateBudget: number;
  /** Hard total evaluated-candidate cap; absent on legacy plans uses the system ceiling. */
  maxExperiments?: number | null;
  /**
   * Operator-configured soft budget at job creation (before deadline replenish).
   * Distinct from runtime `candidateBudget` which may grow via replenishDeadlineBudget.
   */
  initialCandidateBudget?: number;
  /** Per-stage batch size from depth profile. */
  stageBatchSize: number;
  /**
   * Automatic symbol selection evidence (additive; null/omitted for manual/legacy).
   */
  symbolSelection?: {
    mode: "recommended" | "manual";
    selectedSymbol: string;
    reasonKo: string;
    liquidityStatus: string;
    volatilityStatus: string;
    dataAvailability: string;
    excludedAlternatives: Array<{ symbol: string; reasonKo: string }>;
  } | null;
  maxRuntimeMs: number | null;
  /** Absolute ms timestamp when campaign started (first start). */
  campaignStartedAtMs: number | null;
  /** When set, campaign is currently paused (wall clock excluded from deadline). */
  pausedAtMs: number | null;
  /** Cumulative paused wall-clock ms across pause/resume cycles. */
  accumulatedPauseMs: number;
  /** When set, execution is stopped because its worker/process disappeared. */
  interruptedAtMs: number | null;
  /** Cumulative process-interruption wall-clock ms excluded from active runtime. */
  accumulatedInterruptionMs: number;
  /** Last resume timestamp (null until first resume). */
  resumedAtMs: number | null;
  /** Expected absolute completion after latest resume (null when unknown/legacy). */
  expectedCompletionAtMs: number | null;
  currentSpaceIndex: number;
  spaces: StrategySearchPlanSpaceState[];
  /** Global hashes already evaluated across spaces. */
  globalSeenHashes: string[];
  qualifiedHashes: string[];
  uniqueEvaluatedCount: number;
  duplicateSkippedCount: number;
  exhaustedSpaceCount: number;
  candidateBudgetUsed: number;
  elapsedMs: number;
  completionReason: StrategySearchCompletionReason;
  promotions: StrategySearchPromotionRecord[];
  /** Optional min score gate applied after Final PASS (operator). */
  minScore: number | null;
  /**
   * Working parameter ranges after weakness-driven mutation.
   * When set, candidate generation uses these instead of rangesForSpace.
   */
  mutatedParameterRanges: StrategySearchParameterRange[] | null;
  /** Last applied search-space mutation record (audit). */
  lastMutation: SearchSpaceMutationRecord | null;
  /**
   * Error-rate monitoring (Advanced Settings). Fractions in [0, 1].
   * Auto-pause only when evaluated > 0 and rate exceeds threshold.
   */
  errorWarningRate?: number | null;
  errorAutoPauseRate?: number | null;
  /** Block regenerating the same invalid failure fingerprint after N hits. */
  repeatedSignatureThreshold?: number | null;
  /** Operator leverage policy snapshot (additive). */
  leverageMode?: "automatic" | "fixed" | "range" | "disabled" | null;
  leverageMin?: number | null;
  leverageMax?: number | null;
  leverageFixed?: number | null;
  adaptiveLeverageEnabled?: boolean | null;
  /** Pattern family selection mode snapshot. */
  patternSelectionMode?: "automatic" | "manual" | null;
  /** Pattern Search operator configuration snapshot (immutable at create). */
  patternConfigLevel?: "automatic" | "basic" | "expert" | null;
  patternDirection?: "both" | "long" | "short" | null;
  patternRetestMode?: "required" | "optional" | "disabled" | null;
  patternConfirmStrength?: "standard" | "strict" | null;
  patternConfirmClose?: "required" | "disabled" | null;
  patternConfirmationMode?:
    | "none"
    | "single_close"
    | "consecutive_closes"
    | "threshold_count"
    | null;
  patternConfirmationCandleCount?: number | null;
  patternConfirmationWindow?: number | null;
  patternExpiryBars?: number | null;
  patternRiskStyle?: "conservative" | "balanced" | "aggressive" | null;
  patternStrength?: "loose" | "standard" | "strict" | null;
  patternSrSensitivity?: "tight" | "standard" | "loose" | null;
  /** Multi-pattern combination snapshot (additive). */
  patternCombinationTemplate?: string | null;
  patternCombinationOperator?:
    | "and"
    | "or"
    | "sequence"
    | "weighted_score"
    | "priority"
    | null;
  patternCombinationInvalidationMode?: "any" | "all" | "majority" | null;
  patternCombinationFailurePolicy?: "any" | "all" | "majority" | null;
  patternCombinationWeightedThreshold?: number | null;
  patternCombinationFamilies?: string[] | null;
  /** Canonical immutable block-level configuration snapshot. */
  patternCombinationSpec?: PatternCombinationSpec | null;
}

function defaultRoot(): string {
  return strategySearchRoot();
}

function resolveRoot(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? defaultRoot());
}

function planPath(root: string, jobId: string): string {
  assertStrategySearchJobId(jobId);
  return path.join(root, "jobs", `${jobId}.plan.json`);
}

function writeJsonAtomic(targetPath: string, value: unknown): void {
  const dir = path.dirname(targetPath);
  fs.mkdirSync(dir, { recursive: true });
  const tmp = `${targetPath}.tmp`;
  const payload = JSON.stringify(value, null, 2);
  const fd = fs.openSync(tmp, "w");
  try {
    fs.writeFileSync(fd, payload, "utf8");
    fs.fsyncSync(fd);
  } finally {
    fs.closeSync(fd);
  }
  fs.renameSync(tmp, targetPath);
}

export function createEmptySearchPlan(input: {
  searchName: string;
  researchObjectiveKo?: string | null;
  settingSourceSnapshot?: SearchSettingSourceSnapshot[];
  researchHypotheses?: unknown;
  paperResearchBasis?: PaperResearchBasisSnapshot | null;
  backtestResearchBasis?: BacktestResearchBasisSnapshot | null;
  strategyResearchBasis?: StrategyResearchBasisSnapshot | null;
  depthProfile: SearchDepthProfileId;
  qualificationProfile: QualificationProfileId;
  qualifiedTarget: number;
  candidateBudget: number;
  maxExperiments?: number | null;
  stageBatchSize: number;
  maxRuntimeMs: number | null;
  spaces: Array<{ id: string; labelKo: string }>;
  minScore?: number | null;
  /** Default false: run until deadline/budget, not first PASS. */
  stopWhenQualifiedTarget?: boolean;
  symbolSelection?: StrategySearchPlan["symbolSelection"];
  errorWarningRate?: number | null;
  errorAutoPauseRate?: number | null;
  repeatedSignatureThreshold?: number | null;
  leverageMode?: StrategySearchPlan["leverageMode"];
  leverageMin?: number | null;
  leverageMax?: number | null;
  leverageFixed?: number | null;
  adaptiveLeverageEnabled?: boolean | null;
  patternSelectionMode?: StrategySearchPlan["patternSelectionMode"];
  patternConfigLevel?: StrategySearchPlan["patternConfigLevel"];
  patternDirection?: StrategySearchPlan["patternDirection"];
  patternRetestMode?: StrategySearchPlan["patternRetestMode"];
  patternConfirmStrength?: StrategySearchPlan["patternConfirmStrength"];
  patternConfirmClose?: StrategySearchPlan["patternConfirmClose"];
  patternConfirmationMode?: StrategySearchPlan["patternConfirmationMode"];
  patternConfirmationCandleCount?: StrategySearchPlan["patternConfirmationCandleCount"];
  patternConfirmationWindow?: StrategySearchPlan["patternConfirmationWindow"];
  patternExpiryBars?: StrategySearchPlan["patternExpiryBars"];
  patternRiskStyle?: StrategySearchPlan["patternRiskStyle"];
  patternStrength?: StrategySearchPlan["patternStrength"];
  patternSrSensitivity?: StrategySearchPlan["patternSrSensitivity"];
  patternCombinationTemplate?: StrategySearchPlan["patternCombinationTemplate"];
  patternCombinationOperator?: StrategySearchPlan["patternCombinationOperator"];
  patternCombinationInvalidationMode?: StrategySearchPlan["patternCombinationInvalidationMode"];
  patternCombinationFailurePolicy?: StrategySearchPlan["patternCombinationFailurePolicy"];
  patternCombinationWeightedThreshold?: StrategySearchPlan["patternCombinationWeightedThreshold"];
  patternCombinationFamilies?: StrategySearchPlan["patternCombinationFamilies"];
  patternCombinationSpec?: PatternCombinationSpec | null;
}): StrategySearchPlan {
  const combinationSpec = normalizePatternCombinationSpec(
    input.patternCombinationSpec,
  );
  const maxExperiments =
    Number.isInteger(input.maxExperiments) && (input.maxExperiments ?? 0) > 0
      ? Math.min(Math.trunc(input.maxExperiments!), SAFETY_BUDGET_CEILING)
      : SAFETY_BUDGET_CEILING;
  const initialCandidateBudget = Math.min(
    Math.max(1, Math.trunc(input.candidateBudget)),
    maxExperiments,
  );
  const researchHypotheses = normalizeSearchResearchHypotheses(
    input.researchHypotheses,
    input.spaces.map((space) => space.id),
  );
  return {
    version: STRATEGY_SEARCH_PLAN_VERSION,
    searchName: input.searchName,
    ...(normalizeResearchObjectiveKo(input.researchObjectiveKo)
      ? { researchObjectiveKo: normalizeResearchObjectiveKo(input.researchObjectiveKo) }
      : {}),
    ...(input.settingSourceSnapshot?.length
      ? { settingSourceSnapshot: input.settingSourceSnapshot.map((item) => ({ ...item })) }
      : {}),
    ...(researchHypotheses ? { researchHypotheses } : {}),
    ...(input.paperResearchBasis ? { paperResearchBasis: input.paperResearchBasis } : {}),
    ...(input.backtestResearchBasis ? { backtestResearchBasis: input.backtestResearchBasis } : {}),
    ...(input.strategyResearchBasis ? { strategyResearchBasis: input.strategyResearchBasis } : {}),
    depthProfile: input.depthProfile,
    qualificationProfile: input.qualificationProfile,
    qualifiedTarget: Math.max(1, Math.trunc(input.qualifiedTarget)),
    stopWhenQualifiedTarget: input.stopWhenQualifiedTarget === true,
    candidateBudget: initialCandidateBudget,
    maxExperiments,
    initialCandidateBudget,
    stageBatchSize: Math.max(1, Math.trunc(input.stageBatchSize)),
    maxRuntimeMs: input.maxRuntimeMs,
    symbolSelection: input.symbolSelection ?? null,
    errorWarningRate: input.errorWarningRate ?? 0.35,
    errorAutoPauseRate: input.errorAutoPauseRate ?? 0.55,
    repeatedSignatureThreshold: input.repeatedSignatureThreshold ?? 25,
    leverageMode: input.leverageMode ?? null,
    leverageMin: input.leverageMin ?? null,
    leverageMax: input.leverageMax ?? null,
    leverageFixed: input.leverageFixed ?? null,
    adaptiveLeverageEnabled: input.adaptiveLeverageEnabled ?? null,
    patternSelectionMode: input.patternSelectionMode ?? null,
    patternConfigLevel: input.patternConfigLevel ?? "automatic",
    patternDirection: input.patternDirection ?? null,
    patternRetestMode: input.patternRetestMode ?? null,
    patternConfirmStrength: input.patternConfirmStrength ?? null,
    patternConfirmClose: input.patternConfirmClose ?? null,
    patternConfirmationMode: input.patternConfirmationMode ?? null,
    patternConfirmationCandleCount:
      input.patternConfirmationCandleCount ?? null,
    patternConfirmationWindow: input.patternConfirmationWindow ?? null,
    patternExpiryBars: input.patternExpiryBars ?? null,
    patternRiskStyle: input.patternRiskStyle ?? null,
    patternStrength: input.patternStrength ?? null,
    patternSrSensitivity: input.patternSrSensitivity ?? null,
    patternCombinationTemplate: input.patternCombinationTemplate ?? null,
    patternCombinationOperator: input.patternCombinationOperator ?? null,
    patternCombinationInvalidationMode:
      input.patternCombinationInvalidationMode ?? null,
    patternCombinationFailurePolicy:
      input.patternCombinationFailurePolicy ??
      combinationSpec?.failurePolicy ??
      null,
    patternCombinationWeightedThreshold:
      input.patternCombinationWeightedThreshold ??
      combinationSpec?.weightedThreshold ??
      null,
    patternCombinationFamilies: input.patternCombinationFamilies
      ? [...input.patternCombinationFamilies]
      : null,
    patternCombinationSpec: combinationSpec,
    campaignStartedAtMs: null,
    pausedAtMs: null,
    accumulatedPauseMs: 0,
    interruptedAtMs: null,
    accumulatedInterruptionMs: 0,
    resumedAtMs: null,
    expectedCompletionAtMs: null,
    currentSpaceIndex: 0,
    spaces: input.spaces.map((s, i) => ({
      id: s.id,
      labelKo: s.labelKo,
      status: i === 0 ? "active" : "pending",
      uniqueEvaluated: 0,
    })),
    globalSeenHashes: [],
    qualifiedHashes: [],
    uniqueEvaluatedCount: 0,
    duplicateSkippedCount: 0,
    exhaustedSpaceCount: 0,
    candidateBudgetUsed: 0,
    elapsedMs: 0,
    completionReason: null,
    promotions: [],
    minScore: input.minScore ?? null,
    mutatedParameterRanges: null,
    lastMutation: null,
  };
}

function normalizePlanSnapshot(plan: StrategySearchPlan): StrategySearchPlan {
  const cloned = JSON.parse(JSON.stringify(plan)) as StrategySearchPlan;
  const researchHypotheses = normalizeSearchResearchHypotheses(
    cloned.researchHypotheses,
    cloned.spaces.map((space) => space.id),
  );
  return {
    ...cloned,
    ...(researchHypotheses ? { researchHypotheses } : {}),
    spaces: cloned.spaces.map((space) => ({ ...space })),
    globalSeenHashes: [...cloned.globalSeenHashes],
    qualifiedHashes: [...cloned.qualifiedHashes],
    promotions: cloned.promotions.map((promotion) => ({ ...promotion })),
    symbolSelection: cloned.symbolSelection
      ? {
          ...cloned.symbolSelection,
          excludedAlternatives: cloned.symbolSelection.excludedAlternatives.map(
            (item) => ({ ...item }),
          ),
        }
      : null,
    mutatedParameterRanges: cloned.mutatedParameterRanges
      ? cloned.mutatedParameterRanges.map((range) => ({
          ...range,
          enumValues: range.enumValues ? [...range.enumValues] : undefined,
        }))
      : null,
    patternCombinationFamilies: cloned.patternCombinationFamilies
      ? [...cloned.patternCombinationFamilies]
      : null,
    patternCombinationSpec: normalizePatternCombinationSpec(
      cloned.patternCombinationSpec,
    ),
  };
}

export function saveSearchPlan(
  jobId: string,
  plan: StrategySearchPlan,
  options?: StrategySearchStoreOptions,
): StrategySearchPlan {
  const root = resolveRoot(options);
  const target = planPath(root, jobId);
  if (plan.version !== STRATEGY_SEARCH_PLAN_VERSION) {
    throw new StrategySearchPersistenceError(
      "CORRUPTED",
      `unsupported strategy-search plan version: ${String((plan as { version?: unknown }).version)}`,
      target,
    );
  }
  if (fs.existsSync(target)) {
    let existing: unknown;
    try {
      existing = JSON.parse(fs.readFileSync(target, "utf8"));
    } catch {
      throw new StrategySearchPersistenceError(
        "CORRUPTED",
        "refusing to overwrite an unreadable strategy-search plan",
        target,
      );
    }
    if (
      !existing || typeof existing !== "object" || Array.isArray(existing) ||
      (existing as { version?: unknown }).version !== STRATEGY_SEARCH_PLAN_VERSION
    ) {
      throw new StrategySearchPersistenceError(
        "CORRUPTED",
        `refusing to overwrite unsupported strategy-search plan version: ${String(
          existing && typeof existing === "object" ? (existing as { version?: unknown }).version : undefined,
        )}`,
        target,
      );
    }
  }
  const snapshot = normalizePlanSnapshot(plan);
  writeJsonAtomic(target, snapshot);
  return normalizePlanSnapshot(snapshot);
}

export function getSearchPlan(
  jobId: string,
  options?: StrategySearchStoreOptions,
): StrategySearchPlan | null {
  const root = resolveRoot(options);
  const fp = planPath(root, jobId);
  if (!fs.existsSync(fp)) return null;
  try {
    const parsed = JSON.parse(fs.readFileSync(fp, "utf8")) as StrategySearchPlan;
    if (!parsed || parsed.version !== STRATEGY_SEARCH_PLAN_VERSION) return null;
    if (!Array.isArray(parsed.spaces)) return null;
    return normalizePlanSnapshot({
      ...parsed,
      stopWhenQualifiedTarget: parsed.stopWhenQualifiedTarget === true,
      mutatedParameterRanges: parsed.mutatedParameterRanges ?? null,
      lastMutation: parsed.lastMutation ?? null,
      pausedAtMs: parsed.pausedAtMs ?? null,
      accumulatedPauseMs:
        typeof parsed.accumulatedPauseMs === "number" &&
        Number.isFinite(parsed.accumulatedPauseMs)
          ? Math.max(0, parsed.accumulatedPauseMs)
          : 0,
      interruptedAtMs:
        typeof parsed.interruptedAtMs === "number" &&
        Number.isFinite(parsed.interruptedAtMs)
          ? parsed.interruptedAtMs
          : null,
      accumulatedInterruptionMs:
        typeof parsed.accumulatedInterruptionMs === "number" &&
        Number.isFinite(parsed.accumulatedInterruptionMs)
          ? Math.max(0, parsed.accumulatedInterruptionMs)
          : 0,
      resumedAtMs: parsed.resumedAtMs ?? null,
      expectedCompletionAtMs: parsed.expectedCompletionAtMs ?? null,
      patternCombinationSpec: normalizePatternCombinationSpec(
        parsed.patternCombinationSpec,
      ),
    });
  } catch {
    return null;
  }
}

/** Active (non-paused) elapsed ms for deadline accounting. */
export function activeElapsedMs(
  plan: StrategySearchPlan,
  now = Date.now(),
): number {
  if (plan.campaignStartedAtMs == null) {
    return Math.max(0, plan.elapsedMs ?? 0);
  }
  const openPause =
    plan.pausedAtMs != null ? Math.max(0, now - plan.pausedAtMs) : 0;
  const openInterruption =
    plan.interruptedAtMs != null
      ? Math.max(0, now - plan.interruptedAtMs)
      : 0;
  return Math.max(
    0,
    now -
      plan.campaignStartedAtMs -
      (plan.accumulatedPauseMs ?? 0) -
      openPause -
      (plan.accumulatedInterruptionMs ?? 0) -
      openInterruption,
  );
}

/** Deterministic deadline timestamp from active elapsed (excludes pause wall time). */
export function computeExpectedCompletionAtMs(
  plan: StrategySearchPlan,
  now = Date.now(),
): number | null {
  if (
    plan.maxRuntimeMs == null ||
    plan.campaignStartedAtMs == null ||
    plan.interruptedAtMs != null
  ) {
    return null;
  }
  const active = activeElapsedMs(plan, now);
  return now + Math.max(0, plan.maxRuntimeMs - active);
}

/** Sync elapsed + expected completion onto a plan snapshot (for persistence). */
export function syncPlanTimingFields(
  plan: StrategySearchPlan,
  now = Date.now(),
): StrategySearchPlan {
  if (plan.campaignStartedAtMs == null) {
    return plan;
  }
  const elapsedMs = activeElapsedMs(plan, now);
  return {
    ...plan,
    elapsedMs,
    expectedCompletionAtMs: computeExpectedCompletionAtMs(
      { ...plan, elapsedMs },
      now,
    ),
  };
}

export function markPlanPaused(
  plan: StrategySearchPlan,
  now = Date.now(),
): StrategySearchPlan {
  if (plan.pausedAtMs != null) return plan;
  return syncPlanTimingFields(
    {
      ...plan,
      pausedAtMs: now,
    },
    now,
  );
}

export function markPlanResumed(
  plan: StrategySearchPlan,
  now = Date.now(),
): StrategySearchPlan {
  let accumulatedPauseMs = plan.accumulatedPauseMs ?? 0;
  if (plan.pausedAtMs != null) {
    accumulatedPauseMs += Math.max(0, now - plan.pausedAtMs);
  } else if (plan.campaignStartedAtMs != null) {
    // Legacy paused jobs lack pausedAtMs — preserve known active elapsed and
    // absorb the unaccounted wall-clock gap into pause accumulation.
    const knownActive = Math.max(0, plan.elapsedMs ?? 0);
    const wall = Math.max(0, now - plan.campaignStartedAtMs);
    accumulatedPauseMs = Math.max(accumulatedPauseMs, wall - knownActive);
  }
  return syncPlanTimingFields(
    {
      ...plan,
      pausedAtMs: null,
      accumulatedPauseMs,
      resumedAtMs: now,
    },
    now,
  );
}

/** Freeze active runtime at a proven process-loss boundary. */
export function markPlanInterrupted(
  plan: StrategySearchPlan,
  interruptionStartedAtMs: number,
  now = Date.now(),
): StrategySearchPlan {
  if (plan.interruptedAtMs != null) return plan;
  const campaignStart = plan.campaignStartedAtMs;
  const boundedStart = Math.min(
    now,
    Math.max(campaignStart ?? interruptionStartedAtMs, interruptionStartedAtMs),
  );
  const interrupted = {
    ...plan,
    interruptedAtMs: boundedStart,
  };
  return {
    ...interrupted,
    elapsedMs: activeElapsedMs(interrupted, now),
    expectedCompletionAtMs: null,
  };
}

/** Close a process-interruption interval without discarding consumed active time. */
export function markPlanInterruptionResumed(
  plan: StrategySearchPlan,
  now = Date.now(),
): StrategySearchPlan {
  if (plan.interruptedAtMs == null) return plan;
  const accumulatedInterruptionMs =
    (plan.accumulatedInterruptionMs ?? 0) +
    Math.max(0, now - plan.interruptedAtMs);
  return syncPlanTimingFields(
    {
      ...plan,
      interruptedAtMs: null,
      accumulatedInterruptionMs,
      resumedAtMs: now,
    },
    now,
  );
}

/**
 * Deadline mode: when the soft candidate budget is exhausted but wall-clock
 * deadline remains, replenish another chunk so research can continue.
 * Returns null when the hard safety ceiling is hit.
 */
export function replenishDeadlineBudget(
  plan: StrategySearchPlan,
): StrategySearchPlan | null {
  const maxExperiments =
    Number.isInteger(plan.maxExperiments) && (plan.maxExperiments ?? 0) > 0
      ? Math.min(plan.maxExperiments!, SAFETY_BUDGET_CEILING)
      : SAFETY_BUDGET_CEILING;
  if (
    plan.uniqueEvaluatedCount >= maxExperiments ||
    plan.candidateBudget >= maxExperiments
  ) {
    return null;
  }
  const remainingFamilies = Math.max(
    1,
    plan.spaces.length - plan.currentSpaceIndex,
  );
  const chunk = Math.max(
    plan.stageBatchSize,
    plan.stageBatchSize * remainingFamilies,
  );
  const room = Math.max(0, maxExperiments - plan.candidateBudget);
  const add = Math.min(chunk, room);
  if (add <= 0) return null;

  const spaces = plan.spaces.map((s, i) => {
    if (i !== plan.currentSpaceIndex) return s;
    const allocated = s.budgetAllocated ?? s.budgetSpent ?? 0;
    return {
      ...s,
      budgetAllocated: allocated + add,
      status: "active" as const,
    };
  });

  return {
    ...plan,
    candidateBudget: plan.candidateBudget + add,
    spaces,
  };
}

export function markSpaceExhausted(
  plan: StrategySearchPlan,
): StrategySearchPlan {
  const spaces = plan.spaces.map((s, i) =>
    i === plan.currentSpaceIndex
      ? { ...s, status: "exhausted" as const }
      : s,
  );
  return {
    ...plan,
    spaces,
    exhaustedSpaceCount: spaces.filter((s) => s.status === "exhausted").length,
  };
}

/** Mark current family finished (budget used or completed) without combinatorial exhaustion. */
export function markSpaceCompleted(
  plan: StrategySearchPlan,
): StrategySearchPlan {
  const spaces = plan.spaces.map((s, i) =>
    i === plan.currentSpaceIndex
      ? { ...s, status: "completed" as const }
      : s,
  );
  return { ...plan, spaces };
}

/**
 * Allocate a fair share of remaining global budget to the active family.
 * Ensures one family cannot consume the entire campaign budget.
 * remainingFamilyBudget = ceil(remainingGlobal / remainingFamiliesIncludingCurrent)
 */
export function allocateCurrentFamilyBudget(
  plan: StrategySearchPlan,
): StrategySearchPlan {
  const remGlobal = Math.max(0, plan.candidateBudget - plan.candidateBudgetUsed);
  if (remGlobal <= 0) return plan;
  const remainingFamilyCount = Math.max(
    1,
    plan.spaces.length - plan.currentSpaceIndex,
  );
  const fairShare = Math.max(1, Math.ceil(remGlobal / remainingFamilyCount));
  const spaces = plan.spaces.map((s, i) => {
    if (i !== plan.currentSpaceIndex) return s;
    const alreadySpent = s.budgetSpent ?? s.uniqueEvaluated ?? 0;
    // Re-allocate only when entering a family or allocation missing.
    if (s.budgetAllocated != null && s.status === "active") {
      return s;
    }
    return {
      ...s,
      budgetAllocated: fairShare,
      budgetSpent: alreadySpent,
      status: "active" as const,
    };
  });
  return { ...plan, spaces };
}

export function familyBudgetRemaining(plan: StrategySearchPlan): number {
  const space = plan.spaces[plan.currentSpaceIndex];
  if (!space) return 0;
  const allocated = space.budgetAllocated ?? 0;
  const spent = space.budgetSpent ?? space.uniqueEvaluated ?? 0;
  if (allocated <= 0) {
    // Legacy plans without allocation: fall back to global remaining.
    return Math.max(0, plan.candidateBudget - plan.candidateBudgetUsed);
  }
  return Math.max(0, allocated - spent);
}

export function updateCurrentFamilySpent(
  plan: StrategySearchPlan,
  spentUnique: number,
): StrategySearchPlan {
  const spaces = plan.spaces.map((s, i) =>
    i === plan.currentSpaceIndex
      ? {
          ...s,
          uniqueEvaluated: Math.max(s.uniqueEvaluated, spentUnique),
          budgetSpent: Math.max(s.budgetSpent ?? 0, spentUnique),
        }
      : s,
  );
  return { ...plan, spaces };
}

export function advanceToNextSpace(
  plan: StrategySearchPlan,
): StrategySearchPlan {
  const nextIndex = plan.currentSpaceIndex + 1;
  if (nextIndex >= plan.spaces.length) {
    return {
      ...plan,
      completionReason: "SEARCH_SPACE_EXHAUSTED",
    };
  }
  const spaces = plan.spaces.map((s, i) => {
    if (i === plan.currentSpaceIndex) {
      if (s.status === "active") return { ...s, status: "exhausted" as const };
      return s; // keep exhausted/completed/failed
    }
    if (i === nextIndex) {
      return {
        ...s,
        status: "active" as const,
        budgetAllocated: undefined,
        budgetSpent: s.budgetSpent ?? 0,
      };
    }
    return s;
  });
  return {
    ...plan,
    currentSpaceIndex: nextIndex,
    spaces,
    exhaustedSpaceCount: spaces.filter((s) => s.status === "exhausted").length,
  };
}

export function mergeSeenHashes(
  plan: StrategySearchPlan,
  hashes: string[],
): StrategySearchPlan {
  const set = new Set(plan.globalSeenHashes);
  let added = 0;
  for (const h of hashes) {
    if (!h || h.startsWith("duplicate_exhausted_")) continue;
    if (!set.has(h)) {
      set.add(h);
      added += 1;
    }
  }
  return {
    ...plan,
    globalSeenHashes: [...set],
    uniqueEvaluatedCount: set.size,
    candidateBudgetUsed: set.size,
  };
}

/**
 * Reconcile a plan's experiment budget with durable runner/trial evidence
 * before resuming an interrupted batch. A process may exit after a trial and
 * checkpoint are persisted but before the orchestrator syncs the plan sidecar.
 */
export function reconcileSearchPlanBudgetFromPersistedEvidence(
  plan: StrategySearchPlan,
  input: {
    checkpointSeenHashes?: readonly string[];
    persistedTrials?: readonly {
      paramsHash?: string | null;
      searchSpaceId?: string | null;
    }[];
  },
): StrategySearchPlan {
  const trials = input.persistedTrials ?? [];
  let reconciled = mergeSeenHashes(plan, [
    ...(input.checkpointSeenHashes ?? []),
    ...trials.flatMap((trial) => trial.paramsHash ? [trial.paramsHash] : []),
  ]);

  const currentSpaceId = reconciled.spaces[reconciled.currentSpaceIndex]?.id;
  if (!currentSpaceId) return reconciled;

  const currentFamilyHashes = new Set(
    trials.flatMap((trial) =>
      trial.searchSpaceId === currentSpaceId && trial.paramsHash
        ? [trial.paramsHash]
        : [],
    ),
  );
  if (currentFamilyHashes.size > 0) {
    reconciled = updateCurrentFamilySpent(reconciled, currentFamilyHashes.size);
  }
  return reconciled;
}
