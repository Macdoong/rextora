"use client";

import { useState } from "react";
import { Button } from "@/components/ui/primitives";
import type { CanonicalStrategyDefinition } from "@/src/lib/rextora/strategy/definition/types";
import {
  readEventSequenceRiskValues,
  type EventSequenceRiskValues,
  updateEventSequenceRiskValues,
} from "@/src/lib/rextora/strategy/definition/eventSequenceRiskEditor";

export function EventSequenceRiskEditor({
  definition,
  disabled,
  onSave,
}: {
  definition: CanonicalStrategyDefinition;
  disabled: boolean;
  onSave: (definition: CanonicalStrategyDefinition) => Promise<boolean>;
}) {
  const [initial] = useState(() => readEventSequenceRiskValues(definition));
  const [values, setValues] = useState<EventSequenceRiskValues | null>(initial);
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");

  if (!values) {
    return <p role="alert" className="text-sm text-amber-200">이벤트 시퀀스 실행 기준을 안전하게 읽지 못해 위험 설정 편집을 막았습니다.</p>;
  }

  const changed = initial != null && (
    values.stopLossAtrMult !== initial.stopLossAtrMult ||
    values.takeProfitAtrMult !== initial.takeProfitAtrMult ||
    values.maxHoldBars !== initial.maxHoldBars
  );

  async function save() {
    const result = updateEventSequenceRiskValues(definition, values!);
    if (!result.ok) {
      setMessage(result.error);
      return;
    }
    setSaving(true);
    setMessage("");
    try {
      const saved = await onSave(result.definition);
      setMessage(saved ? "위험 설정을 저장했습니다. 시퀀스 조건은 그대로 유지됩니다." : "저장하지 못했습니다. 원본 정의는 변경되지 않았습니다.");
    } catch {
      setMessage("저장하지 못했습니다. 원본 정의는 변경되지 않았습니다.");
    } finally {
      setSaving(false);
    }
  }

  return (
    <section className="mt-3 rounded-lg border border-slate-700 bg-slate-950/60 p-3" data-testid="event-sequence-risk-editor">
      <h4 className="text-sm font-semibold text-slate-100">실행 위험 설정</h4>
      <p className="mt-1 text-xs text-slate-400">
        시퀀스 조건은 읽기 전용으로 유지하고, Backtest 실행에 사용되는 손절·익절·최대 보유 값만 편집합니다.
      </p>
      <div className="mt-3 grid gap-3 sm:grid-cols-3">
        <label className="grid gap-1 text-xs text-slate-300">
          손절 (ATR 배수)
          <input aria-label="시퀀스 손절 ATR 배수" type="number" min="0" step="any" value={values.stopLossAtrMult} disabled={disabled || saving}
            onChange={(event) => setValues((current) => current ? { ...current, stopLossAtrMult: Number(event.target.value) } : current)}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
        </label>
        <label className="grid gap-1 text-xs text-slate-300">
          익절 (ATR 배수)
          <input aria-label="시퀀스 익절 ATR 배수" type="number" min="0" step="any" value={values.takeProfitAtrMult} disabled={disabled || saving}
            onChange={(event) => setValues((current) => current ? { ...current, takeProfitAtrMult: Number(event.target.value) } : current)}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
        </label>
        <label className="grid gap-1 text-xs text-slate-300">
          최대 보유 봉
          <input aria-label="시퀀스 최대 보유 봉" type="number" min="1" step="1" value={values.maxHoldBars} disabled={disabled || saving}
            onChange={(event) => setValues((current) => current ? { ...current, maxHoldBars: Number(event.target.value) } : current)}
            className="rounded border border-slate-700 bg-slate-900 px-2 py-1.5 text-sm text-white" />
        </label>
      </div>
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <Button tone="success" disabled={disabled || saving || !changed} onClick={() => void save()} data-testid="event-sequence-risk-save">
          {saving ? "저장 중…" : "위험 설정 저장"}
        </Button>
        <span aria-live="polite" className="text-xs text-slate-300">{message}</span>
      </div>
      {disabled ? <p className="mt-2 text-xs text-amber-200">잠금 또는 활성 실전 상태에서는 실행 정의를 수정할 수 없습니다.</p> : null}
    </section>
  );
}
