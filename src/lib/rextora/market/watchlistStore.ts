import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "../storage/runtimePaths";
import { normalizeCanonicalSymbol } from "./exchangeCatalog";

export const DEFAULT_WATCHLIST_SYMBOLS = [
  "BTCUSDT",
  "ETHUSDT",
  "SOLUSDT",
  "BNBUSDT",
  "XRPUSDT",
] as const;

export const MAX_WATCHLIST_SYMBOLS = 30;

export interface UserWatchlistPreferences {
  version: 1;
  symbols: string[];
  selectedSymbol: string;
  sortByChange: boolean;
  updatedAt: string;
}

interface WatchlistFileShape {
  version: 1;
  byUser: Record<string, UserWatchlistPreferences>;
}

const VALID_CANONICAL_SYMBOL = /^[A-Z0-9]{5,24}$/;

export function watchlistPreferencesPath(): string {
  return path.join(rextoraDataRoot(), "workspace-watchlist-preferences.json");
}

export function createDefaultWatchlistPreferences(): UserWatchlistPreferences {
  return {
    version: 1,
    symbols: [...DEFAULT_WATCHLIST_SYMBOLS],
    selectedSymbol: DEFAULT_WATCHLIST_SYMBOLS[0],
    sortByChange: false,
    updatedAt: new Date().toISOString(),
  };
}

export function normalizeWatchlistSymbols(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [...DEFAULT_WATCHLIST_SYMBOLS];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const item of raw) {
    if (typeof item !== "string") continue;
    const trimmed = item.trim().toUpperCase();
    if (!/^[A-Z0-9/]{2,24}$/.test(trimmed)) continue;
    const normalized = normalizeCanonicalSymbol(trimmed);
    if (!VALID_CANONICAL_SYMBOL.test(normalized) || seen.has(normalized)) continue;
    seen.add(normalized);
    out.push(normalized);
    if (out.length >= MAX_WATCHLIST_SYMBOLS) break;
  }
  return out;
}

function normalizeUserPreference(
  raw: unknown,
  fallbackUpdatedAt?: string,
): UserWatchlistPreferences {
  const defaults = createDefaultWatchlistPreferences();
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return defaults;
  const row = raw as Partial<UserWatchlistPreferences>;
  const symbols = Array.isArray(row.symbols)
    ? normalizeWatchlistSymbols(row.symbols)
    : defaults.symbols;
  const candidateSelected =
    typeof row.selectedSymbol === "string"
      ? normalizeCanonicalSymbol(row.selectedSymbol)
      : "";
  const selectedSymbol =
    candidateSelected && VALID_CANONICAL_SYMBOL.test(candidateSelected)
      ? candidateSelected
      : symbols[0] ?? defaults.selectedSymbol;
  return {
    version: 1,
    symbols,
    selectedSymbol,
    sortByChange: Boolean(row.sortByChange),
    updatedAt:
      typeof row.updatedAt === "string"
        ? row.updatedAt
        : fallbackUpdatedAt ?? defaults.updatedAt,
  };
}

function readAllWatchlists(): WatchlistFileShape {
  const fp = watchlistPreferencesPath();
  if (!fs.existsSync(fp)) {
    return { version: 1, byUser: {} };
  }
  try {
    const raw = JSON.parse(fs.readFileSync(fp, "utf8")) as Partial<WatchlistFileShape>;
    const byUser =
      raw.byUser && typeof raw.byUser === "object" && !Array.isArray(raw.byUser)
        ? (raw.byUser as Record<string, UserWatchlistPreferences>)
        : {};
    return { version: 1, byUser };
  } catch {
    return { version: 1, byUser: {} };
  }
}

export function loadUserWatchlistPreferences(userId: string): {
  preferences: UserWatchlistPreferences;
  isNewDefault: boolean;
} {
  const id = userId.trim();
  if (!id) {
    return { preferences: createDefaultWatchlistPreferences(), isNewDefault: true };
  }
  const all = readAllWatchlists();
  const saved = all.byUser[id];
  if (!saved) {
    return { preferences: createDefaultWatchlistPreferences(), isNewDefault: true };
  }
  return {
    preferences: normalizeUserPreference(saved),
    isNewDefault: false,
  };
}

export function saveUserWatchlistPreferences(
  userId: string,
  patch: Partial<Pick<UserWatchlistPreferences, "symbols" | "selectedSymbol" | "sortByChange">>,
): UserWatchlistPreferences {
  const id = userId.trim();
  if (!id) throw new Error("WATCHLIST_USER_REQUIRED");

  const fp = watchlistPreferencesPath();
  const root = path.dirname(fp);
  fs.mkdirSync(root, { recursive: true });

  const all = readAllWatchlists();
  const existing = all.byUser[id]
    ? normalizeUserPreference(all.byUser[id])
    : createDefaultWatchlistPreferences();

  const nextSymbols =
    patch.symbols !== undefined
      ? normalizeWatchlistSymbols(patch.symbols)
      : existing.symbols;

  if (nextSymbols.length === 0) {
    throw new Error("WATCHLIST_EMPTY_NOT_ALLOWED");
  }

  const candidateSelected =
    patch.selectedSymbol !== undefined
      ? normalizeCanonicalSymbol(patch.selectedSymbol)
      : existing.selectedSymbol;

  const selectedSymbol =
    candidateSelected && VALID_CANONICAL_SYMBOL.test(candidateSelected)
      ? candidateSelected
      : nextSymbols[0]!;

  const next: UserWatchlistPreferences = {
    version: 1,
    symbols: nextSymbols,
    selectedSymbol,
    sortByChange:
      patch.sortByChange !== undefined
        ? Boolean(patch.sortByChange)
        : existing.sortByChange,
    updatedAt: new Date().toISOString(),
  };

  const payload: WatchlistFileShape = {
    version: 1,
    byUser: {
      ...all.byUser,
      [id]: next,
    },
  };

  const tmp = `${fp}.${process.pid}.${Date.now()}.tmp`;
  fs.writeFileSync(tmp, JSON.stringify(payload, null, 2), "utf8");
  fs.renameSync(tmp, fp);
  return next;
}
