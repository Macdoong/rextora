import { fetchLiveMarkets } from "./liveMarket";
import { tickArena } from "./sessionEngine";
import type { ArenaSession } from "./types";

/** Server-side price refresh. The browser does not own exits. */
export async function syncArenaSession(session: ArenaSession, now: number): Promise<void> {
  if (session.status !== "running") return;
  if (session.mode === "virtual") {
    tickArena(session, now, null, null);
    return;
  }
  const live = await fetchLiveMarkets(session.symbols);
  tickArena(session, Date.now(), live.markets, live.markets.length === 0 ? live.error : null);
  session.lastTickMs = live.durationMs;
  if (live.oldestEventAgeMs != null) session.lastTickMs = live.oldestEventAgeMs;
}
