/**
 * Ordered event-sequence strategy representation (additive schema v2).
 * v1 definitions remain readable; this extends without destructive rewrite.
 */

import type { OrderBlockZoneBasis } from "../conditions/orderBlockZoneBasis";
import {
  NEW_STRATEGY_ENTRY_TRIGGER_DEFAULTS,
  entryTriggerToStepParams,
  validateEntryTriggerParams,
  type PatternEntryTrigger,
} from "./entryTrigger";

export const STRATEGY_EVENT_SEQUENCE_VERSION = 2 as const;

export type StrategyEventStepKind =
  | "pattern_creation"
  | "pattern_validity"
  | "revisit"
  | "penetration"
  | "confirmation"
  | "entry"
  | "stop_loss"
  | "take_profit"
  | "invalidation"
  | "max_hold_exit";

export type PatternFamily =
  | "order_block"
  | "fvg"
  | "trendline"
  | "support_resistance"
  | "supply_demand"
  | "indicator"
  | "volume";

export interface StrategyEventStep {
  kind: StrategyEventStepKind;
  labelKo: string;
  /** Machine-readable params; never natural-language-only. */
  params: Record<string, number | string | boolean | null>;
  patternFamily?: PatternFamily;
}

/** Additive multi-pattern block (optional sidecar on eventSequence). */
export type PatternBlockRole =
  | "trend_filter"
  | "entry_zone"
  | "confirmation"
  | "invalidation"
  | "stop_placement"
  | "take_profit"
  | "exit_filter";

export type LegacyPatternBlockRole =
  | "direction_filter"
  | "stop_reference"
  | "target_reference";

export type PatternCombinationOperator =
  | "and"
  | "or"
  | "sequence"
  | "weighted_score"
  | "priority";

export type PatternFailurePolicy = "any" | "all" | "majority";

export interface EventSequenceCombinationBlock {
  id: string;
  family: PatternFamily;
  role: PatternBlockRole;
  order: number;
  required: boolean;
  /** Positive finite score weight, capped during validation. */
  weight: number;
  /** Nonnegative integer used by the priority operator. */
  priority: number;
  params: Record<string, number | string | boolean | null>;
}

export interface EventSequenceCombination {
  version: 1;
  templateId: string;
  operator: PatternCombinationOperator;
  /** Canonical failure policy. */
  failurePolicy: PatternFailurePolicy;
  /**
   * Compat alias — must mirror failurePolicy. Includes majority so UI MAJORITY
   * is never silently rewritten to any.
   */
  invalidationMode: PatternFailurePolicy;
  weightedThreshold?: number;
  blocks: EventSequenceCombinationBlock[];
}

export function normalizePatternBlockRole(
  role: PatternBlockRole | LegacyPatternBlockRole | string,
): PatternBlockRole | null {
  if (role === "direction_filter") return "trend_filter";
  if (role === "stop_reference") return "stop_placement";
  if (role === "target_reference") return "take_profit";
  return role === "trend_filter" ||
    role === "entry_zone" ||
    role === "confirmation" ||
    role === "invalidation" ||
    role === "stop_placement" ||
    role === "take_profit" ||
    role === "exit_filter"
    ? role
    : null;
}

function isEventRoleFamilyAllowed(
  role: PatternBlockRole,
  family: PatternFamily,
): boolean {
  const nonStructural = family === "indicator" || family === "volume";
  if (!nonStructural) return true;
  return (
    role === "trend_filter" ||
    role === "confirmation" ||
    role === "exit_filter"
  );
}

export interface StrategyEventSequence {
  version: typeof STRATEGY_EVENT_SEQUENCE_VERSION;
  direction: "long" | "short" | "both";
  steps: StrategyEventStep[];
  /**
   * Optional multi-pattern combination. When absent, the sequence is a
   * legacy single-family walker (first pattern_creation step).
   */
  combination?: EventSequenceCombination | null;
}

const REQUIRED_ORDER: StrategyEventStepKind[] = [
  "pattern_creation",
  "revisit",
  "confirmation",
  "entry",
  "stop_loss",
  "take_profit",
];

