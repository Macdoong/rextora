/**
 * AES-256-GCM encrypted API credential store — SERVER-SIDE ONLY.
 * Keys never appear in GET responses, logs, or client persistence.
 */

import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";
import { rextoraDataRoot } from "../../../storage/runtimePaths";
import { writeAtomicJsonFile } from "../../../storage/atomicJsonWrite";
import { withAgentSessionWriteLock } from "../session/sessionPersistence";
import type { AiProviderId, ProviderCredentialRecord } from "./providerTypes";

function secretsDir(): string {
  // Must follow rextoraDataRoot() so isolated runtimes (REXTORA_DATA_DIR)
  // cannot silently inherit the operator credential file from process.cwd().
  return path.join(rextoraDataRoot(), "secrets");
}

function credentialsFile(): string {
  return path.join(secretsDir(), "ai-provider-credentials.enc.json");
}

function masterKeyFile(): string {
  return path.join(secretsDir(), ".master.key");
}

function ensureSecretsDir(): void {
  const dir = secretsDir();
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  }
  try {
    fs.chmodSync(dir, 0o700);
  } catch {
    /* best-effort on platforms without chmod semantics */
  }
}

function hasPersistedEncryptedCredentials(): boolean {
  const record = readRecordForWrite();
  return Boolean(record.openai || record.gemini);
}

