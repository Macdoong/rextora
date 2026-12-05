import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "../storage/runtimePaths";
import { ARENA_DEFAULT_TRAIL_ACTIVATION_PCT } from "./constants";
import type { ArenaMode, ArenaSession } from "./types";

function safeOwner(ownerUserId: string): string {
  const cleaned = ownerUserId.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 80);
  if (!cleaned) throw new Error("invalid arena owner");
  return cleaned;
}

function rootFor(ownerUserId: string): string {
  return path.join(rextoraDataRoot(), "scalp-arena", safeOwner(ownerUserId));
}

function sessionFile(ownerUserId: string, mode: ArenaMode): string {
  return path.join(rootFor(ownerUserId), `${mode}.json`);
}

function historyFile(ownerUserId: string, mode: ArenaMode): string {
  return path.join(rootFor(ownerUserId), `${mode}-history.json`);
}

function hydrate(session: ArenaSession): ArenaSession {
  session.fixture = session.fixture ?? null;
  session.tpBasis = session.tpBasis ?? "margin";
  session.slBasis = session.slBasis ?? "margin";
  session.protectionNote = session.protectionNote ?? null;
  session.lastExplanation = session.lastExplanation ?? null;
  session.paperOrders = session.paperOrders ?? [];
  if (session.mode === "live_paper") {
    session.pendingPaperOrders = session.pendingPaperOrders ?? [];
    session.paperMarketHistory = session.paperMarketHistory ?? {};
    session.paperExecutionLatencyMs = Number.isFinite(session.paperExecutionLatencyMs) ? Math.max(0, Math.min(5_000, Math.trunc(session.paperExecutionLatencyMs!))) : 0;
  }
  session.maxHoldMs = session.maxHoldMs ?? null;
  session.trailActivationPct = session.trailActivationPct ?? ARENA_DEFAULT_TRAIL_ACTIVATION_PCT;
  for (const position of session.positions ?? []) {
    position.tpBasis = position.tpBasis ?? "margin";
    position.slBasis = position.slBasis ?? "margin";
    position.trailArmed = position.trailArmed ?? false;
    position.trailActivationArmed = position.trailActivationArmed ?? false;
    position.trailActivationPct = position.trailActivationPct ?? session.trailActivationPct;
    position.initialSlPrice = position.initialSlPrice ?? position.slPrice;
  }
  for (const quote of Object.values(session.quotes ?? {})) {
    quote.statusLabel = quote.statusLabel ?? "관망 권장";
    quote.preferenceLabel = quote.preferenceLabel ?? "방향 우세 없음";
  }
  return session;
}

export function readArenaSession(ownerUserId: string, mode: ArenaMode): ArenaSession | null {
  const file = sessionFile(ownerUserId, mode);
  if (!fs.existsSync(file)) return null;
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as ArenaSession;
  if (parsed.ownerUserId !== ownerUserId || parsed.mode !== mode) return null;
  return hydrate(parsed);
}

export function listRunningArenaSessions(): ArenaSession[] {
  const root = path.join(rextoraDataRoot(), "scalp-arena");
  if (!fs.existsSync(root)) return [];
  const sessions: ArenaSession[] = [];
  for (const owner of fs.readdirSync(root)) {
    for (const mode of ["virtual", "live_paper"] as const) {
      const session = readArenaSession(owner, mode);
      if (session?.status === "running") sessions.push(session);
    }
  }
  return sessions;
}

export function writeArenaSession(session: ArenaSession): void {
  const file = sessionFile(session.ownerUserId, session.mode);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.tmp`;
  fs.writeFileSync(temporary, JSON.stringify(session));
  fs.renameSync(temporary, file);
}

export function readArenaHistory(ownerUserId: string, mode: ArenaMode): ArenaSession[] {
  const file = historyFile(ownerUserId, mode);
  if (!fs.existsSync(file)) return [];
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as ArenaSession[];
  return Array.isArray(parsed) ? parsed.filter((item) => item.ownerUserId === ownerUserId && item.mode === mode) : [];
}

export function archiveArenaSession(session: ArenaSession): void {
  const history = readArenaHistory(session.ownerUserId, session.mode);
  if (history.some((item) => item.id === session.id)) return;
  history.unshift(session);
  const file = historyFile(session.ownerUserId, session.mode);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  // Session transitions must not trim older financial records as a side effect.
  fs.writeFileSync(file, JSON.stringify(history));
}

const processScope = globalThis as typeof globalThis & { __rextoraArenaWriteChains?: Map<string, Promise<unknown>> };
const chains = processScope.__rextoraArenaWriteChains ??= new Map<string, Promise<unknown>>();

export function withArenaUserLock<T>(ownerUserId: string, work: () => Promise<T>): Promise<T> {
  const key = rootFor(ownerUserId);
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.then(work, work);
  const fence = run.then(() => undefined, () => undefined);
  chains.set(key, fence);
  void fence.then(() => { if (chains.get(key) === fence) chains.delete(key); });
  return run;
}