function buildEntryStepParams(opts?: {
  legacyEntry?: boolean;
  penetrationPct?: number;
  entryTrigger?: Partial<PatternEntryTrigger> | null;
}): Record<string, number | string | boolean | null> {
  if (opts?.legacyEntry) {
    return { rule: "confirmation_close" };
  }
  // Only spread defined values — undefined entries must not overwrite defaults.
  const entryOverrides: Partial<PatternEntryTrigger> = opts?.entryTrigger
    ? (Object.fromEntries(
        Object.entries(opts.entryTrigger).filter(([, v]) => v !== undefined),
      ) as Partial<PatternEntryTrigger>)
    : {};
  return entryTriggerToStepParams({
    ...NEW_STRATEGY_ENTRY_TRIGGER_DEFAULTS,
    penetrationValue:
      entryOverrides.penetrationValue ??
      opts?.penetrationPct ??
      NEW_STRATEGY_ENTRY_TRIGGER_DEFAULTS.penetrationValue,
    ...entryOverrides,
  });
}

/** Shared commercial entry-trigger knobs accepted by every family builder. */
export type SharedEntryTriggerBuilderParams = {
  penetrationPct: number;
  touchBasis?: PatternEntryTrigger["touchBasis"];
  revalidateAtEntry?: boolean;
  maxBarsAfterTouch?: number;
  maxBarsAfterConfirmation?: number;
  entryExecution?: PatternEntryTrigger["entryExecution"];
  entryPriceTolerancePct?: number;
  entryTrigger?: Partial<PatternEntryTrigger> | null;
  legacyEntry?: boolean;
};

function entryTriggerParamsFromShared(
  params: SharedEntryTriggerBuilderParams,
): Record<string, number | string | boolean | null> {
  return buildEntryStepParams({
    legacyEntry: params.legacyEntry,
    penetrationPct: params.penetrationPct,
    entryTrigger: {
      touchBasis: params.touchBasis,
      revalidateAtEntry: params.revalidateAtEntry,
      maxBarsAfterTouch: params.maxBarsAfterTouch,
      maxBarsAfterConfirmation: params.maxBarsAfterConfirmation,
      entryExecution: params.entryExecution,
      entryPriceTolerancePct: params.entryPriceTolerancePct,
      penetrationValue: params.penetrationPct,
      ...params.entryTrigger,
    },
  });
}

