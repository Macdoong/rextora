"use client";

import { PATTERN_PARAMETER_CATALOG } from "@/src/lib/rextora/patternParameterCatalog";
import { buildCatalogPatternBlocks, isPatternFamilyId, type StrategySearchOperatorFormState } from "../formDefaults";
import type { PatternCombinationBlockConfig } from "../types";

const roles = ["entry_zone", "trend_filter", "confirmation", "invalidation", "stop_placement", "take_profit", "exit_filter"] as const;
const roleLabels = ["진입", "추세 필터", "확인", "무효화", "손절 배치", "익절", "청산 필터"];
const templates = [
  ["single", "단일", ["order_block"]],
  ["confluence", "중첩", ["order_block", "fvg"]],
  ["entry_confirmation", "진입 + 확인", ["order_block", "fvg"]],
  ["ordered_sequence", "순서", ["order_block", "fvg"]],
  ["breakout_retest", "돌파 후 재진입", ["trendline", "support_resistance"]],
  ["zone_confluence", "존 중첩", ["order_block", "fvg", "support_resistance"]],
  ["invalidation_composite", "복합 무효화", ["order_block", "fvg"]],
] as const;

/** Uses the same catalog and serialized blocks as the existing Search form. */
export function PatternCombinationEditor({ form, onChange }: {
  form: StrategySearchOperatorFormState;
  onChange: (form: StrategySearchOperatorFormState) => void;
}) {
  const families = form.selectedSpaceIds.filter((id) => id in PATTERN_PARAMETER_CATALOG);
  if (!families.length) return null;
  if (families.length > 4) return <p className="field">복합 패턴 편집은 최대 4개 계열을 선택한 뒤 사용할 수 있습니다.</p>;
  const blocks = buildCatalogPatternBlocks(families, form.patternCombinationTemplate, form.patternCombinationBlocks);
  function update(id: string, patch: Partial<PatternCombinationBlockConfig>) {
    onChange({ ...form, patternCombinationFamilies: families,
      patternCombinationBlocks: blocks.map((b) => b.id === id ? { ...b, ...patch } : b) });
  }
  function move(index: number, direction: number) {
    const next = [...blocks];
    const target = index + direction;
    if (index === 0 || target < 1 || target >= next.length) return;
    [next[index], next[target]] = [next[target]!, next[index]!];
    const ordered = next.map((b, order) => ({ ...b, order }));
    const orderedFamilies = ordered.map((b) => b.family);
    onChange({ ...form, patternCombinationFamilies: orderedFamilies, patternCombinationBlocks: ordered,
      selectedSpaceIds: [...form.selectedSpaceIds.filter((id) => !families.includes(id)), ...orderedFamilies] });
  }
  return <details className="field pattern-combination-editor">
    <summary>패턴 블록 · 실패 정책 세부 설정</summary>
    <label>조합 템플릿 <select className="input" value={form.patternCombinationTemplate} onChange={(e) => {
      const template = templates.find(([id]) => id === e.target.value);
      if (!template) return;
      const [id, , selected] = template;
      onChange({ ...form, patternCombinationTemplate: id, patternCombinationFamilies: [...selected],
        patternCombinationOperator: id === "ordered_sequence" || id === "breakout_retest" ? "sequence" : "and",
        selectedSpaceIds: [...form.selectedSpaceIds.filter((s) => !isPatternFamilyId(s)), ...selected],
        patternCombinationBlocks: buildCatalogPatternBlocks(selected, id, blocks) });
    }}>{templates.map(([id, label]) => <option key={id} value={id}>{label}</option>)}</select></label>
    {form.patternCombinationOperator === "weighted_score" ? <label>가중 점수 기준 <input className="input" type="number" min="0" step="any" value={form.patternCombinationWeightedThreshold}
      onChange={(e) => onChange({ ...form, patternCombinationWeightedThreshold: e.target.value, patternCombinationFamilies: families, patternCombinationBlocks: blocks })} /></label> : null}
    <label>실패 시 청산 정책{" "}
      <select className="input" value={form.patternCombinationFailurePolicy} onChange={(e) =>
        onChange({ ...form, patternCombinationFamilies: families, patternCombinationBlocks: blocks,
          patternCombinationFailurePolicy: e.target.value as StrategySearchOperatorFormState["patternCombinationFailurePolicy"] })}>
        <option value="any">하나라도 실패</option><option value="all">모두 실패</option><option value="majority">절반 초과 실패</option>
      </select>
    </label>
    {blocks.map((block, index) => <details key={block.id} className="field">
      <summary>{index + 1}. {block.family} · 블록 설정</summary>
      <div className="form-split-3">
        <label>역할 <select className="input" disabled={index === 0} value={block.role} onChange={(e) => update(block.id, { role: e.target.value as typeof block.role })}>
          {roles.map((role, i) => index === 0 || role !== "entry_zone" ? <option key={role} value={role}>{roleLabels[i]}</option> : null)}
        </select></label>
        <label><input type="checkbox" checked={block.required !== false} onChange={(e) => update(block.id, { required: e.target.checked })} /> 필수 블록</label>
        <div><button type="button" disabled={index <= 1} onClick={() => move(index, -1)}>앞으로</button>{" "}
          <button type="button" disabled={index === 0 || index === blocks.length - 1} onClick={() => move(index, 1)}>뒤로</button></div>
        {form.patternCombinationOperator === "weighted_score" ? <label>가중치 <input className="input" type="number" min="0.01" max="100" step="0.01" value={block.weight ?? 1} onChange={(e) => update(block.id, { weight: Number(e.target.value) })} /></label> : null}
        {form.patternCombinationOperator === "priority" ? <label>우선순위 <input className="input" type="number" min="0" step="1" value={block.priority ?? index} onChange={(e) => update(block.id, { priority: Number(e.target.value) })} /></label> : null}
        {PATTERN_PARAMETER_CATALOG[block.family].map((entry) => {
          const value = block.params[entry.key] ?? entry.default;
          const change = (v: number | string | boolean) => update(block.id, { params: { ...block.params, [entry.key]: v } });
          return <label key={entry.key}>{entry.labelKo}{" "}
            {entry.type === "enum" ? <select className="input" value={String(value)} onChange={(e) => change(e.target.value)}>
              {(entry.allowedEnumValues ?? []).map((option) => <option key={String(option)} value={String(option)}>{String(option)}</option>)}
            </select> : entry.type === "bool" ? <input type="checkbox" checked={Boolean(value)} onChange={(e) => change(e.target.checked)} /> :
              <input className="input" type="number" min={typeof entry.min === "number" ? entry.min : undefined} max={typeof entry.max === "number" ? entry.max : undefined} step={entry.step ?? "any"} value={String(value ?? "")} onChange={(e) => change(Number(e.target.value))} />}
          </label>;
        })}
      </div>
    </details>)}
  </details>;
}
