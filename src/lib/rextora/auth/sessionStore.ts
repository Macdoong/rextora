import { createHash, randomBytes } from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { readJsonStoreAtomic, writeJsonStoreAtomic } from "../storage/jsonStore";
import { rextoraDataRoot } from "../storage/runtimePaths";
import { sessionStoreWriteGate, withAuthStoreLock } from "./authWriteGate";
import {
  AUTH_USERS_FILE,
  AUTH_SESSIONS_FILE,
  AUTH_SESSION_TTL_MS,
  isRextoraRole,
  toPublicUser,
  type AuthSessionRecord,
  type AuthenticatedUser,
  type RextoraUser,
} from "./authTypes";
import { getUserById } from "./userStore";

type SessionStoreFile = {
  version: 1;
  sessions: AuthSessionRecord[];
};

const EMPTY: SessionStoreFile = { version: 1, sessions: [] };

function readStore(): SessionStoreFile {
  return withAuthStoreLock("sessions", () => {
    const stored = readJsonStoreAtomic<SessionStoreFile>(AUTH_SESSIONS_FILE, EMPTY, { ttlMs: 0 });
    return { version: 1, sessions: Array.isArray(stored.sessions) ? stored.sessions : [] };
  });
}

function writeStore(store: SessionStoreFile): SessionStoreFile {
  return writeJsonStoreAtomic(AUTH_SESSIONS_FILE, store);
}

export function hashSessionToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function createSession(userId: string, nowMs = Date.now()): {
  token: string;
  record: AuthSessionRecord;
} {
  const token = randomBytes(32).toString("hex");
  const record: AuthSessionRecord = {
    sessionId: `ses_${randomBytes(12).toString("hex")}`,
    tokenHash: hashSessionToken(token),
    userId,
    createdAt: new Date(nowMs).toISOString(),
    expiresAt: new Date(nowMs + AUTH_SESSION_TTL_MS).toISOString(),
    revokedAt: null,
  };
  return sessionStoreWriteGate.run(() => {
    const store = readStore();
    store.sessions = [record, ...store.sessions].slice(0, 500);
    writeStore(store);
    return { token, record };
  });
}

function isUsable(record: AuthSessionRecord, nowMs: number): boolean {
  if (record.revokedAt) return false;
  if (Date.parse(record.expiresAt) <= nowMs) return false;
  return true;
}

export function resolveSessionToken(
  token: string | null | undefined,
  nowMs = Date.now(),
): AuthenticatedUser | null {
  const raw = token?.trim();
  if (!raw) return null;
  const tokenHash = hashSessionToken(raw);
  const record = readStore().sessions.find((row) => row.tokenHash === tokenHash);
  if (!record || !isUsable(record, nowMs)) return null;
  const user = getUserById(record.userId);
  if (!user || user.disabledAt) return null;
  return toPublicUser(user);
}

/**
 * Resolve an existing session for the isolated Results read-only route.
 * This deliberately opens the two auth stores without locks, recovery, cache
 * writes, or directory creation. Malformed, missing, or unstable files fail
 * closed; the normal authentication resolver remains unchanged elsewhere.
 */
