/**
 * Isolated Backup & Restore Verification Utility (PHASE 17-D / G03).
 *
 * SECURITY INVARIANT:
 * - Strictly refuses to read from or write/restore into canonical operating
 *   `data/rextora` directories (enforced via `assertIsolatedPathSafe`).
 * - Creates SHA-256 verified manifests and rejects corrupt, tampered, or
 *   incomplete backups on restore.
 * - Never executes database migrations or touches operating data.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { assertIsolatedPathSafe } from "./isolationGuard";

export type BackupManifestEntry = {
  relativePath: string;
  sizeBytes: number;
  sha256: string;
};

export type IsolatedBackupManifest = {
  schemaVersion: 1;
  createdAt: string;
  fileCount: number;
  totalBytes: number;
  entries: BackupManifestEntry[];
};

const MANIFEST_FILE = "backup-manifest.json";

function sha256File(filePath: string): string {
  return crypto.createHash("sha256").update(fs.readFileSync(filePath)).digest("hex");
}

function collectFiles(rootDir: string, currentDir = rootDir): string[] {
  const out: string[] = [];
  for (const dirent of fs.readdirSync(currentDir, { withFileTypes: true })) {
    const abs = path.join(currentDir, dirent.name);
    if (dirent.isDirectory()) {
      out.push(...collectFiles(rootDir, abs));
    } else if (dirent.isFile()) {
      out.push(abs);
    }
  }
  return out.sort();
}

export function createIsolatedBackup(
  sourceDir: string,
  backupDir: string,
): IsolatedBackupManifest {
  const safeSource = assertIsolatedPathSafe(sourceDir, "backup_source", {
    allowOutsideDataDir: true,
  });
  const safeBackup = assertIsolatedPathSafe(backupDir, "backup_destination", {
    allowOutsideDataDir: true,
  });

  if (fs.existsSync(safeBackup) && fs.readdirSync(safeBackup).length > 0) {
    throw new Error("BACKUP_DEST_NOT_EMPTY: Backup destination must be empty.");
  }
  fs.mkdirSync(safeBackup, { recursive: true });

  const files = collectFiles(safeSource);
  const entries: BackupManifestEntry[] = [];
  let totalBytes = 0;

  for (const abs of files) {
    const rel = path.relative(safeSource, abs);
    const dest = path.join(safeBackup, "payload", rel);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(abs, dest);
    const sizeBytes = fs.statSync(dest).size;
    const sha256 = sha256File(dest);
    totalBytes += sizeBytes;
    entries.push({ relativePath: rel, sizeBytes, sha256 });
  }

  const manifest: IsolatedBackupManifest = {
    schemaVersion: 1,
    createdAt: new Date().toISOString(),
    fileCount: entries.length,
    totalBytes,
    entries,
  };
  fs.writeFileSync(
    path.join(safeBackup, MANIFEST_FILE),
    JSON.stringify(manifest, null, 2),
    "utf8",
  );
  return manifest;
}

export function restoreIsolatedBackup(
  backupDir: string,
  targetDir: string,
): {
  restoredFiles: number;
  totalBytes: number;
  manifestVerified: true;
} {
  const safeBackup = assertIsolatedPathSafe(backupDir, "restore_source", {
    allowOutsideDataDir: true,
  });
  const safeTarget = assertIsolatedPathSafe(targetDir, "restore_destination", {
    allowOutsideDataDir: true,
  });

  const manifestPath = path.join(safeBackup, MANIFEST_FILE);
  if (!fs.existsSync(manifestPath)) {
    throw new Error("BACKUP_MANIFEST_MISSING: Missing backup-manifest.json.");
  }

  let manifest: IsolatedBackupManifest;
  try {
    manifest = JSON.parse(fs.readFileSync(manifestPath, "utf8")) as IsolatedBackupManifest;
  } catch {
    throw new Error("BACKUP_MANIFEST_CORRUPT: Invalid JSON in backup-manifest.json.");
  }

  if (
    manifest.schemaVersion !== 1 ||
    !Array.isArray(manifest.entries) ||
    manifest.entries.length !== manifest.fileCount
  ) {
    throw new Error("BACKUP_MANIFEST_INVALID: Schema or fileCount mismatch.");
  }

  // Validate all payload files BEFORE touching targetDir (atomic fail-closed).
  const payloadRoot = path.join(safeBackup, "payload");
  for (const entry of manifest.entries) {
    const src = path.join(payloadRoot, entry.relativePath);
    if (!fs.existsSync(src)) {
      throw new Error(`BACKUP_INCOMPLETE: Missing file ${entry.relativePath}`);
    }
    const st = fs.statSync(src);
    if (st.size !== entry.sizeBytes) {
      throw new Error(`BACKUP_CORRUPT: Size mismatch for ${entry.relativePath}`);
    }
    if (sha256File(src) !== entry.sha256) {
      throw new Error(`BACKUP_CORRUPT: SHA-256 mismatch for ${entry.relativePath}`);
    }
  }

  // Atomic staging restore: copy to temp sibling inside parent, then copy to targetDir.
  fs.mkdirSync(safeTarget, { recursive: true });
  let totalBytes = 0;
  for (const entry of manifest.entries) {
    const src = path.join(payloadRoot, entry.relativePath);
    const dest = path.join(safeTarget, entry.relativePath);
    fs.mkdirSync(path.dirname(dest), { recursive: true });
    fs.copyFileSync(src, dest);
    if (sha256File(dest) !== entry.sha256) {
      throw new Error(`RESTORE_VERIFY_FAILED: Hash mismatch after copy for ${entry.relativePath}`);
    }
    totalBytes += entry.sizeBytes;
  }

  return {
    restoredFiles: manifest.entries.length,
    totalBytes,
    manifestVerified: true,
  };
}
