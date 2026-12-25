import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import {
  productionRextoraDataRootCanonical,
  productionStrategiesRootCanonical,
} from "./runtimePaths";

export class StorageIsolationError extends Error {
  readonly code:
    | "ISOLATION_DATA_DIR_MISSING"
    | "ISOLATION_PATH_PROTECTED"
    | "ISOLATION_PATH_CONFLICT"
    | "ISOLATION_SYMLINK_ESCAPE"
    | "ISOLATION_ROOT_UNWRITABLE";

  constructor(code: StorageIsolationError["code"], message: string) {
    super(`${code}: ${message}`);
    this.name = "StorageIsolationError";
    this.code = code;
  }
}

const SPECIFIC_STORE_ENVS = [
  "REXTORA_STRATEGIES_DIR",
  "REXTORA_BACKTESTS_DIR",
  "REXTORA_PAPER_SESSIONS_DIR",
  "REXTORA_STRATEGY_SEARCH_DIR",
] as const;

export function isTestRuntimeEnv(): boolean {
  if (process.env.VITEST === "true" || process.env.VITEST === "1") return true;
  if (typeof process.env.VITEST_WORKER_ID !== "undefined") return true;
  if (process.env.NODE_ENV === "test") return true;
  return false;
}

function isDataDirCanonicalProductionRoot(rawDataDir: string): boolean {
  try {
    const candidate = resolveRealCanonicalPath(path.resolve(rawDataDir));
    if (candidate.danglingSymlink) return false;
    const prodCandidates = [
      path.resolve(productionRextoraDataRootCanonical()),
      checkoutProductionDataRoot(),
    ];
    return prodCandidates.some((prod) => {
      try {
        const prodReal = resolveRealCanonicalPath(prod);
        return !prodReal.danglingSymlink && candidate.resolved === prodReal.resolved;
      } catch {
        return false;
      }
    });
  } catch {
    return false;
  }
}

export function isExplicitIsolatedRuntime(): boolean {
  if (process.env.REXTORA_ISOLATED_RUNTIME === "1") return true;
  if (isTestRuntimeEnv()) return true;
  const rawDataDir = process.env.REXTORA_DATA_DIR?.trim();
  if (!rawDataDir) return false;
  // An explicit REXTORA_DATA_DIR matching this checkout's own canonical
  // data/rextora mount (e.g. Render Persistent Disk mounted at
  // /opt/render/project/src/data/rextora) is production storage, not a test store.
  return !isDataDirCanonicalProductionRoot(rawDataDir);
}

function checkoutProductionDataRoot(): string {
  const currentDir =
    typeof __dirname === "string"
      ? __dirname
      : path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../../../../data/rextora");
}

function protectedOperatingRoots(): string[] {
  const roots = new Set<string>([
    path.resolve(productionRextoraDataRootCanonical()),
    path.resolve(productionStrategiesRootCanonical()),
    checkoutProductionDataRoot(),
    path.join(checkoutProductionDataRoot(), "strategies"),
  ]);
  const trustedCanonical = process.env.REXTORA_TRUSTED_CANONICAL_DATA_ROOT?.trim();
  if (trustedCanonical) {
    const absTrusted = path.resolve(trustedCanonical);
    roots.add(absTrusted);
    roots.add(path.join(absTrusted, "strategies"));
    roots.add(path.join(absTrusted, "scalp-arena"));
  }
  return [...roots];
}

export function assertTrustedBoundaryConfigured(): void {
  const trusted = process.env.REXTORA_TRUSTED_CANONICAL_DATA_ROOT?.trim();
  const dataDir = process.env.REXTORA_DATA_DIR?.trim();
  if (!trusted) {
    throw new StorageIsolationError(
      "ISOLATION_DATA_DIR_MISSING",
      "REXTORA_TRUSTED_CANONICAL_DATA_ROOT must be explicitly configured.",
    );
  }
  let trustedReal: string;
  try {
    const trustedInfo = resolveRealCanonicalPath(path.resolve(trusted));
    if (trustedInfo.danglingSymlink) {
      throw new StorageIsolationError(
        "ISOLATION_SYMLINK_ESCAPE",
        "REXTORA_TRUSTED_CANONICAL_DATA_ROOT traverses a dangling symbolic link.",
      );
    }
    trustedReal = trustedInfo.resolved;
  } catch (err) {
    if (err instanceof StorageIsolationError && err.code === "ISOLATION_ROOT_UNWRITABLE") {
      trustedReal = path.resolve(trusted);
    } else {
      throw err;
    }
  }
  if (dataDir) {
    const dataInfo = resolveRealCanonicalPath(path.resolve(dataDir));
    if (dataInfo.danglingSymlink) {
      throw new StorageIsolationError(
        "ISOLATION_SYMLINK_ESCAPE",
        "REXTORA_DATA_DIR traverses a dangling symbolic link.",
      );
    }
    const dataReal = dataInfo.resolved;
    if (isInsideOrEqual(dataReal, trustedReal) || isInsideOrEqual(trustedReal, dataReal)) {
      throw new StorageIsolationError(
        "ISOLATION_PATH_CONFLICT",
        "REXTORA_DATA_DIR conflicts with REXTORA_TRUSTED_CANONICAL_DATA_ROOT.",
      );
    }
  }
}

