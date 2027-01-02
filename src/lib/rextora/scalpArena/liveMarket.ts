import { readArenaLiveMarkets } from "./marketHub";
import type { SymbolMarket } from "./types";

export interface LiveMarketResult {
  markets: SymbolMarket[];
  error: string | null;
  durationMs: number;
  weightNote: string;
  listed: boolean;
  oldestEventAgeMs: number | null;
}

export async function fetchLiveMarkets(symbols: string[], virtualClaimId?: string): Promise<LiveMarketResult> {
  const live = await readArenaLiveMarkets(symbols, virtualClaimId ? { virtualClaimId } : undefined);
  return {
    markets: live.markets,
    error: live.error,
    durationMs: live.durationMs,
    weightNote: live.weightNote,
    listed: live.error == null,
    oldestEventAgeMs: live.oldestEventAgeMs,
  };
}

export function __resetLiveMarketCacheForTests(): void {
  // The shared socket hub keeps its own test reset.
}
