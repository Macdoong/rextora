"use client";

import { useMemo, useState } from "react";
import { Button } from "@/components/ui/primitives";
import type { CanonicalStrategyDefinition } from "@/src/lib/rextora/strategy/definition/types";
import type {
  EventSequenceCombinationBlock,
  PatternBlockRole,
  PatternCombinationOperator,
  PatternFailurePolicy,
  StrategyEventSequence,
  StrategyEventStep,
} from "@/src/lib/rextora/strategy/definition/eventSequence";
import { validateEventSequence } from "@/src/lib/rextora/strategy/definition/eventSequence";

const STEP_LABELS: Record<string, string> = {
  pattern_creation: "패턴 생성",
  pattern_validity: "패턴 유효성",
  revisit: "재방문",
  penetration: "침투 깊이",
  confirmation: "확인 조건",
  entry: "진입",
  stop_loss: "손절",
  take_profit: "익절",
  invalidation: "무효화",
  max_hold_exit: "최대 보유 청산",
};

const PARAM_LABELS: Record<string, string> = {
  lookback: "조회 기간(봉)", maxAgeBars: "최대 유효 기간(봉)", direction: "방향",
  bodyOnly: "몸통만 사용", wickExtensionPct: "꼬리 확장(%)", institutionalQuality: "기관 품질 필터",
  minImpulseAtrMult: "최소 충격 ATR 배수", minImpulsePct: "최소 충격(%)", minVolumeMult: "최소 거래량 배수",
  mitigationPct: "완화 기준(%)", firstTouchOnly: "첫 접촉만", retestAllowed: "첫 접촉 제한 예외",
  entryInsideBlock: "블록 내부 진입", invalidateOnCloseBeyond: "종가 이탈 시 무효화",
  requireBodyEngulf: "몸통 장악 필요", minBodyEngulfPct: "최소 몸통 장악(%)",
  minDisplacementBodyMult: "최소 이탈 몸통 배수", minSourceBodyPct: "기준 몸통 최소 비율(%)",
  minSourceBodyAtrMult: "기준 몸통 최소 ATR 배수", minSourceBodyRangeRatio: "기준 몸통/범위 비율",
  maxSourceUpperWickPct: "기준 윗꼬리 최대(%)", maxSourceLowerWickPct: "기준 아랫꼬리 최대(%)",
  minImpulseBodyRangeRatio: "충격 몸통/범위 비율", minZoneHeightPct: "최소 구간 높이(%)",
  minZoneHeightAtrMult: "최소 구간 높이 ATR 배수", maxZoneHeightAtrMult: "최대 구간 높이 ATR 배수",
  requireStructureBreak: "구조 돌파 필요", structureBreakLookback: "구조 조회 기간(봉)",
  atrRelativeMult: "최소 ATR 배수", minGapPct: "최소 갭(%)", minGapAbs: "최소 갭 절대값",
  partialFillPct: "필요한 갭 채움(%)", fullFillInvalidates: "완전 채움 시 무효화",
  entryInsideGap: "갭 내부 진입", invalidateOnCloseThrough: "종가 관통 시 무효화",
  slopeMin: "최소 기울기", slopeMax: "최대 기울기", tolerancePct: "허용 오차(%)",
  minTouchCount: "최소 접촉 수", minPivotCount: "최소 피벗 수", breakoutByClose: "종가 돌파 확인",
  breakoutByWick: "꼬리 돌파 포함", retestRequired: "재시험 필요", confirmationCandles: "추가 확인 봉 수",
  minTouches: "최소 접촉 수", zoneWidthPct: "구간 폭(%)", volumeConfirmation: "거래량 확인",
  breakoutConfirmation: "돌파 확인", baseCandleCount: "기준 캔들 수", maxBaseRangeAtrMult: "기준 범위 최대 ATR 배수",
  minDepartureAtrMult: "최소 이탈 ATR 배수", minDeparturePct: "최소 이탈(%)", zoneBodyOnly: "몸통 기준 구간",
  kind: "구간 유형",
  requireRejectionClose: "거부 종가 확인", atrMult: "ATR 배수", anchor: "손절 기준 위치",
  maxHoldBars: "최대 보유 봉", penetrationPct: "침투 비율(%)", triggerMode: "진입 트리거",
  touchBasis: "접촉 기준", revalidateAtEntry: "진입 시 재검증", maxBarsAfterTouch: "접촉 후 최대 대기 봉",
  maxBarsAfterConfirmation: "확인 후 최대 대기 봉", entryExecution: "체결 방식",
  entryPriceTolerancePct: "체결 허용 오차(%)", mode: "확인 방식", confirmationMode: "확인 방식",
  confirmationCandleCount: "확인 봉 수", confirmationWindow: "확인 조회 창", requireCloseInDirection: "방향 종가 확인",
  rule: "무효화 규칙", invalidation: "무효화 방식", invalidationMode: "무효화 방식",
  stopAtrMult: "손절 ATR 배수", tpAtrMult: "익절 ATR 배수",
};