/** Reads never mint a replacement key; only explicit credential saves may initialize one. */
function resolveMasterKey(createIfMissing = false): Buffer | null {
  const fromEnv = process.env.REXTORA_SECRETS_MASTER_KEY?.trim();
  if (fromEnv && fromEnv.length >= 32) {
    return crypto.createHash("sha256").update(fromEnv).digest();
  }
  return withAgentSessionWriteLock("agent_provider_credentials", () => {
    const keyPath = masterKeyFile();
    if (fs.existsSync(keyPath)) {
      const raw = fs.readFileSync(keyPath, "utf8").trim();
      if (raw.length < 32) throw new Error("SECURE_STORAGE_KEY_INVALID");
      return crypto.createHash("sha256").update(raw).digest();
    }
    if (!createIfMissing) return null;
    if (hasPersistedEncryptedCredentials()) {
      throw new Error("SECURE_STORAGE_MASTER_KEY_MISSING");
    }
    ensureSecretsDir();
    // Auto-create local master key (gitignored under data/rextora/).
    const generated = crypto.randomBytes(48).toString("base64url");
    const fd = fs.openSync(keyPath, "wx", 0o600);
    try {
      fs.writeFileSync(fd, generated, "utf8");
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    try {
      fs.chmodSync(keyPath, 0o600);
    } catch {
      /* ignore */
    }
    return crypto.createHash("sha256").update(generated).digest();
  }, secretsDir());
}

export function credentialFingerprint(apiKey: string): string {
  return crypto.createHash("sha256").update(`rextora-ai:${apiKey}`).digest("hex").slice(0, 16);
}

function emptyRecord(): ProviderCredentialRecord {
  return {
    schemaVersion: 1,
    updatedAt: new Date().toISOString(),
    openai: null,
    gemini: null,
  };
}

function isEncryptedCredentialEntry(value: unknown): boolean {
  if (value === null) return true;
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const entry = value as Record<string, unknown>;
  return ["ciphertext", "iv", "tag", "fingerprint"].every(
    (field) => typeof entry[field] === "string" && (entry[field] as string).length > 0,
  );
}

/** Mutations must not interpret unreadable persisted credential data as empty. */
function readRecordForWrite(): ProviderCredentialRecord {
  const file = credentialsFile();
  if (!fs.existsSync(file)) return emptyRecord();
  try {
    const value = JSON.parse(fs.readFileSync(file, "utf8")) as Record<string, unknown>;
    if (
      !value ||
      typeof value !== "object" ||
      Array.isArray(value) ||
      value.schemaVersion !== 1 ||
      typeof value.updatedAt !== "string" ||
      !isEncryptedCredentialEntry(value.openai) ||
      !isEncryptedCredentialEntry(value.gemini)
    ) {
      throw new Error("invalid record");
    }
    return value as unknown as ProviderCredentialRecord;
  } catch {
    throw new Error("SECURE_STORAGE_CREDENTIAL_RECORD_INVALID");
  }
}

function readRecord(): ProviderCredentialRecord {
  const file = credentialsFile();
  if (!fs.existsSync(file)) return emptyRecord();
  try {
    return JSON.parse(fs.readFileSync(file, "utf8")) as ProviderCredentialRecord;
  } catch {
    return emptyRecord();
  }
}

function writeRecord(record: ProviderCredentialRecord): void {
  ensureSecretsDir();
  const file = credentialsFile();
  const next = { ...record, updatedAt: new Date().toISOString() };
  // The containing directory is private (0700); atomic replacement prevents
  // readers from observing a truncated secret record during concurrent writes.
  writeAtomicJsonFile(file, JSON.stringify(next, null, 2));
  try {
    fs.chmodSync(file, 0o600);
  } catch {
    /* ignore */
  }
}

function encrypt(apiKey: string): {
  ciphertext: string;
  iv: string;
  tag: string;
  fingerprint: string;
} {
  const master = resolveMasterKey(true);
  if (!master) {
    throw new Error("SECURE_STORAGE_UNAVAILABLE");
  }
  const iv = crypto.randomBytes(12);
  const cipher = crypto.createCipheriv("aes-256-gcm", master, iv);
  const enc = Buffer.concat([cipher.update(apiKey, "utf8"), cipher.final()]);
  const tag = cipher.getAuthTag();
  return {
    ciphertext: enc.toString("base64"),
    iv: iv.toString("base64"),
    tag: tag.toString("base64"),
    fingerprint: credentialFingerprint(apiKey),
  };
}

function decrypt(entry: {
  ciphertext: string;
  iv: string;
  tag: string;
}): string | null {
  const master = resolveMasterKey();
  if (!master) return null;
  try {
    const decipher = crypto.createDecipheriv(
      "aes-256-gcm",
      master,
      Buffer.from(entry.iv, "base64"),
    );
    decipher.setAuthTag(Buffer.from(entry.tag, "base64"));
    const plain = Buffer.concat([
      decipher.update(Buffer.from(entry.ciphertext, "base64")),
      decipher.final(),
    ]);
    return plain.toString("utf8");
  } catch {
    return null;
  }
}

export function getStoredCredentialFingerprint(
  provider: AiProviderId,
): string | null {
  const record = readRecord();
  return record[provider]?.fingerprint ?? null;
}

export function hasStoredCredential(provider: AiProviderId): boolean {
  return Boolean(readRecord()[provider]);
}

export function saveProviderCredential(
  provider: AiProviderId,
  apiKey: string,
): { fingerprint: string } {
  const trimmed = apiKey.trim();
  if (!trimmed || trimmed.length < 8) {
    throw new Error("INVALID_API_KEY");
  }
  if (provider === "openai" && ![...trimmed].every((c) => c.charCodeAt(0) <= 127)) {
    throw new Error("INVALID_API_KEY");
  }
  return withAgentSessionWriteLock("agent_provider_credentials", () => {
    const sealed = encrypt(trimmed);
    const record = readRecordForWrite();
    record[provider] = sealed;
    writeRecord(record);
    return { fingerprint: sealed.fingerprint };
  }, secretsDir());
}

export function deleteProviderCredential(provider: AiProviderId): boolean {
  return withAgentSessionWriteLock("agent_provider_credentials", () => {
    const record = readRecordForWrite();
    if (!record[provider]) return false;
    record[provider] = null;
    writeRecord(record);
    return true;
  }, secretsDir());
}

/**
 * Resolve API key: stored encrypted credential first, then environment fallback.
 * Never log the return value.
 */
export function resolveProviderApiKey(provider: AiProviderId): string | undefined {
  const record = readRecord();
  const sealed = record[provider];
  if (sealed) {
    const plain = decrypt(sealed);
    if (plain?.trim()) return plain.trim();
  }
  if (provider === "openai") {
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) return undefined;
    // OpenAI keys must be ASCII; non-ASCII usually means corruption/lookalikes.
    if (![...key].every((c) => c.charCodeAt(0) <= 127)) return undefined;
    return key;
  }
  return (
    process.env.GEMINI_API_KEY?.trim() ||
    process.env.GOOGLE_API_KEY?.trim() ||
    undefined
  );
}

/** Sanitized reason when a provider appears configured in env but is unusable. */
export function describeProviderCredentialIssue(
  provider: AiProviderId,
): string | null {
  let record: ProviderCredentialRecord;
  try {
    record = readRecordForWrite();
  } catch {
    return "저장된 AI 공급자 인증 정보를 읽지 못했습니다. 기존 저장 데이터는 보존되었습니다.";
  }
  const stored = record[provider];
  if (stored) {
    try {
      if (decrypt(stored)?.trim()) return null;
    } catch {
      // Keep the settings read usable while reporting an actionable, sanitized issue.
    }
    return "저장된 AI 공급자 인증 정보를 복호화하지 못했습니다. 암호화 마스터 키를 확인하세요.";
  }
  if (provider === "openai") {
    const key = process.env.OPENAI_API_KEY?.trim();
    if (!key) return null;
    if (![...key].every((c) => c.charCodeAt(0) <= 127)) {
      return "OpenAI API 키에 허용되지 않는 문자가 포함되어 있습니다. 키를 다시 붙여넣어 주세요.";
    }
  }
  return null;
}

export function isEnvCredentialFallback(provider: AiProviderId): boolean {
  if (hasStoredCredential(provider)) return false;
  return Boolean(resolveProviderApiKey(provider));
}
