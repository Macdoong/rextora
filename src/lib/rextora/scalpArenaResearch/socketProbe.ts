import {
  arenaFeedClaims,
  arenaMarketHubDebug,
  retainResearchMarketFeed,
  subscribeArenaRawMarket,
} from "../scalpArena/marketHub";

const DEFAULT_SYMBOLS = ["BTCUSDT", "ETHUSDT", "SOLUSDT", "BNBUSDT", "XRPUSDT"];
const MAX_PROBE_MS = 20_000;

let releaseFeed: (() => void) | null = null;
let releaseRaw: (() => void) | null = null;
let messages = 0;
let stopTimer: ReturnType<typeof setTimeout> | null = null;

export function researchSocketProbeStatus(): {
  running: boolean;
  messages: number;
  claims: { production: number; research: number };
  openedPublic: number;
  openedMarket: number;
  appliedBookUpdates: number;
} {
  const debug = arenaMarketHubDebug();
  return {
    running: releaseFeed != null,
    messages,
    claims: arenaFeedClaims(),
    openedPublic: debug.openedPublic,
    openedMarket: debug.openedMarket,
    appliedBookUpdates: debug.appliedBookUpdates,
  };
}

export function startResearchSocketProbe(symbols = DEFAULT_SYMBOLS): ReturnType<typeof researchSocketProbeStatus> {
  if (releaseFeed) return researchSocketProbeStatus();
  messages = 0;
  releaseRaw = subscribeArenaRawMarket(() => {
    messages += 1;
  });
  releaseFeed = retainResearchMarketFeed(symbols);
  stopTimer = setTimeout(() => {
    stopResearchSocketProbe();
  }, MAX_PROBE_MS);
  return researchSocketProbeStatus();
}

export function stopResearchSocketProbe(): ReturnType<typeof researchSocketProbeStatus> {
  if (stopTimer) clearTimeout(stopTimer);
  stopTimer = null;
  releaseRaw?.();
  releaseRaw = null;
  releaseFeed?.();
  releaseFeed = null;
  return researchSocketProbeStatus();
}
