import fs from "node:fs";
import path from "node:path";
import type { SavedBacktestResult } from "./backtestTypes";
import { backtestsRoot } from "../storage/runtimePaths";

const DEFAULT_ARTIFACT_FILE_LIMIT = 10_000;

export interface ResearchBacktestArtifactLookup {
  /** False when the retained index is small enough for the normal list path. */
  usedTargetedLookup: boolean;
  /** True when a read or configured bound prevents claiming a complete scan. */
  limitReached: boolean;
  runs: SavedBacktestResult[];
}

function indexedRunCount(rootDir: string): number | null {
  const indexPath = path.join(rootDir, "index.json");
  if (!fs.existsSync(indexPath)) return 0;
  try {
    const parsed: unknown = JSON.parse(fs.readFileSync(indexPath, "utf8"));
    return Array.isArray(parsed) ? parsed.length : null;
  } catch {
    return null;
  }
}

function hasPendingMutation(rootDir: string, id: string): boolean {
  return fs.existsSync(path.join(rootDir, ".pending-saves", `${id}.json`)) ||
    fs.existsSync(path.join(rootDir, ".pending-deletes", `${id}.json`));
}

function validCompletedOwnerRun(
  value: unknown,
  idFromFile: string,
  strategyIds: ReadonlySet<string>,
  ownerUserId: string,
): value is SavedBacktestResult {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const run = value as Partial<SavedBacktestResult>;
  const report = run.report;
  const strategyId = run.strategyId ?? report?.strategyId;
  return run.id === idFromFile &&
    typeof strategyId === "string" && strategyIds.has(strategyId) &&
    run.ownerUserId === ownerUserId &&
    (run.sourceType == null || run.sourceType === "user_backtest_run") &&
    (run.status == null || run.status === "completed") &&
    Boolean(report && typeof report === "object") &&
    Boolean(run.config && typeof run.config === "object");
}

/**
 * Recovers research-linked Backtests that have fallen outside the bounded
 * global history index. It only reads completed per-run artifacts for the
 * selected owner's source strategies; it never repairs or writes the store.
 */
export function findResearchBacktestArtifacts(input: {
  strategyIds: readonly string[];
  ownerUserId: string;
  fallbackThreshold: number;
  limit: number;
  rootDir?: string;
  maxArtifactFiles?: number;
}): ResearchBacktestArtifactLookup {
  const rootDir = path.resolve(input.rootDir ?? backtestsRoot());
  const strategyIds = new Set(input.strategyIds.map((id) => id.trim()).filter(Boolean));
  const ownerUserId = input.ownerUserId.trim();
  const limit = Number.isSafeInteger(input.limit) && input.limit > 0 ? input.limit : 100;
  const maxArtifactFiles = Number.isSafeInteger(input.maxArtifactFiles) &&
      (input.maxArtifactFiles ?? 0) > 0
    ? input.maxArtifactFiles!
    : DEFAULT_ARTIFACT_FILE_LIMIT;

  if (!strategyIds.size || !ownerUserId) {
    return { usedTargetedLookup: false, limitReached: false, runs: [] };
  }

  const indexedCount = indexedRunCount(rootDir);
  if (indexedCount === null) {
    return { usedTargetedLookup: true, limitReached: true, runs: [] };
  }
  if (indexedCount <= input.fallbackThreshold) {
    return { usedTargetedLookup: false, limitReached: false, runs: [] };
  }

  try {
    const artifactFiles = fs.readdirSync(rootDir, { withFileTypes: true })
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json") &&
        entry.name !== "index.json" && !entry.name.endsWith(".chart.json"))
      .map((entry) => entry.name)
      .sort((left, right) => left.localeCompare(right));
    const scanFiles = artifactFiles.slice(0, maxArtifactFiles);
    const runs: SavedBacktestResult[] = [];

    for (const fileName of scanFiles) {
      const idFromFile = fileName.slice(0, -".json".length);
      if (hasPendingMutation(rootDir, idFromFile)) continue;
      try {
        const value: unknown = JSON.parse(fs.readFileSync(path.join(rootDir, fileName), "utf8"));
        if (validCompletedOwnerRun(value, idFromFile, strategyIds, ownerUserId)) runs.push(value);
      } catch {
        // A malformed historical artifact cannot establish research evidence.
      }
    }

    runs.sort((left, right) => {
      const byDate = Date.parse(right.createdAt) - Date.parse(left.createdAt);
      return (Number.isFinite(byDate) && byDate !== 0 ? byDate : 0) || right.id.localeCompare(left.id);
    });
    const limitReached = artifactFiles.length >= maxArtifactFiles || runs.length > limit;
    return {
      usedTargetedLookup: true,
      limitReached,
      runs: runs.slice(0, limit),
    };
  } catch {
    return { usedTargetedLookup: true, limitReached: true, runs: [] };
  }
}
