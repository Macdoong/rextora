import fs from "node:fs";
import path from "node:path";

export const SPLIT_PROTOCOL = {
  order: "chronological",
  development: "가장 이른 60%",
  validation: "그다음 20%",
  holdout: "마지막 20%. 이번 단계에서는 열지 않습니다.",
  leakageRule: "청산 시각이 구간 끝을 넘으면 그 결과는 어느 구간에도 넣지 않고 버립니다.",
  holdoutAccessed: false,
} as const;

export interface ExperimentManifest {
  experimentId: string;
  createdAt: string;
  datasets: Array<{ id: string; kind: string; path: string | null; sha256: string | null }>;
  sourceHashes: Array<{ path: string; sha256: string }>;
  symbols: string[];
  dateRange: { from: string | null; to: string | null };
  features: string[];
  configuration: Record<string, unknown>;
  tradingAssumptions: string[];
  costAssumptions: string[];
  attempted: Array<{ id: string; metrics: unknown }>;
  split: {
    order: string;
    development: string;
    validation: string;
    holdout: string;
    leakageRule: string;
    holdoutAccessed: boolean;
  };
  holdoutAccessed: false;
  profitabilityClaim: false;
}

export function writeManifest(filePath: string, manifest: ExperimentManifest): void {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(manifest, null, 2)}\n`);
}

export function readManifest(filePath: string): ExperimentManifest {
  return JSON.parse(fs.readFileSync(filePath, "utf8")) as ExperimentManifest;
}
