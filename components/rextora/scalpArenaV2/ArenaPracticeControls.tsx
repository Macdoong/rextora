"use client";

import { ARENA_GAMEPLAY_LABELS, ARENA_SCENARIO_LABELS, ARENA_SOURCE_LABELS, validGameplay, validScenario, type ArenaPracticeFilter } from "@/src/lib/rextora/scalpArena/practice";
import type { ArenaGameplayMode, ArenaMode, ArenaSyntheticScenario } from "@/src/lib/rextora/scalpArena/types";

export interface ArenaPracticeSelectionProps {
  source: ArenaMode;
  gameplay: ArenaGameplayMode | "legacy";
  scenario: ArenaSyntheticScenario | "legacy";
  locked: boolean;
  lockReason?: string;
  onGameplay: (mode: ArenaGameplayMode) => void;
  onScenario: (scenario: ArenaSyntheticScenario) => void;
}

export function ArenaPracticeSelection({ source, gameplay, scenario, locked, lockReason, onGameplay, onScenario }: ArenaPracticeSelectionProps) {
  return <div className="arena-filters v2-practice-options" data-testid="arena-practice-options">
    <label>매매 방식
      <select aria-label="매매 방식" value={gameplay} disabled={locked} aria-describedby={locked ? "arena-practice-lock" : undefined}
        onChange={(event) => { if (validGameplay(event.target.value)) onGameplay(event.target.value); }}>
        {gameplay === "legacy" ? <option value="legacy">기존 세션 · 조건 기반 적용</option> : null}
        {Object.entries(ARENA_GAMEPLAY_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    {source === "virtual" ? <label>시장 시나리오
      <select aria-label="시장 시나리오" value={scenario} disabled={locked} aria-describedby={locked ? "arena-practice-lock" : undefined}
        onChange={(event) => { if (validScenario(event.target.value)) onScenario(event.target.value); }}>
        {scenario === "legacy" ? <option value="legacy">기존 시세 · 시나리오 미기록</option> : null}
        {Object.entries(ARENA_SCENARIO_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label> : <p>실시간 모의매매는 공개 시세를 사용하며 가상 시나리오를 적용하지 않습니다.</p>}
    {locked && lockReason ? <p id="arena-practice-lock">{lockReason}</p> : null}
  </div>;
}

export function ArenaPracticeFilters({ value, onChange }: { value: ArenaPracticeFilter; onChange: (value: ArenaPracticeFilter) => void }) {
  return <div className="arena-filters v2-practice-options" aria-label="모의 기록 분류">
    <label>시세 출처
      <select aria-label="시세 출처 필터" value={value.source} onChange={(event) => {
        const source = event.target.value as ArenaPracticeFilter["source"];
        onChange({ ...value, source, scenario: source === "live_paper" ? "all" : value.scenario });
      }}>
        <option value="all">전체 출처</option>
        {Object.entries(ARENA_SOURCE_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    <label>매매 방식
      <select aria-label="매매 방식 필터" value={value.gameplay} onChange={(event) => onChange({ ...value, gameplay: event.target.value as ArenaPracticeFilter["gameplay"] })}>
        <option value="all">전체 방식</option><option value="legacy">모드 미기록</option>
        {Object.entries(ARENA_GAMEPLAY_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
    <label>시장 시나리오
      <select aria-label="시장 시나리오 필터" value={value.scenario} disabled={value.source === "live_paper"}
        onChange={(event) => onChange({ ...value, scenario: event.target.value as ArenaPracticeFilter["scenario"] })}>
        <option value="all">전체 시나리오</option><option value="legacy">시나리오 미기록</option>
        {Object.entries(ARENA_SCENARIO_LABELS).map(([id, label]) => <option key={id} value={id}>{label}</option>)}
      </select>
    </label>
  </div>;
}
