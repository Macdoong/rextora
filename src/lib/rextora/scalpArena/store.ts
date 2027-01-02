import fs from "node:fs";
import path from "node:path";
import { randomUUID } from "node:crypto";
import { rextoraDataRoot } from "../storage/runtimePaths";
import { withCrossProcessWriteLock } from "../storage/crossProcessWriteLock";
import { ARENA_DEFAULT_TRAIL_ACTIVATION_PCT } from "./constants";
import {
  defaultArenaSettingsRecord,
  defaultArenaTradeConfiguration,
  validateArenaTradeConfiguration,
  mergeArenaTradeConfiguration,
  arenaLivePreferencesFromGlobal,
  validateArenaLivePreferences,
  type ArenaLivePreferences,
  type ArenaSettingsRecord,
} from "./arenaSettings";
import type { ArenaMode, ArenaSession } from "./types";
import type { RextoraSettings } from "../settings/settingsTypes";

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

function settingsFile(ownerUserId: string): string {
  return path.join(rootFor(ownerUserId), "settings-v1.json");
}

export function readArenaSettings(ownerUserId: string): ArenaSettingsRecord {
  const file = settingsFile(ownerUserId);
  if (!fs.existsSync(file)) return defaultArenaSettingsRecord(ownerUserId);
  const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as Partial<ArenaSettingsRecord>;
  if (parsed.schemaVersion !== 1 || parsed.ownerUserId !== ownerUserId || !Number.isInteger(parsed.revision)
    || !parsed.defaults || typeof parsed.defaults !== "object") {
    throw new Error("ARENA_SETTINGS_STORE_INVALID");
  }
  const defaults = {
    virtual: { ...defaultArenaTradeConfiguration(), ...parsed.defaults.virtual },
    live_paper: { ...defaultArenaTradeConfiguration(), ...parsed.defaults.live_paper },
  } as ArenaSettingsRecord["defaults"];
  if (validateArenaTradeConfiguration(defaults.virtual, "virtual").length
    || validateArenaTradeConfiguration(defaults.live_paper, "live_paper").length) {
    throw new Error("ARENA_SETTINGS_STORE_INVALID");
  }
  const livePreferences = parsed.livePreferences as ArenaLivePreferences | undefined;
  if (livePreferences && validateArenaLivePreferences(livePreferences).length) throw new Error("ARENA_SETTINGS_STORE_INVALID");
  const parsedLiveRevision = parsed.livePreferencesRevision;
  const livePreferencesRevision = livePreferences
    ? (Number.isInteger(parsedLiveRevision) && (parsedLiveRevision as number) >= 0 ? parsedLiveRevision as number : parsed.revision!)
    : undefined;
  return {
    schemaVersion: 1,
    ownerUserId,
    revision: parsed.revision!,
    updatedAt: typeof parsed.updatedAt === "string" ? parsed.updatedAt : new Date(0).toISOString(),
    defaults,
    ...(livePreferences ? { livePreferences } : {}),
    ...(livePreferencesRevision !== undefined ? { livePreferencesRevision } : {}),
  };
}

/** One-time, owner-scoped compatibility copy. It preserves the owner's existing effective values without mutating shared settings. */
export function ensureArenaLivePreferences(ownerUserId: string, legacySettings: RextoraSettings): ArenaSettingsRecord {
  return withCrossProcessWriteLock({
    root: rootFor(ownerUserId), id: `arena-settings-${safeOwner(ownerUserId)}`, errorPrefix: "ARENA_SETTINGS_LOCK",
    work: () => {
      const current = readArenaSettings(ownerUserId);
      if (current.livePreferences) return current;
      const livePreferences = arenaLivePreferencesFromGlobal(legacySettings);
      const issues = validateArenaLivePreferences(livePreferences);
      if (issues.length) throw new Error(`ARENA_SETTINGS_MIGRATION_INVALID: ${issues.join(" ")}`);
      const next = {
        ...current, revision: current.revision + 1, livePreferencesRevision: 1,
        updatedAt: new Date().toISOString(), livePreferences,
      };
      writeArenaSettings(next);
      return next;
    },
  });
}

