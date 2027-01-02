import { arenaVirtualFeedId, releaseArenaSessionFeed, syncArenaSession } from "./sync";
import { pruneArenaVirtualFeeds } from "./marketHub";
import { archiveArenaSession, listRunningArenaSessions, readArenaSession, withArenaUserLock, writeArenaSession } from "./store";
import { buildScenarioTradeEvent, ARENA_SYNTHETIC_EVENT_INTERVAL_MS } from "./virtualMarket";
import type { ArenaSession } from "./types";
import type { ArenaTradeEvent } from "./arenaCandleAggregation";
import { registerRuntimeObservationReader } from "../runtimeObservability";
import { trackMaintenanceSafeWork } from "../runtimeMaintenanceGate";

// Next development recompilation creates new module instances in the same process.
// Retain one timer and replace its handler instead of retaining old execution code.
type SyntheticChannel = {
  session: ArenaSession;
  symbol: string;
  listeners: Set<(event: ArenaTradeEvent | { type: "session-ended" }) => void>;
  lastEventId: string;
};
type Supervisor = {
  timer: ReturnType<typeof setInterval> | null;
  run: typeof runArenaMaintenanceOnce;
  pulse: (now: number) => void;
  busy: boolean;
  lastMaintenanceAt: number;
  channels: Map<string, SyntheticChannel>;
};
const processScope = globalThis as typeof globalThis & { __rextoraArenaSupervisor?: Supervisor };

registerRuntimeObservationReader("arena-supervisor", () => {
  const state = processScope.__rextoraArenaSupervisor;
  return {
    supervisorInitialized: Boolean(state),
    maintenanceBusy: state?.busy ?? null,
    timerActive: state?.timer != null,
    syntheticChannelCount: state?.channels?.size ?? null,
  };
}, { instanceKey: Symbol.for("rextora.owner.arena-supervisor.global") });

const channelKey = (session: ArenaSession, symbol: string) => `${session.ownerUserId}:${session.id}:${symbol}`;
const arenaSessionEnded = (session: ArenaSession): boolean => session.status === "ended";

function send(channel: SyntheticChannel, event: ArenaTradeEvent | { type: "session-ended" }): void {
  for (const listener of channel.listeners) {
    try { listener(event); } catch { /* A chart subscriber cannot affect the shared market clock. */ }
  }
}

function publishSyntheticEvents(now: number): void {
  const state = processScope.__rextoraArenaSupervisor;
  if (!state) return;
  for (const [key, channel] of state.channels) {
    const { session, symbol } = channel;
    const scenario = session.practice?.syntheticScenario;
    if (session.status !== "running" || session.mode !== "virtual" || session.fixture || !scenario
      || session.syntheticMarketVersion !== 2 || !session.symbols.includes(symbol)) {
      send(channel, { type: "session-ended" });
      state.channels.delete(key);
      continue;
    }
    const event = buildScenarioTradeEvent(symbol, now, session.virtualSeed, scenario, session.startedAt);
    if (event.id === channel.lastEventId) continue;
    channel.lastEventId = event.id;
    send(channel, event);
  }
}

/** Subscribe to the same deterministic virtual tape used by the session engine. */
export function subscribeArenaVirtualTradeEvents(
  session: ArenaSession,
  symbol: string,
  listener: (event: ArenaTradeEvent | { type: "session-ended" }) => void,
): () => void {
  if (session.mode !== "virtual" || session.status !== "running" || session.syntheticMarketVersion !== 2
    || !session.practice?.syntheticScenario || !session.symbols.includes(symbol)) return () => undefined;
  const state = processScope.__rextoraArenaSupervisor;
  if (!state) return () => undefined;
  const normalized = symbol.toUpperCase();
  const key = channelKey(session, normalized);
  const channel = state.channels.get(key) ?? { session, symbol: normalized, listeners: new Set(), lastEventId: "" };
  channel.session = session;
  channel.listeners.add(listener);
  state.channels.set(key, channel);
  return () => {
    channel.listeners.delete(listener);
    if (channel.listeners.size === 0 && state.channels.get(key) === channel) state.channels.delete(key);
  };
}

export async function runArenaMaintenanceOnce(now?: number): Promise<{ scanned: number; closed: number }> {
  // D5 fix: Existing running sessions continue to be marked/managed during maintenance;
  // only NEW session starts/entries are blocked by admitAndTrackExecution at the route boundary.
  const safeSweep = trackMaintenanceSafeWork("arena-supervisor", "existing-session-sweep");
  try {
  const sessions = listRunningArenaSessions();
  pruneArenaVirtualFeeds(new Set(sessions.filter((s) => s.virtualMarketSource === "binance-public").map(arenaVirtualFeedId)), now ?? Date.now());
  const active = new Map(sessions.map((session) => [channelKey(session, ""), session]));
  const supervisor = processScope.__rextoraArenaSupervisor;
  if (supervisor) {
    for (const [key, channel] of supervisor.channels) {
      const current = active.get(channelKey(channel.session, ""));
      if (!current || current.id !== channel.session.id || current.status !== "running" || !current.symbols.includes(channel.symbol)) {
        send(channel, { type: "session-ended" });
        supervisor.channels.delete(key);
      } else {
        channel.session = current;
      }
    }
  }
  let closed = 0;
  for (const listed of sessions) {
    await withArenaUserLock(listed.ownerUserId, async () => {
      const current = readArenaSession(listed.ownerUserId, listed.mode);
      if (!current || current.status !== "running" || current.id !== listed.id) return;
      const before = current.closed.length;
      await syncArenaSession(current, now ?? Date.now());
      if (arenaSessionEnded(current)) releaseArenaSessionFeed(current);
      closed += Math.max(0, current.closed.length - before);
      current.revision += 1;
      if (arenaSessionEnded(current)) archiveArenaSession(current);
      writeArenaSession(current);
    });
  }
  return { scanned: sessions.length, closed };
  } finally {
    safeSweep.finish();
  }
}

export function startArenaSupervisor(): void {
  if (
    process.env.VITEST ||
    process.env.NODE_ENV === "test" ||
    process.env.NEXT_PHASE === "phase-production-build" ||
    process.env.npm_lifecycle_event === "build" ||
    process.env.REXTORA_ARENA_SUPERVISOR === "0"
  ) {
    return;
  }
  const existing = processScope.__rextoraArenaSupervisor as Partial<Supervisor> | undefined;
  const state: Supervisor = existing
    ? existing as Supervisor
    : {
      timer: null, run: runArenaMaintenanceOnce, pulse: publishSyntheticEvents,
      busy: false, lastMaintenanceAt: 0, channels: new Map(),
    };
  if (existing && (!existing.channels || typeof existing.pulse !== "function" || typeof existing.lastMaintenanceAt !== "number")) {
    // Replace the pre-STEP-28 one-second timer exactly once during HMR migration.
    if (existing.timer) clearInterval(existing.timer);
    state.timer = null;
    state.busy = false;
    state.channels = new Map();
    state.lastMaintenanceAt = 0;
  }
  processScope.__rextoraArenaSupervisor = state;
  state.run = runArenaMaintenanceOnce;
  state.pulse = publishSyntheticEvents;
  if (state.timer) return;
  state.timer = setInterval(() => {
    const now = Date.now();
    state.pulse(now);
    if (state.busy || now - state.lastMaintenanceAt < 1000) return;
    state.lastMaintenanceAt = now;
    state.busy = true;
    void state.run(now).catch(() => undefined).finally(() => { state.busy = false; });
  }, ARENA_SYNTHETIC_EVENT_INTERVAL_MS);
  state.timer.unref?.();
}