export function validateEventSequence(
  seq: StrategyEventSequence,
): { ok: boolean; errors: string[] } {
  const errors: string[] = [];
  if (seq.version !== STRATEGY_EVENT_SEQUENCE_VERSION) {
    errors.push(`unsupported event-sequence version: ${seq.version}`);
  }
  if (!Array.isArray(seq.steps) || seq.steps.length === 0) {
    errors.push("event sequence requires at least one step");
    return { ok: false, errors };
  }
  const kinds = seq.steps.map((s) => s.kind);
  let cursor = 0;
  for (const required of REQUIRED_ORDER) {
    const idx = kinds.indexOf(required, cursor);
    if (idx < 0) {
      errors.push(`missing required step: ${required}`);
    } else if (idx < cursor) {
      errors.push(`invalid order for step: ${required}`);
    } else {
      cursor = idx;
    }
  }
  for (const step of seq.steps) {
    if (!step.labelKo?.trim()) errors.push(`step ${step.kind} missing labelKo`);
    if (!step.params || typeof step.params !== "object") {
      errors.push(`step ${step.kind} missing params object`);
      continue;
    }
    if (
      step.kind === "pattern_creation" &&
      step.patternFamily === "supply_demand" &&
      Object.prototype.hasOwnProperty.call(step.params, "kind") &&
      step.params.kind !== "supply" &&
      step.params.kind !== "demand"
    ) {
      errors.push("unsupported supply_demand kind: expected supply or demand");
    }
  }
  if (seq.combination != null) {
    const c = seq.combination;
    if (c.version !== 1) {
      errors.push(`unsupported combination version: ${String(c.version)}`);
    }
    if (!Array.isArray(c.blocks) || c.blocks.length < 1) {
      errors.push("combination requires at least one block");
    } else if (c.blocks.length > 4) {
      errors.push("combination supports at most four blocks");
    }
    if (
      c.operator !== "and" &&
      c.operator !== "or" &&
      c.operator !== "sequence" &&
      c.operator !== "weighted_score" &&
      c.operator !== "priority"
    ) {
      errors.push("combination operator invalid");
    }
    const failurePolicy =
      c.failurePolicy ?? c.invalidationMode ?? "any";
    if (
      failurePolicy !== "any" &&
      failurePolicy !== "all" &&
      failurePolicy !== "majority"
    ) {
      errors.push("combination failurePolicy invalid");
    }
    const fams = new Set<string>();
    const ids = new Set<string>();
    const orders = new Set<number>();
    let entryZones = 0;
    let totalWeight = 0;
    for (const b of c.blocks ?? []) {
      if (
        b.family === "supply_demand" &&
        Object.prototype.hasOwnProperty.call(b.params, "kind") &&
        b.params.kind !== "supply" &&
        b.params.kind !== "demand"
      ) {
        errors.push("unsupported supply_demand kind: expected supply or demand");
      }
      if (fams.has(b.family)) {
        errors.push(`duplicate combination family: ${b.family}`);
      }
      fams.add(b.family);
      if (!b.id?.trim() || ids.has(b.id)) {
        errors.push(`duplicate or missing combination block id: ${b.id}`);
      }
      ids.add(b.id);
      if (!Number.isInteger(b.order) || b.order < 0 || orders.has(b.order)) {
        errors.push(`invalid combination block order: ${b.order}`);
      }
      orders.add(b.order);
      const role = normalizePatternBlockRole(b.role);
      if (!role) errors.push(`invalid combination block role: ${String(b.role)}`);
      else if (!isEventRoleFamilyAllowed(role, b.family)) {
        errors.push(`role ${role} is not valid for family ${b.family}`);
      }
      if (role === "entry_zone") entryZones += 1;
      const weight = b.weight ?? 1;
      if (!Number.isFinite(weight) || weight <= 0 || weight > 100) {
        errors.push(`invalid combination block weight: ${weight}`);
      }
      totalWeight += Number.isFinite(weight) && weight > 0 ? weight : 0;
      const priority = b.priority ?? b.order;
      if (!Number.isInteger(priority) || priority < 0) {
        errors.push(`invalid combination block priority: ${priority}`);
      }
      if (b.required != null && typeof b.required !== "boolean") {
        errors.push(`invalid combination block required: ${b.id}`);
      }
    }
    if (entryZones !== 1) errors.push("combination requires exactly one entry_zone");
    if (c.operator === "sequence") {
      const sortedOrders = [...orders].sort((a, b) => a - b);
      if (sortedOrders.some((order, index) => order !== index)) {
        errors.push("sequence combination order must be contiguous from zero");
      }
    }
    if (
      c.operator === "weighted_score" &&
      (!Number.isFinite(c.weightedThreshold) ||
        (c.weightedThreshold ?? 0) <= 0 ||
        (c.weightedThreshold ?? 0) > totalWeight)
    ) {
      errors.push("weighted_score requires a threshold within total block weight");
    }
  }
  const entryStep = seq.steps.find((step) => step.kind === "entry");
  if (entryStep?.params && typeof entryStep.params === "object") {
    const triggerValidation = validateEntryTriggerParams(
      entryStep.params as Record<string, unknown>,
    );
    if (!triggerValidation.ok) {
      if (triggerValidation.code === "UNSUPPORTED_TRIGGER_MODE") {
        errors.push(
          `entry triggerMode unsupported: ${triggerValidation.triggerMode} (only PENETRATION is executable)`,
        );
      } else if (triggerValidation.code === "UNSUPPORTED_SCHEMA_VERSION") {
        errors.push(
          `entry trigger schema version unsupported: ${String(triggerValidation.schemaVersion)}`,
        );
      } else {
        errors.push(
          `entry trigger parameter invalid: ${triggerValidation.parameter ?? "unknown"}`,
        );
      }
    }
  }
  return { ok: errors.length === 0, errors };
}

export type EventSequenceConfirmationMode =
  | "none"
  | "single_close"
  | "consecutive_closes"
  | "threshold_count";

type ConfirmationBuildInput = {
  requireCloseInDirection?: boolean;
  confirmationMode?: EventSequenceConfirmationMode | string;
  confirmationCandleCount?: number;
  confirmationWindow?: number;
};

function buildConfirmationStepParams(
  params: ConfirmationBuildInput,
): Record<string, number | string | boolean | null> {
  const countRaw = Number(params.confirmationCandleCount ?? 1);
  const count = Number.isFinite(countRaw)
    ? Math.max(1, Math.min(8, Math.trunc(countRaw)))
    : 1;
  const windowRaw = Number(params.confirmationWindow ?? count);
  const window = Number.isFinite(windowRaw)
    ? Math.max(count, Math.min(24, Math.trunc(windowRaw)))
    : count;

  let mode = params.confirmationMode;
  if (
    mode !== "none" &&
    mode !== "single_close" &&
    mode !== "consecutive_closes" &&
    mode !== "threshold_count"
  ) {
    if (params.requireCloseInDirection === false) mode = "none";
    else if (count > 1) mode = "consecutive_closes";
    else mode = "single_close";
  }

  return {
    confirmationMode: mode,
    confirmationCandleCount: mode === "none" || mode === "single_close" ? 1 : count,
    confirmationWindow:
      mode === "none" || mode === "single_close" ? 1 : window,
    confirmationDirection: "trade_side",
    requireCloseInDirection: mode !== "none",
  };
}