export function saveArenaLivePreferences(input: {
  ownerUserId: string; patch: Record<string, unknown>; expectedRevision: number; now: number;
  current: ArenaLivePreferences;
}): { status: "saved"; settings: ArenaSettingsRecord } | { status: "conflict"; settings: ArenaSettingsRecord } | { status: "invalid"; issues: string[] } {
  return withCrossProcessWriteLock({
    root: rootFor(input.ownerUserId), id: `arena-settings-${safeOwner(input.ownerUserId)}`, errorPrefix: "ARENA_SETTINGS_LOCK",
    work: () => {
      const latest = readArenaSettings(input.ownerUserId);
      const currentLiveRevision = latest.livePreferencesRevision ?? (latest.livePreferences ? latest.revision : 0);
      if (currentLiveRevision !== input.expectedRevision) return { status: "conflict", settings: latest };
      const allowed = new Set<keyof ArenaLivePreferences>([
        "positionSizeMode", "fixedOrderUsdt", "positionSizePct", "marginType", "requestedLeverage",
        "takeProfitPct", "stopLossPct", "useAtrBasedTpSl", "atrTpMultiplier", "atrSlMultiplier",
        "maxPositionNotionalUsdt", "maxPositionSizePct", "maxPositions", "maxConcurrentPositions",
        "maxDailyLossPct", "maxTotalLossPct", "maxConsecutiveLosses", "maxTradesPerDay",
      ]);
      const unknown = Object.keys(input.patch).filter((key) => !allowed.has(key as keyof ArenaLivePreferences));
      const merged = { ...(latest.livePreferences ?? input.current), ...input.patch } as ArenaLivePreferences;
      const issues = validateArenaLivePreferences(merged);
      if (unknown.length) issues.push(`지원하지 않는 Arena Live 설정: ${unknown.join(", ")}`);
      if (merged.positionSizeMode === "BALANCE_PERCENT" && merged.positionSizePct > merged.maxPositionSizePct) issues.push("주문 비율은 Arena 포지션 한도를 넘을 수 없습니다.");
      if (issues.length) return { status: "invalid", issues };
      const next: ArenaSettingsRecord = {
        ...latest, revision: latest.revision + 1, livePreferencesRevision: currentLiveRevision + 1,
        updatedAt: new Date(input.now).toISOString(), livePreferences: merged,
      };
      writeArenaSettings(next);
      return { status: "saved", settings: next };
    },
  });
}

export function writeArenaSettings(settings: ArenaSettingsRecord): void {
  const file = settingsFile(settings.ownerUserId);
  fs.mkdirSync(path.dirname(file), { recursive: true });
  const temporary = `${file}.${process.pid}.${Date.now()}.tmp`;
  try {
    fs.writeFileSync(temporary, JSON.stringify(settings), { flag: "wx", mode: 0o600 });
    fs.renameSync(temporary, file);
  } catch (error) {
    try { if (fs.existsSync(temporary)) fs.unlinkSync(temporary); } catch { /* preserve original persistence error */ }
    throw error;
  }
}

