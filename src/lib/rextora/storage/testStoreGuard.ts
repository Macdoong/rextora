/**
 * Fail-closed test-runtime protection against writing the real checkout
 * data/rextora tree. Production runtime is never gated here.
 *
 * Reads of production snapshots remain allowed. Only mutations are blocked.
 */

import path from "node:path";
import { fileURLToPath } from "node:url";
import { productionRextoraDataRootCanonical } from "./runtimePaths";
import {
  assertIsolatedPathSafe,
  isExplicitIsolatedRuntime,
  resolveRealCanonicalPath,
} from "./isolationGuard";

export const UNSAFE_TEST_REXTORA_STORE =
  "UNSAFE_TEST_REXTORA_STORE: Test writes must use an isolated REXTORA_DATA_DIR.";

/** Detect Vitest / NODE_ENV=test without relying on a single flag. */
export function isRextoraTestRuntime(): boolean {
  if (process.env.VITEST === "true" || process.env.VITEST === "1") return true;
  if (typeof process.env.VITEST_WORKER_ID !== "undefined") return true;
  if (process.env.NODE_ENV === "test") return true;
  return false;
}

function checkoutProductionRextoraDataRoot(): string {
  // Stable against process.chdir() during tests; compatible with both CJS and ESM (e.g. Vite SSR auth:bootstrap).
  const currentDir =
    typeof __dirname === "string"
      ? __dirname
      : path.dirname(fileURLToPath(import.meta.url));
  return path.resolve(currentDir, "../../../../data/rextora");
}

function productionRoots(): string[] {
  return [
    path.resolve(productionRextoraDataRootCanonical()),
    checkoutProductionRextoraDataRoot(),
  ];
}

export function isPathInsideProductionRextoraStore(resolvedPath: string): boolean {
  const { resolved: abs } = resolveRealCanonicalPath(path.resolve(resolvedPath));
  return productionRoots().some((prod) => {
    const { resolved: prodReal } = resolveRealCanonicalPath(prod);
    const prefix = prodReal.endsWith(path.sep) ? prodReal : prodReal + path.sep;
    return abs === prodReal || abs.startsWith(prefix);
  });
}

/**
 * Throw before a test-runtime or explicit-isolated-runtime write if the target
 * is the real production data/rextora tree (including via symlinks/aliases).
 * Normal production runtime (no isolation flag, no REXTORA_DATA_DIR) is unaffected.
 */
export function assertTestStoreIsNotProduction(resolvedPath: string): void {
  if (!isRextoraTestRuntime() && !isExplicitIsolatedRuntime()) return;
  if (!resolvedPath || resolvedPath.trim() === "") {
    throw new Error(UNSAFE_TEST_REXTORA_STORE);
  }
  if (isPathInsideProductionRextoraStore(resolvedPath)) {
    throw new Error(
      `${UNSAFE_TEST_REXTORA_STORE} Refusing write to production path: ${path.resolve(resolvedPath)}`,
    );
  }
  if (process.env.REXTORA_ISOLATED_RUNTIME === "1") {
    assertIsolatedPathSafe(resolvedPath, "store_write");
  }
}