/** Build a deterministic OB long sequence template from numeric params. */
export function buildOrderBlockLongSequence(params: {
  penetrationPct: number;
  stopAtrMult: number;
  tpAtrMult: number;
  maxHoldBars: number;
  zoneLookback: number;
  direction?: "long" | "short" | "both";
  requireTouch?: boolean;
  requireCloseInDirection?: boolean;
  confirmationMode?: EventSequenceConfirmationMode | string;
  confirmationCandleCount?: number;
  confirmationWindow?: number;
  invalidationMode?: "close_beyond_zone" | "none";
  bodyOnly?: boolean;
  minImpulseAtrMult?: number;
  minImpulsePct?: number;
  minVolumeMult?: number;
  mitigationPct?: number;
  firstTouchOnly?: boolean;
  retestAllowed?: boolean;
  entryInsideBlock?: boolean;
  invalidateOnCloseBeyond?: boolean;
  zoneBasis?: OrderBlockZoneBasis;
  wickExtensionPct?: number;
  entryTrigger?: Partial<PatternEntryTrigger> | null;
  legacyEntry?: boolean;
  touchBasis?: PatternEntryTrigger["touchBasis"];
  revalidateAtEntry?: boolean;
  maxBarsAfterTouch?: number;
  maxBarsAfterConfirmation?: number;
  entryExecution?: PatternEntryTrigger["entryExecution"];
  entryPriceTolerancePct?: number;
  /** Institutional quality gates — must reach detectOrderBlocks. */
  institutionalQuality?: boolean;
  requireBodyEngulf?: boolean;
  minBodyEngulfPct?: number;
  minDisplacementBodyMult?: number;
  minSourceBodyPct?: number;
  minSourceBodyAtrMult?: number;
  minSourceBodyRangeRatio?: number;
  maxSourceUpperWickPct?: number;
  maxSourceLowerWickPct?: number;
  minImpulseBodyRangeRatio?: number;
  minZoneHeightPct?: number;
  minZoneHeightAtrMult?: number;
  maxZoneHeightAtrMult?: number;
  requireStructureBreak?: boolean;
  structureBreakLookback?: number;
}): StrategyEventSequence {
  const direction = params.direction ?? "long";
  const bullish =
    direction === "short" ? "bearish" : "bullish";
  const requireTouch = params.requireTouch !== false;
  const confirmationParams = buildConfirmationStepParams(params);
  const zoneBasis =
    params.zoneBasis ??
    (params.bodyOnly === false ? "FULL_CANDLE" : "BODY");
  const wickExtensionPct = params.wickExtensionPct ?? 25;
  const entryTriggerParams = entryTriggerParamsFromShared(params);
  return {
    version: STRATEGY_EVENT_SEQUENCE_VERSION,
    direction,
    steps: [
      {
        kind: "pattern_creation",
        labelKo: "오더블록 생성",
        patternFamily: "order_block",
        params: {
          lookback: params.zoneLookback,
          maxAgeBars: params.zoneLookback,
          direction: bullish,
          bodyOnly: zoneBasis === "BODY",
          zoneBasis,
          wickExtensionPct,
          minImpulseAtrMult: params.minImpulseAtrMult ?? 0.8,
          minImpulsePct: params.minImpulsePct ?? 0.25,
          minVolumeMult: params.minVolumeMult ?? 0.5,
          mitigationPct: params.mitigationPct ?? 50,
          firstTouchOnly: params.firstTouchOnly ?? false,
          retestAllowed: params.retestAllowed ?? true,
          entryInsideBlock: params.entryInsideBlock ?? false,
          invalidateOnCloseBeyond:
            params.invalidationMode !== "none" &&
            (params.invalidateOnCloseBeyond ?? true),
          institutionalQuality: params.institutionalQuality ?? true,
          requireBodyEngulf: params.requireBodyEngulf ?? true,
          minBodyEngulfPct: params.minBodyEngulfPct ?? 0,
          minDisplacementBodyMult: params.minDisplacementBodyMult ?? 2,
          minSourceBodyPct: params.minSourceBodyPct ?? 0.05,
          minSourceBodyAtrMult: params.minSourceBodyAtrMult ?? 0.15,
          minSourceBodyRangeRatio: params.minSourceBodyRangeRatio ?? 0.35,
          maxSourceUpperWickPct: params.maxSourceUpperWickPct ?? 60,
          maxSourceLowerWickPct: params.maxSourceLowerWickPct ?? 60,
          minImpulseBodyRangeRatio: params.minImpulseBodyRangeRatio ?? 0.45,
          minZoneHeightPct: params.minZoneHeightPct ?? 0.08,
          minZoneHeightAtrMult: params.minZoneHeightAtrMult ?? 0.2,
          maxZoneHeightAtrMult: params.maxZoneHeightAtrMult ?? 8,
          requireStructureBreak: params.requireStructureBreak ?? false,
          structureBreakLookback: params.structureBreakLookback ?? 20,
        },
      },
      {
        kind: "pattern_validity",
        labelKo: "존 유효",
        patternFamily: "order_block",
        params: {
          invalidation:
            params.invalidationMode !== "none" &&
            params.invalidateOnCloseBeyond !== false
            ? "close_beyond_zone"
            : "none",
        },
      },
      {
        kind: "revisit",
        labelKo: "존 재방문",
        patternFamily: "order_block",
        params: { requireTouch },
      },
      {
        kind: "penetration",
        labelKo: "침투 깊이",
        patternFamily: "order_block",
        params: { penetrationPct: params.penetrationPct },
      },
      {
        kind: "confirmation",
        labelKo: "확인 봉",
        patternFamily: "indicator",
        params: confirmationParams,
      },
      {
        kind: "entry",
        labelKo: "진입",
        params: entryTriggerParams,
      },
      {
        kind: "stop_loss",
        labelKo: "손절",
        params: {
          atrMult: params.stopAtrMult,
          anchor: direction === "short" ? "zone_high" : "zone_low",
        },
      },
      {
        kind: "take_profit",
        labelKo: "익절",
        params: { atrMult: params.tpAtrMult },
      },
      {
        kind: "invalidation",
        labelKo: "무효화",
        params: {
          rule:
            params.invalidationMode !== "none" &&
            params.invalidateOnCloseBeyond !== false
              ? "close_beyond_zone"
              : "none",
        },
      },
      {
        kind: "max_hold_exit",
        labelKo: "최대 보유 청산",
        params: { maxHoldBars: params.maxHoldBars },
      },
    ],
  };
}

