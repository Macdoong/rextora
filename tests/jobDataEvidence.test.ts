import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import {
  createJobDataEvidenceAttempt,
  hashCandleInput,
  listJobDataEvidenceAttempts,
  sameJobDataEvidenceSnapshot,
  saveJobDataEvidenceAttempt,
} from "@/src/lib/rextora/strategySearch/jobDataEvidence";
import type { OhlcvCandle } from "@/src/lib/rextora/data/ohlcvTypes";

const roots: string[] = [];
const jobId = "search_aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function tempStore() {
  const rootDir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-data-evidence-"));
  roots.push(rootDir);
  return { rootDir };
}

afterEach(() => {
  for (const root of roots.splice(0)) fs.rmSync(root, { recursive: true, force: true });
});

describe("Strategy Search candle input evidence", () => {
  it("persists an attempt and exact per-window candle manifest without raw candles", () => {
    const store = tempStore();
    const attempt = createJobDataEvidenceAttempt({
      jobId,
      attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      source: "binance_historical",
      dataVersion: "binance-v1",
      now: "2026-01-01T00:00:00.000Z",
    });
    const completed = {
      ...attempt,
      updatedAt: "2026-01-01T00:00:01.000Z",
      status: "captured" as const,
      windows: [{
        symbol: "BTCUSDT",
        timeframe: "15m",
        windowId: "train",
        requestedFromUtc: "2025-01-01T00:00:00.000Z",
        requestedToUtc: "2025-01-02T00:00:00.000Z",
        actualFirstCandleUtc: "2025-01-01T00:00:00.000Z",
        actualLastCandleUtc: "2025-01-01T23:45:00.000Z",
        candleCount: 96,
        candleSha256: "b".repeat(64),
        pagesFetched: 1,
        expectedBars: 96,
        paginationTerminatedBy: "range_end",
      }],
    };

    saveJobDataEvidenceAttempt(attempt, store);
    saveJobDataEvidenceAttempt(completed, store);
    const [persisted] = listJobDataEvidenceAttempts(jobId, store);

    expect(persisted).toEqual(completed);
    const serialized = fs.readFileSync(
      path.join(store.rootDir, "jobs", `${jobId}.data-evidence`, `${attempt.attemptId}.json`),
      "utf8",
    );
    expect(serialized).not.toContain('"open"');
    expect(serialized).toContain("candleSha256");
  });

  it("hashes normalized OHLCV inputs deterministically and detects changed candle values", () => {
    const candles: OhlcvCandle[] = [
      { openTime: 1, open: 10, high: 12, low: 9, close: 11, volume: 20, closeTime: 2 },
      { openTime: 3, open: 11, high: 13, low: 10, close: 12, volume: 22, closeTime: 4 },
    ];
    const first = hashCandleInput(candles);

    expect(first).toMatch(/^[a-f0-9]{64}$/);
    expect(hashCandleInput(candles)).toBe(first);
    expect(hashCandleInput([...candles].reverse())).not.toBe(first);
    expect(hashCandleInput([{ ...candles[0]!, close: 10.5 }, candles[1]!])).not.toBe(first);
  });

  it("compares economic snapshots while ignoring loader telemetry and window ordering", () => {
    const base = createJobDataEvidenceAttempt({
      jobId,
      attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      source: "binance_historical",
      dataVersion: "binance-v1",
    });
    const captured = {
      ...base,
      status: "captured" as const,
      windows: [
        {
          symbol: "BTCUSDT",
          timeframe: "15m",
          windowId: "train",
          requestedFromUtc: "2025-01-01T00:00:00.000Z",
          requestedToUtc: "2025-01-02T00:00:00.000Z",
          actualFirstCandleUtc: "2025-01-01T00:00:00.000Z",
          actualLastCandleUtc: "2025-01-01T23:45:00.000Z",
          candleCount: 96,
          candleSha256: "b".repeat(64),
          pagesFetched: 1,
          expectedBars: 96,
          paginationTerminatedBy: "range_end",
          regimeContextEvidence: {
            status: "captured",
            source: "binance_historical",
            timeframe: "1h",
            requestedFromUtc: "2024-12-01T00:00:00.000Z",
            requestedToUtc: "2024-12-31T00:00:00.000Z",
            actualFirstCandleUtc: "2024-12-01T00:00:00.000Z",
            actualLastCandleUtc: "2024-12-31T00:00:00.000Z",
            candleCount: 31,
            candleSha256: "c".repeat(64),
          },
        },
      ],
    };
    const resumed = {
      ...captured,
      attemptId: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
      startedAt: "2026-01-02T00:00:00.000Z",
      windows: captured.windows.map((window) => ({
        ...window,
        pagesFetched: 4,
        paginationTerminatedBy: "provider_page_limit",
      })),
    };

    expect(sameJobDataEvidenceSnapshot(captured, resumed)).toBe(true);
    expect(sameJobDataEvidenceSnapshot(captured, {
      ...resumed,
      windows: resumed.windows.map((window) => ({
        ...window,
        candleSha256: "c".repeat(64),
      })),
    })).toBe(false);
    expect(sameJobDataEvidenceSnapshot(captured, {
      ...resumed,
      windows: resumed.windows.map((window) => ({
        ...window,
        regimeContextEvidence: {
          ...window.regimeContextEvidence!,
          candleSha256: "d".repeat(64),
        },
      })),
    })).toBe(false);
    expect(sameJobDataEvidenceSnapshot(captured, {
      ...resumed,
      dataVersion: "binance-v2",
    })).toBe(false);
  });

  it("does not allow an invalid job id to escape the store root", () => {
    expect(() => listJobDataEvidenceAttempts("../other" as never, tempStore()))
      .toThrow("invalid strategy-search job id");
  });

  it("refuses to overwrite a valid persisted attempt with malformed evidence", () => {
    const store = tempStore();
    const attempt = createJobDataEvidenceAttempt({
      jobId,
      attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      source: "binance_historical",
      dataVersion: "binance-v1",
      now: "2026-01-01T00:00:00.000Z",
    });
    saveJobDataEvidenceAttempt(attempt, store);
    const file = path.join(
      store.rootDir,
      "jobs",
      `${jobId}.data-evidence`,
      `${attempt.attemptId}.json`,
    );
    const originalBytes = fs.readFileSync(file, "utf8");

    expect(() => saveJobDataEvidenceAttempt({
      ...attempt,
      source: "invalid-source" as never,
    }, store)).toThrow("INVALID_JOB_DATA_EVIDENCE");
    expect(fs.readFileSync(file, "utf8")).toBe(originalBytes);
  });

  it.each([
    ["attempt id must match its persisted filename", (record: Record<string, unknown>) => {
      record.attemptId = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";
    }],
    ["unsupported source is rejected", (record: Record<string, unknown>) => {
      record.source = "unknown";
    }],
    ["invalid update timestamps are rejected", (record: Record<string, unknown>) => {
      record.updatedAt = "not-a-timestamp";
    }],
    ["invalid window hash is rejected", (record: Record<string, unknown>) => {
      (record.windows as Array<Record<string, unknown>>)[0]!.candleSha256 = "not-a-sha256";
    }],
    ["unsafe window counts are rejected", (record: Record<string, unknown>) => {
      (record.windows as Array<Record<string, unknown>>)[0]!.candleCount = Number.MAX_SAFE_INTEGER + 1;
    }],
  ])("fails closed when persisted evidence is malformed: %s", (_label, mutate) => {
    const store = tempStore();
    const attempt = createJobDataEvidenceAttempt({
      jobId,
      attemptId: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
      source: "binance_historical",
      dataVersion: "binance-v1",
      now: "2026-01-01T00:00:00.000Z",
    });
    const valid = {
      ...attempt,
      status: "captured" as const,
      updatedAt: "2026-01-01T00:00:01.000Z",
      windows: [{
        symbol: "BTCUSDT",
        timeframe: "15m",
        windowId: "train",
        requestedFromUtc: "2025-01-01T00:00:00.000Z",
        requestedToUtc: "2025-01-02T00:00:00.000Z",
        actualFirstCandleUtc: "2025-01-01T00:00:00.000Z",
        actualLastCandleUtc: "2025-01-01T23:45:00.000Z",
        candleCount: 96,
        candleSha256: "b".repeat(64),
        pagesFetched: 1,
        expectedBars: 96,
        paginationTerminatedBy: "range_end",
      }],
    };
    saveJobDataEvidenceAttempt(valid, store);
    const file = path.join(
      store.rootDir,
      "jobs",
      `${jobId}.data-evidence`,
      `${attempt.attemptId}.json`,
    );
    const record = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    mutate(record);
    const malformedBytes = JSON.stringify(record);
    fs.writeFileSync(file, malformedBytes);

    expect(() => listJobDataEvidenceAttempts(jobId, store)).toThrow("INVALID_JOB_DATA_EVIDENCE");
    expect(fs.readFileSync(file, "utf8")).toBe(malformedBytes);
  });
});
