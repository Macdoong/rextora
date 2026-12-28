/**
 * Aggregate storage footprint for Strategy Search artifacts (jobs, trials, Top-10).
 *
 * Trial byte totals are cached per job directory, keyed by that directory's mtime.
 * Trial files are write-once; create and delete change the directory mtime, so a
 * matching mtime reuses the previous exact file count and byte total.
 */

import fs from "node:fs";
import path from "node:path";
import { listSearchJobs, type StrategySearchStoreOptions } from "./jobStore";
import { getRawTrialRetentionPolicy } from "./rawTrialRetention";
import { readArchivedResearchInventory } from "./jobArchive";
import { strategySearchRoot } from "../storage/runtimePaths";
import type { StorageSummarySnapshot } from "./storageSummaryCache";

export interface StorageSummary {
  totalJobs: number;
  activeJobs: number | null;
  archivedJobs: number | null;
  /** Null when the trial inventory is not complete. Never a guessed count. */
  totalTrialFiles: number | null;
  /** Null when the jobs directory was not read. */
  top10Files: number | null;
  /** Null until both trial and job-artifact byte totals are complete. */
  totalBytes: number | null;
  inventoryComplete: boolean;
  rawTrialRetentionPolicy: string;
}

type TrialDirCache = {
  mtimeMs: number;
  files: number;
  bytes: number;
};

type StorageSummaryCacheFile = {
  version: 1;
  trials: Record<string, TrialDirCache>;
  snapshot?: StorageSummarySnapshot;
};

const STAT_CONCURRENCY = 24;
/** Interactive requests must not walk unseen trial files. */
const DEFAULT_INVENTORY_BUDGET_MS = 250;
const SMALL_DIR_FILE_LIMIT = 64;
const inFlight = new Map<string, Promise<StorageSummary>>();
const backgroundTails = new Map<string, Promise<void>>();
let computeStarts = 0;
let trialFileStats = 0;

export type StorageSummaryProfile = {
  totalMs: number;
  dirsVisited: number;
  trialFilesStatted: number;
  cacheHits: number;
  cacheMisses: number;
  phasesMs: {
    jobs: number;
    trialInventory: number;
    jobArtifacts: number;
  };
};

let lastProfile: StorageSummaryProfile | null = null;

export function lastStorageSummaryProfile(): StorageSummaryProfile | null {
  return lastProfile;
}

export function storageInventorySettled(): Promise<void> {
  const pending = [...backgroundTails.values()];
  if (pending.length === 0) return Promise.resolve();
  return Promise.all(pending).then(() => undefined);
}

type SummaryBuildOptions = StrategySearchStoreOptions & {
  inventoryBudgetMs?: number;
  /** When false, an incomplete inventory is not filled after the response. */
  fillInBackground?: boolean;
};

function defaultRoot(): string {
  return strategySearchRoot();
}

function resolveRoot(options?: StrategySearchStoreOptions): string {
  return path.resolve(options?.rootDir ?? defaultRoot());
}

function cachePath(root: string): string {
  return path.join(root, ".storage-summary-cache.json");
}

export function storageSummaryComputeStarts(): number {
  return computeStarts;
}

export function takeTrialFileStatCount(): number {
  const count = trialFileStats;
  trialFileStats = 0;
  return count;
}

async function mapLimited<T, R>(
  items: T[],
  limit: number,
  fn: (item: T) => Promise<R>,
): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let cursor = 0;
  async function worker() {
    while (cursor < items.length) {
      const index = cursor;
      cursor += 1;
      out[index] = await fn(items[index] as T);
    }
  }
  const workers = Math.min(limit, items.length);
  await Promise.all(Array.from({ length: workers }, () => worker()));
  return out;
}

function readCache(root: string): StorageSummaryCacheFile {
  try {
    const parsed = JSON.parse(
      fs.readFileSync(cachePath(root), "utf8"),
    ) as StorageSummaryCacheFile;
    if (parsed?.version === 1 && parsed.trials && typeof parsed.trials === "object") {
      return parsed;
    }
  } catch {
    /* missing or unreadable cache is rebuilt */
  }
  return { version: 1, trials: {} };
}

