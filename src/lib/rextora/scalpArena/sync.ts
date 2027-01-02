import { fetchLiveMarkets } from "./liveMarket";
import { tickArena } from "./sessionEngine";
import type { ArenaSession } from "./types";
import { releaseArenaVirtualFeed } from "./marketHub";
import { validProductionVirtualBinding } from "./savedStrategy";

export const arenaVirtualFeedId = (session: Pick<ArenaSession, "ownerUserId" | "id">) => `${session.ownerUserId}:${session.id}`;

export function releaseArenaSessionFeed(session: ArenaSession): void {
  if (session.virtualMarketSource === "binance-public") releaseArenaVirtualFeed(arenaVirtualFeedId(session));
}

/** Server-side price refresh. The browser does not own exits. */
export async function syncArenaSession(session: ArenaSession, now: number): Promise<void> {
  if (session.status !== "running") return;
  if (session.virtualMarketSource !== undefined) {
    if (!validProductionVirtualBinding(session)) {
      session.connectionError = "운영 가상 세션 바인딩을 확인할 수 없습니다.";
      session.markets = {};
      return;
    }
    const live = await fetchLiveMarkets(session.symbols, arenaVirtualFeedId(session));
    tickArena(session, Date.now(), live.markets, live.error);
    return;
  }
  if (session.mode === "virtual") {
    tickArena(session, now, null, null);
    return;
  }
  const live = await fetchLiveMarkets(session.symbols);
  tickArena(session, Date.now(), live.markets, live.markets.length === 0 ? live.error : null);
  session.lastTickMs = live.durationMs;
  if (live.oldestEventAgeMs != null) session.lastTickMs = live.oldestEventAgeMs;
}
