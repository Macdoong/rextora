import {
  invalidateJsonStoreCache,
  readJsonStore,
  readJsonStoreAtomic,
  writeJsonStore,
  writeJsonStoreAtomic,
} from "./jsonStore";
import type { LearningLogItem, OrderRecord, Position } from "../types";

const TRADES_FILE = "trades.json";
const ORDERS_FILE = "orders.json";
const POSITIONS_FILE = "positions.json";

export function loadTradeLogs(fallback: LearningLogItem[] = []): LearningLogItem[] {
  return readJsonStore(TRADES_FILE, fallback);
}

export function saveTradeLogs(logs: LearningLogItem[]): LearningLogItem[] {
  return writeJsonStore(TRADES_FILE, logs);
}

export function resetTradeLogsForTests(seed: LearningLogItem[] = []): void {
  invalidateJsonStoreCache(TRADES_FILE);
  writeJsonStore(TRADES_FILE, seed);
}

export function loadPaperOrders(fallback: OrderRecord[] = []): OrderRecord[] {
  return readJsonStoreAtomic(ORDERS_FILE, fallback);
}

export function savePaperOrders(orders: OrderRecord[]): OrderRecord[] {
  return writeJsonStoreAtomic(ORDERS_FILE, orders);
}

export function loadPaperPositions(fallback: Position[] = []): Position[] {
  const stored = readJsonStoreAtomic<Position[] | null>(POSITIONS_FILE, fallback);
  return Array.isArray(stored) ? stored : fallback;
}

/** Read a real persisted positions snapshot without substituting demo seeds. */
export function loadPaperPositionsSnapshot(): {
  available: boolean;
  positions: Position[];
} {
  const value = readJsonStoreAtomic<Position[] | null>(POSITIONS_FILE, null);
  return Array.isArray(value)
    ? { available: true, positions: value }
    : { available: false, positions: [] };
}

export function savePaperPositions(positions: Position[]): Position[] {
  return writeJsonStoreAtomic(POSITIONS_FILE, positions);
}