/** Fair Value Gap long/both sequence — uses FVG detector in eventSequenceBacktest. */
export function buildFvgSequence(params: {
  penetrationPct: number;
  stopAtrMult: number;
  tpAtrMult: number;
  maxHoldBars: number;
  zoneLookback: number;
  atrRelativeMult: number;
  minGapPct: number;
  direction?: "long" | "short" | "both";
  requireTouch?: boolean;
  requireCloseInDirection?: boolean;
  confirmationMode?: EventSequenceConfirmationMode | string;
  confirmationCandleCount?: number;
  confirmationWindow?: number;
  invalidationMode?: "close_beyond_zone" | "none";
  minGapAbs?: number;
  partialFillPct?: number;
  fullFillInvalidates?: boolean;
  firstTouchOnly?: boolean;
  entryInsideGap?: boolean;
  invalidateOnCloseThrough?: boolean;
  touchBasis?: PatternEntryTrigger["touchBasis"];
  revalidateAtEntry?: boolean;
  maxBarsAfterTouch?: number;
  maxBarsAfterConfirmation?: number;
  entryExecution?: PatternEntryTrigger["entryExecution"];
  entryPriceTolerancePct?: number;
  entryTrigger?: Partial<PatternEntryTrigger> | null;
  legacyEntry?: boolean;
}): StrategyEventSequence {
  const direction = params.direction ?? "long";
  const bullish = direction === "short" ? "bearish" : "bullish";
  const requireTouch = params.requireTouch !== false;
  const confirmationParams = buildConfirmationStepParams(params);
  const entryTriggerParams = entryTriggerParamsFromShared(params);
  return {
    version: STRATEGY_EVENT_SEQUENCE_VERSION,
    direction,
    steps: [
      {
        kind: "pattern_creation",
        labelKo: "FVG 생성",
        patternFamily: "fvg",
        params: {
          lookback: params.zoneLookback,
          direction: bullish,
          atrRelativeMult: params.atrRelativeMult,
          minGapPct: params.minGapPct,
          minGapAbs: params.minGapAbs ?? 0,
          partialFillPct: params.partialFillPct ?? 45,
          fullFillInvalidates: params.fullFillInvalidates ?? true,
          firstTouchOnly: params.firstTouchOnly ?? false,
          entryInsideGap: params.entryInsideGap ?? false,
          invalidateOnCloseThrough:
            params.invalidationMode !== "none" &&
            (params.invalidateOnCloseThrough ?? true),
          maxAgeBars: params.zoneLookback,
        },
      },
      {
        kind: "pattern_validity",
        labelKo: "갭 유효",
        patternFamily: "fvg",
        params: {
          invalidation:
            params.invalidationMode !== "none" &&
            params.invalidateOnCloseThrough !== false
            ? "close_beyond_zone"
            : "none",
        },
      },
      {
        kind: "revisit",
        labelKo: "갭 재방문",
        patternFamily: "fvg",
        params: { requireTouch },
      },
      {
        kind: "penetration",
        labelKo: "채움 비율",
        patternFamily: "fvg",
        params: { penetrationPct: params.penetrationPct },
      },
      {
        kind: "confirmation",
        labelKo: "확인 봉",
        patternFamily: "indicator",
        params: confirmationParams,
      },
      {
        kind: "entry",
        labelKo: "진입",
        params: entryTriggerParams,
      },
      {
        kind: "stop_loss",
        labelKo: "손절",
        params: {
          atrMult: params.stopAtrMult,
          anchor: direction === "short" ? "zone_high" : "zone_low",
        },
      },
      {
        kind: "take_profit",
        labelKo: "익절",
        params: { atrMult: params.tpAtrMult },
      },
      {
        kind: "invalidation",
        labelKo: "무효화",
        params: {
          rule:
            params.invalidationMode !== "none" &&
            params.invalidateOnCloseThrough !== false
              ? "close_beyond_zone"
              : "none",
        },
      },
      {
        kind: "max_hold_exit",
        labelKo: "최대 보유 청산",
        params: { maxHoldBars: params.maxHoldBars },
      },
    ],
  };
}

