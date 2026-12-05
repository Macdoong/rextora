import type { ArenaGameplayMode, ArenaMode, ArenaPracticeContext, ArenaSession, ArenaSyntheticScenario } from "./types";

export const ARENA_SOURCE_LABELS: Record<ArenaMode, string> = {
  virtual: "가상 연습", live_paper: "Paper Trading",
};

export const ARENA_GAMEPLAY_LABELS: Record<ArenaGameplayMode, string> = {
  free_manual: "자유 매매", condition_based: "조건 기반 매매",
};

export const ARENA_SCENARIO_LABELS: Record<ArenaSyntheticScenario, string> = {
  mixed: "복합 시장", uptrend: "상승 추세", downtrend: "하락 추세",
  range: "횡보장", expansion: "급등락", reversal: "추세 반전",
};

export function validGameplay(value: unknown): value is ArenaGameplayMode {
  return value === "free_manual" || value === "condition_based";
}

export function validScenario(value: unknown): value is ArenaSyntheticScenario {
  return typeof value === "string" && Object.hasOwn(ARENA_SCENARIO_LABELS, value);
}

export function newPracticeContext(mode: ArenaMode, gameplay?: ArenaGameplayMode, scenario?: ArenaSyntheticScenario): ArenaPracticeContext {
  return {
    marketSource: mode,
    gameplayMode: gameplay ?? (mode === "virtual" ? "free_manual" : "condition_based"),
    syntheticScenario: mode === "virtual" ? scenario ?? "mixed" : null,
  };
}

export function isManualPractice(session: Pick<ArenaSession, "practice">): boolean {
  return session.practice?.gameplayMode === "free_manual";
}

export type ArenaPracticeFilter = {
  source: ArenaMode | "all";
  gameplay: ArenaGameplayMode | "all" | "legacy";
  scenario: ArenaSyntheticScenario | "all" | "legacy";
};

export const ALL_ARENA_PRACTICE: ArenaPracticeFilter = { source: "all", gameplay: "all", scenario: "all" };

export function matchesArenaPractice(mode: ArenaMode, practice: ArenaPracticeContext | undefined, filter: ArenaPracticeFilter): boolean {
  return (filter.source === "all" || mode === filter.source)
    && (filter.gameplay === "all" || (practice?.gameplayMode ?? "legacy") === filter.gameplay)
    && (filter.scenario === "all" || (mode === "virtual" && (practice?.syntheticScenario ?? "legacy") === filter.scenario));
}

export function arenaPracticeLabel(mode: ArenaMode, practice?: ArenaPracticeContext): string {
  const source = ARENA_SOURCE_LABELS[mode];
  const gameplay = practice ? ARENA_GAMEPLAY_LABELS[practice.gameplayMode] : "기존 기록 · 모드 미기록";
  const scenario = practice?.syntheticScenario ? ARENA_SCENARIO_LABELS[practice.syntheticScenario] : null;
  return [source, gameplay, scenario].filter(Boolean).join(" · ");
}
