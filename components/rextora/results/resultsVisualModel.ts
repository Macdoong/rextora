/** Presentational models for Results. Display only — does not change stored metrics. */

export type PipelineNode = {
  id: "evaluated" | "qualified" | "review";
  label: string;
  value: number | null;
};

function finiteCount(value: number | null | undefined): number | null {
  if (value == null || !Number.isFinite(value)) return null;
  return value;
}

/** Exact stage counts. Missing numbers stay null so the UI does not invent them. */
export function summaryPipelineNodes(counts: {
  evaluated?: number | null;
  qualified?: number | null;
  review?: number | null;
}): PipelineNode[] {
  return [
    { id: "evaluated", label: "평가", value: finiteCount(counts.evaluated) },
    { id: "qualified", label: "합격", value: finiteCount(counts.qualified) },
    { id: "review", label: "검토 대상", value: finiteCount(counts.review) },
  ];
}

export type ScatterPoint = {
  id: string;
  /** Maximum drawdown magnitude (absolute fraction). */
  x: number;
  /** Net return fraction, sign preserved. */
  y: number;
  qualified: boolean;
};

export function candidateScatterModel(
  rows: Array<{
    id: string;
    netReturn: number | null;
    maxDrawdown: number | null;
    qualified?: boolean | null;
  }>,
): { points: ScatterPoint[]; excluded: number } {
  const points: ScatterPoint[] = [];
  let excluded = 0;
  for (const row of rows) {
    if (
      row.netReturn == null ||
      row.maxDrawdown == null ||
      !Number.isFinite(row.netReturn) ||
      !Number.isFinite(row.maxDrawdown)
    ) {
      excluded += 1;
      continue;
    }
    points.push({
      id: row.id,
      x: Math.abs(row.maxDrawdown),
      y: row.netReturn,
      qualified: row.qualified === true,
    });
  }
  return { points, excluded };
}

export type LifecycleState = "complete" | "current" | "not_started" | "unavailable";

export type LifecycleStage = {
  id: "registered" | "backtest" | "paper" | "live";
  label: string;
  state: LifecycleState;
};

/**
 * Discrete lifecycle. `null` means the record does not prove the stage.
 * A later stage does not imply an earlier one.
 */
export function libraryLifecycleRail(input: {
  registered: boolean | null;
  backtest: boolean | null;
  paper: boolean | null;
  liveCandidate: boolean | null;
}): LifecycleStage[] {
  const stages: Array<{
    id: LifecycleStage["id"];
    label: string;
    on: boolean | null;
  }> = [
    { id: "registered", label: "등록", on: input.registered },
    { id: "backtest", label: "백테스트", on: input.backtest },
    { id: "paper", label: "모의매매", on: input.paper },
    { id: "live", label: "실전 후보", on: input.liveCandidate },
  ];
  let latestOn = -1;
  stages.forEach((stage, index) => {
    if (stage.on === true) latestOn = index;
  });
  return stages.map((stage, index) => {
    if (stage.on == null) {
      return { id: stage.id, label: stage.label, state: "unavailable" };
    }
    if (stage.on && index === latestOn) {
      return { id: stage.id, label: stage.label, state: "current" };
    }
    if (stage.on) {
      return { id: stage.id, label: stage.label, state: "complete" };
    }
    return { id: stage.id, label: stage.label, state: "not_started" };
  });
}

export function customerRecommendationCopy(input: {
  reasons: Array<string | null | undefined>;
  cautions: Array<string | null | undefined>;
}): { reasons: string[]; cautions: string[] } {
  const take = (items: Array<string | null | undefined>, limit: number) => {
    const out: string[] = [];
    for (const item of items) {
      const text = item?.trim() ?? "";
      if (!text || out.includes(text)) continue;
      out.push(text);
      if (out.length >= limit) break;
    }
    return out;
  };
  return {
    reasons: take(input.reasons, 3),
    cautions: take(input.cautions, 2),
  };
}

export function groupHistoryByDate<T>(
  rows: readonly T[],
  at: (row: T) => string | null | undefined,
): Array<{ key: string; label: string; items: T[] }> {
  const groups: Array<{ key: string; label: string; items: T[] }> = [];
  for (const row of rows) {
    const raw = at(row);
    const date = raw ? new Date(raw) : null;
    const valid = date != null && !Number.isNaN(date.getTime());
    const key = valid ? date!.toISOString().slice(0, 10) : "undated";
    const label = valid
      ? date!.toLocaleDateString("ko-KR", { month: "long", day: "numeric" })
      : "날짜 없음";
    const last = groups[groups.length - 1];
    if (last && last.key === key) last.items.push(row);
    else groups.push({ key, label, items: [row] });
  }
  return groups;
}

/** Exact passed/evaluated ratio. Not a progress or completion metric. */
export function historyPassShare(
  evaluated: number | null | undefined,
  passed: number | null | undefined,
): { widthPct: number; label: string } | null {
  if (
    evaluated == null ||
    passed == null ||
    !Number.isFinite(evaluated) ||
    !Number.isFinite(passed) ||
    evaluated <= 0
  ) {
    return null;
  }
  const widthPct = Math.max(0, Math.min(100, (passed / evaluated) * 100));
  return {
    widthPct,
    label: `합격 ${passed.toLocaleString("ko-KR")} / 평가 ${evaluated.toLocaleString("ko-KR")}`,
  };
}