/** Trendline sequence — anchors persisted via detector lineAnchors. */
export function buildTrendlineSequence(params: {
  penetrationPct: number;
  stopAtrMult: number;
  tpAtrMult: number;
  maxHoldBars: number;
  zoneLookback: number;
  slopeMin: number;
  slopeMax: number;
  tolerancePct: number;
  minTouchCount: number;
  direction?: "long" | "short" | "both";
  requireTouch?: boolean;
  requireCloseInDirection?: boolean;
  confirmationMode?: EventSequenceConfirmationMode | string;
  confirmationCandleCount?: number;
  confirmationWindow?: number;
  invalidationMode?: "close_beyond_zone" | "none";
  minPivotCount?: number;
  breakoutByClose?: boolean;
  breakoutByWick?: boolean;
  retestRequired?: boolean;
  detectorConfirmationCandles?: number;
  touchBasis?: PatternEntryTrigger["touchBasis"];
  revalidateAtEntry?: boolean;
  maxBarsAfterTouch?: number;
  maxBarsAfterConfirmation?: number;
  entryExecution?: PatternEntryTrigger["entryExecution"];
  entryPriceTolerancePct?: number;
  entryTrigger?: Partial<PatternEntryTrigger> | null;
  legacyEntry?: boolean;
}): StrategyEventSequence {
  const direction = params.direction ?? "long";
  const requireTouch = params.requireTouch !== false;
  const confirmationParams = buildConfirmationStepParams(params);
  const entryTriggerParams = entryTriggerParamsFromShared(params);
  return {
    version: STRATEGY_EVENT_SEQUENCE_VERSION,
    direction,
    steps: [
      {
        kind: "pattern_creation",
        labelKo: "추세선 생성",
        patternFamily: "trendline",
        params: {
          lookback: params.zoneLookback,
          slopeMin: params.slopeMin,
          slopeMax: params.slopeMax,
          tolerancePct: params.tolerancePct,
          minTouchCount: params.minTouchCount,
          minPivotCount: params.minPivotCount ?? 2,
          breakoutByClose: params.breakoutByClose ?? false,
          breakoutByWick: params.breakoutByWick ?? false,
          retestRequired: params.retestRequired ?? false,
          confirmationCandles: params.detectorConfirmationCandles ?? 0,
          maxAgeBars: params.zoneLookback,
        },
      },
      {
        kind: "pattern_validity",
        labelKo: "추세선 유효",
        patternFamily: "trendline",
        params: {
          invalidation:
            params.invalidationMode === "none" ? "none" : "close_beyond_zone",
        },
      },
      {
        kind: "revisit",
        labelKo: "라인 재접촉",
        patternFamily: "trendline",
        params: { requireTouch },
      },
      {
        kind: "penetration",
        labelKo: "침투 깊이",
        patternFamily: "trendline",
        params: { penetrationPct: params.penetrationPct },
      },
      {
        kind: "confirmation",
        labelKo: "확인 봉",
        patternFamily: "indicator",
        params: confirmationParams,
      },
      {
        kind: "entry",
        labelKo: "진입",
        params: entryTriggerParams,
      },
      {
        kind: "stop_loss",
        labelKo: "손절",
        params: {
          atrMult: params.stopAtrMult,
          anchor: direction === "short" ? "zone_high" : "zone_low",
        },
      },
      {
        kind: "take_profit",
        labelKo: "익절",
        params: { atrMult: params.tpAtrMult },
      },
      {
        kind: "invalidation",
        labelKo: "무효화",
        params: {
          rule:
            params.invalidationMode === "none" ? "none" : "close_beyond_zone",
        },
      },
      {
        kind: "max_hold_exit",
        labelKo: "최대 보유 청산",
        params: { maxHoldBars: params.maxHoldBars },
      },
    ],
  };
}

