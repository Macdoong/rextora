import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

const OWNERSHIP_MARKER = ".rextora-e2e-data-root-owner";
const GENERATED_ROOT_PREFIX = "rextora-e2e-data-";

export type E2eDataRootCleanupResult =
  | { removed: true; reason: null }
  | {
      removed: false;
      reason:
        | "missing_ownership_input"
        | "invalid_ownership_token"
        | "outside_system_temp_directory"
        | "invalid_root_type"
        | "ownership_marker_missing_or_invalid"
        | "ownership_marker_mismatch"
        | "removal_failed";
      errorCode?: string;
    };

export function createOwnedE2eDataRoot(): { root: string; cleanupToken: string } {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), GENERATED_ROOT_PREFIX));
  const cleanupToken = crypto.randomBytes(32).toString("hex");
  fs.writeFileSync(path.join(root, OWNERSHIP_MARKER), cleanupToken, {
    flag: "wx",
    mode: 0o600,
  });
  return { root, cleanupToken };
}

/** Remove only a generated direct child of the system temp directory whose
 * owner marker matches this Playwright process. Caller-supplied stores survive. */
export function cleanupOwnedE2eDataRoot(input: {
  root: string | undefined;
  cleanupToken: string | undefined;
}): boolean {
  return cleanupOwnedE2eDataRootWithResult(input).removed;
}

/** Includes a non-sensitive reason for retained-root diagnostics. */
export function cleanupOwnedE2eDataRootWithResult(input: {
  root: string | undefined;
  cleanupToken: string | undefined;
}): E2eDataRootCleanupResult {
  const { root, cleanupToken } = input;
  if (!root || !cleanupToken) {
    return { removed: false, reason: "missing_ownership_input" };
  }
  if (!/^[a-f0-9]{64}$/.test(cleanupToken)) {
    return { removed: false, reason: "invalid_ownership_token" };
  }

  const resolvedRoot = path.resolve(root);
  if (
    path.dirname(resolvedRoot) !== path.resolve(os.tmpdir()) ||
    !path.basename(resolvedRoot).startsWith(GENERATED_ROOT_PREFIX)
  ) return { removed: false, reason: "outside_system_temp_directory" };

  try {
    const rootStat = fs.lstatSync(resolvedRoot);
    if (!rootStat.isDirectory() || rootStat.isSymbolicLink()) {
      return { removed: false, reason: "invalid_root_type" };
    }

    const markerPath = path.join(resolvedRoot, OWNERSHIP_MARKER);
    let markerStat: fs.Stats;
    try {
      markerStat = fs.lstatSync(markerPath);
    } catch {
      return { removed: false, reason: "ownership_marker_missing_or_invalid" };
    }
    if (!markerStat.isFile() || markerStat.isSymbolicLink()) {
      return { removed: false, reason: "ownership_marker_missing_or_invalid" };
    }
    if (fs.readFileSync(markerPath, "utf8") !== cleanupToken) {
      return { removed: false, reason: "ownership_marker_mismatch" };
    }

    fs.rmSync(resolvedRoot, { recursive: true, force: false });
    return { removed: true, reason: null };
  } catch (error) {
    const candidateCode =
      error && typeof error === "object" && "code" in error
        ? String(error.code)
        : "";
    return {
      removed: false,
      reason: "removal_failed",
      ...( /^[A-Z0-9_]+$/.test(candidateCode) ? { errorCode: candidateCode } : {}),
    };
  }
}
