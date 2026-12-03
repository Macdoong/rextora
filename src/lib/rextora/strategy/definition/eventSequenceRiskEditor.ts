import type { CanonicalStrategyDefinition } from "./types";
import { validateEventSequence } from "./eventSequence";

export interface EventSequenceRiskValues {
  stopLossAtrMult: number;
  takeProfitAtrMult: number;
  maxHoldBars: number;
}

export type EventSequenceRiskEditResult =
  | { ok: true; definition: CanonicalStrategyDefinition }
  | { ok: false; error: string };

function numericStepValue(
  params: Record<string, number | string | boolean | null> | undefined,
  key: string,
  fallback: number,
): number {
  const value = params?.[key];
  return typeof value === "number" && Number.isFinite(value) ? value : fallback;
}

/** Read the actual values used by the event-sequence executor, including step-level overrides. */
export function readEventSequenceRiskValues(
  definition: CanonicalStrategyDefinition,
): EventSequenceRiskValues | null {
  const sequence = definition.eventSequence;
  if (!sequence || !validateEventSequence(sequence).ok) return null;
  const first = (kind: string) => sequence.steps.find((step) => step.kind === kind);
  return {
    stopLossAtrMult: numericStepValue(
      first("stop_loss")?.params,
      "atrMult",
      definition.risk.stopLossAtrMult,
    ),
    takeProfitAtrMult: numericStepValue(
      first("take_profit")?.params,
      "atrMult",
      definition.risk.takeProfitAtrMult,
    ),
    maxHoldBars: numericStepValue(
      first("max_hold_exit")?.params,
      "maxHoldBars",
      definition.risk.maxHoldBars,
    ),
  };
}

/**
 * Change only the three executor-backed risk values. All sequence steps,
 * combination fields, unknown params, condition trees, and unrelated metadata
 * are copied through unchanged. The strategy store derives new hashes.
 */
export function updateEventSequenceRiskValues(
  definition: CanonicalStrategyDefinition,
  values: EventSequenceRiskValues,
): EventSequenceRiskEditResult {
  const sequence = definition.eventSequence;
  if (!sequence || !validateEventSequence(sequence).ok) {
    return { ok: false, error: "지원되는 이벤트 시퀀스 정의가 아닙니다." };
  }
  if (
    !Number.isFinite(values.stopLossAtrMult) || values.stopLossAtrMult <= 0 ||
    !Number.isFinite(values.takeProfitAtrMult) || values.takeProfitAtrMult <= 0 ||
    !Number.isSafeInteger(values.maxHoldBars) || values.maxHoldBars < 1
  ) {
    return { ok: false, error: "손절·익절 배수와 최대 보유 봉 값을 확인하세요." };
  }

  let stopUpdated = false;
  let takeProfitUpdated = false;
  let maxHoldUpdated = false;
  const steps = sequence.steps.map((step) => {
    if (step.kind === "stop_loss" && !stopUpdated) {
      stopUpdated = true;
      return { ...step, params: { ...step.params, atrMult: values.stopLossAtrMult } };
    }
    if (step.kind === "take_profit" && !takeProfitUpdated) {
      takeProfitUpdated = true;
      return { ...step, params: { ...step.params, atrMult: values.takeProfitAtrMult } };
    }
    if (step.kind === "max_hold_exit" && !maxHoldUpdated) {
      maxHoldUpdated = true;
      return { ...step, params: { ...step.params, maxHoldBars: values.maxHoldBars } };
    }
    return step;
  });

  return {
    ok: true,
    definition: {
      ...definition,
      risk: {
        ...definition.risk,
        stopLossAtrMult: values.stopLossAtrMult,
        takeProfitAtrMult: values.takeProfitAtrMult,
        maxHoldBars: values.maxHoldBars,
      },
      eventSequence: { ...sequence, steps },
    },
  };
}