/** Support / Resistance zone sequence. */
export function buildSupportResistanceSequence(params: {
  penetrationPct: number;
  stopAtrMult: number;
  tpAtrMult: number;
  maxHoldBars: number;
  zoneLookback: number;
  minTouches: number;
  tolerancePct: number;
  zoneWidthPct: number;
  direction?: "long" | "short" | "both";
  requireTouch?: boolean;
  requireCloseInDirection?: boolean;
  confirmationMode?: EventSequenceConfirmationMode | string;
  confirmationCandleCount?: number;
  confirmationWindow?: number;
  invalidationMode?: "close_beyond_zone" | "none";
  volumeConfirmation?: boolean;
  breakoutConfirmation?: boolean;
  touchBasis?: PatternEntryTrigger["touchBasis"];
  revalidateAtEntry?: boolean;
  maxBarsAfterTouch?: number;
  maxBarsAfterConfirmation?: number;
  entryExecution?: PatternEntryTrigger["entryExecution"];
  entryPriceTolerancePct?: number;
  entryTrigger?: Partial<PatternEntryTrigger> | null;
  legacyEntry?: boolean;
}): StrategyEventSequence {
  const direction = params.direction ?? "long";
  const requireTouch = params.requireTouch !== false;
  const confirmationParams = buildConfirmationStepParams(params);
  const entryTriggerParams = entryTriggerParamsFromShared(params);
  return {
    version: STRATEGY_EVENT_SEQUENCE_VERSION,
    direction,
    steps: [
      {
        kind: "pattern_creation",
        labelKo: "지지·저항 생성",
        patternFamily: "support_resistance",
        params: {
          lookback: params.zoneLookback,
          minTouches: params.minTouches,
          tolerancePct: params.tolerancePct,
          zoneWidthPct: params.zoneWidthPct,
          volumeConfirmation: params.volumeConfirmation ?? false,
          breakoutConfirmation: params.breakoutConfirmation ?? false,
          maxAgeBars: params.zoneLookback,
        },
      },
      {
        kind: "pattern_validity",
        labelKo: "존 유효",
        patternFamily: "support_resistance",
        params: {
          invalidation:
            params.invalidationMode === "none" ? "none" : "close_beyond_zone",
        },
      },
      {
        kind: "revisit",
        labelKo: "존 재방문",
        patternFamily: "support_resistance",
        params: { requireTouch },
      },
      {
        kind: "penetration",
        labelKo: "침투 깊이",
        patternFamily: "support_resistance",
        params: { penetrationPct: params.penetrationPct },
      },
      {
        kind: "confirmation",
        labelKo: "확인 봉",
        patternFamily: "indicator",
        params: confirmationParams,
      },
      {
        kind: "entry",
        labelKo: "진입",
        params: entryTriggerParams,
      },
      {
        kind: "stop_loss",
        labelKo: "손절",
        params: {
          atrMult: params.stopAtrMult,
          anchor: direction === "short" ? "zone_high" : "zone_low",
        },
      },
      {
        kind: "take_profit",
        labelKo: "익절",
        params: { atrMult: params.tpAtrMult },
      },
      {
        kind: "invalidation",
        labelKo: "무효화",
        params: {
          rule:
            params.invalidationMode === "none" ? "none" : "close_beyond_zone",
        },
      },
      {
        kind: "max_hold_exit",
        labelKo: "최대 보유 청산",
        params: { maxHoldBars: params.maxHoldBars },
      },
    ],
  };
}