const MAX_SYMLINK_HOPS = 40;

/**
 * Resolves a path component-by-component using lstat/readlink so symbolic links,
 * dangling symbolic links, symlink chains, and symlink cycles are strictly
 * distinguished from ordinary nonexistent destinations (DEFECT-18B-001).
 */
export function resolveRealCanonicalPath(inputPath: string): {
  resolved: string;
  viaSymlink: boolean;
  danglingSymlink: boolean;
} {
  let current = path.resolve(inputPath);
  let viaSymlink = false;
  let danglingSymlink = false;
  let hops = 0;
  const visitedPaths = new Set<string>([current]);

  while (true) {
    const parsed = path.parse(current);
    const segments = current
      .slice(parsed.root.length)
      .split(path.sep)
      .filter(Boolean);

    let prefix = parsed.root;
    let followedLink = false;

    for (let i = 0; i < segments.length; i += 1) {
      const next = path.join(prefix, segments[i]);
      let stat: fs.Stats;
      try {
        stat = fs.lstatSync(next);
      } catch (err) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code === "ENOENT" || code === "ENOTDIR") {
          // Ordinary nonexistent path segment (not a symlink).
          const remaining = segments.slice(i);
          const full = path.resolve(path.join(prefix, ...remaining));
          return { resolved: full, viaSymlink, danglingSymlink };
        }
        if (code === "ELOOP") {
          throw new StorageIsolationError(
            "ISOLATION_SYMLINK_ESCAPE",
            "Cannot resolve isolated storage path due to symbolic link loop (ELOOP).",
          );
        }
        throw new StorageIsolationError(
          "ISOLATION_ROOT_UNWRITABLE",
          `Cannot resolve isolated storage path (${code ?? "error"}).`,
        );
      }

      if (stat.isSymbolicLink()) {
        viaSymlink = true;
        hops += 1;
        if (hops > MAX_SYMLINK_HOPS) {
          throw new StorageIsolationError(
            "ISOLATION_SYMLINK_ESCAPE",
            "Isolated storage path exceeds symbolic link depth limit.",
          );
        }

        let linkTarget: string;
        try {
          linkTarget = fs.readlinkSync(next);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          throw new StorageIsolationError(
            "ISOLATION_SYMLINK_ESCAPE",
            `Cannot read symbolic link target (${code ?? "error"}).`,
          );
        }

        // Check whether the symlink target chain ultimately resolves to an existing entry.
        try {
          fs.realpathSync(next);
        } catch (err) {
          const code = (err as NodeJS.ErrnoException).code;
          if (code === "ELOOP") {
            throw new StorageIsolationError(
              "ISOLATION_SYMLINK_ESCAPE",
              "Isolated storage path contains a symbolic link loop (ELOOP).",
            );
          }
          if (code === "ENOENT" || code === "ENOTDIR") {
            danglingSymlink = true;
          }
        }

        const resolvedLinkTarget = path.isAbsolute(linkTarget)
          ? path.resolve(linkTarget)
          : path.resolve(path.dirname(next), linkTarget);
        const remaining = segments.slice(i + 1);
        current = remaining.length
          ? path.resolve(path.join(resolvedLinkTarget, ...remaining))
          : resolvedLinkTarget;
        if (visitedPaths.has(current)) {
          throw new StorageIsolationError(
            "ISOLATION_SYMLINK_ESCAPE",
            "Isolated storage path contains a symbolic link cycle.",
          );
        }
        visitedPaths.add(current);
        followedLink = true;
        break;
      }

      prefix = next;
    }

    if (!followedLink) {
      return { resolved: path.resolve(prefix), viaSymlink, danglingSymlink };
    }
  }
}

function isInsideOrEqual(child: string, parent: string): boolean {
  const p = parent.endsWith(path.sep) ? parent : parent + path.sep;
  return child === parent || child.startsWith(p);
}

