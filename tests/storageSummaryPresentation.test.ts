import { describe, expect, it } from "vitest";
import {
  authorizedArchivedResearchCount,
  formatStorageBytes,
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
      cards: {
        totalBytes: { value: "4.0 KiB", statusLabel: "현재 검증 값" },
        totalJobs: { value: "11", statusLabel: "현재 검증 값" },
      },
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
      kind: "historical_complete",
      label: "마지막 검증 완료 집계 · 오래됨 · 현재 값 아님",
      valueLabel: "기준 시각 값 · 과거 완료",
      asOf,
    });
  });

  it("shows historical partial file and byte subtotals in their corresponding cards", () => {
    const result = storageAggregatePresentation({
      totalJobs: null,
      archivedJobs: null,
      totalTrialFiles: null,
      top10Files: null,
      totalBytes: null,
      inventoryComplete: false,
      cache: {
        state: "stale",
        reason: "legacy_partial",
        asOf,
        cachedDirectories: 265,
        cachedTrialFiles: 2_003_034,
        cachedTrialBytes: 1_565_541_511,
      },
    });
    expect(result).toMatchObject({
      kind: "historical_partial",
      label: "역사적 부분 캐시 · 전체 합계 아님 · 현재 값 아님",
      valueLabel: "역사적 부분값 · 전체 아님",
      asOf,
      cards: {
        totalBytes: { value: "1.5 GiB", statusLabel: "역사적 부분값 · 전체 아님" },
        totalJobs: { value: "미확인", statusLabel: "값 확인 불가" },
        totalTrialFiles: { value: "2,003,034", statusLabel: "역사적 부분값 · 전체 아님" },
        top10Files: { value: "미확인", statusLabel: "값 확인 불가" },
      },
    });
    expect(result.partialSubtotalLabel).toContain("캐시 디렉터리 265개");
    expect(result.partialSubtotalLabel).toContain("원본 파일 2,003,034개");
    expect(result.partialSubtotalLabel).toContain("캐시 용량 1.5 GiB");
    expect(result.partialSubtotalLabel).toContain("전체 합계 아님 · 과거 값");
    expect(result.partialSubtotalLabel).not.toContain("연구 기록 265개");
  });

  it("marks a non-stale partial aggregate as current and keeps unknown metrics unavailable", () => {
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
        asOf: null,
        cachedDirectories: null,
        cachedTrialFiles: 0,
        cachedTrialBytes: null,
      },
    });
    expect(result).toMatchObject({
      kind: "current_partial",
      label: "현재 부분 집계 · 전체 합계 미확인",
      asOf: null,
      cards: {
        totalBytes: { value: "미확인", statusLabel: "값 확인 불가" },
        totalTrialFiles: { value: "0", statusLabel: "현재 부분값 · 전체 아님" },
      },
    });
  });

  it("keeps stale partial state historical even when its timestamp is absent", () => {
    const result = storageAggregatePresentation({
      totalJobs: null,
      archivedJobs: null,
      totalTrialFiles: null,
      top10Files: null,
      totalBytes: null,
      inventoryComplete: false,
      cache: {
        state: "stale",
        reason: "legacy_partial",
        asOf: null,
        cachedDirectories: null,
        cachedTrialFiles: 7,
        cachedTrialBytes: null,
      },
    });
    expect(result.kind).toBe("historical_partial");
    expect(result.asOf).toBeNull();
  });

  it("fails closed for inconsistent complete and invalid cache metadata", () => {
    const incomplete = storageAggregatePresentation({
      totalJobs: null,
      archivedJobs: null,
      totalTrialFiles: null,
      top10Files: null,
      totalBytes: null,
      inventoryComplete: false,
      cache: {
        state: "complete",
        reason: "snapshot",
        asOf,
        cachedDirectories: 1,
        cachedTrialFiles: 1,
        cachedTrialBytes: 1,
      },
    });
    expect(incomplete.kind).toBe("unavailable");
    expect(incomplete.cards.totalTrialFiles.value).toBe("미확인");

    const invalid = storageAggregatePresentation({
      totalJobs: null,
      archivedJobs: null,
      totalTrialFiles: null,
      top10Files: null,
      totalBytes: null,
      inventoryComplete: false,
      cache: {
        state: "unavailable",
        reason: "invalid",
        asOf: "invalid timestamp",
        cachedDirectories: 12,
        cachedTrialFiles: 99,
        cachedTrialBytes: 4096,
      },
    });
    expect(invalid).toMatchObject({ kind: "unavailable", asOf: null });
    expect(invalid.cards.totalBytes.value).toBe("미확인");
  });

  it("formats binary byte units consistently and rejects invalid bytes", () => {
    expect(formatStorageBytes(0)).toBe("0 B");
    expect(formatStorageBytes(1024)).toBe("1.0 KiB");
    expect(formatStorageBytes(1_565_541_511)).toBe("1.5 GiB");
    expect(formatStorageBytes(-1)).toBeNull();
    expect(formatStorageBytes(1.5)).toBeNull();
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

  it("does not treat a short sparse page as the complete archive count when another page exists", () => {
    expect(authorizedArchivedResearchCount({
      requestedView: "archived",
      loadedView: "archived",
      loadState: "ready",
      returnedCount: 2,
      queryLimit: 40,
      hasMore: true,
    })).toMatchObject({
      count: null,
      label: "확인 불가",
      unavailableReason: "query_limit",
    });
  });

  it("accepts an exactly full page only when the server confirms there is no next page", () => {
    expect(authorizedArchivedResearchCount({
      requestedView: "archived",
      loadedView: "archived",
      loadState: "ready",
      returnedCount: 40,
      queryLimit: 40,
      hasMore: false,
    })).toMatchObject({ count: 40, label: "40", unavailableReason: null });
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
