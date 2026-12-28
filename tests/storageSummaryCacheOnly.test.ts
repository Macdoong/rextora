import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { readStorageSummaryCacheOnly } from "../src/lib/rextora/strategySearch/storageSummaryCache";
import { buildStorageSummary, storageSummaryComputeStarts, takeTrialFileStatCount } from "../src/lib/rextora/strategySearch/storageSummary";
import { GET as storageGet } from "../app/api/rextora/strategy-search/storage-summary/route";
import { readArchivedResearchInventory } from "../src/lib/rextora/strategySearch/jobArchive";
import { createStrategySearchJobId } from "../src/lib/rextora/strategySearch/searchId";

const roots: string[] = [];
function root() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "rextora-cache-only-test-"));
  roots.push(dir);
  return dir;
}
function cache(dir: string, value: unknown) {
  fs.writeFileSync(path.join(dir, ".storage-summary-cache.json"), JSON.stringify(value));
}
afterEach(() => {
  vi.restoreAllMocks();
  for (const dir of roots.splice(0)) fs.rmSync(dir, { recursive: true, force: true });
});

describe("cache-only storage reads", () => {
  it("retains valid archive sidecars while marking malformed and linked records incomplete", async () => {
    const dir = root();
    const jobs = path.join(dir, "jobs");
    fs.mkdirSync(jobs);
    const id = createStrategySearchJobId();
    const record = { jobId: id, archivedAt: "2026-01-01T00:00:00.000Z", reason: "test", previousStatus: "completed" };
    fs.writeFileSync(path.join(jobs, `${id}.archive.json`), JSON.stringify(record));
    fs.writeFileSync(path.join(jobs, `${createStrategySearchJobId()}.archive.json`), "{");
    fs.writeFileSync(path.join(jobs, `${createStrategySearchJobId()}.archive.json`), "{}");
    const target = path.join(dir, "outside.json");
    fs.writeFileSync(target, "{}");
    fs.symlinkSync(target, path.join(jobs, `${createStrategySearchJobId()}.archive.json`));
    expect(readArchivedResearchInventory({ rootDir: dir })).toEqual({ records: [record], complete: false });
    const summary = await buildStorageSummary({ rootDir: dir, fillInBackground: false });
    expect(summary.activeJobs).toBeNull();
    expect(summary.archivedJobs).toBeNull();
    expect(summary.totalBytes).toBeNull();
  });
  it("requires authentication before attempting the cache read", async () => {
    const response = await storageGet(new Request("http://localhost/api/rextora/strategy-search/storage-summary"));
    expect(response.status).toBe(401);
  });
  it("returns missing and invalid without scanning or writing", () => {
    const dir = root();
    const before = storageSummaryComputeStarts();
    const syncList = vi.spyOn(fs, "readdirSync");
    const list = vi.spyOn(fs.promises, "readdir");
    const stat = vi.spyOn(fs.promises, "lstat");
    const write = vi.spyOn(fs, "writeFileSync");
    takeTrialFileStatCount();
    expect(readStorageSummaryCacheOnly({ rootDir: dir }).cache.reason).toBe("missing");
    expect(write).not.toHaveBeenCalled();
    vi.restoreAllMocks();
    cache(dir, { version: 1, trials: { bad: { files: -1, bytes: 2, mtimeMs: 1 } } });
    const invalid = readStorageSummaryCacheOnly({ rootDir: dir });
    expect(invalid.cache.reason).toBe("invalid");
    expect(invalid.totalBytes).toBeNull();
    expect(storageSummaryComputeStarts()).toBe(before);
    expect(takeTrialFileStatCount()).toBe(0);
    expect(syncList.mock.calls.length).toBe(0);
    expect(list.mock.calls.length).toBe(0);
    expect(stat.mock.calls.length).toBe(0);
  });

  it("preserves legacy partial subtotals and marks old cache stale", () => {
    const dir = root();
    cache(dir, { version: 1, trials: { a: { files: 3, bytes: 50, mtimeMs: 1 } } });
    const partial = readStorageSummaryCacheOnly({ rootDir: dir });
    expect(partial.cache).toMatchObject({ state: "partial", reason: "legacy_partial", cachedTrialFiles: 3 });
    expect(partial.totalTrialFiles).toBeNull();
    const old = new Date(Date.now() - 120_000);
    fs.utimesSync(path.join(dir, ".storage-summary-cache.json"), old, old);
    expect(readStorageSummaryCacheOnly({ rootDir: dir }).cache.state).toBe("stale");
  });

  it("reads an explicitly built snapshot without starting a second build", async () => {
    const dir = root();
    fs.mkdirSync(path.join(dir, "trials", "a"), { recursive: true });
    fs.writeFileSync(path.join(dir, "trials", "a", "1.json"), "abc");
    const summary = await buildStorageSummary({ rootDir: dir, fillInBackground: false });
    const before = storageSummaryComputeStarts();
    takeTrialFileStatCount();
    const directoryReads = vi.spyOn(fs.promises, "readdir");
    const trialStats = vi.spyOn(fs.promises, "lstat");
    const writes = vi.spyOn(fs, "writeFileSync");
    const read = () => readStorageSummaryCacheOnly({ rootDir: dir });
    const results = await Promise.all(Array.from({ length: 12 }, async () => read()));
    for (const result of results) {
      expect(result.cache.state).toBe("complete");
      expect(result.totalTrialFiles).toBe(summary.totalTrialFiles);
      expect(result.totalBytes).toBe(summary.totalBytes);
    }
    expect(storageSummaryComputeStarts()).toBe(before);
    expect(takeTrialFileStatCount()).toBe(0);
    expect(directoryReads).not.toHaveBeenCalled();
    expect(trialStats).not.toHaveBeenCalled();
    expect(writes).not.toHaveBeenCalled();
  });

  it("rejects a symlink instead of following it", () => {
    const dir = root();
    fs.writeFileSync(path.join(dir, "other"), "{}");
    fs.symlinkSync(path.join(dir, "other"), path.join(dir, ".storage-summary-cache.json"));
    expect(readStorageSummaryCacheOnly({ rootDir: dir }).cache.reason).toBe("invalid");
  });

  it("does not start or join an existing maintenance build", async () => {
    const dir = root();
    fs.mkdirSync(path.join(dir, "trials", "a"), { recursive: true });
    fs.writeFileSync(path.join(dir, "trials", "a", "1.json"), "abc");
    const maintenance = buildStorageSummary({ rootDir: dir, fillInBackground: false });
    const starts = storageSummaryComputeStarts();
    const read = readStorageSummaryCacheOnly({ rootDir: dir });
    expect(read.cache.state).toBe("unavailable");
    expect(storageSummaryComputeStarts()).toBe(starts);
    await maintenance;
  });

  it("rejects malformed snapshots and retains stale snapshot provenance", async () => {
    const dir = root();
    cache(dir, { version: 1, trials: {}, snapshot: { capturedAt: "invalid", summary: {} } });
    expect(readStorageSummaryCacheOnly({ rootDir: dir }).cache.reason).toBe("invalid");
    const summary = await buildStorageSummary({ rootDir: dir, fillInBackground: false });
    cache(dir, { version: 1, trials: {}, snapshot: {
      capturedAt: new Date(Date.now() - 120_000).toISOString(), summary,
    } });
    const read = readStorageSummaryCacheOnly({ rootDir: dir });
    expect(read.cache.state).toBe("stale");
    expect(read.totalJobs).toBe(summary.totalJobs);
  });
});