export function assertIsolatedPathSafe(
  targetPath: string,
  label: string,
  options?: { allowOutsideDataDir?: boolean },
): string {
  if (!targetPath || !targetPath.trim()) {
    throw new StorageIsolationError(
      "ISOLATION_DATA_DIR_MISSING",
      `Isolated storage path for ${label} is empty.`,
    );
  }
  const abs = path.resolve(targetPath);
  const { resolved, viaSymlink, danglingSymlink } = resolveRealCanonicalPath(abs);
  if (danglingSymlink) {
    throw new StorageIsolationError(
      "ISOLATION_SYMLINK_ESCAPE",
      `Isolated ${label} path traverses a dangling symbolic link.`,
    );
  }
  const fsRoot = path.parse(resolved).root;
  const cwdReal = resolveRealCanonicalPath(process.cwd()).resolved;

  if (resolved === fsRoot || resolved === cwdReal) {
    throw new StorageIsolationError(
      "ISOLATION_PATH_PROTECTED",
      `Isolated ${label} path collides with protected root.`,
    );
  }

  for (const prod of protectedOperatingRoots()) {
    let prodReal: string;
    try {
      prodReal = resolveRealCanonicalPath(prod).resolved;
    } catch (err) {
      // If a protected operating root is unreadable due to OS-level sandbox
      // read-denial (EPERM/EACCES), fall back to its lexical resolved path for
      // collision matching rather than failing valid isolated paths.
      if (err instanceof StorageIsolationError && err.code === "ISOLATION_ROOT_UNWRITABLE") {
        prodReal = path.resolve(prod);
      } else {
        throw err;
      }
    }
    if (isInsideOrEqual(resolved, prodReal) || isInsideOrEqual(prodReal, resolved)) {
      const isSymlinkEscape = viaSymlink || resolved !== abs;
      throw new StorageIsolationError(
        isSymlinkEscape ? "ISOLATION_SYMLINK_ESCAPE" : "ISOLATION_PATH_PROTECTED",
        `Isolated ${label} path resolves into or contains operating storage.`,
      );
    }
  }

  const dataDirEnv = process.env.REXTORA_DATA_DIR?.trim();
  const requireInsideDataDir =
    options?.allowOutsideDataDir === false ||
    (options?.allowOutsideDataDir === undefined &&
      process.env.REXTORA_ISOLATED_RUNTIME === "1");
  if (dataDirEnv && requireInsideDataDir && label !== "data_dir") {
    const dataInfo = resolveRealCanonicalPath(dataDirEnv);
    if (dataInfo.danglingSymlink) {
      throw new StorageIsolationError(
        "ISOLATION_SYMLINK_ESCAPE",
        "Configured REXTORA_DATA_DIR traverses a dangling symbolic link.",
      );
    }
    const dataReal = dataInfo.resolved;
    if (!isInsideOrEqual(resolved, dataReal)) {
      throw new StorageIsolationError(
        "ISOLATION_PATH_CONFLICT",
        `Isolated ${label} override escapes configured REXTORA_DATA_DIR.`,
      );
    }
  }

  return resolved;
}

export type IsolationPreflightResult =
  | { isolated: false; dataDir: null; strategiesDir: null }
  | {
      isolated: true;
      dataDir: string;
      strategiesDir: string;
      backtestsDir: string;
      paperSessionsDir: string;
      strategySearchDir: string;
    };

/**
 * Reusable isolation preflight for production-mode isolated acceptance servers,
 * external workers, and tests. Fails closed when REXTORA_ISOLATED_RUNTIME=1 is
 * set with missing, conflicting, symlink-escaping, or unwritable storage roots.
 */
export function assertIsolatedStorageConfig(): IsolationPreflightResult {
  const explicitFlag = process.env.REXTORA_ISOLATED_RUNTIME === "1";
  const rawDataDir = process.env.REXTORA_DATA_DIR?.trim() ?? "";

  if (!explicitFlag && !rawDataDir) {
    return { isolated: false, dataDir: null, strategiesDir: null };
  }

  if (!rawDataDir) {
    throw new StorageIsolationError(
      "ISOLATION_DATA_DIR_MISSING",
      "REXTORA_ISOLATED_RUNTIME=1 requires an explicit REXTORA_DATA_DIR.",
    );
  }

  const dataDir = assertIsolatedPathSafe(rawDataDir, "data_dir");

  // Validate writability when explicit isolation mode is requested.
  try {
    fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
    fs.accessSync(dataDir, fs.constants.R_OK | fs.constants.W_OK);
  } catch (err) {
    const code = (err as NodeJS.ErrnoException).code ?? "ERR";
    throw new StorageIsolationError(
      "ISOLATION_ROOT_UNWRITABLE",
      `Isolated REXTORA_DATA_DIR is not accessible/writable (${code}).`,
    );
  }

  const resolvedSpecific: Record<(typeof SPECIFIC_STORE_ENVS)[number], string> = {
    REXTORA_STRATEGIES_DIR: path.join(dataDir, "strategies"),
    REXTORA_BACKTESTS_DIR: path.join(dataDir, "backtests"),
    REXTORA_PAPER_SESSIONS_DIR: path.join(dataDir, "paper-sessions"),
    REXTORA_STRATEGY_SEARCH_DIR: path.join(dataDir, "strategy-search"),
  };

  for (const key of SPECIFIC_STORE_ENVS) {
    const val = process.env[key]?.trim();
    if (val) {
      resolvedSpecific[key] = assertIsolatedPathSafe(val, key);
    } else {
      assertIsolatedPathSafe(resolvedSpecific[key], key);
    }
  }

  return {
    isolated: true,
    dataDir,
    strategiesDir: resolvedSpecific.REXTORA_STRATEGIES_DIR,
    backtestsDir: resolvedSpecific.REXTORA_BACKTESTS_DIR,
    paperSessionsDir: resolvedSpecific.REXTORA_PAPER_SESSIONS_DIR,
    strategySearchDir: resolvedSpecific.REXTORA_STRATEGY_SEARCH_DIR,
  };
}