const ROLE_OPTIONS: Array<{ value: PatternBlockRole; label: string }> = [
  { value: "trend_filter", label: "추세 필터" },
  { value: "entry_zone", label: "진입 구간" },
  { value: "confirmation", label: "확인 조건" },
  { value: "invalidation", label: "무효화" },
  { value: "stop_placement", label: "손절 배치" },
  { value: "take_profit", label: "익절 목표" },
  { value: "exit_filter", label: "청산 필터" },
];

const OPERATOR_OPTIONS: Array<{ value: PatternCombinationOperator; label: string; help: string }> = [
  { value: "and", label: "AND", help: "필수 블록이 모두 감지되어야 통과합니다." },
  { value: "or", label: "OR", help: "블록 중 하나 이상 감지되면 통과합니다." },
  { value: "sequence", label: "순서 시퀀스", help: "정렬 순서대로 감지되고 생성 시점도 역전되지 않아야 합니다." },
  { value: "weighted_score", label: "가중 점수", help: "필수 블록과 가중치 합산 점수가 임계값을 충족해야 합니다." },
  { value: "priority", label: "우선순위", help: "감지된 블록 중 숫자가 낮은 우선순위를 선택합니다." },
];

const FAILURE_OPTIONS: Array<{ value: PatternFailurePolicy; label: string }> = [
  { value: "any", label: "하나라도 실패하면 무효" },
  { value: "all", label: "모두 실패할 때 무효" },
  { value: "majority", label: "과반 실패 시 무효" },
];

const SUPPLY_DEMAND_KIND_OPTIONS = [
  { value: "demand", label: "수요 구간" },
  { value: "supply", label: "공급 구간" },
];

function sequenceErrors(sequence: StrategyEventSequence): string[] {
  const errors = [...validateEventSequence(sequence).errors];
  if (sequence.direction !== "long" && sequence.direction !== "short" && sequence.direction !== "both") {
    errors.push("방향 값이 지원되지 않습니다.");
  }
  for (const [stepIndex, step] of sequence.steps.entries()) {
    for (const [key, value] of Object.entries(step.params as Record<string, unknown>)) {
      if (typeof value === "number" && !Number.isFinite(value)) {
        errors.push(`${STEP_LABELS[step.kind] ?? step.kind} · ${PARAM_LABELS[key] ?? key}: 유한한 숫자를 입력하세요.`);
      }
    }
    if (!Number.isInteger(stepIndex)) errors.push("시퀀스 순서 인덱스를 확인할 수 없습니다.");
  }
  if (sequence.combination) {
    if (sequence.combination.failurePolicy !== sequence.combination.invalidationMode) {
      errors.push("실패 정책과 호환 별칭이 다릅니다. 아래 동기화 동작을 먼저 적용하세요.");
    }
    for (const [blockIndex, block] of sequence.combination.blocks.entries()) {
      for (const [key, value] of Object.entries(block.params as Record<string, unknown>)) {
        if (typeof value === "number" && !Number.isFinite(value)) {
          errors.push(`조합 블록 ${blockIndex + 1} · ${PARAM_LABELS[key] ?? key}: 유한한 숫자를 입력하세요.`);
        }
      }
    }
  }
  return errors;
}

