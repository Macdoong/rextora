import fs from "node:fs";
import path from "node:path";
import { strategySearchRoot } from "../storage/runtimePaths";
import type { StorageSummary } from "./storageSummary";

/** A snapshot is an observation at capturedAt, not a live inventory. */
export type StorageSummarySnapshot = { capturedAt: string; summary: StorageSummary };
export type StorageCacheState = "complete" | "partial" | "stale" | "unavailable";
export type CachedStorageSummary = {
  totalJobs: number | null;
  activeJobs: number | null;
  archivedJobs: number | null;
  totalTrialFiles: number | null;
  top10Files: number | null;
  totalBytes: number | null;
  inventoryComplete: boolean;
  rawTrialRetentionPolicy: string | null;
  cache: {
    state: StorageCacheState;
    reason: "snapshot" | "legacy_partial" | "missing" | "invalid";
    asOf: string | null;
    lookupMs: number;
    /** Subtotal of cached directories only; not a store-wide total. */
    cachedDirectories: number | null;
    cachedTrialFiles: number | null;
    cachedTrialBytes: number | null;
  };
};

const MAX_CACHE_BYTES = 8 * 1024 * 1024;
const FRESH_MS = 60_000;
const MAX_CLOCK_ROUNDING_MS = 5;
const count = (v: unknown): v is number => Number.isSafeInteger(v) && (v as number) >= 0;

function validSnapshot(value: unknown): value is StorageSummarySnapshot {
  if (!value || typeof value !== "object") return false;
  const { capturedAt, summary: s } = value as Partial<StorageSummarySnapshot>;
  return typeof capturedAt === "string" && Number.isFinite(Date.parse(capturedAt)) &&
    !!s && count(s.totalJobs) &&
    ((count(s.activeJobs) && count(s.archivedJobs) && s.activeJobs + s.archivedJobs === s.totalJobs) ||
      (s.inventoryComplete === false && s.activeJobs === null && s.archivedJobs === null)) &&
    (s.totalTrialFiles === null || count(s.totalTrialFiles)) &&
    (s.top10Files === null || count(s.top10Files)) &&
    (s.totalBytes === null || count(s.totalBytes)) &&
    typeof s.inventoryComplete === "boolean" && typeof s.rawTrialRetentionPolicy === "string";
}

/**
 * Reads exactly one existing cache file. No directory listing, trial stat,
 * aggregation, cache write, or background work is permitted on this path.
 */
export function readStorageSummaryCacheOnly(options?: { rootDir?: string }): CachedStorageSummary {
  const start = performance.now();
  const empty = (reason: "missing" | "invalid"): CachedStorageSummary => ({
    totalJobs: null, activeJobs: null, archivedJobs: null, totalTrialFiles: null,
    top10Files: null, totalBytes: null, inventoryComplete: false, rawTrialRetentionPolicy: null,
    cache: { state: "unavailable", reason, asOf: null, lookupMs: performance.now() - start,
      cachedDirectories: null, cachedTrialFiles: null, cachedTrialBytes: null },
  });
  const file = path.join(path.resolve(options?.rootDir ?? strategySearchRoot()), ".storage-summary-cache.json");
  let fd: number | undefined;
  try {
    fd = fs.openSync(file, fs.constants.O_RDONLY | (fs.constants.O_NOFOLLOW ?? 0));
    const stat = fs.fstatSync(fd);
    if (!stat.isFile() || stat.size > MAX_CACHE_BYTES) return empty("invalid");
    const buffer = Buffer.alloc(stat.size);
    let offset = 0;
    while (offset < buffer.length) {
      const read = fs.readSync(fd, buffer, offset, buffer.length - offset, null);
      if (read === 0) return empty("invalid");
      offset += read;
    }
    const data: unknown = JSON.parse(buffer.toString("utf8"));
    if (!data || typeof data !== "object") return empty("invalid");
    const cache = data as { version?: unknown; trials?: unknown; snapshot?: unknown };
    if (cache.version !== 1 || !cache.trials || typeof cache.trials !== "object" || Array.isArray(cache.trials)) return empty("invalid");
    let files = 0, bytes = 0, directories = 0;
    for (const entry of Object.values(cache.trials)) {
      if (!entry || typeof entry !== "object" || !Number.isFinite(entry.mtimeMs) ||
          !count(entry.files) || !count(entry.bytes)) return empty("invalid");
      files += entry.files; bytes += entry.bytes; directories += 1;
      if (!count(files) || !count(bytes)) return empty("invalid");
    }
    if (cache.snapshot !== undefined && !validSnapshot(cache.snapshot)) return empty("invalid");
    const snapshot = validSnapshot(cache.snapshot) ? cache.snapshot : null;
    const asOf = snapshot?.capturedAt ?? stat.mtime.toISOString();
    const age = Date.now() - Date.parse(asOf);
    const stale = age < -MAX_CLOCK_ROUNDING_MS || age > FRESH_MS;
    const complete = !!snapshot && snapshot.summary.inventoryComplete &&
      snapshot.summary.totalTrialFiles !== null && snapshot.summary.top10Files !== null &&
      snapshot.summary.totalBytes !== null;
    return {
      ...(snapshot?.summary ?? { totalJobs: null, activeJobs: null, archivedJobs: null,
        totalTrialFiles: null, top10Files: null, totalBytes: null,
        inventoryComplete: false, rawTrialRetentionPolicy: null }),
      cache: { state: stale ? "stale" : complete ? "complete" : "partial",
        reason: snapshot ? "snapshot" : "legacy_partial", asOf, lookupMs: performance.now() - start,
        cachedDirectories: directories, cachedTrialFiles: files, cachedTrialBytes: bytes },
    };
  } catch (error) {
    return empty((error as NodeJS.ErrnoException).code === "ENOENT" ? "missing" : "invalid");
  } finally {
    if (fd !== undefined) fs.closeSync(fd);
  }
}