export function resolveSessionTokenReadOnly(
  token: string | null | undefined,
  nowMs = Date.now(),
): AuthenticatedUser | null {
  const raw = token?.trim();
  if (!raw) return null;

  const readStore = (filename: string): unknown | null => {
    let fd: number | null = null;
    try {
      fd = fs.openSync(
        path.join(rextoraDataRoot(), filename),
        fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW,
      );
      const before = fs.fstatSync(fd);
      if (!before.isFile() || before.size < 2 || before.size > 8 * 1024 * 1024) return null;
      const text = fs.readFileSync(fd, "utf8");
      const after = fs.fstatSync(fd);
      if (
        before.size !== after.size ||
        before.mtimeMs !== after.mtimeMs ||
        before.ino !== after.ino ||
        text.length === 0
      ) return null;
      return JSON.parse(text) as unknown;
    } catch {
      return null;
    } finally {
      if (fd !== null) fs.closeSync(fd);
    }
  };

  const sessionsValue = readStore(AUTH_SESSIONS_FILE);
  if (!sessionsValue || typeof sessionsValue !== "object") return null;
  const sessionStore = sessionsValue as { version?: unknown; sessions?: unknown };
  if (sessionStore.version !== 1 || !Array.isArray(sessionStore.sessions)) return null;
  const tokenHash = hashSessionToken(raw);
  const session = sessionStore.sessions.find((candidate): candidate is AuthSessionRecord => {
    if (!candidate || typeof candidate !== "object") return false;
    const row = candidate as Partial<AuthSessionRecord>;
    return row.tokenHash === tokenHash &&
      typeof row.userId === "string" &&
      typeof row.sessionId === "string" &&
      typeof row.createdAt === "string" &&
      typeof row.expiresAt === "string" &&
      (row.revokedAt == null || typeof row.revokedAt === "string");
  });
  if (!session || !isUsable(session, nowMs)) return null;

  const usersValue = readStore(AUTH_USERS_FILE);
  if (!usersValue || typeof usersValue !== "object") return null;
  const userStore = usersValue as { version?: unknown; users?: unknown };
  if (userStore.version !== 1 || !Array.isArray(userStore.users)) return null;
  const user = userStore.users.find((candidate) => {
    if (!candidate || typeof candidate !== "object") return false;
    return (candidate as { userId?: unknown }).userId === session.userId;
  }) as Partial<RextoraUser> | undefined;
  if (
    !user ||
    typeof user.userId !== "string" ||
    typeof user.username !== "string" ||
    typeof user.displayName !== "string" ||
    typeof user.createdAt !== "string" ||
    !isRextoraRole(user.role) ||
    user.disabledAt
  ) return null;

  return toPublicUser(user as RextoraUser);
}

export function revokeSessionToken(token: string | null | undefined, nowMs = Date.now()): boolean {
  const raw = token?.trim();
  if (!raw) return false;
  const tokenHash = hashSessionToken(raw);
  return sessionStoreWriteGate.run(() => {
    const store = readStore();
    const index = store.sessions.findIndex((row) => row.tokenHash === tokenHash);
    if (index < 0) return false;
    const current = store.sessions[index];
    if (!current || current.revokedAt) return true;
    store.sessions[index] = { ...current, revokedAt: new Date(nowMs).toISOString() };
    writeStore(store);
    return true;
  });
}

/**
 * Mark every stored session for userId as revoked.
 * Does not expose raw tokens. Other users' sessions are unchanged.
 * Missing/empty session files are treated as zero sessions.
 */
export function revokeSessionsForUser(
  userId: string,
  nowMs = Date.now(),
): { userId: string; revokedCount: number } {
  const id = userId?.trim() ?? "";
  if (!id) return { userId: "", revokedCount: 0 };
  return sessionStoreWriteGate.run(() => {
    const store = readStore();
    let revokedCount = 0;
    const revokedAt = new Date(nowMs).toISOString();
    const sessions = store.sessions.map((row) => {
      if (row.userId !== id || row.revokedAt) return row;
      revokedCount += 1;
      return { ...row, revokedAt };
    });
    if (revokedCount > 0) {
      writeStore({ version: 1, sessions });
    }
    return { userId: id, revokedCount };
  });
}

export function expireSessionForTests(token: string, expiresAt: string): void {
  const tokenHash = hashSessionToken(token);
  sessionStoreWriteGate.run(() => {
    const store = readStore();
    const index = store.sessions.findIndex((row) => row.tokenHash === tokenHash);
    if (index < 0) return;
    const current = store.sessions[index];
    if (!current) return;
    store.sessions[index] = { ...current, expiresAt };
    writeStore(store);
  });
}

export function persistentSessionContainsRawToken(token: string): boolean {
  const raw = JSON.stringify(readStore());
  return Boolean(token) && raw.includes(token);
}
