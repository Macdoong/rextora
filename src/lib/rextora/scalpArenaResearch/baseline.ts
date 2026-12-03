import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { ARENA_ASSUMED_TAKER_FEE } from "../scalpArena/constants";

export const BASELINE_SOURCE_FILES = [
  "src/lib/rextora/scalpArena/judgment.ts",
  "src/lib/rextora/scalpArena/liveMarket.ts",
  "src/lib/rextora/scalpArena/book.ts",
  "src/lib/rextora/scalpArena/constants.ts",
  "src/lib/rextora/scalpArena/types.ts",
  "src/lib/rextora/scalpArena/sessionEngine.ts",
  "src/lib/rextora/scalpArena/money.ts",
  "src/lib/rextora/scalpArena/marketHub.ts",
] as const;

/** Text that must remain in the frozen sources. These are records, not a second formula. */
export const BASELINE_SOURCE_MARKERS = [
  "0.34 * (pressure ?? 0)",
  "0.24 * (taker ?? 0)",
  "0.18 * m1",
  "0.14 * m5",
  "0.1 * tanh((vwapGap ?? 0) / 0.0012)",
  "adjusted >= 0.45",
  "adjusted <= -0.45",
  "costBps * 1.15",
  "spreadBps < 12",
  "judgment.score >= 0.15",
  "judgment.score <= -0.15",
  "ARENA_ASSUMED_TAKER_FEE = 0.0004",
  "validated: false",
] as const;

export interface FrozenBaselineRecord {
  files: Array<{ path: string; sha256: string; bytes: number }>;
  markersPresent: string[];
  markersMissing: string[];
  assumedTakerFee: number;
  weights: {
    orderBookImbalance: 0.34;
    tradeImbalance: 0.24;
    oneMinuteReturn: 0.18;
    fiveCandleReturn: 0.14;
    vwapDeviation: 0.1;
  };
  thresholds: {
    directionalDisplay: 0.15;
    entry: 0.45;
    movementToCost: 1.15;
    maxSpreadBps: 12;
  };
  validated: false;
  v40nPlusD: "unavailable-not-reconstructed";
  independent32SessionHoldout: "unresolved";
}

export function sha256File(filePath: string): { sha256: string; bytes: number } {
  const bytes = fs.readFileSync(filePath);
  return {
    sha256: crypto.createHash("sha256").update(bytes).digest("hex"),
    bytes: bytes.length,
  };
}

export function readFrozenBaseline(repoRoot: string): FrozenBaselineRecord {
  const files = BASELINE_SOURCE_FILES.map((relative) => {
    const hashed = sha256File(path.join(repoRoot, relative));
    return { path: relative, ...hashed };
  });
  const joined = files.map((file) => fs.readFileSync(path.join(repoRoot, file.path), "utf8")).join("\n");
  const markersPresent = BASELINE_SOURCE_MARKERS.filter((marker) => joined.includes(marker));
  const markersMissing = BASELINE_SOURCE_MARKERS.filter((marker) => !joined.includes(marker));
  return {
    files,
    markersPresent: [...markersPresent],
    markersMissing: [...markersMissing],
    assumedTakerFee: ARENA_ASSUMED_TAKER_FEE,
    weights: {
      orderBookImbalance: 0.34,
      tradeImbalance: 0.24,
      oneMinuteReturn: 0.18,
      fiveCandleReturn: 0.14,
      vwapDeviation: 0.1,
    },
    thresholds: {
      directionalDisplay: 0.15,
      entry: 0.45,
      movementToCost: 1.15,
      maxSpreadBps: 12,
    },
    validated: false,
    v40nPlusD: "unavailable-not-reconstructed",
    independent32SessionHoldout: "unresolved",
  };
}