export function saveArenaSettingsDefaults(input: {
  ownerUserId: string;
  mode: ArenaMode;
  patch: Record<string, unknown>;
  expectedRevision: number;
  now: number;
}): { status: "saved"; settings: ArenaSettingsRecord } | { status: "conflict"; settings: ArenaSettingsRecord } | { status: "invalid"; issues: string[] } {
  const lockId = `arena-settings-${safeOwner(input.ownerUserId)}`;
  return withCrossProcessWriteLock({
    root: rootFor(input.ownerUserId),
    id: lockId,
    errorPrefix: "ARENA_SETTINGS_LOCK",
    work: () => {
      const current = readArenaSettings(input.ownerUserId);
      if (input.expectedRevision !== current.revision) return { status: "conflict", settings: current };
      const configuration = mergeArenaTradeConfiguration(current.defaults[input.mode], input.patch);
      const issues = validateArenaTradeConfiguration(configuration, input.mode);
      const risk = input.patch.risk;
      const allowedRiskKeys = new Set([
        "maxLossPerTradeUsdt", "maxMarginUsdt", "maxLeverage", "maxPositions",
        "maxExposureUsdt", "dailyLossLimitUsdt", "maxDrawdownPct", "entriesPaused",
      ]);
      if (risk && (typeof risk !== "object" || Array.isArray(risk) || Object.keys(risk).some((key) => !allowedRiskKeys.has(key)))) {
        issues.push("지원하지 않는 위험 설정 항목이 포함되어 있습니다.");
      }
      if (issues.length) return { status: "invalid", issues };
      const next: ArenaSettingsRecord = {
        ...current,
        revision: current.revision + 1,
        updatedAt: new Date(input.now).toISOString(),
        defaults: { ...current.defaults, [input.mode]: configuration },
      };
      writeArenaSettings(next);
      return { status: "saved", settings: next };
    },
  });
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

// The process-local chain alone cannot serialize a second Next process. A short
// synchronous admission lock protects this lease, including across awaits in
// the session transaction. Never steal an unidentifiable or live owner's lease.
async function withArenaSessionLease<T>(ownerUserId: string, work: () => Promise<T>): Promise<T> {
  const root = rootFor(ownerUserId);
  const lease = path.join(root, ".arena-session-lease.json");
  const token = randomUUID();
  const gate = <R>(fn: () => R) => withCrossProcessWriteLock({
    root, id: "arena-session-admission", errorPrefix: "ARENA_SESSION_ADMISSION", work: fn,
  });
  const deadline = Date.now() + 15_000;
  for (;;) {
    const acquired = gate(() => {
      if (fs.existsSync(lease)) {
        if (!fs.lstatSync(lease).isFile()) throw new Error("ARENA_SESSION_LEASE_INVALID");
        const prior = JSON.parse(fs.readFileSync(lease, "utf8")) as { pid?: number; token?: string };
        if (!Number.isSafeInteger(prior.pid) || prior.pid! <= 0 || typeof prior.token !== "string") {
          throw new Error("ARENA_SESSION_LEASE_INVALID");
        }
        try { process.kill(prior.pid!, 0); return false; }
        catch (error) {
          if ((error as NodeJS.ErrnoException).code !== "ESRCH") return false;
        }
        fs.unlinkSync(lease); // Only a proven dead process can be displaced.
      }
      const fd = fs.openSync(lease, "wx", 0o600);
      try { fs.writeFileSync(fd, JSON.stringify({ pid: process.pid, token })); fs.fsyncSync(fd); }
      finally { fs.closeSync(fd); }
      return true;
    });
    if (acquired) break;
    if (Date.now() >= deadline) throw new Error("ARENA_SESSION_LEASE_TIMEOUT");
    await new Promise<void>((resolve) => setTimeout(resolve, 30));
  }
  try { return await work(); }
  finally {
    gate(() => {
      const current = JSON.parse(fs.readFileSync(lease, "utf8")) as { token?: string };
      if (current.token !== token) throw new Error("ARENA_SESSION_LEASE_LOST");
      fs.unlinkSync(lease);
    });
  }
}

export function withArenaUserLock<T>(ownerUserId: string, work: () => Promise<T>): Promise<T> {
  const key = rootFor(ownerUserId);
  const previous = chains.get(key) ?? Promise.resolve();
  const run = previous.then(() => withArenaSessionLease(ownerUserId, work), () => withArenaSessionLease(ownerUserId, work));
  const fence = run.then(() => undefined, () => undefined);
  chains.set(key, fence);
  void fence.then(() => { if (chains.get(key) === fence) chains.delete(key); });
  return run;
}
