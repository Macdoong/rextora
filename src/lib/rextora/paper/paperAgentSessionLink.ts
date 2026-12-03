import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { resolveOwnedAgentSessionId } from "../agent/v2/session/sessionPersistence";
import { paperSessionsRootDefault } from "../storage/runtimePaths";
import {
  withPaperSessionStoreWriteLock,
  type PaperSessionStoreOptions,
} from "./paperSessionStore";

export type PaperAgentSessionLink = {
  version: 1;
  ownerHash: string;
  paperSessionId: string;
  strategyId: string;
  agentSessionId: string;
  createdAt: string;
  updatedAt: string;
};

function digest(value: string): string {
  return crypto.createHash("sha256").update(value).digest("hex");
}

function rootPath(options?: PaperSessionStoreOptions): string {
  return path.resolve(
    options?.rootDir ?? process.env.REXTORA_PAPER_SESSIONS_DIR ?? paperSessionsRootDefault(),
  );
}

function linkPath(ownerHash: string, paperSessionId: string, options?: PaperSessionStoreOptions): string {
  return path.join(
    rootPath(options),
    "agent-session-links",
    ownerHash,
    `${digest(paperSessionId)}.json`,
  );
}

function validLink(value: unknown): value is PaperAgentSessionLink {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Partial<PaperAgentSessionLink>;
  return record.version === 1 &&
    typeof record.ownerHash === "string" && /^[a-f0-9]{64}$/.test(record.ownerHash) &&
    typeof record.paperSessionId === "string" && /^paper_[a-zA-Z0-9_-]+$/.test(record.paperSessionId) &&
    typeof record.strategyId === "string" && record.strategyId.trim().length > 0 &&
    typeof record.agentSessionId === "string" &&
    /^agent_[a-f0-9]{24}_[a-f0-9]{24}$/i.test(record.agentSessionId) &&
    typeof record.createdAt === "string" && Number.isFinite(Date.parse(record.createdAt)) &&
    typeof record.updatedAt === "string" && Number.isFinite(Date.parse(record.updatedAt));
}

function readLink(file: string): PaperAgentSessionLink | null {
  try {
    const parsed = JSON.parse(fs.readFileSync(file, "utf8")) as unknown;
    return validLink(parsed) ? parsed : null;
  } catch {
    return null;
  }
}

function writeAtomic(file: string, value: PaperAgentSessionLink): void {
  fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
  const temporary = `${file}.${process.pid}.${crypto.randomUUID()}.tmp`;
  let fd: number | null = null;
  try {
    fd = fs.openSync(temporary, "wx", 0o600);
    fs.writeFileSync(fd, JSON.stringify(value), "utf8");
    fs.fsyncSync(fd);
    fs.closeSync(fd);
    fd = null;
    fs.renameSync(temporary, file);
  } catch (error) {
    if (fd !== null) fs.closeSync(fd);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
    throw error;
  }
}

export function readPaperAgentSessionLink(input: {
  ownerUserId: string;
  paperSessionId: string;
  strategyId?: string | null;
}, options?: PaperSessionStoreOptions): PaperAgentSessionLink | null {
  const ownerUserId = input.ownerUserId.trim();
  const paperSessionId = input.paperSessionId.trim();
  if (!ownerUserId || !/^paper_[a-zA-Z0-9_-]+$/.test(paperSessionId)) return null;
  const ownerHash = digest(ownerUserId);
  const file = linkPath(ownerHash, paperSessionId, options);
  return withPaperSessionStoreWriteLock(options, () => {
    if (!fs.existsSync(file)) return null;
    const record = readLink(file);
    if (!record || record.ownerHash !== ownerHash || record.paperSessionId !== paperSessionId) return null;
    if (input.strategyId && record.strategyId !== input.strategyId) return null;
    return record;
  });
}

/** A link file is present but cannot be trusted. Missing files are not rejected. */
export function paperAgentSessionLinkRejected(input: {
  ownerUserId: string;
  paperSessionId: string;
}, options?: PaperSessionStoreOptions): boolean {
  const ownerUserId = input.ownerUserId.trim();
  const paperSessionId = input.paperSessionId.trim();
  if (!ownerUserId || !/^paper_[a-zA-Z0-9_-]+$/.test(paperSessionId)) return false;
  const ownerHash = digest(ownerUserId);
  const file = linkPath(ownerHash, paperSessionId, options);
  return withPaperSessionStoreWriteLock(options, () => {
    if (!fs.existsSync(file)) return false;
    const record = readLink(file);
    return !record || record.ownerHash !== ownerHash || record.paperSessionId !== paperSessionId;
  });
}

/** Remember the first valid owner-scoped conversation for this Paper session. */
export function rememberPaperAgentSessionLink(input: {
  ownerUserId: string;
  paperSessionId: string;
  strategyId: string;
  agentSessionId: string;
}, options?: PaperSessionStoreOptions): PaperAgentSessionLink | null {
  const ownerUserId = input.ownerUserId.trim();
  const paperSessionId = input.paperSessionId.trim();
  const strategyId = input.strategyId.trim();
  if (!ownerUserId || !strategyId || !/^paper_[a-zA-Z0-9_-]+$/.test(paperSessionId)) return null;
  let agentSessionId: string;
  try {
    agentSessionId = resolveOwnedAgentSessionId(input.agentSessionId, ownerUserId);
  } catch {
    return null;
  }
  if (!/^agent_[a-f0-9]{24}_[a-f0-9]{24}$/i.test(agentSessionId)) return null;
  const ownerHash = digest(ownerUserId);
  const file = linkPath(ownerHash, paperSessionId, options);
  return withPaperSessionStoreWriteLock(options, () => {
    if (fs.existsSync(file)) {
      const existing = readLink(file);
      if (!existing || existing.ownerHash !== ownerHash || existing.paperSessionId !== paperSessionId) {
        return null;
      }
      if (existing.strategyId !== strategyId) return null;
      return existing;
    }
    const now = new Date().toISOString();
    const record: PaperAgentSessionLink = {
      version: 1,
      ownerHash,
      paperSessionId,
      strategyId,
      agentSessionId,
      createdAt: now,
      updatedAt: now,
    };
    writeAtomic(file, record);
    return record;
  });
}
