import path from "node:path";
import { withCrossProcessWriteLock } from "../storage/crossProcessWriteLock";
import { strategySearchRoot } from "../storage/runtimePaths";
import type { StrategySearchStoreOptions } from "./jobStore";

/**
 * Serializes Search provenance creation with deletion of the referenced job.
 * Both operations span the Search and strategy stores, so neither store's
 * individual write lock can protect the reference graph by itself.
 */
export function withResearchReferenceGraphLock<T>(
  options: StrategySearchStoreOptions | undefined,
  work: () => T,
): T {
  return withCrossProcessWriteLock({
    root: path.resolve(options?.rootDir ?? strategySearchRoot()),
    id: "research-reference-graph",
    errorPrefix: "RESEARCH_REFERENCE_GRAPH_LOCK",
    work,
  });
}
