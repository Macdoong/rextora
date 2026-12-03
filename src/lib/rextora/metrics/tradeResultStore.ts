import {
  invalidateJsonStoreCache,
  readJsonStoreAtomic,
  writeJsonStoreAtomic,
} from "../storage/jsonStore";
import type { UnifiedTradeResult } from "./types";

const TRADE_RESULTS_FILE = "unified-trade-results.json";

export function loadUnifiedTradeResults(): UnifiedTradeResult[] {
  return readJsonStoreAtomic<UnifiedTradeResult[]>(TRADE_RESULTS_FILE, []);
}

export function saveUnifiedTradeResults(trades: UnifiedTradeResult[]): UnifiedTradeResult[] {
  return writeJsonStoreAtomic(TRADE_RESULTS_FILE, trades.slice(0, 500));
}

export function appendUnifiedTradeResult(trade: UnifiedTradeResult): UnifiedTradeResult {
  const current = loadUnifiedTradeResults();
  const existing = current.find((item) => item.id === trade.id);
  if (existing) return existing;
  const next = [trade, ...current].slice(0, 500);
  saveUnifiedTradeResults(next);
  return trade;
}

export function resetUnifiedTradeResultsForTests(seed: UnifiedTradeResult[] = []): void {
  invalidateJsonStoreCache(TRADE_RESULTS_FILE);
  writeJsonStoreAtomic(TRADE_RESULTS_FILE, seed);
}

export function getTodayTradeResults(now = new Date()): UnifiedTradeResult[] {
  const prefix = now.toLocaleString("ko-KR", { month: "2-digit", day: "2-digit" });
  return loadUnifiedTradeResults().filter((t) => {
    const local = new Date(t.timestamp).toLocaleString("ko-KR", {
      month: "2-digit",
      day: "2-digit"
    });
    return local === prefix || t.timestamp.startsWith(prefix);
  });
}
