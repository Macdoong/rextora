import { describe, expect, it } from "vitest";
import {
  authorizedArchivedResearchCount,
  storageAggregatePresentation,
} from "../components/rextora/results/storageSummaryPresentation";

const asOf = "2026-12-21T18:30:00.000Z";

function snapshot(overrides: Record<string, unknown> = {}) {
  return {
    totalJobs: 11,
    activeJobs: 8,
    archivedJobs: 3,
    totalTrialFiles: 101,
    top10Files: 11,
    totalBytes: 4096,
    inventoryComplete: true,
    cache: {
      state: "complete" as const,
      reason: "snapshot" as const,
      asOf,
      cachedDirectories: 4,
      cachedTrialFiles: 101,
      cachedTrialBytes: 2048,
    },
    ...overrides,
  };
}

describe("storage aggregate presentation", () => {
  it("identifies a fresh complete snapshot as the current verified aggregate", () => {
    expect(storageAggregatePresentation(snapshot())).toMatchObject({
      kind: "current_complete",
      label: "현재 검증 완료 집계",
      valueLabel: "현재 검증 값",
      asOf,
    });
  });

  it("keeps historical complete values labeled stale with their reference time", () => {
    const result = storageAggregatePresentation(snapshot({
      cache: {
        state: "stale",
        reason: "snapshot",
        asOf,
        cachedDirectories: 4,
        cachedTrialFiles: 101,
        cachedTrialBytes: 2048,
      },
    }));
    expect(result).toMatchObject({
      kind: "last_complete",
      label: "마지막 검증 완료 집계 · 오래됨 · 현재 값 아님",
      valueLabel: "기준 시각 값 · 오래됨",
      asOf,
    });
  });

  it("marks cached subtotals partial and never promotes them to store-wide totals", () => {
    const result = storageAggregatePresentation({
      totalJobs: null,
      archivedJobs: null,
      totalTrialFiles: null,
      top10Files: null,
      totalBytes: null,
      inventoryComplete: false,
      cache: {
        state: "partial",
        reason: "legacy_partial",
        asOf,
        cachedDirectories: 2,
        cachedTrialFiles: 7,
        cachedTrialBytes: 1234,
      },
    });
    expect(result).toMatchObject({
      kind: "partial",
      label: "캐시된 부분 집계 · 전체 합계 미확인",
      valueLabel: "부분 캐시 값 · 전체 아님",
      asOf,
    });
    expect(result.partialSubtotalLabel).toContain("원본 파일 7개");
    expect(result.partialSubtotalLabel).toContain("(전체 아님)");
  });

  it("labels missing and invalid cache values as unavailable rather than zero", () => {
    expect(storageAggregatePresentation({
      totalJobs: null,
      archivedJobs: null,
      totalTrialFiles: null,
      top10Files: null,
      totalBytes: null,
      cache: {
        state: "unavailable",
        reason: "missing",
        asOf: null,
        cachedDirectories: null,
        cachedTrialFiles: null,
        cachedTrialBytes: null,
      },
    })).toMatchObject({
      kind: "unavailable",
      label: "집계 값 확인 불가 · 저장된 캐시 없음 · 자동 집계를 시작하지 않습니다.",
      valueLabel: "확인 불가",
    });
  });
});

describe("authorized archived research count", () => {
  it("uses a short authorized archive response as the exact current count, including zero", () => {
    expect(authorizedArchivedResearchCount({
      requestedView: "archived",
      loadedView: "archived",
      loadState: "ready",
      returnedCount: 0,
    })).toMatchObject({ count: 0, label: "0", unavailableReason: null });
  });

  it("does not claim an exact total when the bounded response reaches its limit", () => {
    expect(authorizedArchivedResearchCount({
      requestedView: "archived",
      loadedView: "archived",
      loadState: "ready",
      returnedCount: 40,
    })).toMatchObject({
      count: null,
      label: "확인 불가",
      unavailableReason: "query_limit",
    });
  });

  it("explains when the authorized archive query has not run or failed", () => {
    expect(authorizedArchivedResearchCount({
      requestedView: "default",
      loadedView: "default",
      loadState: "ready",
      returnedCount: 8,
    }).detail).toContain("권한 적용된 보관 이력 조회 후");
    expect(authorizedArchivedResearchCount({
      requestedView: "archived",
      loadedView: null,
      loadState: "error",
      returnedCount: 0,
    })).toMatchObject({ count: null, unavailableReason: "request_failed" });
  });
});
