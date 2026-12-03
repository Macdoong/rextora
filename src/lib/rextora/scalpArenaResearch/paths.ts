import path from "node:path";
import { rextoraDataRoot } from "../storage/runtimePaths";

/** Research files sit beside production stores and never replace them. */
export function researchRoot(explicit?: string): string {
  if (explicit && explicit.trim()) return path.resolve(explicit);
  return path.join(rextoraDataRoot(), "scalp-arena-research");
}

export function historicalDir(root: string, symbol: string, day: string): string {
  return path.join(root, "historical", "binance-vision", symbol, day);
}

export function liveDir(root: string, sampleId: string): string {
  return path.join(root, "live", sampleId);
}

export function reportDir(root: string): string {
  return path.join(root, "reports");
}
