import fs from "node:fs";
import path from "node:path";

const BACKTEST_ID = /^bt_[A-Za-z0-9_-]+$/;

export interface BacktestStoreAudit {
  status: "clean" | "attention" | "unavailable";
  indexStatus: "valid" | "missing" | "invalid";
  indexedCount: number;
  validIndexedRecordCount: number;
  missingIndexedIds: string[];
  malformedIndexedIds: string[];
  duplicateIndexedIds: string[];
  invalidIndexRowCount: number;
  orphanedValidRecordIds: string[];
  malformedOrphanRecordIds: string[];
  pendingSaveIds: string[];
  pendingDeleteIds: string[];
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function readJson(filePath: string): unknown {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as unknown;
}

function isValidRunRecord(value: unknown, id: string): boolean {
  if (!isRecord(value) || value.id !== id || !isRecord(value.report)) return false;
  return typeof value.report.strategyId === "string";
}

function readPendingIds(root: string, folder: string): string[] {
  const pendingRoot = path.join(root, folder);
  if (!fs.existsSync(pendingRoot)) return [];
  const stat = fs.lstatSync(pendingRoot);
  if (!stat.isDirectory() || stat.isSymbolicLink()) return ["<invalid-directory>"];
  return fs.readdirSync(pendingRoot)
    .filter((name) => name.endsWith(".json"))
    .map((name) => name.slice(0, -5))
    .sort();
}

/** Read-only inventory. It never repairs, indexes, deletes, or rewrites store files. */
export function inspectBacktestStore(rootDir: string): BacktestStoreAudit {
  const root = path.resolve(rootDir);
  const empty = (indexStatus: BacktestStoreAudit["indexStatus"]): BacktestStoreAudit => ({
    status: indexStatus === "invalid" ? "unavailable" : "clean",
    indexStatus,
    indexedCount: 0,
    validIndexedRecordCount: 0,
    missingIndexedIds: [],
    malformedIndexedIds: [],
    duplicateIndexedIds: [],
    invalidIndexRowCount: 0,
    orphanedValidRecordIds: [],
    malformedOrphanRecordIds: [],
    pendingSaveIds: readPendingIds(root, ".pending-saves"),
    pendingDeleteIds: readPendingIds(root, ".pending-deletes"),
  });

  let rootStat: fs.Stats;
  try {
    rootStat = fs.lstatSync(root);
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return empty("missing");
    return empty("invalid");
  }
  if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) return empty("invalid");

  const indexPath = path.join(root, "index.json");
  if (!fs.existsSync(indexPath)) {
    const result = empty("missing");
    for (const name of fs.readdirSync(root).filter((entry) => /^bt_[A-Za-z0-9_-]+\.json$/.test(entry))) {
      const id = name.slice(0, -5);
      const recordPath = path.join(root, name);
      try {
        const stat = fs.lstatSync(recordPath);
        if (stat.isFile() && !stat.isSymbolicLink() && isValidRunRecord(readJson(recordPath), id)) {
          result.orphanedValidRecordIds.push(id);
        } else {
          result.malformedOrphanRecordIds.push(id);
        }
      } catch {
        result.malformedOrphanRecordIds.push(id);
      }
    }
    result.orphanedValidRecordIds.sort();
    result.malformedOrphanRecordIds.sort();
    if (result.orphanedValidRecordIds.length > 0 || result.malformedOrphanRecordIds.length > 0) {
      result.status = "attention";
    }
    if (result.pendingSaveIds.length > 0 || result.pendingDeleteIds.length > 0) result.status = "attention";
    return result;
  }

  let rawIndex: unknown;
  try {
    const stat = fs.lstatSync(indexPath);
    if (!stat.isFile() || stat.isSymbolicLink()) return empty("invalid");
    rawIndex = readJson(indexPath);
  } catch {
    return empty("invalid");
  }
  if (!Array.isArray(rawIndex)) return empty("invalid");

  const ids: string[] = [];
  let invalidIndexRowCount = 0;
  for (const row of rawIndex) {
    if (!isRecord(row) || typeof row.id !== "string" || !BACKTEST_ID.test(row.id)) {
      invalidIndexRowCount += 1;
      continue;
    }
    ids.push(row.id);
  }
  const uniqueIds = new Set<string>();
  const duplicateIndexedIds: string[] = [];
  for (const id of ids) {
    if (uniqueIds.has(id)) duplicateIndexedIds.push(id);
    uniqueIds.add(id);
  }

  const missingIndexedIds: string[] = [];
  const malformedIndexedIds: string[] = [];
  let validIndexedRecordCount = 0;
  for (const id of uniqueIds) {
    const recordPath = path.join(root, `${id}.json`);
    try {
      const stat = fs.lstatSync(recordPath);
      if (!stat.isFile() || stat.isSymbolicLink() || !isValidRunRecord(readJson(recordPath), id)) {
        malformedIndexedIds.push(id);
      } else {
        validIndexedRecordCount += 1;
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === "ENOENT") missingIndexedIds.push(id);
      else malformedIndexedIds.push(id);
    }
  }

  const orphanedValidRecordIds: string[] = [];
  const malformedOrphanRecordIds: string[] = [];
  for (const name of fs.readdirSync(root).filter((entry) => /^bt_[A-Za-z0-9_-]+\.json$/.test(entry))) {
    const id = name.slice(0, -5);
    if (uniqueIds.has(id)) continue;
    const recordPath = path.join(root, name);
    try {
      const stat = fs.lstatSync(recordPath);
      if (!stat.isFile() || stat.isSymbolicLink() || !isValidRunRecord(readJson(recordPath), id)) {
        malformedOrphanRecordIds.push(id);
      } else {
        orphanedValidRecordIds.push(id);
      }
    } catch {
      malformedOrphanRecordIds.push(id);
    }
  }

  const pendingSaveIds = readPendingIds(root, ".pending-saves");
  const pendingDeleteIds = readPendingIds(root, ".pending-deletes");
  const hasIssues = invalidIndexRowCount > 0 || duplicateIndexedIds.length > 0 ||
    missingIndexedIds.length > 0 || malformedIndexedIds.length > 0 ||
    orphanedValidRecordIds.length > 0 || malformedOrphanRecordIds.length > 0 ||
    pendingSaveIds.length > 0 || pendingDeleteIds.length > 0;

  return {
    status: hasIssues ? "attention" : "clean",
    indexStatus: "valid",
    indexedCount: rawIndex.length,
    validIndexedRecordCount,
    missingIndexedIds: missingIndexedIds.sort(),
    malformedIndexedIds: malformedIndexedIds.sort(),
    duplicateIndexedIds: [...new Set(duplicateIndexedIds)].sort(),
    invalidIndexRowCount,
    orphanedValidRecordIds: orphanedValidRecordIds.sort(),
    malformedOrphanRecordIds: malformedOrphanRecordIds.sort(),
    pendingSaveIds,
    pendingDeleteIds,
  };
}