function writeCache(root: string, cache: StorageSummaryCacheFile): void {
  const fp = cachePath(root);
  const tmp = `${fp}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(cache), "utf8");
  fs.renameSync(tmp, fp);
}

async function fileBytes(filePath: string): Promise<number | null> {
  trialFileStats += 1;
  try {
    const st = await fs.promises.lstat(filePath);
    // Do not follow links outside the store or call non-regular artifacts
    // complete zero-byte files.
    return st.isFile() && !st.isSymbolicLink() ? st.size : null;
  } catch {
    return null;
  }
}

async function readdirBounded(
  dir: string,
  deadline: number,
): Promise<string[] | null> {
  if (!Number.isFinite(deadline)) {
    try {
      return await fs.promises.readdir(dir);
    } catch {
      return null;
    }
  }
  if (Date.now() >= deadline) return null;
  return new Promise((resolve) => {
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      resolve(null);
    }, Math.max(0, deadline - Date.now()));
    fs.promises.readdir(dir).then(
      (names) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(names);
      },
      () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(null);
      },
    );
  });
}

async function scanTrialDir(
  dir: string,
  deadline: number,
): Promise<{ files: number; bytes: number; complete: boolean }> {
  const names = await readdirBounded(dir, deadline);
  if (names == null) return { files: 0, bytes: 0, complete: false };
  const jsonNames = names.filter((name) => name.endsWith(".json"));
  if (jsonNames.length > SMALL_DIR_FILE_LIMIT && Number.isFinite(deadline)) {
    return { files: 0, bytes: 0, complete: false };
  }
  let bytes = 0;
  for (let index = 0; index < jsonNames.length; index += STAT_CONCURRENCY) {
    if (Date.now() >= deadline) return { files: 0, bytes: 0, complete: false };
    const chunk = jsonNames.slice(index, index + STAT_CONCURRENCY);
    const sizes = await Promise.all(
      chunk.map((name) => fileBytes(path.join(dir, name))),
    );
    if (sizes.some((size) => size == null)) {
      return { files: 0, bytes: 0, complete: false };
    }
    const knownSizes = sizes.filter((size): size is number => size != null);
    bytes += knownSizes.reduce((sum, size) => sum + size, 0);
  }
  return { files: jsonNames.length, bytes, complete: true };
}

async function trialTotals(
  root: string,
  deadline: number,
): Promise<{
  files: number;
  bytes: number;
  dirsVisited: number;
  cacheHits: number;
  cacheMisses: number;
  complete: boolean;
}> {
  const trialsDir = path.join(root, "trials");
  let dirNames: string[] = [];
  try {
    dirNames = await fs.promises.readdir(trialsDir);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
    const missing = code === "ENOENT";
    return {
      files: 0,
      bytes: 0,
      dirsVisited: 0,
      cacheHits: 0,
      cacheMisses: 0,
      complete: missing,
    };
  }
  const cache = readCache(root);
  const nextTrials: Record<string, TrialDirCache> = {};
  let files = 0;
  let bytes = 0;
  let changed = false;
  let dirsVisited = 0;
  let cacheHits = 0;
  let cacheMisses = 0;
  let complete = true;
  for (const name of dirNames) {
    const dir = path.join(trialsDir, name);
    let st: fs.Stats;
    try {
      st = await fs.promises.stat(dir);
    } catch {
      complete = false;
      continue;
    }
    if (!st.isDirectory()) continue;
    dirsVisited += 1;
    const mtimeMs = st.mtimeMs;
    const cached = cache.trials[name];
    if (cached && cached.mtimeMs === mtimeMs) {
      cacheHits += 1;
      nextTrials[name] = cached;
      files += cached.files;
      bytes += cached.bytes;
      continue;
    }
    cacheMisses += 1;
    const scanned = await scanTrialDir(dir, deadline);
    if (!scanned.complete) {
      complete = false;
      continue;
    }
    nextTrials[name] = { mtimeMs, files: scanned.files, bytes: scanned.bytes };
    files += scanned.files;
    bytes += scanned.bytes;
    changed = true;
  }
  if (
    changed ||
    (complete && Object.keys(cache.trials).length !== Object.keys(nextTrials).length)
  ) {
    const merged = complete ? nextTrials : { ...cache.trials, ...nextTrials };
    writeCache(root, { ...cache, trials: merged });
  }
  return { files, bytes, dirsVisited, cacheHits, cacheMisses, complete };
}

async function jobArtifactTotals(
  root: string,
): Promise<{ bytes: number | null; top10Files: number | null; complete: boolean }> {
  const jobsDir = path.join(root, "jobs");
  let names: string[] = [];
  try {
    names = await fs.promises.readdir(jobsDir);
  } catch (error) {
    const code = error && typeof error === "object" && "code" in error
      ? String((error as { code: unknown }).code)
      : "";
    const missing = code === "ENOENT";
    return {
      bytes: missing ? 0 : null,
      top10Files: missing ? 0 : null,
      complete: missing,
    };
  }
  let complete = true;
  const top10Names = names.filter((name) => name.endsWith(".top10.json"));
  let top10Complete = true;
  const sizes = await mapLimited(names, STAT_CONCURRENCY, async (name) => {
    const fp = path.join(jobsDir, name);
    try {
      const st = await fs.promises.lstat(fp);
      if (st.isSymbolicLink()) {
        complete = false;
        if (name.endsWith(".top10.json")) top10Complete = false;
        return null;
      }
      if (st.isFile()) return st.size;
      if (!st.isDirectory()) {
        complete = false;
        if (name.endsWith(".top10.json")) top10Complete = false;
        return null;
      }
      if (name.endsWith(".top10.json")) top10Complete = false;
      const nested = await fs.promises.readdir(fp);
      const nestedSizes = await mapLimited(nested, STAT_CONCURRENCY, (child) =>
        fileBytes(path.join(fp, child)),
      );
      if (nestedSizes.some((size) => size == null)) {
        complete = false;
        return null;
      }
      const knownNestedSizes = nestedSizes.filter((size): size is number => size != null);
      return knownNestedSizes.reduce((sum, size) => sum + size, 0);
    } catch {
      complete = false;
      if (name.endsWith(".top10.json")) top10Complete = false;
      return null;
    }
  });
  const knownSizes = sizes.filter((size): size is number => size != null);
  const bytes = knownSizes.length === sizes.length
    ? knownSizes.reduce((sum, size) => sum + size, 0)
    : null;
  return {
    bytes,
    top10Files: top10Complete ? top10Names.length : null,
    complete,
  };
}

async function computeStorageSummary(
  options?: SummaryBuildOptions,
): Promise<StorageSummary> {
  computeStarts += 1;
  const started = Date.now();
  const statStart = trialFileStats;
  const budget = options?.inventoryBudgetMs ?? DEFAULT_INVENTORY_BUDGET_MS;
  const deadline = Date.now() + budget;
  const root = resolveRoot(options);
  const jobsStarted = Date.now();
  const jobs = listSearchJobs(options);
  const archiveInventory = readArchivedResearchInventory(options);
  const archived = archiveInventory.records;
  const jobsMs = Date.now() - jobsStarted;
  const archivedIds = new Set(archived.map((row) => row.jobId));
  const jobIds = new Set(jobs.map((job) => job.id));
  const archiveComplete = archiveInventory.complete && [...archivedIds].every((id) => jobIds.has(id));
  const trialStarted = Date.now();
  const trials = await trialTotals(root, deadline);
  const trialMs = Date.now() - trialStarted;
  const artifactsStarted = Date.now();
  const jobArtifacts = await jobArtifactTotals(root);
  const artifactMs = Date.now() - artifactsStarted;
  lastProfile = {
    totalMs: Date.now() - started,
    dirsVisited: trials.dirsVisited,
    trialFilesStatted: trialFileStats - statStart,
    cacheHits: trials.cacheHits,
    cacheMisses: trials.cacheMisses,
    phasesMs: {
      jobs: jobsMs,
      trialInventory: trialMs,
      jobArtifacts: artifactMs,
    },
  };
  if (!trials.complete && Number.isFinite(budget) && options?.fillInBackground !== false) {
    if (!backgroundTails.has(root)) {
      const task = buildStorageSummary({
        ...options,
        inventoryBudgetMs: Number.POSITIVE_INFINITY,
      }).then(() => undefined);
      backgroundTails.set(root, task);
      void task.finally(() => {
        if (backgroundTails.get(root) === task) backgroundTails.delete(root);
      });
    }
  }
  const summary: StorageSummary = {
    totalJobs: jobs.length,
    activeJobs: archiveComplete ? jobs.filter((job) => !archivedIds.has(job.id)).length : null,
    archivedJobs: archiveComplete ? archived.length : null,
    totalTrialFiles: trials.complete ? trials.files : null,
    top10Files: jobArtifacts.top10Files,
    totalBytes:
      archiveComplete && trials.complete && jobArtifacts.complete && jobArtifacts.bytes != null
        ? trials.bytes + jobArtifacts.bytes
        : null,
    inventoryComplete: archiveComplete && trials.complete,
    rawTrialRetentionPolicy: getRawTrialRetentionPolicy(options),
  };
  // Only an explicitly requested maintenance build may refresh this snapshot.
  // The ordinary read path never calls this function.
  if (trials.complete && fs.existsSync(cachePath(root))) {
    const cache = readCache(root);
    writeCache(root, { ...cache, snapshot: { capturedAt: new Date().toISOString(), summary } });
  }
  return summary;
}

export function buildStorageSummary(
  options?: SummaryBuildOptions,
): Promise<StorageSummary> {
  const root = resolveRoot(options);
  const budget = options?.inventoryBudgetMs ?? DEFAULT_INVENTORY_BUDGET_MS;
  const key = `${root}\0${String(budget)}`;
  const existing = inFlight.get(key);
  if (existing) return existing;
  const pending = computeStorageSummary(options).finally(() => {
    inFlight.delete(key);
  });
  inFlight.set(key, pending);
  return pending;
}
