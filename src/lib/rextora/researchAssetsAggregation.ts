export type AssetCountSource =
  | { state: "available"; value: number; detail: string }
  | { state: "uncounted"; detail: string }
  | { state: "unavailable"; detail: string };

export type ResearchAssetProjection = {
  status: "complete" | "partial" | "unavailable";
  evaluatedStrategies?: number | null;
  stageBasicQualified?: number | null;
  recommendationEligibleStrategies?: number | null;
};

export type ResearchProjectionAssetCounts = {
  evaluated: AssetCountSource;
  basicPassed: AssetCountSource;
  recommendable: AssetCountSource;
};

export type AssetSourceLoadState = "idle" | "loading" | "success" | "error";

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

/** Sum only a complete enumeration of complete canonical per-job projections. */
export function aggregateResearchProjectionCounts(
  projections: ResearchAssetProjection[] | null,
  enumerationComplete: boolean,
): ResearchProjectionAssetCounts {
  if (projections === null) {
    const unavailable = { state: "unavailable", detail: "연구 결과 집계를 조회하지 못했습니다." } as const;
    return { evaluated: unavailable, basicPassed: unavailable, recommendable: unavailable };
  }
  if (!enumerationComplete) {
    const uncounted = { state: "uncounted", detail: "전체 연구 작업을 확인하지 않아 부분 합계를 표시하지 않습니다." } as const;
    return { evaluated: uncounted, basicPassed: uncounted, recommendable: uncounted };
  }
  if (projections.some((projection) => projection.status === "unavailable")) {
    const unavailable = { state: "unavailable", detail: "일부 작업의 canonical 결과 projection을 읽을 수 없습니다." } as const;
    return { evaluated: unavailable, basicPassed: unavailable, recommendable: unavailable };
  }
  if (projections.some((projection) => projection.status !== "complete" ||
    !isCount(projection.evaluatedStrategies) ||
    !isCount(projection.stageBasicQualified) ||
    !isCount(projection.recommendationEligibleStrategies))) {
    const uncounted = { state: "uncounted", detail: "일부 작업의 canonical 집계가 부분 상태라 전체 합계를 확정할 수 없습니다." } as const;
    return { evaluated: uncounted, basicPassed: uncounted, recommendable: uncounted };
  }

  const totals = projections.reduce((sum, projection) => ({
    evaluated: sum.evaluated + projection.evaluatedStrategies!,
    basicPassed: sum.basicPassed + projection.stageBasicQualified!,
    recommendable: sum.recommendable + projection.recommendationEligibleStrategies!,
  }), { evaluated: 0, basicPassed: 0, recommendable: 0 });
  if (!Object.values(totals).every(isCount)) {
    const unavailable = { state: "unavailable", detail: "합산 결과가 안전한 정수 범위를 벗어났습니다." } as const;
    return { evaluated: unavailable, basicPassed: unavailable, recommendable: unavailable };
  }
  return {
    evaluated: { state: "available", value: totals.evaluated, detail: "완전한 canonical 결과 projection 합계" },
    basicPassed: { state: "available", value: totals.basicPassed, detail: "완전한 canonical 결과 projection 합계" },
    recommendable: { state: "available", value: totals.recommendable, detail: "완전한 canonical 결과 projection 합계" },
  };
}

export function knownAssetCount(value: number | null | undefined, detail: string): AssetCountSource {
  return isCount(value)
    ? { state: "available", value, detail }
    : { state: "unavailable", detail: "저장된 집계 값이 없습니다." };
}

export function assetCountForLoadState(
  value: number | null | undefined,
  loadState: AssetSourceLoadState,
  detail: string,
): AssetCountSource {
  if (isCount(value)) return { state: "available", value, detail };
  if (loadState === "error" || loadState === "success") {
    return { state: "unavailable", detail: "조회 완료 상태에서 집계 값이 제공되지 않았습니다." };
  }
  return { state: "uncounted", detail: "집계 조회 전 또는 진행 중입니다." };
}

export function formatAssetCount(source: AssetCountSource): string {
  if (source.state === "available") return source.value.toLocaleString("ko-KR");
  return source.state === "uncounted" ? "미집계" : "조회 불가";
}