function updateStep(
  sequence: StrategyEventSequence,
  index: number,
  update: (step: StrategyEventStep) => StrategyEventStep,
): StrategyEventSequence {
  return { ...sequence, steps: sequence.steps.map((step, stepIndex) => stepIndex === index ? update(step) : step) };
}

function updateBlock(
  sequence: StrategyEventSequence,
  index: number,
  update: (block: EventSequenceCombinationBlock) => EventSequenceCombinationBlock,
): StrategyEventSequence {
  if (!sequence.combination) return sequence;
  return {
    ...sequence,
    combination: {
      ...sequence.combination,
      blocks: sequence.combination.blocks.map((block, blockIndex) => blockIndex === index ? update(block) : block),
    },
  };
}

function ParameterFields({
  params,
  labelPrefix,
  selectOptions = {},
  onChange,
}: {
  params: Record<string, unknown>;
  labelPrefix: string;
  selectOptions?: Record<string, Array<{ value: string; label: string }>>;
  onChange: (key: string, value: number | string | boolean) => void;
}) {
  const entries = Object.entries(params);
  if (!entries.length) return <p className="text-xs text-slate-500">저장된 추가 매개변수 없음</p>;
  return (
    <div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
      {entries.map(([key, value]) => {
        const label = PARAM_LABELS[key] ?? key;
        const accessibleLabel = `${labelPrefix} · ${label}`;
        return (
          <label key={key} className="grid min-w-0 gap-1 text-xs text-slate-300">
            <span className="truncate" title={key}>{label}</span>
            {typeof value === "string" && selectOptions[key] ? (
              <select aria-label={accessibleLabel} value={value} onChange={(event) => onChange(key, event.target.value)} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white">
                {!selectOptions[key]!.some((option) => option.value === value) ? <option value={value}>{value} · 지원되지 않는 기존 값</option> : null}
                {selectOptions[key]!.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            ) : typeof value === "boolean" ? (
              <input aria-label={accessibleLabel} type="checkbox" checked={value} onChange={(event) => onChange(key, event.target.checked)} className="h-4 w-4 accent-sky-500" />
            ) : typeof value === "number" ? (
              <input aria-label={accessibleLabel} type="number" step="any" value={Number.isFinite(value) ? value : ""} onChange={(event) => onChange(key, event.target.value === "" ? Number.NaN : Number(event.target.value))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
            ) : typeof value === "string" ? (
              <input aria-label={accessibleLabel} type="text" value={value} onChange={(event) => onChange(key, event.target.value)} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
            ) : (
              <code aria-label={`${accessibleLabel} · 읽기 전용`} className="overflow-x-auto rounded border border-slate-800 bg-slate-950 px-2 py-1.5 text-slate-400" title={key}>{JSON.stringify(value)}</code>
            )}
          </label>
        );
      })}
    </div>
  );
}

export function EventSequenceConditionEditor({
  definition,
  disabled,
  onSave,
}: {
  definition: CanonicalStrategyDefinition;
  disabled: boolean;
  onSave: (definition: CanonicalStrategyDefinition) => Promise<boolean>;
}) {
  const sourceSequence = definition.eventSequence;
  const [draft, setDraft] = useState<CanonicalStrategyDefinition>(definition);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  const sequence = draft.eventSequence;
  const errors = useMemo(() => sequence ? sequenceErrors(sequence) : ["이벤트 시퀀스가 없습니다."], [sequence]);
  const changed = sourceSequence != null && sequence != null && JSON.stringify(sourceSequence) !== JSON.stringify(sequence);

  function patchSequence(update: (current: StrategyEventSequence) => StrategyEventSequence) {
    setDraft((current) => current.eventSequence
      ? { ...current, eventSequence: update(current.eventSequence) }
      : current);
  }

  function reset() {
    setDraft(definition);
    setMessage("");
  }

  async function save() {
    if (!sequence || errors.length || disabled) return;
    setSaving(true);
    setMessage("");
    try {
      const saved = await onSave(draft);
      setMessage(saved ? "이벤트 시퀀스를 저장했습니다." : "저장하지 못했습니다. 원본 실행 정의는 유지됩니다.");
    } catch {
      setMessage("저장하지 못했습니다. 원본 실행 정의는 유지됩니다.");
    } finally {
      setSaving(false);
    }
  }

  if (!sequence) return null;

  const selectedOperator = OPERATOR_OPTIONS.find((option) => option.value === sequence.combination?.operator);
  const combination = sequence.combination;
  const failurePolicy = combination?.failurePolicy ?? combination?.invalidationMode ?? "any";

  return (
    <section className="mt-3 rounded-lg border border-slate-700 bg-slate-950/60 p-3" data-testid="event-sequence-condition-editor">
      <div className="flex flex-wrap items-start justify-between gap-3">
        <div>
          <h4 className="text-sm font-semibold text-slate-100">이벤트 시퀀스 조건</h4>
          <p className="mt-1 max-w-3xl text-xs text-slate-400">저장된 실행 단계와 매개변수를 직접 확인·수정합니다. 알 수 없는 속성도 삭제하지 않으며, 유형을 표현하지 못하는 값은 읽기 전용으로 보존합니다.</p>
        </div>
        <label className="grid gap-1 text-xs text-slate-300">
          적용 방향
          <select aria-label="이벤트 시퀀스 적용 방향" value={sequence.direction} disabled={disabled || saving} onChange={(event) => patchSequence((current) => ({ ...current, direction: event.target.value as StrategyEventSequence["direction"] }))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white">
            {!(["long", "short", "both"] as string[]).includes(sequence.direction) ? <option value={sequence.direction}>{sequence.direction} · 지원되지 않는 기존 값</option> : null}
            <option value="long">매수</option><option value="short">매도</option><option value="both">양방향</option>
          </select>
        </label>
      </div>

      <div className="mt-4 grid gap-3" data-testid="event-sequence-steps">
        {sequence.steps.map((step, index) => (
          <fieldset key={`${step.kind}-${index}`} className="rounded-lg border border-slate-800 p-3" data-testid={`event-sequence-step-${index}`}>
            <legend className="px-1 text-xs font-semibold text-sky-200">{String(index + 1).padStart(2, "0")} · {STEP_LABELS[step.kind] ?? step.kind}</legend>
            <div className="grid gap-3 md:grid-cols-[minmax(180px,1fr)_minmax(0,2fr)]">
              <label className="grid content-start gap-1 text-xs text-slate-300">
                단계 설명
                <input aria-label={`시퀀스 ${index + 1}단계 설명`} type="text" value={step.labelKo} disabled={disabled || saving} onChange={(event) => patchSequence((current) => updateStep(current, index, (row) => ({ ...row, labelKo: event.target.value })))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
                <span className="text-[11px] text-slate-500">실행 종류: {step.kind}{step.patternFamily ? ` · 패턴군: ${step.patternFamily}` : ""}</span>
              </label>
              <ParameterFields
                params={step.params as Record<string, unknown>}
                labelPrefix={`시퀀스 ${index + 1}단계`}
                selectOptions={step.kind === "pattern_creation" && step.patternFamily === "supply_demand"
                  ? { kind: SUPPLY_DEMAND_KIND_OPTIONS }
                  : {}}
                onChange={(key, value) => patchSequence((current) => updateStep(current, index, (row) => ({ ...row, params: { ...row.params, [key]: value } })))}
              />
            </div>
          </fieldset>
        ))}
      </div>

      {combination ? (
        <div className="mt-4 rounded-lg border border-sky-900/70 bg-sky-950/20 p-3" data-testid="event-sequence-combination-editor">
          <h5 className="text-sm font-semibold text-sky-100">다중 패턴 조합</h5>
          <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <label className="grid gap-1 text-xs text-slate-300">
              조합 방식
              <select aria-label="패턴 조합 방식" value={combination.operator} disabled={disabled || saving} onChange={(event) => patchSequence((current) => ({ ...current, combination: current.combination ? { ...current.combination, operator: event.target.value as PatternCombinationOperator } : current.combination }))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white">
                {!OPERATOR_OPTIONS.some((option) => option.value === combination.operator) ? <option value={combination.operator}>{combination.operator} · 지원되지 않는 기존 값</option> : null}
                {OPERATOR_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
              <span className="text-[11px] text-slate-500">{selectedOperator?.help ?? "저장된 연산 의미를 확인하세요."}</span>
            </label>
            <label className="grid content-start gap-1 text-xs text-slate-300">
              실패 정책
              <select aria-label="패턴 조합 실패 정책" value={failurePolicy} disabled={disabled || saving} onChange={(event) => patchSequence((current) => ({ ...current, combination: current.combination ? { ...current.combination, failurePolicy: event.target.value as PatternFailurePolicy, invalidationMode: event.target.value as PatternFailurePolicy } : current.combination }))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white">
                {!FAILURE_OPTIONS.some((option) => option.value === failurePolicy) ? <option value={failurePolicy}>{failurePolicy} · 지원되지 않는 기존 값</option> : null}
                {FAILURE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
              </select>
            </label>
            {combination.operator === "weighted_score" ? (
              <label className="grid content-start gap-1 text-xs text-slate-300">
                가중 점수 임계값
                <input aria-label="가중 점수 임계값" type="number" step="any" value={combination.weightedThreshold ?? ""} disabled={disabled || saving} onChange={(event) => patchSequence((current) => ({ ...current, combination: current.combination ? { ...current.combination, weightedThreshold: event.target.value === "" ? undefined : Number(event.target.value) } : current.combination }))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
              </label>
            ) : null}
            <p className="text-[11px] text-slate-500">템플릿: <code>{combination.templateId}</code> · 버전 {combination.version}</p>
          </div>
          {combination.failurePolicy !== combination.invalidationMode ? (
            <div className="mt-3 rounded border border-amber-700/60 bg-amber-950/30 p-2 text-xs text-amber-100">
              실패 정책 별칭이 서로 다릅니다. 저장 전 정책을 명시적으로 동기화하세요.
              <Button tone="muted" size="sm" className="ml-2" disabled={disabled || saving} onClick={() => patchSequence((current) => ({ ...current, combination: current.combination ? { ...current.combination, failurePolicy, invalidationMode: failurePolicy } : current.combination }))} data-testid="event-sequence-sync-failure-policy">현재 정책으로 동기화</Button>
            </div>
          ) : null}
          <div className="mt-3 grid gap-3">
            {combination.blocks.map((block, index) => (
              <fieldset key={block.id} className="rounded-lg border border-slate-800 p-3" data-testid={`event-sequence-block-${index}`}>
                <legend className="px-1 text-xs font-semibold text-sky-200">블록 {index + 1} · {block.family} · {block.id}</legend>
                <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-5">
                  <label className="grid gap-1 text-xs text-slate-300">역할
                    <select aria-label={`패턴 블록 ${index + 1} 역할`} value={block.role} disabled={disabled || saving} onChange={(event) => patchSequence((current) => updateBlock(current, index, (row) => ({ ...row, role: event.target.value as PatternBlockRole })))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white">
                      {ROLE_OPTIONS.map((option) => <option key={option.value} value={option.value}>{option.label}</option>)}
                      {!ROLE_OPTIONS.some((option) => option.value === block.role) ? <option value={block.role}>{block.role} · 기존 값</option> : null}
                    </select>
                  </label>
                  <label className="grid gap-1 text-xs text-slate-300">실행 순서
                    <input aria-label={`패턴 블록 ${index + 1} 순서`} type="number" min="0" step="1" value={Number.isFinite(block.order) ? block.order : ""} disabled={disabled || saving} onChange={(event) => patchSequence((current) => updateBlock(current, index, (row) => ({ ...row, order: event.target.value === "" ? Number.NaN : Number(event.target.value) })))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
                  </label>
                  <label className="grid gap-1 text-xs text-slate-300">가중치
                    <input aria-label={`패턴 블록 ${index + 1} 가중치`} type="number" min="0.000001" max="100" step="any" value={Number.isFinite(block.weight) ? block.weight : ""} disabled={disabled || saving} onChange={(event) => patchSequence((current) => updateBlock(current, index, (row) => ({ ...row, weight: event.target.value === "" ? Number.NaN : Number(event.target.value) })))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
                  </label>
                  <label className="grid gap-1 text-xs text-slate-300">우선순위
                    <input aria-label={`패턴 블록 ${index + 1} 우선순위`} type="number" min="0" step="1" value={Number.isFinite(block.priority) ? block.priority : ""} disabled={disabled || saving} onChange={(event) => patchSequence((current) => updateBlock(current, index, (row) => ({ ...row, priority: event.target.value === "" ? Number.NaN : Number(event.target.value) })))} className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
                  </label>
                  <label className="flex items-center gap-2 self-end pb-2 text-xs text-slate-300">
                    <input
                      aria-label={`패턴 블록 ${index + 1} 필수`}
                      type="checkbox"
                      checked={block.required}
                      disabled={disabled || saving}
                      onChange={(event) => patchSequence((current) =>
                        updateBlock(current, index, (row) => ({ ...row, required: event.target.checked })))
                      }
                      className="h-4 w-4 accent-sky-500"
                    />
                    필수 블록
                  </label>
                </div>
                <div className="mt-3">
                  <p className="mb-2 text-xs text-slate-400">저장된 블록 매개변수</p>
                  <ParameterFields
                    params={block.params as Record<string, unknown>}
                    labelPrefix={`패턴 블록 ${index + 1}`}
                    selectOptions={block.family === "supply_demand" ? { kind: SUPPLY_DEMAND_KIND_OPTIONS } : {}}
                    onChange={(key, value) => patchSequence((current) => updateBlock(current, index, (row) => ({ ...row, params: { ...row.params, [key]: value } })))}
                  />
                </div>
              </fieldset>
            ))}
          </div>
        </div>
      ) : (
        <p className="mt-4 rounded border border-slate-800 p-3 text-xs text-slate-400">다중 패턴 조합은 설정되어 있지 않습니다. 저장된 정의에는 조합 블록을 추가하지 않습니다.</p>
      )}

      {errors.length > 0 ? (
        <div className="mt-3 rounded border border-amber-700/60 bg-amber-950/30 p-3 text-xs text-amber-100" role="alert" data-testid="event-sequence-validation-errors">
          <p className="font-semibold">현재 값으로는 저장할 수 없습니다.</p>
          <ul className="mt-1 list-disc pl-5">{errors.map((error, index) => <li key={`${error}-${index}`}>{error}</li>)}</ul>
        </div>
      ) : null}
      {disabled ? <p className="mt-3 text-xs text-amber-200">잠금 또는 활성 실전 상태에서는 실행 정의를 수정할 수 없습니다.</p> : null}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button tone="muted" disabled={disabled || saving || !changed} onClick={reset} data-testid="event-sequence-reset">변경 취소</Button>
        <Button tone="success" disabled={disabled || saving || !changed || errors.length > 0} onClick={() => void save()} data-testid="event-sequence-save">
          {saving ? "저장 중…" : "시퀀스 저장"}
        </Button>
        <span aria-live="polite" className="text-xs text-slate-300">{message}</span>
      </div>
    </section>
  );
}
