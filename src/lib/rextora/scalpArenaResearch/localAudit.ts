import fs from "node:fs";
import path from "node:path";

export interface LocalDataAudit {
  root: string;
  entries: Array<{ name: string; exists: boolean; fileBytes: number | null; directory: boolean }>;
  historicalCandleLoader: "remote-rest-klines";
  storedAggregateTrades: false;
  storedOrderBooks: false;
  noteKo: string;
}

export function auditLocalMarketData(repoRoot: string): LocalDataAudit {
  const root = path.join(repoRoot, "data", "rextora");
  const names = ["backtests", "strategy-search", "scalp-arena", "trades.json", "paper-sessions"];
  const entries = names.map((name) => {
    const full = path.join(root, name);
    const exists = fs.existsSync(full);
    if (!exists) return { name, exists, fileBytes: null, directory: false };
    const stat = fs.statSync(full);
    return {
      name,
      exists,
      fileBytes: stat.isFile() ? stat.size : null,
      directory: stat.isDirectory(),
    };
  });
  return {
    root,
    entries,
    historicalCandleLoader: "remote-rest-klines",
    storedAggregateTrades: false,
    storedOrderBooks: false,
    noteKo: "과거 캔들은 필요할 때 공개 REST로 읽습니다. 로컬에 쌓인 호가·집계체결 보관본은 찾지 않았습니다. 기존 파일은 지우거나 고치지 않습니다.",
  };
}