/** Supply / demand base-and-departure zone sequence. */
export function buildSupplyDemandSequence(params: {
  penetrationPct: number;
  stopAtrMult: number;
  tpAtrMult: number;
  maxHoldBars: number;
  zoneLookback: number;
  baseCandleCount: number;
  maxBaseRangeAtrMult: number;
  minDepartureAtrMult: number;
  minDeparturePct: number;
  zoneBodyOnly: boolean;
  firstTouchOnly: boolean;
  requireRejectionClose: boolean;
  invalidateOnCloseBeyond: boolean;
  direction?: "long" | "short" | "both";
  requireTouch?: boolean;
  requireCloseInDirection?: boolean;
  confirmationMode?: EventSequenceConfirmationMode | string;
  confirmationCandleCount?: number;
  confirmationWindow?: number;
  invalidationMode?: "close_beyond_zone" | "none";
  touchBasis?: PatternEntryTrigger["touchBasis"];
  revalidateAtEntry?: boolean;
  maxBarsAfterTouch?: number;
  maxBarsAfterConfirmation?: number;
  entryExecution?: PatternEntryTrigger["entryExecution"];
  entryPriceTolerancePct?: number;
  entryTrigger?: Partial<PatternEntryTrigger> | null;
  legacyEntry?: boolean;
}): StrategyEventSequence {
  const direction = params.direction ?? "long";
  const requireTouch = params.requireTouch !== false;
  const confirmationParams = buildConfirmationStepParams(params);
  const entryTriggerParams = entryTriggerParamsFromShared(params);
  return {
    version: STRATEGY_EVENT_SEQUENCE_VERSION,
    direction,
    steps: [
      {
        kind: "pattern_creation",
        labelKo: "수요·공급 존 생성",
        patternFamily: "supply_demand",
        params: {
          lookback: params.zoneLookback,
          maxAgeBars: params.zoneLookback,
          kind: direction === "short" ? "supply" : "demand",
          baseCandleCount: params.baseCandleCount,
          maxBaseRangeAtrMult: params.maxBaseRangeAtrMult,
          minDepartureAtrMult: params.minDepartureAtrMult,
          minDeparturePct: params.minDeparturePct,
          zoneBodyOnly: params.zoneBodyOnly,
          firstTouchOnly: params.firstTouchOnly,
          requireRejectionClose: params.requireRejectionClose,
          invalidateOnCloseBeyond:
            params.invalidationMode !== "none" &&
            params.invalidateOnCloseBeyond,
        },
      },
      {
        kind: "pattern_validity",
        labelKo: "수요·공급 존 유효",
        patternFamily: "supply_demand",
        params: {
          invalidation:
            params.invalidationMode !== "none" &&
            params.invalidateOnCloseBeyond
            ? "close_beyond_zone"
            : "none",
        },
      },
      { kind: "revisit", labelKo: "존 재방문", patternFamily: "supply_demand", params: { requireTouch } },
      { kind: "penetration", labelKo: "침투 깊이", patternFamily: "supply_demand", params: { penetrationPct: params.penetrationPct } },
      { kind: "confirmation", labelKo: "확인 봉", patternFamily: "indicator", params: confirmationParams },
      { kind: "entry", labelKo: "진입", params: entryTriggerParams },
      { kind: "stop_loss", labelKo: "손절", params: { atrMult: params.stopAtrMult, anchor: direction === "short" ? "zone_high" : "zone_low" } },
      { kind: "take_profit", labelKo: "익절", params: { atrMult: params.tpAtrMult } },
      { kind: "invalidation", labelKo: "무효화", params: { rule: params.invalidationMode !== "none" && params.invalidateOnCloseBeyond ? "close_beyond_zone" : "none" } },
      { kind: "max_hold_exit", labelKo: "최대 보유 청산", params: { maxHoldBars: params.maxHoldBars } },
    ],
  };
}
